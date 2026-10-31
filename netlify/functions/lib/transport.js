// Dados estruturados de linhas (ônibus e vans) e consulta determinística.
//
// Os horários NÃO passam por busca semântica: um turista que pergunta "van
// S01" ou "ônibus 4988" precisa da linha certa, inteira. Aqui a linha é
// encontrada por código/nome/bairro e o texto completo dela vai para o
// prompt. Para "qual o próximo?", o servidor calcula as próximas saídas
// (modelo de linguagem erra conta de hora com frequência).
//
// Os dados vêm de netlify/functions/transport-lines.json, gerado por
// scripts/build-transporte.js a partir de kb/transporte/linhas.json.

let LINES = [];
let SOURCE = null;
try {
  const data = require("../transport-lines.json");
  LINES = Array.isArray(data) ? data : data.linhas || [];
  SOURCE = Array.isArray(data) ? null : data.fonte || null;
} catch { /* sem dados ainda: o bot cai no comportamento antigo */ }

const norm = (t) => String(t).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

const STOP = new Set([
  "sabara","onibus","van","vans","linha","linhas","horario","horarios","para","como","que","qual","quais",
  "tem","passa","passam","sai","saida","saidas","partida","partidas","hoje","agora","proximo","proxima",
  "uma","uns","das","dos","por","com","quero","queria","gostaria","saber","pode","favor","bom","dia","tarde","noite",
  "transporte","suplementar","metropolitana","metropolitanas","municipal","municipais"
]);

function words(text) {
  return norm(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));
}

const DAY_LABEL = { util: "dias úteis", sabado: "sábados", domingo: "domingos e feriados" };

function nowInSaoPaulo(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(date).reduce((o, p) => (o[p.type] = p.value, o), {});
  const dow = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday];
  const type = (d) => (d === 0 ? "domingo" : d === 6 ? "sabado" : "util");
  const names = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
  return {
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    dayType: type(dow),
    tomorrowType: type((dow + 1) % 7),
    label: `${names[dow]}, ${parts.day}/${parts.month}/${parts.year}, ${parts.hour}:${parts.minute} (horário de Brasília)`
  };
}

function detectIntent(question) {
  const n = norm(question);
  const bus = /\b(onibus|van|vans|linha|linhas|circular|suplementar|metropolitan\w*|transporte|rodoviaria|sabara pass|otimo)\b/.test(n);
  const hor = /\b(horario|horarios|partida|partidas|saida|saidas|passa|passam|proximo|proxima|que horas)\b/.test(n);
  const code = /\b(s\d{2}|\d{4})\b/.test(n);
  return {
    transport: bus || (hor && code),
    wantsNext: /\b(proximo|proxima|agora|ainda (tem|passa)|que horas (passa|sai)|quando (passa|sai))\b/.test(n)
  };
}

// índice de raridade das palavras entre as linhas (como o IDF da busca da KB)
function buildIndex(lines) {
  const entries = lines.map((l) => ({
    line: l,
    code: norm(l.codigo || ""),
    set: new Set(words([l.codigo, l.nome, ...(l.itinerario || [])].join(" ")))
  }));
  const df = new Map();
  for (const e of entries) for (const w of e.set) df.set(w, (df.get(w) || 0) + 1);
  return { entries, df, n: entries.length };
}
let INDEX = buildIndex(LINES);

function matchLines(question, index = INDEX, max = 3) {
  const n = norm(question);
  const toks = [...new Set(words(question))];
  const shortCode = (n.match(/linha\s*0?(\d{1,2})\b/) || [])[1];
  const scored = index.entries.map((e) => {
    let s = 0;
    for (const w of toks) {
      if (e.code && w === e.code) s += 20;
      else if (e.set.has(w)) s += Math.log((index.n + 1) / ((index.df.get(w) || 0) + 1)) + 1;
    }
    if (shortCode && e.code === shortCode.padStart(2, "0")) s += 12;
    if (s > 0) {
      const cat = e.line.categoria;
      if (/\b(van|vans|suplementar)\b/.test(n) && cat === "suplementar") s += 1.5;
      if (/\b(metropolitan\w*|bh|belo horizonte)\b/.test(n) && cat === "metropolitana") s += 1.5;
      if (/\bmunicipa\w*\b/.test(n) && cat === "municipal") s += 1.5;
    }
    return { line: e.line, score: s };
  });
  return scored.filter((x) => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, max).map((x) => x.line);
}

