// ENDPOINT TEMPORÁRIO — gera embeddings para netlify/functions/kb-chunks.json
// usando a API do Gemini (chave só existe no ambiente do Netlify).
// Deve ser removido do repositório assim que o resultado for capturado.

const chunks = require("./kb-chunks.json");

const EMBED_MODEL = "gemini-embedding-001";
const DIMENSIONS = 768;

exports.handler = async (event) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { statusCode: 500, body: JSON.stringify({ error: "GEMINI_API_KEY não configurada." }) };
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:batchEmbedContents?key=${apiKey}`;

  const requests = chunks.map((c) => ({
    model: `models/${EMBED_MODEL}`,
    content: { parts: [{ text: c.text }] },
    taskType: "RETRIEVAL_DOCUMENT",
    title: c.titulo,
    outputDimensionality: DIMENSIONS
  }));

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests })
    });

    const data = await resp.json();
    if (!resp.ok) {
      return { statusCode: resp.status, body: JSON.stringify(data) };
    }

    const withEmbeddings = chunks.map((c, i) => ({
      ...c,
      embedding: data.embeddings[i].values
    }));

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(withEmbeddings)
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
};
