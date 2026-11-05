// Busca híbrida na base de conhecimento: palavra-chave (IDF + radical) +
// embeddings. Lógica de pontuação mantida da versão original; o que mudou:
//  - o vetor de um chunk só é usado se o hash do texto bater com o do meta
//    (ver scripts/embed-kb.js); sem meta ou hash diferente, o chunk usa só
//    palavra-chave, em vez de usar um vetor de outro texto por engano;
//  - a consulta pode incluir a pergunta anterior (ver buildRetrievalQuery).

const crypto = require("crypto");

const STOPWORDS = new Set([
  "a","o","os","as","de","do","da","dos","das","e","é","em","um","uma","uns","umas",
  "para","com","não","no","na","nos","nas","se","por","mais","como","mas","foi","ao",
  "ele","ela","eles","elas","tem","têm","seu","sua","seus","suas","ou","ser","quando",
  "muito","há","já","está","estão","eu","também","só","pelo","pela","pelos","pelas",
  "até","isso","essa","esse","essas","esses","entre","era","depois","sem","mesmo",
  "aos","às","ter","quem","que","qual","quais","onde","porque","sobre","me","meu",
  "minha","você","voce","vocês","voces","nós","este","esta","estes","estas",
  "sao","são","fica","fico","ficam","gostaria","queria","quero","poderia","pode",
  "algum","alguma","alguns","algumas","outro","outra","outros","outras"
]);

const normalize = (t) => t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const tokenize = (t) => normalize(t).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w));
const stem = (w) => (w.length > 4 ? w.slice(0, 4) : w);

const embedText = (c) => `${c.titulo}\n\n${c.text}`.slice(0, 8000);
const hashOf = (c) => crypto.createHash("sha1").update(embedText(c)).digest("hex").slice(0, 16);

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// Perguntas curtas e dependentes de contexto ("e o horário?", "quanto custa?")
// perdem o assunto. Se a pergunta atual tem poucas palavras de conteúdo,
// junta a pergunta anterior do usuário na consulta. Não gasta chamada de IA.
function buildRetrievalQuery(last, previous) {
  if (previous && tokenize(last).length < 3) return `${previous} ${last}`;
  return last;
}

function createRetriever({ chunks, embeddings = {}, meta = null, semanticWeight = 0.5 }) {
  const index = chunks.map((c) => {
    const t = tokenize(c.titulo || ""), k = tokenize((c.palavras_chave || []).join(" ")), b = tokenize(c.text || "");
    return { t: new Set(t), k: new Set(k), b: new Set(b), ts: new Set(t.map(stem)), ks: new Set(k.map(stem)), bs: new Set(b.map(stem)) };
  });
  const N = index.length, df = new Map(), sdf = new Map();
  for (const e of index) {
    for (const w of new Set([...e.t, ...e.k, ...e.b])) df.set(w, (df.get(w) || 0) + 1);
    for (const s of new Set([...e.ts, ...e.ks, ...e.bs])) sdf.set(s, (sdf.get(s) || 0) + 1);
  }
  const idf = (m, key) => Math.log((N + 1) / ((m.get(key) || 0) + 1)) + 1;

  // vetor utilizável por chunk (só se o hash do texto bater com o do meta)
  const vectors = chunks.map((c) => {
    if (!meta || !embeddings[c.id]) return null;
    return meta[c.id] === hashOf(c) ? embeddings[c.id] : null;
  });
  const semanticCount = vectors.filter(Boolean).length;

  function keywordScores(question) {
    const words = [...new Set(tokenize(question))];
    return index.map((e) => {
      let s = 0;
      for (const w of words) {
        const wt = idf(df, w);
        let exact = false;
        if (e.t.has(w)) { s += 3 * wt; exact = true; }
        if (e.k.has(w)) { s += 3 * wt; exact = true; }
        if (e.b.has(w)) { s += wt; exact = true; }
        if (!exact) {
          const st = stem(w), sw = idf(sdf, st) * 0.5;
          if (e.ts.has(st)) s += 3 * sw;
          if (e.ks.has(st)) s += sw;
          if (e.bs.has(st)) s += sw;
        }
      }
      return s;
    });
  }

  // embed: async (texto) => number[] | null  (injetado; null = sem semântica)
  async function retrieve(question, { embed = null, topK = 6 } = {}) {
    const kw = keywordScores(question);
    const maxKw = Math.max(1e-9, ...kw);
    let qv = null;
    if (embed && semanticCount > 0) {
      try { qv = await embed(question); } catch { qv = null; }
    }
    // similaridade normalizada pela faixa real (min-max), como a palavra-chave:
    // com (cos+1)/2 quase todo chunk ficava entre 0,75 e 0,85 e a parte
    // semântica quase não separava os trechos (ver eval/resultados)
    const sims = qv ? vectors.map((v) => (v ? cosine(qv, v) : null)) : [];
    const valid = sims.filter((x) => x !== null);
    const lo = Math.min(...valid), span = Math.max(...valid) - lo || 1;
    const scored = chunks.map((c, i) => {
      const k = kw[i] / maxKw;
      if (!qv) return { c, score: k, k, s: 0 };
      // chunk sem vetor válido: só palavra-chave, sem ser penalizado pela metade
      if (sims[i] === null) return { c, score: k, k, s: 0 };
      const s = (sims[i] - lo) / span;
      return { c, score: (1 - semanticWeight) * k + semanticWeight * s, k, s };
    });
    return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, topK).map((x) => ({ ...x.c, score: x.score }));
  }

  return { retrieve, stats: { chunks: N, withVectors: semanticCount } };
}

module.exports = { createRetriever, buildRetrievalQuery, hashOf, tokenize };
