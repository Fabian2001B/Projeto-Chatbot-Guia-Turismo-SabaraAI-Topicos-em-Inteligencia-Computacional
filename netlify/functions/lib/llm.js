// Chamadas ao modelo, com cadeia de fallback para aproveitar o free tier:
// cada modelo do Gemini tem a sua própria cota gratuita, então se um estoura
// (429) ou está sobrecarregado (503) tentamos o próximo; por último o Groq,
// se houver GROQ_API_KEY. A chave vai no cabeçalho, nunca na URL.

const GEMINI_MODELS = (process.env.GEMINI_MODELS || "gemini-3.1-flash-lite,gemini-3.5-flash-lite").split(",").map((s) => s.trim()).filter(Boolean);
// Cada modelo da Groq tem cota própria (1.000 pedidos/dia e 8.000 tokens/min
// cada, medido em 11/2026), então usar três triplica a reserva grátis.
// GROQ_MODELS (lista) tem prioridade; GROQ_MODEL (antigo, um só) vai primeiro.
const GROQ_PADRAO = ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const GROQ_MODELS = [...new Set((process.env.GROQ_MODELS ? process.env.GROQ_MODELS.split(",") : [process.env.GROQ_MODEL, ...GROQ_PADRAO])
  .map((s) => (s || "").trim()).filter(Boolean))];
const GROQ_MODEL = GROQ_MODELS[0];
const BUDGET_MS = Number(process.env.LLM_BUDGET_MS) || 9000;     // total por pergunta
const ATTEMPT_MS = Number(process.env.LLM_ATTEMPT_MS) || 4000;   // por tentativa
const GROQ_RESERVE_MS = Number(process.env.LLM_GROQ_RESERVE_MS) || 2500; // guardado para o Groq quando o Gemini trava

async function fetchTimeout(url, opts, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

async function callGemini({ model, system, contents, apiKey, search, ms }) {
  const body = {
    system_instruction: { parts: [{ text: system }] },
    contents,
    generationConfig: { temperature: 0.4, maxOutputTokens: 1500 }
  };
  if (search) body.tools = [{ google_search: {} }];
  const resp = await fetchTimeout(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify(body)
  }, ms);
  const raw = await resp.text();
  if (!resp.ok) { const e = new Error(`gemini ${model} ${resp.status}: ${raw.slice(0, 200)}`); e.status = resp.status; throw e; }
  const data = JSON.parse(raw);
  const cand = data.candidates && data.candidates[0];
  const text = ((cand && cand.content && cand.content.parts) || []).filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
  if (!text) { const e = new Error(`gemini ${model} sem texto (${(cand && cand.finishReason) || (data.promptFeedback && data.promptFeedback.blockReason) || "?"})`); e.status = 0; throw e; }
  const seen = new Set(), sources = [];
  for (const g of (cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || []) {
    const w = g.web;
    if (w && /^https?:\/\//.test(w.uri || "") && !seen.has(w.uri)) { seen.add(w.uri); sources.push({ title: w.title || w.uri, url: w.uri }); }
  }
  return { text, sources: sources.slice(0, 4), provider: "gemini", model };
}

async function callGroq({ model = GROQ_MODEL, system, contents, apiKey, ms }) {
  const messages = [{ role: "system", content: system }, ...contents.map((c) => ({ role: c.role === "model" ? "assistant" : "user", content: c.parts[0].text }))];
  const resp = await fetchTimeout("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, temperature: 0.4, max_tokens: 700, ...(/gpt-oss/.test(model) ? { reasoning_effort: "low" } : {}) })
  }, ms);
  const raw = await resp.text();
  if (!resp.ok) { const e = new Error(`groq ${model} ${resp.status}: ${raw.slice(0, 200)}`); e.status = resp.status; throw e; }
  let text = (JSON.parse(raw).choices || [{}])[0].message?.content || "";
  text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  if (!text) { const e = new Error("groq sem texto"); e.status = 0; throw e; }
  return { text, sources: [], provider: "groq", model };
}

// Tenta em ordem até alguém responder. Se TODAS as falhas forem 429/503,
// o chamador mostra "limite do dia/alta demanda" em vez de erro genérico.
async function generate({ system, groqSystem, contents, geminiKey, groqKey, search }) {
  const start = Date.now();
  const errors = [];
  const left = () => BUDGET_MS - (Date.now() - start);
  // sem essa reserva, dois timeouts do Gemini consumiam o orçamento todo e o Groq nunca era tentado
  const geminiLeft = () => left() - (groqKey ? GROQ_RESERVE_MS : 0);

  if (geminiKey) {
    for (const model of GEMINI_MODELS) {
      if (geminiLeft() < 1500) break;
      for (const useSearch of search ? [true, false] : [false]) {
        try {
          return await callGemini({ model, system, contents, apiKey: geminiKey, search: useSearch, ms: Math.min(ATTEMPT_MS, geminiLeft()) });
        } catch (e) {
          errors.push(e);
          console.error("[llm]", e.name === "AbortError" ? `gemini ${model} timeout` : e.message);
          // 400 com busca ligada: provavelmente o modelo não aceita a ferramenta; repete sem ela
          if (!(useSearch && e.status === 400)) break;
        }
      }
    }
  }
  if (groqKey) {
    for (const model of GROQ_MODELS) {
      if (left() < 1500) break;
      try { return await callGroq({ model, system: groqSystem || system, contents, apiKey: groqKey, ms: Math.min(ATTEMPT_MS, left()) }); }
      catch (e) { errors.push(e); console.error("[llm]", e.name === "AbortError" ? `groq ${model} timeout` : e.message); }
    }
  }
  const busy = errors.length > 0 && errors.every((e) => e.status === 429 || e.status === 503 || e.name === "AbortError");
  const err = new Error("todas as tentativas falharam");
  err.kind = busy ? "busy" : "failed";
  throw err;
}

module.exports = { generate, GEMINI_MODELS, GROQ_MODELS, GROQ_MODEL };
