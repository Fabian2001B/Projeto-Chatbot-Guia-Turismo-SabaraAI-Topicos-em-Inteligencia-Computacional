// Divide a base de conhecimento consolidada em pedaços (chunks) semânticos
// para uso em retrieval (RAG). Não chama nenhuma API — só parsing de texto.
//
// Estratégia:
// - Parte B tem blocos de frontmatter (--- id/titulo/categoria/... ---) que
//   demarcam capítulos; dentro de cada capítulo, cada "## N.M Título" vira
//   um chunk, herdando o título e as palavras-chave do capítulo.
// - Parte A não tem frontmatter; cada "## N. TÍTULO" (nível 2) vira um chunk,
//   incluindo suas subseções "### N.M".
//
// Uso: node scripts/chunk-kb.js
// Gera: netlify/functions/kb-chunks.json

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "base-conhecimento-sabara.md");
const OUT = path.join(__dirname, "..", "netlify", "functions", "kb-chunks.json");

const raw = fs.readFileSync(SRC, "utf-8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
const lines = raw.split("\n");

const chunks = [];
let currentChapterMeta = { titulo: null, categoria: null, palavras_chave: [] };
let inFrontmatter = false;
let frontmatterBuf = [];
let currentHeading = null;
let currentBuf = [];
let chunkCounter = 0;

function flushChunk() {
  const text = currentBuf.join("\n").trim();
  if (currentHeading && text.length > 40) {
    chunkCounter++;
    chunks.push({
      id: `chunk_${String(chunkCounter).padStart(3, "0")}`,
      titulo: currentHeading,
      capitulo: currentChapterMeta.titulo,
      categoria: currentChapterMeta.categoria,
      palavras_chave: currentChapterMeta.palavras_chave,
      text: `${currentHeading}\n\n${text}`
    });
  }
  currentBuf = [];
}

function parseFrontmatter(block) {
  const meta = { titulo: null, categoria: null, palavras_chave: [] };
  let key = null;
  for (const line of block) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) {
      key = kv[1];
      const val = kv[2].trim();
      if (key === "titulo") meta.titulo = val;
      if (key === "categoria") meta.categoria = val;
      if (key === "palavras_chave" && val) meta.palavras_chave.push(val);
    } else if (/^\s*-\s+/.test(line) && key === "palavras_chave") {
      meta.palavras_chave.push(line.replace(/^\s*-\s+/, "").trim());
    }
  }
  return meta;
}

for (let i = 0; i < lines.length; i++) {
  const line = lines[i];

  if (line.trim() === "---") {
    // possível início/fim de bloco de frontmatter (só tratamos como tal se a
    // próxima linha parecer "chave: valor", padrão do frontmatter da Parte B)
    if (!inFrontmatter && /^\w+:\s*/.test(lines[i + 1] || "")) {
      inFrontmatter = true;
      frontmatterBuf = [];
      continue;
    } else if (inFrontmatter) {
      inFrontmatter = false;
      currentChapterMeta = parseFrontmatter(frontmatterBuf);
      continue;
    }
    continue; // "---" decorativo, ignora
  }

  if (inFrontmatter) {
    frontmatterBuf.push(line);
    continue;
  }

  const h2 = line.match(/^##\s+(.+?)\s*$/);
  const h1chapter = line.match(/^#\s+CAP[ÍI]TULO\s+\d+\s*[—-]\s*(.+?)\s*$/i);
  const h1plain = line.match(/^#\s+(\d+\.\s+.+?)\s*$/); // ex.: "# 2. HISTÓRIA DE SABARÁ" (Parte C)

  if (h2) {
    flushChunk();
    currentHeading = h2[1].trim();
    continue;
  }
  if (h1chapter || h1plain) {
    // título do capítulo vira contexto, não um chunk próprio; reseta a
    // categoria/palavras-chave herdadas de um capítulo anterior (Parte B)
    flushChunk();
    currentHeading = null;
    currentChapterMeta = { titulo: (h1chapter ? h1chapter[1] : h1plain[1]).trim(), categoria: null, palavras_chave: [] };
    continue;
  }

  currentBuf.push(line);
}
flushChunk();

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(chunks, null, 2), "utf-8");

console.log(`Total de chunks: ${chunks.length}`);
const totalChars = chunks.reduce((s, c) => s + c.text.length, 0);
console.log(`Total de caracteres: ${totalChars} (~${Math.round(totalChars / 4)} tokens estimados)`);
console.log(`Salvo em: ${OUT}`);
