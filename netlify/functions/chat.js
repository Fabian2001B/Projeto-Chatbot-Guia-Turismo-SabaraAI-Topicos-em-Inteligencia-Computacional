// Netlify Function: proxy seguro para a API do Gemini.
// A chave fica só aqui no servidor (variável de ambiente GEMINI_API_KEY),
// nunca é enviada para o navegador do usuário.
 
const GEMINI_MODEL = "gemini-2.5-flash";
 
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
 
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
 
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents, tools: [{ google_search: {} }] })
    });
 
    const data = await resp.json();
 
    return {
      statusCode: resp.status,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
};