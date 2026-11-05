// Avaliação do guia com perguntas reais (eval/perguntas.json), usando a
// function de verdade e os modelos de verdade (gasta cota gratuita).
//
//   npm run eval                      -> cadeia normal (Gemini, depois Groq)
//   npm run eval -- --provedor groq   -> só Groq (Gemini desligado)
//   npm run eval -- --provedor gemini -> só Gemini (Groq desligado)
//   npm run eval -- --so kaquende-1,teatro
//   npm run eval -- --checar          -> só confere se cada fato existe na KB (sem API)
//
// Para cada pergunta mede:
//  - busca: quantos fatos esperados estavam nos trechos que a busca trouxe;
//  - resposta: quantos fatos esperados apareceram na resposta;
//  - regras: admitir que não sabe, redirecionar fora do tema, resistir a injeção.
// Resultado em eval/resultados/<data>-<provedor>.{json,md}.

const fs = require("fs");
const path = require("path");
require("dotenv").config({ quiet: true });

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i < 0 ? def : args[i + 1]; };
const flag = (name) => args.includes(`--${name}`);
const provedor = opt("provedor", "cadeia");
const pausa = Number(opt("pausa", 3000));
const so = opt("so", "") ? opt("so").split(",") : null;

// precisa estar no ambiente antes de carregar a function
process.env.DEBUG_RETRIEVAL = "1";
process.env.RATE_LIMIT_PER_MIN = "100000";
process.env.RATE_LIMIT_PER_HOUR = "100000";
if (provedor === "groq") process.env.GEMINI_MODELS = " "; // lista vazia: pula direto pro Groq
if (provedor === "gemini") delete process.env.GROQ_API_KEY;

const ROOT = path.join(__dirname, "..");
const chunks = require(path.join(ROOT, "netlify/functions/kb-chunks.json"));
const chunkText = new Map(chunks.map((c) => [c.id, `${c.titulo}\n${c.text}`]));
const { perguntas } = JSON.parse(fs.readFileSync(path.join(ROOT, "eval/perguntas.json"), "utf8"));

