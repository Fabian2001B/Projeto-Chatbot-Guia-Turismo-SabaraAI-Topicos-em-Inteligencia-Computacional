// Parte com rede da busca de eventos.
//
// A Busca do Google dentro do Gemini não está liberada no plano grátis da
// chave (toda chamada com a ferramenta google_search volta 429), então o
// robô vai direto às fontes oficiais:
//  1. lê as listas de notícias do site da Prefeitura (turismo, cultura, geral);
//  2. abre as matérias cujo título fala de evento (festival, festa, show...);
//  3. o Gemini, sem busca, só extrai do texto dessas matérias os eventos com
//     data — e cada evento ainda é conferido na página (lib/eventos.js).
// Tudo cabe no limite de 30 s das funções agendadas do Netlify.

const E = require("./eventos");
const { GEMINI_MODELS } = require("./llm");

const UA = "Mozilla/5.0 (compatible; GuiaSabaraBot/1.0; +https://chatbotguia.netlify.app)";

const LISTAS = [
  { url: "https://www.sabara.mg.gov.br/noticias/turismo", artigo: /^\/noticias\/[^/]+\/[^/?#]+$/ },
  { url: "https://www.sabara.mg.gov.br/noticias/cultura", artigo: /^\/noticias\/[^/]+\/[^/?#]+$/ },
  { url: "https://www.sabara.mg.gov.br/noticias", artigo: /^\/noticias\/[^/]+\/[^/?#]+$/ }
  // O Sou Sabará fica de fora: os Termos de Uso do portal proíbem robôs sem
  // autorização (mesmo motivo de os horários de ônibus não virem de lá).
];
const PALAVRAS_EVENTO = /festival|festa|show|carnaval|evento|programac|comemor|aniversario|feira|jubileu|procissao|semana santa|natal|reveillon|exposic|circo|celebra|caminhada|corrida|apresentac|espetaculo|concerto|encontro/;
const MAX_ARTIGOS = 8, CHARS_POR_ARTIGO = 6000;

const norm = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const decodifica = (s) => String(s).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&[a-z]+;/g, " ");

async function comTempo(ms, fn) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), Math.max(1, ms));
  try { return await fn(ctl.signal); } finally { clearTimeout(t); }
}

async function baixarHtml(url, fetchImpl, ms) {
  try {
    return await comTempo(ms, async (signal) => {
      const resp = await fetchImpl(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal });
      if (!resp.ok) return null;
      return { url: resp.url || url, html: (await resp.text()).slice(0, 1_500_000) };
    });
  } catch { return null; }
}

// Links de matérias (com o título do link) numa página de lista.
function linksDeArtigos(html, base, padrao) {
  const out = [];
  for (const m of String(html).matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    let url;
    try { url = new URL(m[1], base); } catch { continue; }
    if (url.origin !== new URL(base).origin || !padrao.test(url.pathname)) continue;
    const titulo = decodifica(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (titulo.length >= 12) out.push({ url: url.href, titulo });
  }
  return out;
}

// A Prefeitura publica a mesma matéria em várias seções (/turismo/x, /cultura/x).
const slug = (url) => new URL(url).pathname.replace(/\/$/, "").split("/").pop().replace(/-\d+$/, "");

function escolherArtigos(listas) {
  const vistos = new Set(), porFonte = listas.map((l) => l.filter((a) => {
    if (!PALAVRAS_EVENTO.test(norm(a.titulo))) return false;
    const s = slug(a.url);
    if (vistos.has(s)) return false;
    vistos.add(s);
    return true;
  }));
  // intercala as fontes (as listas já vêm da mais nova para a mais antiga)
  const out = [];
  for (let i = 0; out.length < MAX_ARTIGOS && porFonte.some((l) => l[i]); i++) {
    for (const l of porFonte) if (l[i] && out.length < MAX_ARTIGOS) out.push(l[i]);
  }
  return out;
}

async function extrairComGemini({ apiKey, hojeISO, paginas, fetchImpl, prazo }) {
  const erros = [];
  for (const model of GEMINI_MODELS) {
    const resta = prazo - Date.now();
    if (resta < 4000) break;
    try {
      const resp = await comTempo(Math.min(15000, resta), (signal) => fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: E.promptDeExtracao(hojeISO, paginas) }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 2500, responseMimeType: "application/json" }
        }),
        signal
      }));
      const raw = await resp.text();
      if (!resp.ok) throw new Error(`${model} ${resp.status}: ${raw.slice(0, 120)}`);
      const cand = (JSON.parse(raw).candidates || [])[0] || {};
      const texto = ((cand.content && cand.content.parts) || []).filter((p) => p.text && !p.thought).map((p) => p.text).join("");
      return { model, texto };
    } catch (e) {
      erros.push(e.name === "AbortError" ? `${model} timeout` : e.message);
    }
  }
  throw new Error("Gemini não respondeu: " + (erros.join(" | ") || "sem tempo"));
}

async function executarBusca({ apiKey, hojeISO, fetchImpl = fetch, log = () => {}, prazoMs = 26000 }) {
  const prazo = Date.now() + prazoMs;

  const listas = await Promise.all(LISTAS.map(async (l) => {
    const p = await baixarHtml(l.url, fetchImpl, 6000);
    return p ? linksDeArtigos(p.html, p.url, l.artigo) : [];
  }));
  const artigos = escolherArtigos(listas);
  log(`${listas.reduce((s, l) => s + l.length, 0)} matéria(s) nas listas; ${artigos.length} sobre eventos: ${artigos.map((a) => a.titulo.slice(0, 50)).join(" | ")}`);
  if (!artigos.length) return { aprovados: [], recusados: [], model: null };

  const paginas = (await Promise.all(artigos.map(async (a) => {
    const p = await baixarHtml(a.url, fetchImpl, 7000);
    return p && { url: p.url, titulo: a.titulo, texto: E.textoDaPagina(p.html) };
  }))).filter(Boolean);
  log(`${paginas.length}/${artigos.length} matéria(s) baixada(s)`);
  if (!paginas.length) return { aprovados: [], recusados: [], model: null };

  const g = await extrairComGemini({ apiKey, hojeISO, paginas: paginas.map((p) => ({ url: p.url, texto: E.recortarMateria(p.texto, p.titulo, CHARS_POR_ARTIGO) })), fetchImpl, prazo });
  const candidatos = E.extrairLista(g.texto).map((e) => E.normalizarEvento(e, hojeISO)).filter(Boolean);
  log(`${g.model}: ${candidatos.length} candidato(s)`);

  const verificado_em = hojeISO, aprovados = [], recusados = [];
  for (const c of candidatos) {
    const ok = E.conferirEvento(c, paginas);
    if (ok) aprovados.push({ ...ok, verificado_em });
    else recusados.push(c.titulo);
  }
  log(`aprovados: ${aprovados.map((a) => a.titulo).join("; ") || "nenhum"} | recusados: ${recusados.join("; ") || "nenhum"}`);
  return { aprovados, recusados, model: g.model };
}

module.exports = { executarBusca, linksDeArtigos, escolherArtigos };
