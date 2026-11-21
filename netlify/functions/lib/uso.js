// Registro anônimo de uso do guia (base para monitoramento).
// Cada pergunta vira um registro pequeno no Netlify Blobs (loja "uso"):
//   { em, dia, origem, resultado, provedor, modelo, ms }
// resultado: "ok" (respondeu pela IA), "cache" (resposta reaproveitada),
// "limite" (todas as cotas grátis estouradas), "falha" (erro), "bloqueado"
// (limite de perguntas por pessoa). NÃO guarda o texto da pergunta, IP ou nome.
// Um registro por pergunta (em vez de um contador) evita perder contagem
// quando duas pessoas perguntam ao mesmo tempo. Veja: npm run uso

const hojeSP = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

function resultadoDe(statusCode, provedor) {
  if (statusCode === 200) return provedor === "cache" ? "cache" : "ok";
  if (statusCode === 503) return "limite";
  if (statusCode === 429) return "bloqueado";
  if (statusCode >= 500) return "falha";
  return null; // 4xx de entrada inválida: não conta como uso
}

function registroDeUso({ statusCode, provedor, modelo, origem, ms }) {
  const resultado = resultadoDe(statusCode, provedor);
  if (!resultado) return null;
  return { em: new Date().toISOString(), dia: hojeSP(), origem, resultado, provedor: provedor || null, modelo: modelo || null, ms };
}

const chaveDeUso = (r) => `u-${r.dia}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

// Resumo por dia e origem (usado pelo script e pelo futuro painel).
function resumirUso(lista) {
  const dias = {};
  for (const r of lista) {
    const d = (dias[r.dia] ||= {});
    const o = (d[r.origem] ||= { total: 0, ok: 0, cache: 0, limite: 0, falha: 0, bloqueado: 0, msTotal: 0, msN: 0, modelos: {} });
    o.total++;
    o[r.resultado] = (o[r.resultado] || 0) + 1;
    if (r.resultado === "ok" && Number.isFinite(r.ms)) { o.msTotal += r.ms; o.msN++; }
    if (r.modelo) o.modelos[r.modelo] = (o.modelos[r.modelo] || 0) + 1;
  }
  return dias;
}

module.exports = { registroDeUso, chaveDeUso, resumirUso, resultadoDe, hojeSP };