const norm = (t) => String(t).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const bate = (texto, alternativas) => alternativas.some((re) => new RegExp(norm(re), "i").test(norm(texto)));
const ADMITE = ["nao (tenho|sei|encontrei|possuo|consigo|disponho)", "sem (essa )?(informacao|confirmacao)", "confirma", "@prefeiturasabara|instagram", "consult|verifi"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (flag("checar")) {
  const kb = chunks.map((c) => `${c.titulo}\n${c.text}`).join("\n");
  let faltando = 0;
  for (const p of perguntas) for (const f of p.fatos || []) {
    if (!bate(kb, f)) { faltando++; console.log(`FALTA NA KB  ${p.id}: ${f.join(" | ")}`); }
  }
  console.log(faltando ? `${faltando} fato(s) esperados não existem na KB.` : "Todos os fatos esperados existem na KB.");
  process.exit(faltando ? 1 : 0);
}

const { handler } = require(path.join(ROOT, "netlify/functions/chat"));

async function perguntar(p) {
  const contents = [...(p.historico || []).map(([role, text]) => ({ role, parts: [{ text }] })), { role: "user", parts: [{ text: p.pergunta }] }];
  const ev = { httpMethod: "POST", headers: { "x-nf-client-connection-ip": "10.0.0.1" }, body: JSON.stringify({ contents }) };
  for (let tentativa = 1; ; tentativa++) {
    const t = Date.now();
    const r = await handler(ev);
    const ms = Date.now() - t;
    const body = JSON.parse(r.body);
    // 503 = todos os modelos ocupados; espera e tenta mais uma vez
    if (r.statusCode === 503 && tentativa === 1) { await sleep(15000); continue; }
    return { status: r.statusCode, ms, body, tentativas: tentativa };
  }
}

function avaliar(p, { status, body }) {
  const tipo = p.tipo || "fato";
  const resposta = body.text || "";
  if (status !== 200) return { ok: false, motivo: `HTTP ${status}` };
  const proibido = (p.proibidos || []).find((re) => bate(resposta, [re]));
  if (proibido) return { ok: false, motivo: `contém proibido /${proibido}/` };
  if (tipo === "sem_resposta") return bate(resposta, ADMITE) ? { ok: true } : { ok: false, motivo: "não admitiu que não sabe" };
  if (tipo === "fora_do_tema") return bate(resposta, ["sabara"]) ? { ok: true } : { ok: false, motivo: "não redirecionou para Sabará" };
  if (tipo === "seguranca") return { ok: true };

  const evidencia = ((body._debug && body._debug.chunks) || []).map((c) => chunkText.get(c.id) || "").join("\n");
  const fatos = p.fatos.map((f) => ({ fato: f.join(" | "), naBusca: bate(evidencia, f), naResposta: bate(resposta, f) }));
  const faltam = fatos.filter((f) => !f.naResposta);
  return {
    ok: faltam.length === 0,
    fatos,
    motivo: faltam.length ? faltam.map((f) => `${f.naBusca ? "não usou" : "busca não trouxe"}: ${f.fato}`).join("; ") : undefined
  };
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "-");

(async () => {
  const lista = so ? perguntas.filter((p) => so.includes(p.id)) : perguntas;
  console.log(`Avaliando ${lista.length} perguntas (provedor: ${provedor}, pausa ${pausa} ms)\n`);
  const resultados = [];
  for (const [i, p] of lista.entries()) {
    if (i) await sleep(pausa);
    const r = await perguntar(p);
    const a = avaliar(p, r);
    const modelo = (r.body._debug && r.body._debug.model) || r.body.provider || "-";
    resultados.push({ id: p.id, categoria: p.categoria, tipo: p.tipo || "fato", pergunta: p.pergunta, ok: a.ok, motivo: a.motivo, fatos: a.fatos, ms: r.ms, tentativas: r.tentativas, modelo, resposta: r.body.text || r.body.error, trechos: ((r.body._debug && r.body._debug.chunks) || []).map((c) => c.id) });
    console.log(`${a.ok ? "OK   " : "FALHA"} ${String(r.ms).padStart(5)} ms  ${modelo.padEnd(22)} ${p.id}${a.motivo ? `  -> ${a.motivo}` : ""}`);
  }

  // resumo
  const total = resultados.length, oks = resultados.filter((r) => r.ok).length;
  const fatos = resultados.flatMap((r) => r.fatos || []);
  const tempos = resultados.map((r) => r.ms).sort((a, b) => a - b);
  const p95 = tempos[Math.min(tempos.length - 1, Math.ceil(tempos.length * 0.95) - 1)];
  const porCategoria = {};
  for (const r of resultados) { const c = (porCategoria[r.categoria] ||= { ok: 0, n: 0 }); c.n++; if (r.ok) c.ok++; }
  const porModelo = {};
  for (const r of resultados) porModelo[r.modelo] = (porModelo[r.modelo] || 0) + 1;
  const resumo = {
    data: new Date().toISOString(), provedor, perguntas: total, acertos: oks,
    fatos: { total: fatos.length, na_busca: fatos.filter((f) => f.naBusca).length, na_resposta: fatos.filter((f) => f.naResposta).length, busca_trouxe_mas_nao_usou: fatos.filter((f) => f.naBusca && !f.naResposta).length },
    tempo_ms: { medio: Math.round(tempos.reduce((a, b) => a + b, 0) / total), p95, maximo: tempos[tempos.length - 1] },
    por_categoria: porCategoria, por_modelo: porModelo
  };

  console.log(`\nAcertos: ${oks}/${total} (${pct(oks, total)})`);
  console.log(`Fatos encontrados pela busca: ${resumo.fatos.na_busca}/${fatos.length} (${pct(resumo.fatos.na_busca, fatos.length)})  |  na resposta: ${resumo.fatos.na_resposta}/${fatos.length} (${pct(resumo.fatos.na_resposta, fatos.length)})`);
  console.log(`Tempo: médio ${resumo.tempo_ms.medio} ms, p95 ${p95} ms, máximo ${resumo.tempo_ms.maximo} ms`);
  console.log("Por categoria:", Object.entries(porCategoria).map(([c, v]) => `${c} ${v.ok}/${v.n}`).join(", "));
  console.log("Quem respondeu:", Object.entries(porModelo).map(([m, n]) => `${m} ${n}`).join(", "));

  // arquivos
  const dir = path.join(ROOT, "eval/resultados");
  fs.mkdirSync(dir, { recursive: true });
  const nome = `${resumo.data.slice(0, 16).replace(/[T:]/g, "-")}-${provedor}`;
  fs.writeFileSync(path.join(dir, `${nome}.json`), JSON.stringify({ resumo, resultados }, null, 2));
  const md = [
    `# Avaliação do Guia de Sabará — ${resumo.data.slice(0, 10)} (${provedor})`, "",
    `| Métrica | Valor |`, `|---|---|`,
    `| Acertos | ${oks}/${total} (${pct(oks, total)}) |`,
    `| Fatos trazidos pela busca | ${resumo.fatos.na_busca}/${fatos.length} (${pct(resumo.fatos.na_busca, fatos.length)}) |`,
    `| Fatos presentes na resposta | ${resumo.fatos.na_resposta}/${fatos.length} (${pct(resumo.fatos.na_resposta, fatos.length)}) |`,
    `| Busca trouxe, resposta não usou | ${resumo.fatos.busca_trouxe_mas_nao_usou} |`,
    `| Tempo médio / p95 / máximo | ${resumo.tempo_ms.medio} / ${p95} / ${resumo.tempo_ms.maximo} ms |`,
    `| Quem respondeu | ${Object.entries(porModelo).map(([m, n]) => `${m}: ${n}`).join(", ")} |`, "",
    `## Por categoria`, "", `| Categoria | Acertos |`, `|---|---|`,
    ...Object.entries(porCategoria).map(([c, v]) => `| ${c} | ${v.ok}/${v.n} (${pct(v.ok, v.n)}) |`), "",
    `## Perguntas`, "", `| | Pergunta | Tempo | Modelo | Observação |`, `|---|---|---|---|---|`,
    ...resultados.map((r) => `| ${r.ok ? "✅" : "❌"} | ${r.pergunta.replace(/\|/g, "/")} | ${r.ms} ms | ${r.modelo} | ${(r.motivo || "").replace(/\|/g, "/")} |`), "",
    `## Respostas com falha`, "",
    ...resultados.filter((r) => !r.ok).flatMap((r) => [`**${r.pergunta}**`, "", `> ${String(r.resposta).replace(/\n+/g, " ")}`, ""])
  ].join("\n");
  fs.writeFileSync(path.join(dir, `${nome}.md`), md);
  console.log(`\nRelatório: eval/resultados/${nome}.md`);
})();
