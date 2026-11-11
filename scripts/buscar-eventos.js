// Roda a busca de eventos na hora, no seu computador, e mostra o que foi
// aprovado e recusado (não grava nada). Útil para testar ou para a banca.
//   npm run eventos
// Para gravar na base do site publicado use a opção --json e o Netlify CLI:
//   node scripts/buscar-eventos.js --json > eventos.json
//   netlify blobs:set eventos-sabara lista --input eventos.json
require("dotenv").config({ quiet: true });
const { executarBusca } = require("../netlify/functions/lib/eventos-busca");

const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const json = process.argv.includes("--json");

executarBusca({ apiKey: process.env.GEMINI_API_KEY, hojeISO: hoje, log: json ? () => {} : (m) => console.log("·", m) })
  .then((r) => {
    if (json) return console.log(JSON.stringify({ atualizado_em: new Date().toISOString(), eventos: r.aprovados }, null, 2));
    console.log(`\nAprovados (${r.aprovados.length}):`);
    for (const e of r.aprovados) console.log(`  ${e.data_inicio}${e.data_fim ? " a " + e.data_fim : ""}  ${e.titulo}${e.local ? " — " + e.local : ""}\n     fonte: ${e.fonte_url}`);
    console.log(`Recusados na conferência (${r.recusados.length}): ${r.recusados.join("; ") || "nenhum"}`);
  })
  .catch((e) => { console.error("Falhou:", e.message); process.exit(1); });
