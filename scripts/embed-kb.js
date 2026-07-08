// Gera o embedding (vetor numérico de significado) de cada chunk da base de
// conhecimento, usando o modelo de embeddings do Gemini, e salva tudo em
// netlify/functions/kb-embeddings.json.
//
// Isso é o que permite a "busca semântica": comparar o SIGNIFICADO da
// pergunta do usuário com o significado de cada trecho da base, em vez de só
// comparar palavras exatas (que é o que o chunk-kb.js + chat.js já fazem).
//
// Rode isso sempre que atualizar algum .md da pasta kb/ (depois de rodar
// node scripts/chunk-kb.js, que gera o kb-chunks.json primeiro).
//
// Usa a MESMA GEMINI_API_KEY que você já tem no .env — não precisa de
// nenhuma chave nova, nem cartão de crédito. O free tier do Gemini para
// embeddings é bem generoso (1.500 requisições/dia).
//
// Uso:
//   node scripts/embed-kb.js

const fs = require("fs");
const path = require("path");

// 'node scripts/embed-kb.js' não carrega o .env automaticamente (isso só
// acontece dentro do 'netlify dev'). Como este script roda fora dele, lemos
// o .env manualmente aqui, sem precisar instalar nenhuma dependência extra.
function loadEnvFile() {
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile();

const KB_CHUNKS = path.join(__dirname, "..", "netlify", "functions", "kb-chunks.json");
const OUT = path.join(__dirname, "..", "netlify", "functions", "kb-embeddings.json");
const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
const OUTPUT_DIMENSIONALITY = 768; // bom equilíbrio entre qualidade e tamanho do arquivo
const BATCH_SIZE = 10; // a API aceita várias entradas por chamada em batchEmbedContents
// O free tier do Gemini limita embeddings a 100 requisições por minuto. Cada
// item do lote conta como 1 requisição, então com BATCH_SIZE=10, esperamos
// ~7s entre lotes para nunca passar de ~85 req/min (com margem de segurança).
const DELAY_BETWEEN_BATCHES_MS = 7000;

async function embedBatch(texts, apiKey) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_EMBEDDING_MODEL}:batchEmbedContents?key=${apiKey}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: `models/${GEMINI_EMBEDDING_MODEL}`,
        content: { parts: [{ text }] },
        output_dimensionality: OUTPUT_DIMENSIONALITY,
        task_type: "RETRIEVAL_DOCUMENT" // sinaliza que são os documentos da base (não a pergunta)
      }))
    })
  });

  if (resp.status === 429) {
    const err = new Error("rate_limited");
    err.isRateLimit = true;
    throw err;
  }
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Gemini Embeddings API retornou ${resp.status}: ${errText}`);
  }

  const data = await resp.json();
  return data.embeddings.map((e) => e.values);
}

// Tenta de novo automaticamente quando bate no limite de requisições por
// minuto, esperando um tempo crescente entre tentativas (backoff).
async function embedBatchWithRetry(texts, apiKey, maxRetries = 6) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await embedBatch(texts, apiKey);
    } catch (err) {
      if (err.isRateLimit && attempt < maxRetries) {
        const waitMs = 15000 * (attempt + 1); // 15s, 30s, 45s...
        console.log(`  Limite de requisições atingido — aguardando ${waitMs / 1000}s antes de tentar de novo...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      throw err;
    }
  }
}

function loadExistingEmbeddings() {
  if (!fs.existsSync(OUT)) return {};
  try {
    return JSON.parse(fs.readFileSync(OUT, "utf-8"));
  } catch {
    return {};
  }
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("Erro: defina GEMINI_API_KEY no seu .env antes de rodar este script.");
    process.exit(1);
  }

  const chunks = JSON.parse(fs.readFileSync(KB_CHUNKS, "utf-8"));
  const embeddings = loadExistingEmbeddings();
  const alreadyDone = Object.keys(embeddings).length;
  if (alreadyDone > 0) {
    console.log(`Retomando: ${alreadyDone} chunks já tinham embedding salvo, pulando esses.`);
  }

  const pending = chunks.filter((c) => !embeddings[c.id]);
  console.log(`Gerando embeddings para ${pending.length} chunks restantes (de ${chunks.length} no total)...`);

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE);
    const texts = batch.map((c) => `${c.titulo}\n\n${c.text}`.slice(0, 8000));
    const vectors = await embedBatchWithRetry(texts, apiKey);

    batch.forEach((c, idx) => {
      embeddings[c.id] = vectors[idx];
    });

    // salva a cada lote — se o script parar por qualquer motivo, o progresso
    // já feito não se perde e um novo "node scripts/embed-kb.js" retoma daqui
    fs.writeFileSync(OUT, JSON.stringify(embeddings), "utf-8");

    console.log(`  ${Math.min(i + BATCH_SIZE, pending.length)}/${pending.length} concluídos (total salvo: ${Object.keys(embeddings).length}/${chunks.length})`);
    if (i + BATCH_SIZE < pending.length) {
      await new Promise((r) => setTimeout(r, DELAY_BETWEEN_BATCHES_MS));
    }
  }

  console.log(`Pronto! Embeddings salvos em: ${OUT}`);
}

main().catch((err) => {
  console.error("Falhou:", err.message);
  console.error("Não se preocupe: o progresso feito até agora já foi salvo. Rode 'node scripts/embed-kb.js' de novo para continuar de onde parou.");
  process.exit(1);
});