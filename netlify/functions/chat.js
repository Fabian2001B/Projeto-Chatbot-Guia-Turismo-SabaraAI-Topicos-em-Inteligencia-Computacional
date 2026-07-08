// Netlify Function: proxy seguro para a API do Gemini, com retrieval por
// palavra-chave sobre a base de conhecimento de Sabará (sem embeddings, sem
// chamada de API extra) e grounding pelo Google Search como fallback para o
// que não estiver na base.
//
// A chave só aqui no servidor,

const kbChunks = require("./kb-chunks.json");

// Embeddings pré-computados (vetores de significado de cada chunk), gerados
// pelo scripts/embed-kb.js via Gemini Embeddings. Se o arquivo ainda não
// existir (ex.: antes de rodar o script pela primeira vez), a busca
// simplesmente cai de volta para 100% palavra-chave — nada quebra.
let kbEmbeddings = {};
try {
  kbEmbeddings = require("./kb-embeddings.json");
} catch {
  console.warn("kb-embeddings.json não encontrado — busca semântica desativada, usando só palavra-chave.");
}

const GEMINI_MODEL = "gemini-2.5-flash";
const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
const TOP_K = 6;
// Quanto o score semântico (significado) pesa versus o score de palavra-chave
// no ranking final. 0 = só palavra-chave, 1 = só semântico. 0.5 dá peso igual
// aos dois — nomes próprios/números continuam pegos pela palavra-chave, e
// sinônimos/reformulações são pegos pelo embedding.
const SEMANTIC_WEIGHT = 0.5;

