// Gera embeddings (vetores de significado) dos chunks da base e salva em
// netlify/functions/kb-embeddings.json + kb-embeddings-meta.json.
//
// Diferença para a versão antiga: cada vetor é amarrado ao HASH do texto que
// o gerou (meta). Se você editar um .md e rodar chunk-kb.js, só os chunks que
// mudaram (ou são novos) são embeddados de novo, e vetores de chunks que não
// existem mais são descartados. Antes, o script pulava qualquer id já salvo,
// então editar texto ou mudar a numeração deixava vetores velhos colados no
// texto errado sem ninguém perceber.
//
// A function (chat.js) só usa o vetor de um chunk se o hash bater; sem meta
// ou com hash diferente, aquele chunk cai para busca só por palavra-chave.
//
// Uso:   npm run build:kb        (chunk + embeddings)
//        node scripts/embed-kb.js
// Opcional: EMBEDDING_MODEL=... (o modelo usado fica gravado no meta e a
// function usa o mesmo modelo para embedar a pergunta).

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function loadEnvFile() {
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const key = t.slice(0, i).trim();
    const value = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile();

const FN_DIR = path.join(__dirname, "..", "netlify", "functions");
const KB_CHUNKS = path.join(FN_DIR, "kb-chunks.json");
const OUT = path.join(FN_DIR, "kb-embeddings.json");
const OUT_META = path.join(FN_DIR, "kb-embeddings-meta.json");
const MODEL = process.env.EMBEDDING_MODEL || "gemini-embedding-001";
const DIMS = 768;
const BATCH_SIZE = 10;
const DELAY_BETWEEN_BATCHES_MS = 7000; // respeita ~100 itens/min do free tier

const embedText = (c) => `${c.titulo}\n\n${c.text}`.slice(0, 8000);
const hashOf = (c) => crypto.createHash("sha1").update(embedText(c)).digest("hex").slice(0, 16);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf-8")); } catch { return fallback; }
}

async function embedBatch(texts, apiKey) {
  const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:batchEmbedContents`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: `models/${MODEL}`,
        content: { parts: [{ text }] },
        output_dimensionality: DIMS,
        task_type: "RETRIEVAL_DOCUMENT"
      }))
    })
  });
  if (resp.status === 429) { const e = new Error("rate_limited"); e.isRateLimit = true; throw e; }
  if (!resp.ok) throw new Error(`Embeddings API ${resp.status}: ${await resp.text()}`);
  return (await resp.json()).embeddings.map((e) => e.values);
}

async function embedBatchWithRetry(texts, apiKey, maxRetries = 6) {
  for (let attempt = 0; ; attempt++) {
    try { return await embedBatch(texts, apiKey); }
    catch (err) {
      if (err.isRateLimit && attempt < maxRetries) {
        const waitMs = 15000 * (attempt + 1);
        console.log(`  Limite atingido — aguardando ${waitMs / 1000}s...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      throw err;
    }
  }
}

async function main() {
  const chunks = readJson(KB_CHUNKS, null);
  if (!chunks) { console.error("Rode antes: node scripts/chunk-kb.js"); process.exit(1); }

  let vectors = readJson(OUT, {});
  let meta = readJson(OUT_META, {});
  // se o modelo mudou, os vetores antigos não servem (espaços diferentes)
  if (meta.__model && meta.__model !== MODEL) {
    console.log(`Modelo mudou (${meta.__model} -> ${MODEL}): refazendo todos os vetores.`);
    vectors = {}; meta = {};
  }
  meta.__model = MODEL;
  meta.__dims = DIMS;

  const ids = new Set(chunks.map((c) => c.id));
  for (const id of Object.keys(vectors)) if (!ids.has(id)) { delete vectors[id]; delete meta[id]; }

  const pending = chunks.filter((c) => !vectors[c.id] || meta[c.id] !== hashOf(c));
  console.log(`${chunks.length} chunks; ${chunks.length - pending.length} em dia; ${pending.length} a embedar.`);
  if (pending.length === 0) { fs.writeFileSync(OUT_META, JSON.stringify(meta)); return console.log("Nada a fazer."); }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) { console.error("Defina GEMINI_API_KEY no .env."); process.exit(1); }

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE);
    const vecs = await embedBatchWithRetry(batch.map(embedText), apiKey);
    batch.forEach((c, k) => { vectors[c.id] = vecs[k]; meta[c.id] = hashOf(c); });
    // salva a cada lote: se parar no meio, retoma sem perder o feito
    fs.writeFileSync(OUT, JSON.stringify(vectors));
    fs.writeFileSync(OUT_META, JSON.stringify(meta));
    console.log(`  ${Math.min(i + BATCH_SIZE, pending.length)}/${pending.length}`);
    if (i + BATCH_SIZE < pending.length) await new Promise((r) => setTimeout(r, DELAY_BETWEEN_BATCHES_MS));
  }
  console.log("Pronto.");
}

main().catch((err) => {
  console.error("Falhou:", err.message, "\nO progresso foi salvo; rode de novo para continuar.");
  process.exit(1);
});
