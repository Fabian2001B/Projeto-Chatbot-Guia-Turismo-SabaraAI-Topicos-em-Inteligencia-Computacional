// Rodar: npm test   (usa o test runner nativo do Node, sem dependências)
process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.GROQ_API_KEY = "test-groq-key";
process.env.RATE_LIMIT_PER_MIN = "1000";
process.env.RATE_LIMIT_PER_HOUR = "10000";
process.env.DEBUG_RETRIEVAL = "1";
// orçamento curto para o teste de timeout não demorar
process.env.LLM_BUDGET_MS = "4000";
process.env.LLM_ATTEMPT_MS = "2200";
process.env.LLM_GROQ_RESERVE_MS = "1600";

const test = require("node:test");
const assert = require("node:assert");
const { sanitizeContents, rateLimit, originAllowed } = require("../netlify/functions/lib/guard");
const T = require("../netlify/functions/lib/transport");
const { buildRetrievalQuery, createRetriever, hashOf } = require("../netlify/functions/lib/retrieval");
const { handler } = require("../netlify/functions/chat");

const u = (t) => ({ role: "user", parts: [{ text: t }] });
const m = (t) => ({ role: "model", parts: [{ text: t }] });

// ---------- guard ----------
test("sanitize: aceita histórico válido e mantém só texto", () => {
  const r = sanitizeContents([u("oi"), m("olá"), { role: "user", parts: [{ text: "museu?", inlineData: { x: 1 } }] }]);
  assert.ok(r.contents);
  assert.deepStrictEqual(r.contents[2], { role: "user", parts: [{ text: "museu?" }] });
});
test("sanitize: rejeita papel inválido, vazio e última msg do modelo", () => {
  assert.ok(sanitizeContents([{ role: "system", parts: [{ text: "x" }] }]).error);
  assert.ok(sanitizeContents([u("  ")]).error);
  assert.ok(sanitizeContents([u("a"), m("b")]).error);
  assert.ok(sanitizeContents("x").error);
});
test("sanitize: corta texto longo e histórico longo", () => {
  const big = "a".repeat(5000);
  const r = sanitizeContents([u(big)]);
  assert.strictEqual(r.contents[0].parts[0].text.length, 600);
  const many = Array.from({ length: 30 }, (_, i) => (i % 2 ? m("r") : u("p")));
  many.push(u("final"));
  const r2 = sanitizeContents(many);
  assert.ok(r2.contents.length <= 10 && r2.contents[0].role === "user");
});
test("rate limit: bloqueia acima do limite por minuto", () => {
  const now = 1_000_000;
  for (let i = 0; i < 3; i++) assert.ok(rateLimit("ip-a", now + i, 3, 100).ok);
  assert.strictEqual(rateLimit("ip-a", now + 10, 3, 100).ok, false);
  assert.ok(rateLimit("ip-a", now + 61_000, 3, 100).ok);
});
test("origem: respeita ALLOWED_ORIGINS", () => {
  assert.ok(originAllowed({ headers: { origin: "https://a.com" } }, undefined));
  assert.ok(originAllowed({ headers: { origin: "https://a.com" } }, "https://a.com, https://b.com"));
  assert.strictEqual(originAllowed({ headers: { origin: "https://evil.com" } }, "https://a.com"), false);
});
test("consulta: pergunta curta herda a anterior", () => {
  assert.match(buildRetrievalQuery("e o horário?", "Museu do Ouro"), /Museu do Ouro/);
  assert.strictEqual(buildRetrievalQuery("Qual a história da Igreja do Carmo em Sabará?", "x"), "Qual a história da Igreja do Carmo em Sabará?");
});
test("busca: semântica normalizada pela faixa real separa trechos com cosseno parecido", async () => {
  // cossenos 0,80 / 0,95 / 0,78: com (cos+1)/2 viravam 0,90 / 0,975 / 0,89
  const chunks = [{ id: "a", titulo: "A", text: "alfa" }, { id: "b", titulo: "B", text: "beta" }, { id: "c", titulo: "C", text: "gama" }];
  const vec = (cos) => [cos, Math.sqrt(1 - cos * cos)];
  const embeddings = { a: vec(0.8), b: vec(0.95), c: vec(0.78) };
  const meta = Object.fromEntries(chunks.map((c) => [c.id, hashOf(c)]));
  const r = createRetriever({ chunks, embeddings, meta, semanticWeight: 0.5 });
  const top = await r.retrieve("zzz", { embed: async () => [1, 0], topK: 3 });
  assert.deepStrictEqual(top.map((c) => c.id), ["b", "a"]); // o de menor cosseno fica com 0 e sai
  assert.ok(Math.abs(top[0].score - 0.5) < 1e-9, "o mais parecido recebe o peso semântico inteiro");
});

