// Cache de respostas: pergunta repetida não gasta cota de IA.
//
// Turistas perguntam muito a mesma coisa (os botões de sugestão, "o que é o
// Museu do Ouro", "onde comer"). A resposta gerada fica guardada no Netlify
// Blobs e é reaproveitada quando chega:
//  - a MESMA pergunta, depois de normalizar (maiúsculas, acentos, pontuação,
//    "olá" no começo); ou
//  - uma pergunta MUITO parecida: semelhança de significado >= 0,97 E as
//    mesmas palavras importantes. Medido em 11/2026: "Igreja do Ó abre no
//    domingo?" e "...no sábado?" dão 0,954, mais que paráfrases legítimas,
//    então a semelhança sozinha não basta; a checagem de palavras barra isso.
// Fica fora do cache: pergunta que depende da conversa ("e no sábado?"),
// transporte, perguntas com "hoje/amanhã/agora..." e eventos (mudam todo dia).
// O cache vence em 7 dias e é zerado sozinho quando a base ou o prompt mudam
// (a "versão" entra na chave).

const crypto = require("crypto");
const { tokenize } = require("./retrieval");

const LIMIAR = 0.97;
const MAX_INDICE = 400;
const TTL_MS = 7 * 24 * 3600 * 1000;

const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
const semAcento = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

function normalizarPergunta(q) {
  return semAcento(q)
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/^\s*(ola|oi|bom dia|boa tarde|boa noite|por favor)\b\s*/g, "")
    .replace(/\b(por favor|obrigad[oa])\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// palavras que não mudam o sentido da pergunta (pedido, verbo genérico)
const GENERICAS = new Set(["posso", "pode", "fala", "fale", "conta", "conte", "contar", "falar", "saber", "gostaria", "queria", "quero",
  "diga", "dizer", "explica", "explique", "informacao", "informacoes", "sabara", "cidade", "mim", "favor", "voce", "existe", "tem"]);
const palavrasChave = (q) => [...new Set(tokenize(q).filter((w) => !GENERICAS.has(w)))].sort();
const mesmasPalavras = (a, b) => a.length === b.length && a.every((w, i) => w === b[i]);

// palavras que fazem a resposta depender do dia ou da conversa
const TEMPO = /\b(hoje|amanha|ontem|agora|semana|fim de semana|este mes|esse mes|neste|nesta|proxim[oa]s?|aberto agora)\b/;
const REFERENCIA = /\b(ele|ela|eles|elas|isso|isto|esse|essa|esses|essas|la|ali|dele|dela|tambem|entao|e o|e a|e no|e na)\b/;
const EVENTO = /\b(festival|festa|evento|eventos|show|programacao|carnaval)\b/;

function podeUsarCache({ pergunta, temHistorico, transporte, temEventos }) {
  const n = normalizarPergunta(pergunta);
  if (!n || transporte) return false;
  if (TEMPO.test(n)) return false;
  if (temEventos && EVENTO.test(n)) return false;
  if (temHistorico && (tokenize(pergunta).length < 3 || REFERENCIA.test(" " + n + " "))) return false;
  return true;
}

// vetor de 768 números -> 768 bytes (int8) em base64, para o índice caber leve
function quantizar(v) {
  let norma = 0;
  for (const x of v) norma += x * x;
  norma = Math.sqrt(norma) || 1;
  return Buffer.from(Int8Array.from(v, (x) => Math.max(-127, Math.min(127, Math.round((x / norma) * 127))))).toString("base64");
}
function similaridade(b64a, b64b) {
  const a = new Int8Array(Buffer.from(b64a, "base64")), b = new Int8Array(Buffer.from(b64b, "base64"));
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return d / (Math.sqrt(x * y) || 1);
}

// abrirLoja: () => loja do Netlify Blobs (ou objeto com get/setJSON nos testes)
function criarCache({ abrirLoja, versao, agora = () => Date.now() }) {
  const chaveIndice = `indice-${versao}`;
  let indiceMem = null; // { em, itens }

  async function lerIndice(loja, fresco = false) {
    if (!fresco && indiceMem && agora() - indiceMem.em < 2 * 60 * 1000) return indiceMem.itens;
    const itens = (await loja.get(chaveIndice, { type: "json" })) || [];
    indiceMem = { em: agora(), itens };
    return itens;
  }

  async function buscar(pergunta, vetor) {
    const loja = abrirLoja();
    const valido = (r) => r && agora() - Date.parse(r.em) < TTL_MS ? r : null;
    const exata = valido(await loja.get(`r-${versao}-${sha1(normalizarPergunta(pergunta)).slice(0, 24)}`, { type: "json" }));
    if (exata) return { ...exata, tipo: "exata" };
    if (!vetor) return null;
    const v8 = quantizar(vetor), chaves = palavrasChave(pergunta);
    let melhor = null;
    for (const it of await lerIndice(loja)) {
      if (agora() - Date.parse(it.em) > TTL_MS || !mesmasPalavras(chaves, it.p)) continue;
      const s = similaridade(v8, it.v);
      if (s >= LIMIAR && (!melhor || s > melhor.s)) melhor = { s, k: it.k };
    }
    if (!melhor) return null;
    const r = valido(await loja.get(melhor.k, { type: "json" }));
    return r ? { ...r, tipo: "parecida", similaridade: +melhor.s.toFixed(3) } : null;
  }

  async function guardar(pergunta, vetor, { texto, fontes }) {
    const loja = abrirLoja();
    const k = `r-${versao}-${sha1(normalizarPergunta(pergunta)).slice(0, 24)}`;
    const em = new Date(agora()).toISOString();
    await loja.setJSON(k, { pergunta, texto, fontes: fontes || [], em });
    if (!vetor) return;
    // índice: lê a versão mais nova, troca a entrada desta pergunta e corta as mais antigas
    const itens = (await lerIndice(loja, true)).filter((it) => it.k !== k && agora() - Date.parse(it.em) < TTL_MS);
    itens.push({ k, v: quantizar(vetor), p: palavrasChave(pergunta), em });
    const corte = itens.slice(-MAX_INDICE);
    await loja.setJSON(chaveIndice, corte);
    indiceMem = { em: agora(), itens: corte };
  }

  return { buscar, guardar };
}

module.exports = { criarCache, podeUsarCache, normalizarPergunta, palavrasChave, quantizar, similaridade, LIMIAR, TTL_MS };
