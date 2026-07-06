// Netlify Function: proxy seguro para a API do Gemini, com retrieval por
// palavra-chave sobre a base de conhecimento de Sabará (sem embeddings, sem
// chamada de API extra) e grounding via Google Search como fallback para o
// que não estiver na base.
//
// A chave fica só aqui no servidor (variável de ambiente GEMINI_API_KEY),
// nunca é enviada para o navegador do usuário.

const kbChunks = require("./kb-chunks.json");

const GEMINI_MODEL = "gemini-2.5-flash";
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

const STOPWORDS = new Set([
  "a","o","os","as","de","do","da","dos","das","e","é","em","um","uma","uns","umas",
  "para","com","não","no","na","nos","nas","se","por","mais","como","mas","foi","ao",
  "ele","ela","eles","elas","tem","têm","seu","sua","seus","suas","ou","ser","quando",
  "muito","há","já","está","estão","eu","também","só","pelo","pela","pelos","pelas",
  "até","isso","essa","esse","essas","esses","entre","era","depois","sem","mesmo",
  "aos","às","ter","quem","que","qual","quais","onde","porque","sobre","me","meu",
  "minha","você","voce","vocês","voces","nos","nós","este","esta","estes","estas",
  "sao","são","fica","fico","ficam","gostaria","queria","quero","poderia","pode",
  "algum","alguma","alguns","algumas","outro","outra","outros","outras"
]);

function normalize(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, ""); // remove acentos
}

function tokenize(text) {
  return normalize(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

// pré-computa os conjuntos de palavras de cada chunk uma única vez (fica em
// memória entre invocações "quentes" da function). Usamos conjuntos de
// palavras (não substring) para não confundir "casa" com "casarões".
const searchIndex = kbChunks.map((c) => ({
  ...c,
  _titleWords: new Set(tokenize(c.titulo || "")),
  _keywordWords: new Set(tokenize((c.palavras_chave || []).join(" "))),
  _bodyWords: new Set(tokenize(c.text || ""))
}));

function scoreChunk(chunk, questionWords) {
  let score = 0;
  for (const word of questionWords) {
    if (chunk._titleWords.has(word)) score += 3;
    if (chunk._keywordWords.has(word)) score += 3;
    if (chunk._bodyWords.has(word)) score += 1;
  }
  return score;
}

function retrieveChunks(question) {
  const words = [...new Set(tokenize(question))];
  if (words.length === 0) return [];

  return searchIndex
    .map((c) => ({ ...c, score: scoreChunk(c, words) }))
    .filter((c) => c.score > 0)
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
  const retrieved = retrieveChunks(question);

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
