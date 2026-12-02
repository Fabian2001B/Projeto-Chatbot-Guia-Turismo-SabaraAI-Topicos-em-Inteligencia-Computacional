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
const chat = require("../netlify/functions/chat");
const { handler } = chat;
const EV = require("../netlify/functions/lib/eventos");
const { executarBusca } = require("../netlify/functions/lib/eventos-busca");
chat._setLeitorEventos(async () => ({ eventos: [] })); // sem Netlify Blobs nos testes
chat._setEventosManuais({ eventos: [] }); // testes não dependem do arquivo real (exceto o teste dele)
const semBlobs = () => { throw new Error("The environment has not been configured to use Netlify Blobs"); };
chat._setLojaCache(semBlobs); // cache desligado nos testes antigos (eles repetem perguntas)
chat._setLojaUso(semBlobs);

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
  mockFetch([{ status: 429, body: "SEGREDO-INTERNO" }, { status: 429, body: "x" }, { status: 429, body: "x" }, { status: 429, body: "x" }, { status: 429, body: "x" }]);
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

// ---------- eventos oficiais (busca automática) ----------
const HOJE = "2026-11-11";
test("eventos: data na página aceita formatos comuns e exige o ano", () => {
  assert.ok(EV.dataNaPagina("O Festival acontece nos dias 20, 21 e 22 de novembro de 2026 em Sabará", "2026-11-20"));
  assert.ok(EV.dataNaPagina("Programação 2026: dia 20/11 no Centro", "2026-11-20"));
  assert.strictEqual(EV.dataNaPagina("Festival em 20 de novembro de 2025", "2026-11-20"), false, "ano errado");
  assert.strictEqual(EV.dataNaPagina("2026: festival dia 27 de novembro", "2026-11-20"), false, "dia errado");
});
test("eventos: normalização descarta datas passadas, inválidas e muito distantes", () => {
  const base = { titulo: "Festival da Jabuticaba", fonte_url: "https://sabara.mg.gov.br/x" };
  assert.ok(EV.normalizarEvento({ ...base, data_inicio: "2026-11-20" }, HOJE));
  assert.strictEqual(EV.normalizarEvento({ ...base, data_inicio: "2026-10-01" }, HOJE), null);
  assert.strictEqual(EV.normalizarEvento({ ...base, data_inicio: "2026-02-30" }, HOJE), null);
  assert.strictEqual(EV.normalizarEvento({ ...base, data_inicio: "2028-01-01" }, HOJE), null);
  assert.deepStrictEqual(EV.extrairLista('```json\n[{"a":1}]\n```'), [{ a: 1 }]);
  assert.deepStrictEqual(EV.extrairLista("não achei nada"), []);
});
test("eventos: conferência exige domínio confiável, nome e data na página", () => {
  const evento = EV.normalizarEvento({ titulo: "Festival da Jabuticaba", data_inicio: "2026-11-20", fonte_url: "https://blog-qualquer.com/x" }, HOJE);
  const texto = "Sabará recebe o Festival da Jabuticaba de 20 a 22 de novembro de 2026";
  assert.strictEqual(EV.conferirEvento(evento, [{ url: "https://blog-qualquer.com/x", texto }]), null, "domínio fora da lista");
  const ok = EV.conferirEvento(evento, [{ url: "https://blog-qualquer.com/x", texto }, { url: "https://www.sabara.mg.gov.br/noticia", texto }]);
  assert.strictEqual(ok.fonte_url, "https://www.sabara.mg.gov.br/noticia");
  assert.strictEqual(EV.conferirEvento(evento, [{ url: "https://sabara.mg.gov.br/n", texto: "Sabará 2026: Festival de Inverno dia 20 de novembro" }]), null, "nome não bate");
});
test("eventos: mescla mantém vigentes, guarda passados recentes e tira duplicados", () => {
  const a = { titulo: "Festa A", data_inicio: "2026-11-01", data_fim: null };
  const b = { titulo: "Festival B", data_inicio: "2026-12-05", data_fim: null };
  const velho = { titulo: "Festa Velha", data_inicio: "2025-01-01", data_fim: null };
  const r = EV.mesclar([a, b, velho], [{ ...b, local: "Centro" }], HOJE);
  assert.deepStrictEqual(r.map((e) => e.titulo), ["Festa A", "Festival B"], "passado recente fica como histórico; o de mais de ~1 ano sai");
  assert.strictEqual(r[1].local, "Centro");
});
test("eventos: vigentes e passados separam o que vem e o que já aconteceu", () => {
  const lista = [
    { titulo: "Festival 2025", data_inicio: "2025-11-20", data_fim: "2025-11-23" },
    { titulo: "Festival 2026", data_inicio: "2026-11-05", data_fim: "2026-11-08" },
    { titulo: "Hoje", data_inicio: "2026-11-10", data_fim: "2026-11-11" },
    { titulo: "Natal", data_inicio: "2026-12-10", data_fim: null },
    { titulo: "Muito antigo", data_inicio: "2024-01-01", data_fim: null }
  ];
  assert.deepStrictEqual(EV.vigentes(lista, HOJE).map((e) => e.titulo), ["Hoje", "Natal"]);
  assert.deepStrictEqual(EV.passados(lista, HOJE).map((e) => e.titulo), ["Festival 2026", "Festival 2025"], "mais recente primeiro, sem os de mais de ~1 ano");
});
test("eventos: busca completa aprova só o evento confirmado na página oficial", async () => {
  const resposta = JSON.stringify([
    { titulo: "Festival da Jabuticaba", data_inicio: "2026-11-20", data_fim: "2026-11-22", local: "Centro Histórico", descricao: "Festa da fruta", fonte_url: "https://www.sabara.mg.gov.br/festival" },
    { titulo: "Show inventado", data_inicio: "2026-12-01", fonte_url: "https://www.sabara.mg.gov.br/noticias/turismo/festival" }
  ]);
  const pedidos = [];
  const fetchImpl = async (url, opts = {}) => {
    url = String(url);
    if (url.includes(":generateContent")) { pedidos.push(JSON.parse(opts.body)); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: resposta }] } }] }), { status: 200 }); }
    if (url === "https://www.sabara.mg.gov.br/noticias/turismo") return new Response('<a href="/noticias/turismo/festival">Festival da Jabuticaba 2026 em Sabará</a><a href="/noticias/geral/edital-1">Edital de licitação número 1</a>', { status: 200 });
    if (url === "https://www.sabara.mg.gov.br/noticias/turismo/festival") return new Response("<html><script>x</script><p>Sabará: Festival da Jabuticaba de 20 a 22 de novembro de 2026</p></html>", { status: 200 });
    return new Response("not found", { status: 404 });
  };
  const r = await executarBusca({ apiKey: "k", hojeISO: HOJE, fetchImpl });
  assert.deepStrictEqual(r.aprovados.map((e) => e.titulo), ["Festival da Jabuticaba"]);
  assert.deepStrictEqual(r.recusados, ["Show inventado"]);
  assert.strictEqual(r.aprovados[0].verificado_em, HOJE);
  assert.strictEqual(r.aprovados[0].fonte_url, "https://www.sabara.mg.gov.br/noticias/turismo/festival");
  const prompt = pedidos[0].contents[0].parts[0].text;
  assert.ok(prompt.includes('<materia url="https://www.sabara.mg.gov.br/noticias/turismo/festival">'), "só a matéria de evento vai para o modelo");
  assert.ok(!prompt.includes("edital-1"));
  assert.ok(!pedidos[0].tools, "sem busca do Google (não liberada no plano grátis)");
});
test("handler: eventos vigentes entram no prompt com a fonte", async () => {
  chat._setLeitorEventos(async () => ({ eventos: [
    { titulo: "Festival da Jabuticaba", data_inicio: "2099-11-20", data_fim: "2099-11-22", local: "Centro", fonte_url: "https://www.sabara.mg.gov.br/festival", verificado_em: "2099-11-01" },
    { titulo: "Evento antigo", data_inicio: "2000-01-01", data_fim: null, fonte_url: "https://www.sabara.mg.gov.br/a", verificado_em: "2000-01-01" }
  ] }));
  try {
    const calls = mockFetch([gemOk("Será de 20 a 22/11.")]);
    await handler(ev([u("Quando é o Festival da Jabuticaba?")]));
    const sys = JSON.parse(calls.find((c) => c.url.includes(":generateContent")).opts.body).system_instruction.parts[0].text;
    assert.match(sys, /<eventos_oficiais>[\s\S]*Festival da Jabuticaba: de 20\/11\/2099 a 22\/11\/2099[\s\S]*sabara\.mg\.gov\.br\/festival/);
    assert.ok(!sys.includes("Evento antigo"), "evento de anos atrás não entra nem como histórico");
  } finally {
    chat._setLeitorEventos(async () => ({ eventos: [] }));
  }
});

