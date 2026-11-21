// Validação de entrada, limite de taxa e checagem de origem.
// Tudo aqui é "melhor esforço": numa function serverless cada instância tem
// a sua própria memória, então o limite por IP não é global. Ele segura
// abuso casual e loops de bug no front; proteção forte de verdade pede
// regra de rate limit na própria plataforma (Netlify) ou Cloudflare na frente.

const MAX_BODY_BYTES = 24 * 1024;
const MAX_TURNS = 10;          // últimas mensagens enviadas ao modelo
const MAX_USER_CHARS = 600;
const MAX_MODEL_CHARS = 1500;

function parseBody(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || "", "base64").toString("utf-8")
    : event.body || "";
  if (Buffer.byteLength(raw, "utf-8") > MAX_BODY_BYTES) return { error: "Requisição grande demais.", status: 413 };
  try { return { payload: JSON.parse(raw || "{}") }; }
  catch { return { error: "JSON inválido no corpo da requisição.", status: 400 }; }
}

// Aceita só {role: user|model, parts:[{text}]}; descarta qualquer outra
// coisa (inclusive partes com arquivos, chamadas de função, etc.) que um
// cliente mal-intencionado tentasse injetar.
function sanitizeContents(contents) {
  if (!Array.isArray(contents) || contents.length === 0 || contents.length > 60) {
    return { error: "Campo 'contents' inválido.", status: 400 };
  }
  const clean = [];
  for (const item of contents) {
    if (!item || (item.role !== "user" && item.role !== "model")) {
      return { error: "Papel de mensagem inválido.", status: 400 };
    }
    const text = item.parts && item.parts[0] && item.parts[0].text;
    if (typeof text !== "string" || !text.trim()) return { error: "Mensagem vazia ou inválida.", status: 400 };
    const limit = item.role === "user" ? MAX_USER_CHARS : MAX_MODEL_CHARS;
    const last = clean[clean.length - 1];
    const t = text.trim().slice(0, limit);
    if (last && last.role === item.role) last.parts[0].text += "\n" + t; // evita turnos repetidos do mesmo papel
    else clean.push({ role: item.role, parts: [{ text: t }] });
  }
  let trimmed = clean.slice(-MAX_TURNS);
  while (trimmed.length && trimmed[0].role !== "user") trimmed.shift();
  if (!trimmed.length || trimmed[trimmed.length - 1].role !== "user") {
    return { error: "A última mensagem precisa ser do usuário.", status: 400 };
  }
  return { contents: trimmed };
}

function clientIp(event) {
  const h = event.headers || {};
  return h["x-nf-client-connection-ip"] || (h["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
}

const hits = new Map(); // ip -> timestamps (ms)
function rateLimit(ip, now = Date.now(), perMin = Number(process.env.RATE_LIMIT_PER_MIN) || 8, perHour = Number(process.env.RATE_LIMIT_PER_HOUR) || 60) {
  if (hits.size > 5000) hits.clear();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  const lastMin = arr.filter((t) => now - t < 60_000);
  if (lastMin.length >= perMin) {
    hits.set(ip, arr);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((60_000 - (now - lastMin[0])) / 1000)) };
  }
  if (arr.length >= perHour) {
    hits.set(ip, arr);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((3600_000 - (now - arr[0])) / 1000)) };
  }
  arr.push(now);
  hits.set(ip, arr);
  return { ok: true };
}

// ALLOWED_ORIGINS="https://sabaraai-grupo9.netlify.app,https://outro.dominio"
// Se não estiver definida, não restringe (útil em dev e deploy previews).
function originAllowed(event, allowed = process.env.ALLOWED_ORIGINS) {
  if (!allowed) return true;
  const origin = (event.headers || {}).origin;
  if (!origin) return true; // navegação same-origin pode não mandar Origin
  return allowed.split(",").map((s) => s.trim()).filter(Boolean).includes(origin);
}

// Etiqueta de origem do link (?origem=banca, teste, publico...). Só letras
// minúsculas, números e hífen; qualquer outra coisa vira "direto".
function sanitizeOrigem(o) {
  const s = typeof o === "string" ? o.trim().toLowerCase() : "";
  return /^[a-z0-9-]{1,30}$/.test(s) ? s : "direto";
}

module.exports = { parseBody, sanitizeContents, clientIp, rateLimit, originAllowed, sanitizeOrigem, _hits: hits };