function hhmm(m) { return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; }
function toMin(s) { const [h, m] = String(s).split(":").map(Number); return h * 60 + m; }

function nextDepartures(line, now) {
  const out = [];
  const bySaida = new Map();
  for (const h of line.horarios || []) {
    if (!bySaida.has(h.saida)) bySaida.set(h.saida, []);
    bySaida.get(h.saida).push(h);
  }
  for (const [saida, list] of bySaida) {
    const today = list.find((h) => h.dias === now.dayType);
    const upcoming = today ? today.horas.filter((t) => toMin(t) >= now.minutes).slice(0, 3) : [];
    let txt = upcoming.length ? upcoming.join(", ") : "nenhuma saída restante hoje";
    if (upcoming.length < 3) {
      const tom = list.find((h) => h.dias === now.tomorrowType);
      if (tom && tom.horas.length) txt += ` | primeiras de amanhã: ${tom.horas.slice(0, 2).join(", ")}`;
    }
    out.push(`- saída de ${saida} (${DAY_LABEL[now.dayType]}): ${txt}`);
  }
  return out.length ? `PRÓXIMAS SAÍDAS da linha ${line.codigo} (calculado pelo servidor; não considera feriados):\n${out.join("\n")}` : "";
}

function indexList(lines, n) {
  let cat = null;
  if (/\b(van|vans|suplementar)\b/.test(n)) cat = "suplementar";
  else if (/\b(metropolitan\w*|bh|belo horizonte)\b/.test(n)) cat = "metropolitana";
  else if (/\bmunicipa\w*\b/.test(n)) cat = "municipal";
  const pick = cat ? lines.filter((l) => l.categoria === cat) : lines;
  return pick.map((l) => `${l.codigo} — ${l.nome} (${l.categoria})`).join("\n").slice(0, 5000);
}

// Retorna null se não há dados ou a pergunta não é sobre transporte.
function buildTransportContext(question, previousQuestion, now = nowInSaoPaulo(), lines = LINES, index = INDEX, source = SOURCE) {
  if (!lines.length) return null;
  const intent = detectIntent(question);
  const prevIntent = previousQuestion ? detectIntent(previousQuestion) : { transport: false };
  if (!intent.transport && !(prevIntent.transport && words(question).length < 4)) return null;

  let matched = matchLines(question, index);
  if (!matched.length && previousQuestion) matched = matchLines(previousQuestion, index);

  const head = `Fonte: ${source && source.nome ? source.nome : "Sou Sabará"} — ${source && source.url ? source.url : "https://app.sousabara.com.br/mobilidade/onibus"}. Os horários podem mudar; confira a data "Atualizado em" de cada linha.`;
  if (matched.length) {
    const blocks = matched.map((l) => {
      const texto = String(l.texto || "").slice(0, 3500);
      const next = intent.wantsNext ? nextDepartures(l, now) : "";
      return [texto, next].filter(Boolean).join("\n");
    });
    return { text: `${head}\n\n${blocks.join("\n\n---\n\n")}`, matched: matched.map((l) => l.codigo), mode: "linhas" };
  }
  return {
    text: `${head}\n\nNenhuma linha específica foi identificada na pergunta. Linhas disponíveis (peça ao usuário o código ou o bairro):\n${indexList(lines, norm(question))}`,
    matched: [],
    mode: "indice"
  };
}

module.exports = { buildTransportContext, nowInSaoPaulo, detectIntent, matchLines, nextDepartures, buildIndex, DAY_LABEL, _norm: norm };