// ---------- transporte (linhas FICTÍCIAS) ----------
const LINES = [
  { codigo: "X01", nome: "Alfa x Beta", categoria: "suplementar", itinerario: ["Alfa", "Rua Ouro Fino", "Beta"], atualizado_em: "2026-01-01", texto: "LINHA X01 — Alfa x Beta\nDias úteis — saída de Alfa: 06:00, 14:00",
    horarios: [{ dias: "util", saida: "Alfa", horas: ["06:00", "14:00", "14:30", "20:00"] }, { dias: "sabado", saida: "Alfa", horas: ["07:00", "09:00"] }, { dias: "domingo", saida: "Alfa", horas: ["08:00"] }] },
  { codigo: "X02", nome: "Gama x Delta", categoria: "suplementar", itinerario: ["Gama", "Delta"], texto: "LINHA X02 — Gama x Delta", horarios: [] },
  { codigo: "9999", nome: "Sabará / Capital", categoria: "metropolitana", itinerario: ["Sabará", "Capital"], texto: "LINHA 9999 — Sabará / Capital", horarios: [] },
  { codigo: "01", nome: "Epsilon / Zeta", categoria: "municipal", itinerario: ["Epsilon", "Zeta"], texto: "LINHA 01 — Epsilon / Zeta", horarios: [] }
];
const IDX = T.buildIndex(LINES);
const ctx = (q, prev = "", now = T.nowInSaoPaulo(new Date("2026-10-30T17:10:00Z"))) => T.buildTransportContext(q, prev, now, LINES, IDX, { nome: "Fonte Teste", url: "https://fonte.invalid" });

test("transporte: acha linha por código, por bairro e por 'linha 01'", () => {
  assert.deepStrictEqual(ctx("Que horas sai a van X01?").matched, ["X01"]);
  assert.deepStrictEqual(ctx("horário do ônibus 9999").matched, ["9999"]);
  assert.deepStrictEqual(ctx("tem van passando na Rua Ouro Fino?").matched, ["X01"]);
  assert.deepStrictEqual(ctx("horário da linha 01").matched, ["01"]);
});
test("transporte: sem linha identificada devolve índice; pergunta não-transporte devolve null", () => {
  const r = ctx("quais vans existem?");
  assert.strictEqual(r.mode, "indice");
  assert.match(r.text, /X01/); assert.match(r.text, /X02/); assert.doesNotMatch(r.text, /9999/);
  assert.strictEqual(ctx("que horas abre o museu?"), null);
});
test("transporte: pergunta curta herda a linha da anterior", () => {
  assert.deepStrictEqual(ctx("e aos sábados?", "horário da van X01").matched, ["X01"]);
});
test("próximas saídas: calcula no fuso de São Paulo", () => {
  // 17:10Z = 14:10 em Brasília (sexta, 30/10/2026)
  const now = T.nowInSaoPaulo(new Date("2026-10-30T17:10:00Z"));
  assert.strictEqual(now.dayType, "util");
  assert.strictEqual(now.minutes, 14 * 60 + 10);
  const out = T.nextDepartures(LINES[0], now);
  assert.match(out, /14:30, 20:00/);
  assert.match(out, /primeiras de amanhã: 07:00, 09:00/); // amanhã é sábado
});
test("próximas saídas: domingo e virada de dia", () => {
  const sun = T.nowInSaoPaulo(new Date("2026-11-01T15:00:00Z")); // domingo 12:00
  assert.strictEqual(sun.dayType, "domingo");
  const late = T.nowInSaoPaulo(new Date("2026-10-31T02:30:00Z")); // sexta 23:30 em SP
  assert.strictEqual(late.minutes, 23 * 60 + 30);
  assert.strictEqual(late.dayType, "util");
  assert.match(T.nextDepartures(LINES[0], late), /nenhuma saída restante hoje/);
});
test("próximas saídas só entram quando a pergunta pede 'próximo'", () => {
  assert.doesNotMatch(ctx("horário da van X01").text, /PRÓXIMAS SAÍDAS/);
  assert.match(ctx("qual o próximo da van X01?").text, /PRÓXIMAS SAÍDAS/);
});