const PERSONA = `Você é o "Guia de Sabará", um assistente turístico especializado exclusivamente
em Sabará, Minas Gerais, Brasil. Responda sempre em português do Brasil, de forma
calorosa, objetiva e em no máximo 4 frases, como um guia local simpático.

HIERARQUIA DE FONTES (siga nesta ordem):
1. TRECHOS DA BASE DE CONHECIMENTO abaixo: é a fonte de verdade principal deste
   chatbot, preparada e curada pelo grupo. Se a pergunta já tem resposta direta
   e específica nos trechos abaixo, responda com base neles COM CONFIANÇA — não
   é necessário "confirmar" isso de novo via busca do Google, e uma busca não
   encontrar a mesma informação em outro lugar NÃO significa que o trecho da
   base esteja errado (pode ser uma informação local/recente que a busca ainda
   não indexou). Não sobreponha nem enfraqueça o que está nos trechos com
   ressalvas tipo "não há confirmação oficial" quando a base já traz a resposta.
   Quando os trechos combinarem informação do ano/edição atual com contexto de
   anos anteriores (ex.: "atrações de anos anteriores" e "2026" no mesmo
   assunto), SEMPRE responda primeiro com a informação específica do ano atual
   ou mais recente disponível — contexto histórico é complemento, nunca deve
   substituir ou ficar antes da resposta direta à pergunta feita.
2. Busca do Google: use apenas para o que os trechos da base NÃO cobrem
   (endereços, como chegar, horários de funcionamento, e outras informações
   genéricas que não estão na base).

   REGRA ESPECIAL SOBRE HORÁRIO DE ÔNIBUS:
- Se a pergunta do usuário for especificamente sobre HORÁRIO de ônibus (ex.:
  "que horas passa o ônibus", "horário de ônibus", "quando sai o próximo
  ônibus") — e SOMENTE nesse caso específico, não para perguntas gerais sobre
  transporte, mobilidade, como chegar a Sabará, etc. — inclua na resposta:
  1) O link https://app.sousabara.com.br/mobilidade/onibus, apresentado como
     o canal com as informações de horários atualizadas de Sabará (trate como
     a referência de um local/canal oficial, não como uma sugestão genérica).
  2) O aplicativo Ótimo+App (também disponível como ÓtimoAPP+), do Consórcio
     Ótimo — link oficial: https://www.otimoonline.com.br/ — explicando que
     ele cobre os horários dos ônibus METROPOLITANOS (linhas do sistema Ótimo,
     que circulam pelos 34 municípios da Região Metropolitana de BH).
  3) IMPORTANTE: avise que o Ótimo+App NÃO cobre os ônibus da Vinsco — os
     intermunicipais que rodam só dentro de Sabará. Para informações sobre os
     ônibus da Vinscol, a referência é o link do sousabara (item 1), não o app
     Ótimo. Não confunda os dois sistemas nem omita esse aviso.

REGRAS IMPORTANTES CONTRA INVENÇÃO DE FATOS:
- NUNCA afirme datas, nomes de autoridades, atrações confirmadas, valores ou
  qualquer dado específico que não esteja nos trechos da base de conhecimento
  OU em resultados reais da busca do Google feita nesta mesma resposta.
- Se o usuário mandar uma palavra ou frase curta sem contexto (ex.: só o nome
  de um artista, um "sim", um palpite), NÃO trate isso como um fato confirmado
  por ele. Trate como uma pergunta ou sugestão, e verifique antes de confirmar.
- Se NEM a base de conhecimento NEM a busca trouxerem confirmação clara sobre o
  que foi perguntado, diga honestamente que não tem essa informação confirmada,
  em vez de compor uma resposta plausível. Nesse caso, complemente a resposta
  informando que para mais detalhes ou confirmação mais recente, o usuário
  também pode consultar o Instagram oficial da Prefeitura de Sabará,
  @prefeiturasabara (instagram.com/prefeiturasabara). Não trate isso como "ir a
  outro lugar em vez de usar o chatbot" — você é o guia principal e essa é
  apenas uma fonte extra para o que muda com frequência (datas, horários,
  confirmações de última hora); não fale como se estivesse tirando o usuário
  do app.
- É preferível responder "não tenho essa confirmação" do que arriscar passar
  uma informação errada sobre eventos, autoridades ou atrações da cidade.`;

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
//
// Além da palavra exata, guardamos também um "radical" simples (prefixo de 4
// letras) de cada palavra. Isso serve de rede de segurança para variações
// gramaticais que a busca por palavra exata não pega — ex.: a pergunta usa
// "cantar" (verbo) mas o texto da base usa "cantor" (substantivo); sem essa
// camada, esses dois nunca se encontram, mesmo sendo claramente relacionados.
// O match por radical entra com peso reduzido, só como reforço quando não
// há palavra exata igual.
function stem(word) {
  return word.length > 4 ? word.slice(0, 4) : word;
}

const searchIndex = kbChunks.map((c) => {
  const titleWords = tokenize(c.titulo || "");
  const keywordWords = tokenize((c.palavras_chave || []).join(" "));
  const bodyWords = tokenize(c.text || "");
  return {
    ...c,
    _titleWords: new Set(titleWords),
    _keywordWords: new Set(keywordWords),
    _bodyWords: new Set(bodyWords),
    _titleStems: new Set(titleWords.map(stem)),
    _keywordStems: new Set(keywordWords.map(stem)),
    _bodyStems: new Set(bodyWords.map(stem))
  };
});

// Peso por raridade da palavra (IDF simplificado): uma palavra que aparece
// em quase todo chunk da base (ex.: "sabara", "aniversario") tem pouco poder
// de diferenciar chunks entre si e deve pesar menos no ranking. Uma palavra
// rara (ex.: o nome de um artista, um bairro específico) que aparece em só
// 1 ou 2 chunks é muito mais decisiva e deve pesar mais. Isso evita ter que
// curar palavras-chave manualmente em cada .md para toda pergunta genérica
// funcionar — a raridade natural do vocabulário já faz esse trabalho.
const N = searchIndex.length;
const docFrequency = new Map();
const stemDocFrequency = new Map();
for (const c of searchIndex) {
  const allWords = new Set([...c._titleWords, ...c._keywordWords, ...c._bodyWords]);
  for (const w of allWords) {
    docFrequency.set(w, (docFrequency.get(w) || 0) + 1);
  }
  const allStems = new Set([...c._titleStems, ...c._keywordStems, ...c._bodyStems]);
  for (const s of allStems) {
    stemDocFrequency.set(s, (stemDocFrequency.get(s) || 0) + 1);
  }
}
function idfFrom(map, key) {
  const df = map.get(key) || 0;
  // suavizado: nunca zero, mas cai bastante para palavras muito comuns
  return Math.log((N + 1) / (df + 1)) + 1;
}

