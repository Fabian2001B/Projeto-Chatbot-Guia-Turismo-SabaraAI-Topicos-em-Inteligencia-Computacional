// Netlify Function: proxy seguro para os modelos + busca na base do guia.
// As chaves ficam só aqui no servidor (variáveis de ambiente do Netlify).
//
// Fluxo: valida entrada -> limita taxa -> monta consulta (com a pergunta
// anterior, se a atual for curta) -> busca híbrida na KB -> dados de linhas
// de ônibus/van (se a pergunta for de transporte) -> modelo com fallback.

// seções "Referências" só listam fontes, mas citam Sabará/Prefeitura/IPHAN e
// tomavam vagas do top-k na busca (ver eval/resultados)
const kbChunks = require("./kb-chunks.json").filter((c) => !/^refer[eê]ncias$/i.test((c.titulo || "").trim()));
let kbEmbeddings = {}, kbMeta = null, EMBED_MODEL = "gemini-embedding-001";
try { kbEmbeddings = require("./kb-embeddings.json"); } catch {}
try { kbMeta = require("./kb-embeddings-meta.json"); EMBED_MODEL = kbMeta.__model || EMBED_MODEL; } catch {}

const { parseBody, sanitizeContents, clientIp, rateLimit, originAllowed, sanitizeOrigem } = require("./lib/guard");
const { createRetriever, buildRetrievalQuery } = require("./lib/retrieval");
const { buildTransportContext, nowInSaoPaulo } = require("./lib/transport");
const { buildSystemPrompt } = require("./lib/persona");
const { generate } = require("./lib/llm");
const { lerEventos } = require("./lib/eventos-store");
const { vigentes, passados, formatarParaPrompt, carregarManuais, juntarComManuais } = require("./lib/eventos");
const { criarCache, podeUsarCache } = require("./lib/cache-respostas");
const crypto = require("crypto");

// cache de respostas (lib/cache-respostas.js). A "versão" muda quando a base
// ou o prompt mudam, e aí o cache antigo deixa de valer sozinho.
const VERSAO_CACHE = crypto.createHash("sha1").update(JSON.stringify(kbChunks.map((c) => c.text)) + buildSystemPrompt.toString()).digest("hex").slice(0, 10);
const abrirLojaCache = () => require("@netlify/blobs").getStore("cache-respostas");
let cacheRespostas = criarCache({ abrirLoja: abrirLojaCache, versao: VERSAO_CACHE });
exports._setLojaCache = (fn) => { cacheRespostas = criarCache({ abrirLoja: fn || abrirLojaCache, versao: VERSAO_CACHE }); };
// sem Netlify Blobs (testes, dev sem login) o cache só fica desligado; avisa uma vez
let avisouSemBlobs = false;
function avisoCache(etapa, e) {
  const semAmbiente = /MissingBlobsEnvironment|environment has not been configured/i.test(e.message);
  if (semAmbiente && avisouSemBlobs) return;
  if (semAmbiente) avisouSemBlobs = true;
  console.warn(`[cache] ${etapa}:`, e.message);
}
const comLimite = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

// eventos oficiais buscados pela função agendada (base temporária); os testes trocam o leitor
let leitorEventos = lerEventos;
exports._setLeitorEventos = (fn) => { leitorEventos = fn || lerEventos; };

// eventos cadastrados à mão pelo grupo (kb/eventos-manuais.json); item inválido é ignorado
let manuais = carregarManuais(require("../../kb/eventos-manuais.json"));
if (manuais.erros.length) console.warn("[eventos] itens ignorados em kb/eventos-manuais.json:", manuais.erros.join("; "));
exports._setEventosManuais = (arquivo) => { manuais = carregarManuais(arquivo); };

const retriever = createRetriever({ chunks: kbChunks, embeddings: kbEmbeddings, meta: kbMeta, semanticWeight: 0.5 });
if (retriever.stats.withVectors === 0) {
  console.warn("Nenhum embedding válido (kb-embeddings-meta.json ausente ou desatualizado): busca só por palavra-chave. Rode: npm run build:kb");
}

// cache pequeno de embeddings de pergunta (os chips repetem perguntas fixas)
const qCache = new Map();
async function embedQuestion(text, apiKey) {
  if (qCache.has(text)) return qCache.get(text);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 3000);
  try {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        model: `models/${EMBED_MODEL}`,
        content: { parts: [{ text }] },
        output_dimensionality: (kbMeta && kbMeta.__dims) || 768,
        task_type: "RETRIEVAL_QUERY"
      }),
      signal: ctl.signal
    });
    if (!resp.ok) return null;
    const v = (await resp.json()).embedding?.values || null;
    if (v) { if (qCache.size > 200) qCache.clear(); qCache.set(text, v); }
    return v;
  } finally { clearTimeout(t); }
}

const json = (statusCode, body, extra = {}) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  body: JSON.stringify(body)
});

