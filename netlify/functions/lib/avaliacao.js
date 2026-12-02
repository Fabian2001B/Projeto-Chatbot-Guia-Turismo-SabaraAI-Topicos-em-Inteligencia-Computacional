// Avaliação do guia pelos usuários: notas de 1 a 5 estrelas em até três
// critérios e um comentário opcional. Funções puras (validação e resumo);
// a gravação fica em netlify/functions/avaliacao.js (Netlify Blobs).

const CRITERIOS = {
  respostas: "Qualidade das respostas",
  facilidade: "Facilidade de uso",
  visual: "Visual e acessibilidade"
};
const MAX_COMENTARIO = 500;
const ID_CONVERSA = /^[a-z0-9-]{8,40}$/;

// Devolve { avaliacao } pronta para gravar, ou { erro }.
// Não guardamos IP nem nada que identifique a pessoa.
function validarAvaliacao(body) {
  if (!body || typeof body !== "object") return { erro: "Avaliação inválida." };
  const notas = {};
  for (const k of Object.keys(CRITERIOS)) {
    const v = body.notas && body.notas[k];
    if (v == null || v === "") continue;
    if (!Number.isInteger(v) || v < 1 || v > 5) return { erro: `Nota inválida em "${CRITERIOS[k]}".` };
    notas[k] = v;
  }
  if (!Object.keys(notas).length) return { erro: "Dê pelo menos uma nota de 1 a 5 estrelas." };
  const comentario = typeof body.comentario === "string"
    ? body.comentario.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, MAX_COMENTARIO)
    : "";
  const perguntas = Number.isInteger(body.perguntas) && body.perguntas >= 0 ? Math.min(body.perguntas, 999) : null;
  const origem = /^[a-z0-9-]{1,30}$/.test(String(body.origem || "")) ? body.origem : "direto"; // etiqueta do link (?origem=)
  // id aleatório da conversa, gerado no navegador: só serve para aceitar uma
  // avaliação por conversa (não identifica a pessoa)
  const conversa = ID_CONVERSA.test(String(body.conversa || "")) ? body.conversa : null;
  return { avaliacao: { em: new Date().toISOString(), notas, comentario: comentario || null, perguntas, origem, conversa } };
}

// Médias e distribuição por critério (para a banca e para o grupo).
function resumir(lista) {
  const out = { total: lista.length, criterios: {}, comentarios: lista.filter((a) => a.comentario).length };
  for (const [k, nome] of Object.entries(CRITERIOS)) {
    const vals = lista.map((a) => a.notas && a.notas[k]).filter((v) => Number.isInteger(v));
    const distribuicao = [1, 2, 3, 4, 5].map((n) => vals.filter((v) => v === n).length);
    out.criterios[k] = {
      nome,
      respostas: vals.length,
      media: vals.length ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 100) / 100 : null,
      distribuicao // índice 0 = 1 estrela ... índice 4 = 5 estrelas
    };
  }
  return out;
}

module.exports = { CRITERIOS, MAX_COMENTARIO, ID_CONVERSA, validarAvaliacao, resumir };
