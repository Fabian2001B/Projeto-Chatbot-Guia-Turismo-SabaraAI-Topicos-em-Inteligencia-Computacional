// Netlify Function: proxy seguro para a API do Gemini, com RAG (retrieval
// sobre a base de conhecimento de Sabará via embeddings) e grounding via
// Google Search como fallback para o que não estiver na base.
//
// A chave fica só aqui no servidor (variável de ambiente GEMINI_API_KEY),
// nunca é enviada para o navegador do usuário.

const kbChunks = require("./kb-embeddings.json");

const GEMINI_MODEL = "gemini-2.5-flash";
const EMBED_MODEL = "gemini-embedding-001";
const EMBED_DIMENSIONS = 768; // precisa bater com o usado em scripts/chunk-kb.js + geração dos embeddings
const TOP_K = 4;

const PERSONA = `Você é o "Guia de Sabará", um assistente turístico especializado exclusivamente
em Sabará, Minas Gerais, Brasil. Responda sempre em português do Brasil, de forma
calorosa, objetiva e em no máximo 4 frases, como um guia local simpático.
Use os TRECHOS DA BASE DE CONHECIMENTO abaixo como referência principal. Você
também tem acesso a busca no Google: use-a sempre que a pergunta precisar de
informação atual ou que não esteja nos trechos abaixo (endereços, como chegar,
horários de funcionamento, eventos e atrações do ano corrente, etc.), em vez
de dizer que não sabe. Só sugira o Centro de Informações Turísticas de Sabará
como último recurso, se mesmo a busca não trouxer uma resposta confiável.`;

function cosineSimilarity(a, b) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function embedQuery(text, apiKey) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent?key=${apiKey}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: { parts: [{ text }] },
      taskType: "RETRIEVAL_QUERY",
      outputDimensionality: EMBED_DIMENSIONS
    })
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data?.error?.message || "Falha ao gerar embedding da pergunta.");
  return data.embedding.values;
}

function retrieveChunks(queryEmbedding) {
  return kbChunks
    .map((c) => ({ ...c, score: cosineSimilarity(queryEmbedding, c.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_K);
}

function lastUserQuestion(contents) {
  for (let i = contents.length - 1; i >= 0; i--) {
    if (contents[i].role === "user") {
      return contents[i].parts?.[0]?.text || "";
    }
  }
  return "";
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      body: JSON.stringify({
        error: "GEMINI_API_KEY não configurada no Netlify (Site settings > Environment variables)."
      })
    };
  }

  let payload;
  try {
    payload = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "JSON inválido no corpo da requisição." }) };
  }

  const { contents } = payload;
  if (!contents) {
    return { statusCode: 400, body: JSON.stringify({ error: "Campo 'contents' ausente." }) };
  }

  const question = lastUserQuestion(contents);

  let retrieved = [];
  try {
    if (question) {
      const queryEmbedding = await embedQuery(question, apiKey);
      retrieved = retrieveChunks(queryEmbedding);
    }
  } catch {
    // se a geração do embedding falhar, seguimos sem trechos recuperados —
    // o grounding via Google Search ainda cobre boa parte das perguntas.
    retrieved = [];
  }

  const contextText = retrieved.length
    ? retrieved.map((c) => `### ${c.titulo}\n${c.text}`).join("\n\n---\n\n")
    : "(nenhum trecho relevante encontrado na base de conhecimento para esta pergunta)";

  const preamble = `${PERSONA}\n\nTRECHOS DA BASE DE CONHECIMENTO:\n\n${contextText}`;

  const finalContents = [
    { role: "user", parts: [{ text: preamble }] },
    { role: "model", parts: [{ text: "Entendido, estou pronto para guiar o turista pela história de Sabará." }] },
    ...contents
  ];

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: finalContents,
        tools: [{ google_search: {} }]
      })
    });

    const data = await resp.json();

    return {
      statusCode: resp.status,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...data,
        _retrieval: retrieved.map((c) => ({ id: c.id, titulo: c.titulo, score: c.score }))
      })
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
};
