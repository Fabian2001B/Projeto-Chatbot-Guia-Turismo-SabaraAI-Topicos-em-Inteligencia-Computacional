// ENDPOINT TEMPORÁRIO — gera embeddings para netlify/functions/kb-chunks.json
// usando a API do Gemini (chave só existe no ambiente do Netlify).
// Deve ser removido do repositório assim que o resultado for capturado.

const chunks = require("./kb-chunks.json");

const EMBED_MODEL = "gemini-embedding-001";
const DIMENSIONS = 768;

async function embedBatch(batch, apiKey) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:batchEmbedContents?key=${apiKey}`;
  const requests = batch.map((c) => ({
    model: `models/${EMBED_MODEL}`,
    content: { parts: [{ text: c.text }] },
    taskType: "RETRIEVAL_DOCUMENT",
    title: c.titulo,
    outputDimensionality: DIMENSIONS
  }));

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requests })
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(JSON.stringify(data));
  return batch.map((c, i) => ({ ...c, embedding: data.embeddings[i].values }));
}

exports.handler = async (event) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { statusCode: 500, body: JSON.stringify({ error: "GEMINI_API_KEY não configurada." }) };
  }

  // processa só uma fatia por chamada (offset/limit), para respeitar a cota
  // por minuto do free tier — quem chama espaça as chamadas no tempo.
  const params = event.queryStringParameters || {};
  const offset = parseInt(params.offset || "0", 10);
  const limit = parseInt(params.limit || "80", 10);
  const slice = chunks.slice(offset, offset + limit);

  if (slice.length === 0) {
    return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify([]) };
  }

  try {
    const withEmbeddings = await embedBatch(slice, apiKey);
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(withEmbeddings)
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
};