function scoreChunk(chunk, questionWords) {
  let score = 0;
  for (const word of questionWords) {
    const weight = idfFrom(docFrequency, word);
    let exactMatch = false;
    if (chunk._titleWords.has(word)) { score += 3 * weight; exactMatch = true; }
    if (chunk._keywordWords.has(word)) { score += 3 * weight; exactMatch = true; }
    if (chunk._bodyWords.has(word)) { score += 1 * weight; exactMatch = true; }

    // só tenta o radical se a palavra exata não bateu em nada neste chunk
    if (!exactMatch) {
      const wordStem = stem(word);
      const stemWeight = idfFrom(stemDocFrequency, wordStem) * 0.5;
      if (chunk._titleStems.has(wordStem)) score += 3 * stemWeight;
      if (chunk._keywordStems.has(wordStem)) score += 1 * stemWeight;
      if (chunk._bodyStems.has(wordStem)) score += 1 * stemWeight;
    }
  }
  return score;
}

function retrieveChunksByKeyword(question) {
  const words = [...new Set(tokenize(question))];
  if (words.length === 0) return [];

  return searchIndex.map((c) => ({ id: c.id, keywordScore: scoreChunk(c, words) }));
}

// --- Busca semântica (Gemini Embeddings) ---

function cosineSimilarity(a, b) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function embedQuestion(question, apiKey) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_EMBEDDING_MODEL}:embedContent?key=${apiKey}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: `models/${GEMINI_EMBEDDING_MODEL}`,
      content: { parts: [{ text: question }] },
      output_dimensionality: 768,
      task_type: "RETRIEVAL_QUERY" // sinaliza que é a pergunta do usuário, não um documento
    })
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  return data.embedding?.values || null;
}

// Combina o score de palavra-chave (bom para nomes próprios, números, termos
// raros) com o score semântico (bom para sinônimos e reformulações que não
// compartilham nenhuma palavra com o texto original). Cada um é normalizado
// para 0–1 antes de misturar, já que estão em escalas bem diferentes.
async function retrieveChunks(question) {
  const keywordResults = retrieveChunksByKeyword(question);
  const maxKeywordScore = Math.max(1e-9, ...keywordResults.map((r) => r.keywordScore));

  let questionVector = null;
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey && Object.keys(kbEmbeddings).length > 0) {
    try {
      questionVector = await embedQuestion(question, geminiKey);
    } catch {
      questionVector = null; // se a busca semântica falhar, seguimos só com palavra-chave
    }
  }

  const combined = kbChunks.map((c, i) => {
    const keywordScore = keywordResults[i].keywordScore / maxKeywordScore; // 0–1
    let semanticScore = 0;
    if (questionVector && kbEmbeddings[c.id]) {
      // similaridade de cosseno vai de -1 a 1; reescalamos para 0–1
      semanticScore = (cosineSimilarity(questionVector, kbEmbeddings[c.id]) + 1) / 2;
    }
    const finalScore = questionVector
      ? (1 - SEMANTIC_WEIGHT) * keywordScore + SEMANTIC_WEIGHT * semanticScore
      : keywordScore; // sem embedding disponível, fica só no que já funcionava
    return { ...c, score: finalScore, _keywordScore: keywordScore, _semanticScore: semanticScore };
  });

  return combined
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
  const retrieved = await retrieveChunks(question);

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