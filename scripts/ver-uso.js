// Mostra o uso do guia por dia e por origem do link: quantas perguntas,
// quantas vieram do cache, quantas bateram no limite grátis, erros e tempo.
//   npm run uso                       últimos 14 dias, todas as origens
//   npm run uso -- --origem=banca     só o link ?origem=banca
//   npm run uso -- --dias=30          período maior
// O registro não guarda o texto das perguntas (ver netlify/functions/lib/uso.js).
const { resumirUso, hojeSP } = require("../netlify/functions/lib/uso");
const { abrirLoja, lerTodos, argOrigem } = require("./lib-blobs");

const argDias = () => { const a = process.argv.find((x) => x.startsWith("--dias=")); return a ? Math.max(1, Number(a.slice(7)) || 14) : 14; };

(async () => {
  const filtro = argOrigem(), dias = argDias();
  const desde = new Date(Date.parse(hojeSP() + "T12:00:00Z") - (dias - 1) * 864e5).toISOString().slice(0, 10);
  const loja = abrirLoja("uso");
  // as chaves começam com o dia (u-AAAA-MM-DD-...), então dá para ler só o período
  const lista = (await lerTodos(loja, "u-")).filter((r) => r.dia >= desde && (!filtro || r.origem === filtro));
  if (!lista.length) return console.log(`\nNenhuma pergunta registrada desde ${desde}${filtro ? ` na origem "${filtro}"` : ""}.`);

  const porDia = resumirUso(lista);
  const pct = (n, t) => (t ? Math.round((100 * n) / t) + "%" : "-");
  console.log(`\nUso do guia desde ${desde}${filtro ? ` — origem "${filtro}"` : ""}\n`);
  console.log("dia         origem        perguntas  cache  limite  erro  bloq.  tempo médio (IA)");
  const tot = { total: 0, cache: 0, limite: 0, falha: 0, bloqueado: 0, modelos: {} };
  for (const dia of Object.keys(porDia).sort()) {
    for (const [origem, o] of Object.entries(porDia[dia]).sort()) {
      console.log(`${dia}  ${origem.padEnd(12)}  ${String(o.total).padStart(9)}  ${pct(o.cache, o.total).padStart(5)}  ${String(o.limite).padStart(6)}  ${String(o.falha).padStart(4)}  ${String(o.bloqueado).padStart(5)}  ${o.msN ? (o.msTotal / o.msN / 1000).toFixed(1) + " s" : "-"}`);
      for (const k of ["total", "cache", "limite", "falha", "bloqueado"]) tot[k] += o[k] || 0;
      for (const [m, n] of Object.entries(o.modelos)) tot.modelos[m] = (tot.modelos[m] || 0) + n;
    }
  }
  console.log(`\nTotal: ${tot.total} perguntas | ${pct(tot.cache, tot.total)} do cache (sem gastar cota) | ${tot.limite} no limite grátis | ${tot.falha} erros | ${tot.bloqueado} bloqueadas por excesso`);
  console.log(`Quem respondeu: ${Object.entries(tot.modelos).sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m} ${n}`).join(", ")}`);
})().catch((e) => { console.error("Falhou:", e.message); process.exit(1); });
