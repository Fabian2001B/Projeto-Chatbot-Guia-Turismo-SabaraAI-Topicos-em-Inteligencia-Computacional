// Recebe as avaliações do guia (estrelas + comentário opcional).
//   POST /.netlify/functions/avaliacao   { notas: {respostas, facilidade, visual}, comentario, perguntas, conversa }
//        uma avaliação por conversa: a segunda com o mesmo "conversa" recebe 409
//   GET  /.netlify/functions/avaliacao   -> resumo público (médias e contagens, sem comentários)
// Cada avaliação vira um registro no Netlify Blobs (loja "avaliacoes").
// Os comentários só são lidos pelo grupo, com `npm run avaliacoes`.

const { parseBody, clientIp, rateLimit, originAllowed } = require("./lib/guard");
const { validarAvaliacao, resumir } = require("./lib/avaliacao");

const STORE = "avaliacoes";

function abrir(event) {
  const { getStore, connectLambda } = require("@netlify/blobs");
  if (event && event.blobs) connectLambda(event);
  return getStore(STORE);
}
// os testes trocam a loja por uma em memória
let abrirLoja = abrir;
exports._setLoja = (fn) => { abrirLoja = fn || abrir; resumoCache = null; };

let resumoCache = null; // { em, valor }

const json = (statusCode, body, extra = {}) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  body: JSON.stringify(body)
});

async function todas(loja) {
  const { blobs } = await loja.list({ prefix: "av-" });
  const itens = await Promise.all(blobs.map((b) => loja.get(b.key, { type: "json" }).catch(() => null)));
  return itens.filter(Boolean);
}

exports.handler = async (event) => {
  if (!originAllowed(event)) return json(403, { error: "Origem não permitida." });

  if (event.httpMethod === "GET") {
    try {
      if (!resumoCache || Date.now() - resumoCache.em > 5 * 60 * 1000) {
        // avaliações feitas pelo link de teste (?origem=teste) não entram no resumo público
        resumoCache = { em: Date.now(), valor: resumir((await todas(abrirLoja(event))).filter((a) => a.origem !== "teste")) };
      }
      return json(200, resumoCache.valor);
    } catch (e) {
      console.error("[avaliacao] resumo:", e.message);
      return json(500, { error: "Não consegui ler as avaliações agora." });
    }
  }
  if (event.httpMethod !== "POST") return json(405, { error: "Método não permitido." });

  // limite próprio, separado do chat: 3 por minuto e 10 por hora por IP
  const rl = rateLimit("av:" + clientIp(event), Date.now(), 3, 10);
  if (!rl.ok) return json(429, { error: "Você já enviou avaliações demais agora. Obrigado!" }, { "Retry-After": String(rl.retryAfter) });

  const body = parseBody(event);
  if (body.error) return json(body.status, { error: body.error });
  const v = validarAvaliacao(body.payload);
  if (v.erro) return json(400, { error: v.erro });

  try {
    const loja = abrirLoja(event);
    // com id de conversa a chave é fixa, então dá para saber se ela já avaliou.
    // Sem "/" nem ":" (o armazenamento local do Windows não lista).
    const chave = v.avaliacao.conversa
      ? `av-c-${v.avaliacao.conversa}`
      : `av-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (v.avaliacao.conversa && await loja.get(chave, { type: "json" }).catch(() => null)) {
      return json(409, { error: "Esta conversa já foi avaliada. Obrigado! Para avaliar de novo, comece uma nova conversa." });
    }
    await loja.setJSON(chave, v.avaliacao);
    resumoCache = null;
    return json(200, { ok: true });
  } catch (e) {
    console.error("[avaliacao] gravar:", e.message);
    return json(500, { error: "Não consegui registrar sua avaliação agora. Tente de novo mais tarde." });
  }
};