test("handler: evento que já passou vai para <eventos_passados>, não para os próximos", async () => {
  const ontem = new Date(Date.now() - 3 * 3600e3 - 2 * 864e5).toISOString().slice(0, 10);
  chat._setLeitorEventos(async () => ({ eventos: [
    { titulo: "Festa Passada de Teste", data_inicio: ontem, data_fim: ontem, fonte_url: "https://www.sabara.mg.gov.br/passada", verificado_em: ontem }
  ] }));
  try {
    const calls = mockFetch([gemOk("Foi há dois dias.")]);
    await handler(ev([u("Quando foi a última Festa Passada de Teste?")]));
    const sys = JSON.parse(calls.find((c) => c.url.includes(":generateContent")).opts.body).system_instruction.parts[0].text;
    assert.match(sys, /<eventos_passados>[\s\S]*Festa Passada de Teste[\s\S]*<\/eventos_passados>/);
    const oficiais = (sys.match(/<eventos_oficiais>[\s\S]*?<\/eventos_oficiais>/) || [""])[0];
    assert.ok(!oficiais.includes("Festa Passada de Teste"));
  } finally {
    chat._setLeitorEventos(async () => ({ eventos: [] }));
  }
});

// ---------- eventos cadastrados à mão ----------
test("eventos manuais: o arquivo kb/eventos-manuais.json está válido", () => {
  const r = EV.carregarManuais(require("../kb/eventos-manuais.json"));
  assert.deepStrictEqual(r.erros, [], "corrija kb/eventos-manuais.json: " + r.erros.join("; "));
});
test("eventos manuais: mensagens claras para erros comuns", () => {
  const r = EV.carregarManuais({ eventos: [
    { titulo: "Festa X", data_inicio: "20/11/2026", fonte_url: "https://a.gov.br", cadastrado_em: "2026-11-11" },
    { titulo: "Festa Y", data_inicio: "2026-11-20", fonte_url: "", cadastrado_em: "2026-11-11" },
    { titulo: "Festa Z", data_inicio: "2026-11-20", data_fim: "2026-11-19", fonte_url: "https://a.gov.br", cadastrado_em: "2026-11-11" },
    { titulo: "Festa OK", data_inicio: "2026-11-20", fonte_url: "https://a.gov.br", cadastrado_em: "2026-11-11" }
  ] });
  assert.strictEqual(r.eventos.length, 1);
  assert.match(r.erros[0], /evento 1 \("Festa X"\).*data_inicio/);
  assert.match(r.erros[1], /fonte_url/);
  assert.match(r.erros[2], /data_fim/);
});
test("eventos manuais: têm prioridade sobre o automático parecido no mesmo dia", () => {
  const m = EV.carregarManuais({ eventos: [{ titulo: "Festival da Jabuticaba", data_inicio: "2026-11-19", fonte_url: "https://a.gov.br", cadastrado_em: "2026-11-11" }] }).eventos;
  const autos = [
    { titulo: "40º Festival da Jabuticaba de Sabará", data_inicio: "2026-11-19", fonte_url: "https://b.gov.br" },
    { titulo: "Natal Luz", data_inicio: "2026-12-10", fonte_url: "https://c.gov.br" }
  ];
  const r = EV.juntarComManuais(m, autos);
  assert.deepStrictEqual(r.map((e) => e.titulo), ["Festival da Jabuticaba", "Natal Luz"]);
});
test("handler: evento manual entra no prompt marcado como cadastrado pelo grupo", async () => {
  chat._setEventosManuais({ eventos: [{ titulo: "Festival da Jabuticaba", data_inicio: "2099-11-19", data_fim: "2099-11-22", fonte_url: "https://sousabara.com.br/x", cadastrado_em: "2099-11-01" }] });
  try {
    const calls = mockFetch([gemOk("ok")]);
    await handler(ev([u("Quando é o Festival da Jabuticaba?")]));
    const sys = JSON.parse(calls.find((c) => c.url.includes(":generateContent")).opts.body).system_instruction.parts[0].text;
    assert.match(sys, /Festival da Jabuticaba: de 19\/11\/2099 a 22\/11\/2099.*\[fonte: sousabara\.com\.br\]\(https:\/\/sousabara\.com\.br\/x\).*cadastrado pelo grupo em 01\/11\/2099/);
  } finally {
    chat._setEventosManuais({ eventos: [] });
  }
});

