// Divide a base de conhecimento consolidada em pedaços (chunks) semânticos
// para uso em retrieval. Não chama nenhuma API — só parsing de texto.
//

const fs = require("fs");
const path = require("path");

// A base de conhecimento agora vive dividida por tema em vários arquivos
// dentro de kb/ (em vez de um único .md gigante). O script lê todos os
// arquivos .md da pasta, em ordem alfabética (por isso o prefixo numérico
// nos nomes, tipo "01-...", "02-..."), e concatena antes de fazer o parsing —
// a lógica de chunking por cabeçalho continua exatamente a mesma.
const SRC_DIR = path.join(__dirname, "..", "kb");
const OUT = path.join(__dirname, "..", "netlify", "functions", "kb-chunks.json");

const files = fs
  .readdirSync(SRC_DIR)
  .filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md")
  .sort();

const raw = files
  .map((f) => fs.readFileSync(path.join(SRC_DIR, f), "utf-8"))
  .join("\n\n")
  .replace(/\r\n/g, "\n")
  .replace(/\r/g, "\n");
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

  const h1chapter = line.match(/^#\s+CAP[ÍI]TULO\s+\d+\s*[—-]\s*(.+?)\s*$/i);
  const anyHeading = line.match(/^#{1,2}\s+(.+?)\s*$/);

  if (h1chapter) {
    // título do capítulo vira contexto, não um chunk próprio; reseta a
    // categoria/palavras-chave herdadas de um capítulo anterior
    flushChunk();
    currentHeading = null;
    currentChapterMeta = { titulo: h1chapter[1].trim(), categoria: null, palavras_chave: [] };
    continue;
  }
  if (anyHeading) {
    flushChunk();
    currentHeading = anyHeading[1].trim();
    continue;
  }

  currentBuf.push(line);
}
flushChunk();

// Chunks muito curtos (ex.: "Chafarizes" com 2 frases) embeddam mal e poluem o
// ranking. Aqui eles são anexados ao chunk anterior do mesmo capítulo (o
// "tópico pai"), desde que o resultado não passe de MAX_MERGED caracteres.
// O cabeçalho do chunk curto continua no texto, então as palavras dele ainda
// são encontradas. Os ids são renumerados no final.
const MIN_CHARS = 200;
const MAX_MERGED = 3500;
const merged = [];
for (const c of chunks) {
  const prev = merged[merged.length - 1];
  if (
    prev &&
    c.text.length < MIN_CHARS &&
    prev.capitulo === c.capitulo &&
    prev.text.length + c.text.length + 2 <= MAX_MERGED
  ) {
    prev.text = `${prev.text}\n\n${c.text}`;
  } else {
    merged.push({ ...c });
  }
}
merged.forEach((c, i) => { c.id = `chunk_${String(i + 1).padStart(3, "0")}`; });
console.log(`Chunks antes da fusão: ${chunks.length} | depois: ${merged.length}`);
chunks.length = 0;
chunks.push(...merged);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(chunks, null, 2), "utf-8");

console.log(`Total de chunks: ${chunks.length}`);
const totalChars = chunks.reduce((s, c) => s + c.text.length, 0);
console.log(`Total de caracteres: ${totalChars} (~${Math.round(totalChars / 4)} tokens estimados)`);
console.log(`Salvo em: ${OUT}`);
