// Converte kb/transporte/linhas.json (dados de linhas de ônibus e vans) em
// netlify/functions/transport-lines.json, que o chat usa para responder
// horários. Não acessa a internet: ele só lê o arquivo que vocês colocarem
// ali. Formato e origem dos dados: kb/transporte/README.md.
//
// Uso: npm run build:transporte [caminho/para/linhas.json]

const fs = require("fs");
const path = require("path");

const IN = process.argv[2] || path.join(__dirname, "..", "kb", "transporte", "linhas.json");
const OUT = path.join(__dirname, "..", "netlify", "functions", "transport-lines.json");

const CATS = { suplementar: "Transporte Suplementar (van)", municipal: "ônibus municipal", metropolitana: "ônibus metropolitano (DER)" };
const DAYS = { util: "Dias úteis", sabado: "Sábados", domingo: "Domingos e feriados" };
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

if (!fs.existsSync(IN)) {
  console.error(`Arquivo não encontrado: ${IN}\nVeja kb/transporte/README.md (há um linhas.exemplo.json do formato).`);
  process.exit(1);
}

const data = JSON.parse(fs.readFileSync(IN, "utf-8"));
const errors = [], warns = [];
const fonte = data.fonte || {};
if (!fonte.nome || !fonte.url) errors.push('"fonte" precisa de nome e url.');
if (!fonte.autorizacao) warns.push('"fonte.autorizacao" vazio: registre aqui de quem/quando veio a permissão de uso dos dados.');
if (!Array.isArray(data.linhas) || !data.linhas.length) errors.push('"linhas" vazio ou ausente.');

const fmtDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? iso.split("-").reverse().join("/") : null);
const seen = new Set();
const linhas = [];

for (const [i, l] of (data.linhas || []).entries()) {
  const tag = `linha[${i}] ${l.codigo || "?"}`;
  if (!l.codigo || !l.nome) { errors.push(`${tag}: codigo e nome são obrigatórios.`); continue; }
  if (seen.has(l.codigo)) errors.push(`${tag}: código repetido.`);
  seen.add(l.codigo);
  if (!CATS[l.categoria]) errors.push(`${tag}: categoria deve ser suplementar | municipal | metropolitana.`);
  if (!fmtDate(l.atualizado_em)) warns.push(`${tag}: sem "atualizado_em" (AAAA-MM-DD); o bot não poderá informar a data.`);
  const horarios = [];
  for (const h of l.horarios || []) {
    if (!DAYS[h.dias] || !h.saida || !Array.isArray(h.horas)) { errors.push(`${tag}: horário inválido (${JSON.stringify(h).slice(0, 60)}).`); continue; }
    const bad = h.horas.filter((x) => !HORA.test(x));
    if (bad.length) { errors.push(`${tag}: horas fora de HH:MM -> ${bad.slice(0, 3).join(", ")}`); continue; }
    horarios.push({ dias: h.dias, saida: h.saida, horas: [...new Set(h.horas)].sort() });
  }
  if (!horarios.length) warns.push(`${tag}: sem horários (o bot só poderá informar o itinerário).`);

  const linhasTxt = [
    `LINHA ${l.codigo} — ${l.nome} (${CATS[l.categoria] || l.categoria})`,
    (l.itinerario || []).length ? `Itinerário: ${l.itinerario.join(" → ")}` : null,
    `${fmtDate(l.atualizado_em) ? `Atualizado em ${fmtDate(l.atualizado_em)}. ` : ""}${l.url ? `Página da linha: ${l.url}` : ""}`.trim() || null,
    ...horarios.map((h) => `${DAYS[h.dias]} — saída de ${h.saida}: ${h.horas.join(", ")}`),
    l.observacoes ? `Observações: ${l.observacoes}` : null
  ].filter(Boolean);

  linhas.push({
    codigo: String(l.codigo), nome: l.nome, categoria: l.categoria, itinerario: l.itinerario || [],
    atualizado_em: l.atualizado_em || null, url: l.url || null, horarios, texto: linhasTxt.join("\n")
  });
}

warns.forEach((w) => console.warn("aviso:", w));
if (errors.length) { errors.forEach((e) => console.error("ERRO:", e)); process.exit(1); }

fs.writeFileSync(OUT, JSON.stringify({ fonte, linhas }), "utf-8");
const por = linhas.reduce((o, l) => ((o[l.categoria] = (o[l.categoria] || 0) + 1), o), {});
console.log(`OK: ${linhas.length} linhas (${Object.entries(por).map(([k, v]) => `${k}: ${v}`).join(", ")}) -> ${OUT}`);