// ---------- avaliação do guia ----------
const AV = require("../netlify/functions/lib/avaliacao");
const avFn = require("../netlify/functions/avaliacao");
function lojaMemoria() {
  const m = new Map();
  return {
    m,
    setJSON: async (k, v) => { m.set(k, JSON.stringify(v)); },
    get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), // igual ao Blobs: chave ausente = null
    list: async ({ prefix }) => ({ blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) })
  };
}
const avEv = (body, method = "POST") => ({ httpMethod: method, headers: { "x-nf-client-connection-ip": "9.9.9." + Math.floor(Math.random() * 250) }, body: body && JSON.stringify(body) });

test("avaliação: valida notas de 1 a 5, exige ao menos uma e limpa o comentário", () => {
  const ok = AV.validarAvaliacao({ notas: { respostas: 5, facilidade: 4 }, comentario: "  Muito bom!\u0007 ", perguntas: 3 });
  assert.deepStrictEqual(ok.avaliacao.notas, { respostas: 5, facilidade: 4 });
  assert.strictEqual(ok.avaliacao.comentario, "Muito bom!");
  assert.ok(!("ip" in ok.avaliacao));
  assert.ok(AV.validarAvaliacao({ notas: {} }).erro);
  assert.ok(AV.validarAvaliacao({ notas: { respostas: 6 } }).erro);
  assert.ok(AV.validarAvaliacao({ notas: { respostas: 2.5 } }).erro);
  assert.strictEqual(AV.validarAvaliacao({ notas: { visual: 3 }, comentario: "x".repeat(900) }).avaliacao.comentario.length, 500);
});
test("avaliação: resumo calcula médias e distribuição por critério", () => {
  const r = AV.resumir([{ notas: { respostas: 5, visual: 4 }, comentario: "a" }, { notas: { respostas: 3 }, comentario: null }]);
  assert.strictEqual(r.total, 2);
  assert.strictEqual(r.comentarios, 1);
  assert.strictEqual(r.criterios.respostas.media, 4);
  assert.deepStrictEqual(r.criterios.respostas.distribuicao, [0, 0, 1, 0, 1]);
  assert.strictEqual(r.criterios.facilidade.media, null);
});
test("avaliação: endpoint grava, recusa inválida e o resumo público não expõe comentários", async () => {
  const loja = lojaMemoria();
  avFn._setLoja(() => loja);
  try {
    assert.strictEqual((await avFn.handler(avEv({ notas: { respostas: 5 }, comentario: "segredo do usuário" }))).statusCode, 200);
    assert.strictEqual((await avFn.handler(avEv({ notas: { respostas: 0 } }))).statusCode, 400);
    assert.strictEqual(loja.m.size, 1);
    const g = await avFn.handler(avEv(null, "GET"));
    assert.strictEqual(g.statusCode, 200);
    assert.strictEqual(JSON.parse(g.body).criterios.respostas.media, 5);
    assert.ok(!g.body.includes("segredo"), "comentário não pode sair no resumo público");
    assert.strictEqual((await avFn.handler(avEv(null, "DELETE"))).statusCode, 405);
  } finally { avFn._setLoja(null); }
});
test("avaliação: uma por conversa (mesmo id = 409), outra conversa pode avaliar", async () => {
  const loja = lojaMemoria();
  avFn._setLoja(() => loja);
  try {
    const id = "0f8e2a4c-1b3d-4e5f-9a7b-6c5d4e3f2a1b";
    assert.strictEqual((await avFn.handler(avEv({ notas: { respostas: 5 }, conversa: id }))).statusCode, 200);
    const de_novo = await avFn.handler(avEv({ notas: { respostas: 1 }, conversa: id }));
    assert.strictEqual(de_novo.statusCode, 409);
    assert.match(JSON.parse(de_novo.body).error, /já foi avaliada/);
    assert.strictEqual((await loja.get("av-c-" + id)).notas.respostas, 5, "a primeira avaliação não é sobrescrita");
    assert.strictEqual((await avFn.handler(avEv({ notas: { respostas: 3 }, conversa: "outra-conversa-123" }))).statusCode, 200);
    assert.strictEqual(AV.validarAvaliacao({ notas: { visual: 3 }, conversa: "../hack" }).avaliacao.conversa, null, "id inválido é ignorado");
    const g = JSON.parse((await avFn.handler(avEv(null, "GET"))).body);
    assert.strictEqual(g.total, 2, "as chaves av-c- entram no resumo");
  } finally { avFn._setLoja(null); }
});
test("avaliação: limite de envios por IP", async () => {
  avFn._setLoja(() => lojaMemoria());
  try {
    const e = { httpMethod: "POST", headers: { "x-nf-client-connection-ip": "7.7.7.7" }, body: JSON.stringify({ notas: { respostas: 4 } }) };
    const cods = [];
    for (let i = 0; i < 4; i++) cods.push((await avFn.handler(e)).statusCode);
    assert.deepStrictEqual(cods, [200, 200, 200, 429]);
  } finally { avFn._setLoja(null); }
});
test("handler: Groq tenta o próximo modelo quando um estoura a cota", async () => {
  const calls = mockFetch([{ status: 429, body: "{}" }, { status: 429, body: "{}" }, { status: 429, body: "{}" }, { status: 200, body: { choices: [{ message: { content: "resposta gpt-oss" } }] } }]);
  const r = await handler(ev([u("Teatro Municipal")]));
  assert.strictEqual(r.statusCode, 200);
  const groq = calls.filter((c) => /groq\.com/.test(c.url)).map((c) => JSON.parse(c.opts.body));
  assert.deepStrictEqual(groq.map((b) => b.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"]);
  assert.strictEqual(groq[1].reasoning_effort, "low");
  assert.strictEqual(JSON.parse(r.body)._debug.model, "openai/gpt-oss-120b");
});

// ---------- cache de respostas ----------
const CR = require("../netlify/functions/lib/cache-respostas");
test("cache: normalização e palavras-chave", () => {
  assert.strictEqual(CR.normalizarPergunta("Olá! O que é o MUSEU do Ouro??"), "o que e o museu do ouro");
  assert.deepStrictEqual(CR.palavrasChave("O que é o Museu do Ouro?"), CR.palavrasChave("Me fala do Museu do Ouro"));
  assert.notDeepStrictEqual(CR.palavrasChave("Que horas a Igreja do Ó abre no domingo?"), CR.palavrasChave("Que horas a Igreja do Ó abre no sábado?"));
});
test("cache: só perguntas que não dependem do dia nem da conversa", () => {
  const base = { temHistorico: false, transporte: false, temEventos: false };
  assert.ok(CR.podeUsarCache({ ...base, pergunta: "O que é o Museu do Ouro?" }));
  assert.ok(!CR.podeUsarCache({ ...base, pergunta: "O que tem para fazer hoje?" }));
  assert.ok(!CR.podeUsarCache({ ...base, pergunta: "Qual o próximo ônibus?", transporte: true }));
  assert.ok(!CR.podeUsarCache({ ...base, pergunta: "Quando é o festival?", temEventos: true }));
  assert.ok(!CR.podeUsarCache({ ...base, pergunta: "e no sábado?", temHistorico: true }));
  assert.ok(!CR.podeUsarCache({ ...base, pergunta: "E quem construiu ela?", temHistorico: true }));
  assert.ok(CR.podeUsarCache({ ...base, pergunta: "Qual a história da Igreja do Carmo?", temHistorico: true }));
});
test("cache: vetor compactado mantém a semelhança", () => {
  const a = Array.from({ length: 768 }, (_, i) => Math.sin(i)), b = a.map((x, i) => x + 0.05 * Math.cos(i * 3));
  const real = a.reduce((s, x, i) => s + x * b[i], 0) / Math.sqrt(a.reduce((s, x) => s + x * x, 0) * b.reduce((s, x) => s + x * x, 0));
  assert.ok(Math.abs(CR.similaridade(CR.quantizar(a), CR.quantizar(b)) - real) < 0.01);
});
test("handler: pergunta repetida vem do cache sem chamar a IA; parecida com palavra diferente não", async () => {
  const loja = lojaMemoria();
  chat._setLojaCache(() => loja);
  try {
    let calls = mockFetch([gemOk("A Igreja do Ó abre domingo das 9h às 12h.")]);
    const r1 = JSON.parse((await handler(ev([u("Que horas a Igreja do Ó abre no domingo?")]))).body);
    assert.strictEqual(r1.provider, "gemini");

    calls = mockFetch([]);
    const r2 = JSON.parse((await handler(ev([u("que horas a igreja do o abre no domingo")]))).body);
    assert.strictEqual(r2.provider, "cache");
    assert.strictEqual(r2.text, "A Igreja do Ó abre domingo das 9h às 12h.");
    assert.ok(!calls.some((c) => c.url.includes(":generateContent")), "não pode gastar cota");

    // o embedding simulado é igual para todo texto (semelhança 1,0): só a checagem de palavras impede o erro
    calls = mockFetch([gemOk("No sábado abre das 9h às 17h.")]);
    const r3 = JSON.parse((await handler(ev([u("Que horas a Igreja do Ó abre no sábado?")]))).body);
    assert.strictEqual(r3.provider, "gemini");
    assert.strictEqual(r3.text, "No sábado abre das 9h às 17h.");

    // paráfrase com as mesmas palavras importantes usa o cache
    calls = mockFetch([]);
    const r4 = JSON.parse((await handler(ev([u("Por favor, me fala que horas a Igreja do Ó abre no domingo")]))).body);
    assert.strictEqual(r4.provider, "cache");
    assert.strictEqual(r4._debug.cache.tipo, "parecida");
  } finally { chat._setLojaCache(semBlobs); }
});
test("handler: pergunta que depende da conversa não usa nem grava cache", async () => {
  const loja = lojaMemoria();
  chat._setLojaCache(() => loja);
  try {
    mockFetch([gemOk("Aos sábados, das 9h às 17h.")]);
    const r = JSON.parse((await handler(ev([u("Que horas abre a Igreja do Ó?"), m("Terça a sábado."), u("e no sábado?")]))).body);
    assert.strictEqual(r.provider, "gemini");
    assert.strictEqual(loja.m.size, 0);
  } finally { chat._setLojaCache(semBlobs); }
});

// ---------- origem do link e registro de uso ----------
const USO = require("../netlify/functions/lib/uso");
const { sanitizeOrigem } = require("../netlify/functions/lib/guard");
test("origem: só aceita etiquetas simples", () => {
  assert.strictEqual(sanitizeOrigem("banca"), "banca");
  assert.strictEqual(sanitizeOrigem(" Teste "), "teste");
  assert.strictEqual(sanitizeOrigem("<script>"), "direto");
  assert.strictEqual(sanitizeOrigem("x".repeat(40)), "direto");
  assert.strictEqual(sanitizeOrigem(undefined), "direto");
});
test("uso: cada resposta vira um registro sem o texto da pergunta", async () => {
  const lojaUso = lojaMemoria();
  chat._setLojaUso(() => lojaUso);
  try {
    mockFetch([gemOk("Resposta.")]);
    await handler({ ...ev([u("Pergunta secreta sobre o Museu do Ouro")]), body: JSON.stringify({ contents: [u("Pergunta secreta sobre o Museu do Ouro")], origem: "banca" }) });
    mockFetch([{ status: 429, body: "{}" }, { status: 429, body: "{}" }, { status: 429, body: "{}" }, { status: 429, body: "{}" }, { status: 429, body: "{}" }]);
    await handler(ev([u("Igreja do Carmo")]));
    const regs = [...lojaUso.m.values()].map((v) => JSON.parse(v));
    assert.strictEqual(regs.length, 2);
    assert.deepStrictEqual(regs.map((r) => [r.origem, r.resultado]), [["banca", "ok"], ["direto", "limite"]]);
    assert.strictEqual(regs[0].modelo, "gemini-3.1-flash-lite");
    assert.ok(![...lojaUso.m.values()].some((v) => v.includes("secreta")), "não pode guardar a pergunta");
    const resumo = USO.resumirUso(regs);
    assert.strictEqual(Object.values(resumo)[0].banca.ok, 1);
  } finally { chat._setLojaUso(semBlobs); }
});
test("avaliação: guarda a origem e o resumo público ignora o link de teste", async () => {
  const loja = lojaMemoria();
  avFn._setLoja(() => loja);
  try {
    await avFn.handler(avEv({ notas: { respostas: 1 }, origem: "teste" }));
    await avFn.handler(avEv({ notas: { respostas: 5 }, origem: "banca" }));
    const salvas = [...loja.m.values()].map((v) => JSON.parse(v));
    assert.deepStrictEqual(salvas.map((a) => a.origem).sort(), ["banca", "teste"]);
    const g = JSON.parse((await avFn.handler(avEv(null, "GET"))).body);
    assert.strictEqual(g.total, 1);
    assert.strictEqual(g.criterios.respostas.media, 5);
  } finally { avFn._setLoja(null); }
});