// ---------- handler (fetch simulado) ----------
function mockFetch(plan) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes(":embedContent")) return new Response(JSON.stringify({ embedding: { values: Array(768).fill(0.01) } }), { status: 200 });
    const step = (typeof plan === "function" ? plan(String(url)) : plan.shift()) || { status: 500, body: "{}" };
    if (step.hang) return new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    return new Response(typeof step.body === "string" ? step.body : JSON.stringify(step.body), { status: step.status });
  };
  return calls;
}
const gemOk = (t) => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: t }] } }] } });
const ev = (contents, extra = {}) => ({ httpMethod: "POST", headers: { "x-nf-client-connection-ip": "1.2.3." + Math.floor(Math.random() * 250) }, body: JSON.stringify({ contents }), ...extra });

test("handler: resposta normal, chave só no header, prompt em system_instruction", async () => {
  const calls = mockFetch([gemOk("O Museu do Ouro fica no Centro.")]);
  const r = await handler(ev([u("Me fale do Museu do Ouro")]));
  assert.strictEqual(r.statusCode, 200);
  const body = JSON.parse(r.body);
  assert.strictEqual(body.text, "O Museu do Ouro fica no Centro.");
  assert.strictEqual(body.provider, "gemini");
  const gen = calls.find((c) => c.url.includes(":generateContent"));
  assert.ok(!gen.url.includes("key="), "chave não pode ir na URL");
  assert.strictEqual(gen.opts.headers["x-goog-api-key"], "test-gemini-key");
  const sent = JSON.parse(gen.opts.body);
  assert.ok(sent.system_instruction.parts[0].text.includes("<base_conhecimento>"));
  assert.ok(!sent.tools, "sem busca do Google por padrão");
  assert.strictEqual(sent.contents[0].parts[0].text, "Me fale do Museu do Ouro");
  assert.ok(body._debug.chunks.length > 0);
});
test("handler: 429 no primeiro modelo cai para o segundo modelo Gemini", async () => {
  const calls = mockFetch([{ status: 429, body: "{}" }, gemOk("ok2")]);
  const r = await handler(ev([u("Igreja do Carmo")]));
  assert.strictEqual(r.statusCode, 200);
  const gens = calls.filter((c) => c.url.includes(":generateContent"));
  assert.strictEqual(gens.length, 2);
  assert.notStrictEqual(gens[0].url, gens[1].url);
});
test("handler: Gemini esgotado cai para o Groq", async () => {
  const calls = mockFetch([{ status: 429, body: "{}" }, { status: 503, body: "{}" }, { status: 200, body: { choices: [{ message: { content: "resposta groq" } }] } }]);
  const r = await handler(ev([u("Teatro Municipal")]));
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(JSON.parse(r.body).provider, "groq");
  assert.match(calls[calls.length - 1].url, /groq\.com/);
});
test("handler: Gemini travado (timeout) ainda deixa tempo para o Groq", async () => {
  const calls = mockFetch((url) => (/groq\.com/.test(url) ? { status: 200, body: { choices: [{ message: { content: "resposta groq" } }] } } : { hang: true }));
  const r = await handler(ev([u("Teatro Municipal")]));
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(JSON.parse(r.body).provider, "groq");
  assert.match(calls[calls.length - 1].url, /groq\.com/);
});
test("handler: tudo em 429/503 vira 503 amigável, sem vazar detalhe do provedor", async () => {
  mockFetch([{ status: 429, body: "SEGREDO-INTERNO" }, { status: 429, body: "x" }, { status: 429, body: "x" }]);
  const r = await handler(ev([u("Jabuticaba")]));
  assert.strictEqual(r.statusCode, 503);
  assert.ok(!r.body.includes("SEGREDO-INTERNO"));
});
test("handler: entrada inválida e método errado", async () => {
  mockFetch([]);
  assert.strictEqual((await handler({ httpMethod: "GET", headers: {} })).statusCode, 405);
  assert.strictEqual((await handler(ev([{ role: "system", parts: [{ text: "x" }] }]))).statusCode, 400);
  assert.strictEqual((await handler({ httpMethod: "POST", headers: {}, body: "{nao json" })).statusCode, 400);
  assert.strictEqual((await handler({ httpMethod: "POST", headers: {}, body: "x".repeat(30000) })).statusCode, 413);
});
test("handler: rate limit por IP responde 429 com Retry-After", async () => {
  process.env.RATE_LIMIT_PER_MIN = "2";
  mockFetch([gemOk("a"), gemOk("b"), gemOk("c")]);
  const e = { httpMethod: "POST", headers: { "x-nf-client-connection-ip": "9.9.9.9" }, body: JSON.stringify({ contents: [u("oi")] }) };
  await handler(e); await handler(e);
  const r = await handler(e);
  assert.strictEqual(r.statusCode, 429);
  assert.ok(r.headers["Retry-After"]);
  process.env.RATE_LIMIT_PER_MIN = "1000";
});