async function responder(event) {
  if (event.httpMethod !== "POST") return json(405, { error: "Método não permitido." });
  if (!originAllowed(event)) return json(403, { error: "Origem não permitida." });

  const geminiKey = process.env.GEMINI_API_KEY, groqKey = process.env.GROQ_API_KEY;
  if (!geminiKey && !groqKey) return json(500, { error: "Servidor sem chave de IA configurada." });

  const rl = rateLimit(clientIp(event));
  if (!rl.ok) return json(429, { error: "Muitas perguntas em pouco tempo. Aguarde um instante e tente de novo." }, { "Retry-After": String(rl.retryAfter) });

  const body = parseBody(event);
  if (body.error) return json(body.status, { error: body.error });
  const sane = sanitizeContents(body.payload.contents);
  if (sane.error) return json(sane.status, { error: sane.error });
  const contents = sane.contents;

  const userTurns = contents.filter((c) => c.role === "user");
  const question = userTurns[userTurns.length - 1].parts[0].text;
  const previous = userTurns.length > 1 ? userTurns[userTurns.length - 2].parts[0].text : "";

  const googleSearch = process.env.ENABLE_GOOGLE_SEARCH === "1";
  const now = nowInSaoPaulo();

  // a leitura dos eventos corre em paralelo com a busca na base
  const eventosP = Promise.resolve().then(() => leitorEventos(event)).catch(() => null);
  const chunks = await retriever.retrieve(buildRetrievalQuery(question, previous), {
    embed: geminiKey && retriever.stats.withVectors ? (q) => embedQuestion(q, geminiKey) : null,
    topK: 6
  });
  const transport = buildTransportContext(question, previous, now);
  const hojeISO = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // America/Sao_Paulo
  const todosEventos = juntarComManuais(manuais.eventos, ((await eventosP) || {}).eventos);
  const listaEventos = vigentes(todosEventos, hojeISO);
  const listaPassados = passados(todosEventos, hojeISO);
  const eventos = listaEventos.length ? formatarParaPrompt(listaEventos) : "";
  const eventosPassados = listaPassados.length ? formatarParaPrompt(listaPassados) : "";

  const debug = process.env.DEBUG_RETRIEVAL === "1";
  const debugBase = () => ({ chunks: chunks.map((c) => ({ id: c.id, titulo: c.titulo, score: +c.score.toFixed(3) })), transport: transport && { mode: transport.mode, matched: transport.matched } });

  // pergunta repetida: responde do cache, sem gastar cota de IA
  const usarCache = process.env.CACHE_RESPOSTAS !== "0" && podeUsarCache({ pergunta: question, temHistorico: userTurns.length > 1, transporte: !!transport, temEventos: listaEventos.length + listaPassados.length > 0 });
  const vetorPergunta = qCache.get(buildRetrievalQuery(question, previous)) || null;
  if (usarCache) {
    try {
      if (event.blobs) require("@netlify/blobs").connectLambda(event);
      const hit = await comLimite(cacheRespostas.buscar(question, vetorPergunta), 1500);
      if (hit) {
        const res = { text: hit.texto, sources: hit.fontes || [], provider: "cache" };
        if (debug) res._debug = { model: "cache", cache: { tipo: hit.tipo, similaridade: hit.similaridade, pergunta: hit.pergunta }, ...debugBase() };
        return json(200, res, { "x-guia-modelo": "cache" });
      }
    } catch (e) { avisoCache("leitura", e); }
  }

  const base = { nowLabel: now.label, transport: transport && transport.text, googleSearch, eventos, eventosPassados };
  const system = buildSystemPrompt({ ...base, chunks });
  const groqSystem = buildSystemPrompt({ ...base, chunks: chunks.slice(0, 4) }); // free tier do Groq tem limite baixo de tokens

  try {
    const out = await generate({ system, groqSystem, contents, geminiKey, groqKey, search: googleSearch });
    const res = { text: out.text, sources: out.sources, provider: out.provider };
    if (debug) res._debug = { model: out.model, ...debugBase() };
    if (usarCache) {
      try { await comLimite(cacheRespostas.guardar(question, vetorPergunta, { texto: out.text, fontes: out.sources }), 1500); }
      catch (e) { avisoCache("gravação", e); }
    }
    return json(200, res, { "x-guia-modelo": out.model });
  } catch (err) {
    if (err.kind === "busy") return json(503, { error: "O guia atingiu o limite gratuito de uso por agora. Tente novamente em alguns minutos." });
    console.error("[chat] falha:", err.message);
    return json(502, { error: "Não consegui consultar o modelo agora. Tente novamente." });
  }
}

// registra o uso (anônimo) de cada pergunta; falha no registro nunca afeta a resposta
const { registroDeUso, chaveDeUso } = require("./lib/uso");
let abrirLojaUso = () => require("@netlify/blobs").getStore("uso");
exports._setLojaUso = (fn) => { abrirLojaUso = fn || (() => require("@netlify/blobs").getStore("uso")); };
exports.handler = async (event) => {
  const t0 = Date.now();
  const r = await responder(event);
  try {
    let origem = "direto", provedor = null;
    try { origem = sanitizeOrigem(JSON.parse(event.body || "{}").origem); } catch {}
    try { provedor = JSON.parse(r.body).provider || null; } catch {}
    const reg = registroDeUso({ statusCode: r.statusCode, provedor, modelo: (r.headers || {})["x-guia-modelo"], origem, ms: Date.now() - t0 });
    if (reg) await comLimite(abrirLojaUso().setJSON(chaveDeUso(reg), reg), 800);
  } catch (e) { avisoCache("uso", e); }
  return r;
};
