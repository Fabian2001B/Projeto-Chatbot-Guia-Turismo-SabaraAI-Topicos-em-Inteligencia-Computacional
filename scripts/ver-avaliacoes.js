// Mostra as avaliações do guia: médias por critério, contagem por origem do
// link e todos os comentários.
//   npm run avaliacoes                      todas (inclusive as de teste)
//   npm run avaliacoes -- --origem=banca    só as que vieram do link ?origem=banca
//   npm run avaliacoes -- --csv             gera avaliacoes.csv para planilha
// O endereço público /.netlify/functions/avaliacao mostra só médias e deixa
// de fora as avaliações do link de teste (?origem=teste).
const fs = require("fs");
const { resumir, CRITERIOS } = require("../netlify/functions/lib/avaliacao");
const { abrirLoja, lerTodos, argOrigem } = require("./lib-blobs");

(async () => {
  const filtro = argOrigem();
  const todas = (await lerTodos(abrirLoja("avaliacoes"), "av-")).sort((a, b) => a.em.localeCompare(b.em));
  const lista = filtro ? todas.filter((a) => (a.origem || "direto") === filtro) : todas;

  if (process.argv.includes("--csv")) {
    const esc = (s) => `"${String(s == null ? "" : s).replace(/"/g, '""')}"`;
    const linhas = [["data", "origem", ...Object.values(CRITERIOS), "perguntas feitas", "comentário"].map(esc).join(";")];
    for (const a of lista) linhas.push([a.em, a.origem || "direto", ...Object.keys(CRITERIOS).map((k) => a.notas[k]), a.perguntas, a.comentario].map(esc).join(";"));
    fs.writeFileSync("avaliacoes.csv", "﻿" + linhas.join("\n"));
    return console.log(`avaliacoes.csv gerado com ${lista.length} avaliação(ões)${filtro ? ` da origem "${filtro}"` : ""}.`);
  }

  const porOrigem = {};
  for (const a of todas) porOrigem[a.origem || "direto"] = (porOrigem[a.origem || "direto"] || 0) + 1;
  console.log(`\nAvaliações por origem do link: ${Object.entries(porOrigem).map(([o, n]) => `${o} ${n}`).join(" | ") || "nenhuma"}`);

  const r = resumir(lista);
  console.log(`\n${filtro ? `Origem "${filtro}"` : "Todas as origens"}: ${r.total} avaliação(ões), ${r.comentarios} com comentário\n`);
  for (const c of Object.values(r.criterios)) {
    const barras = c.distribuicao.map((n, i) => `${i + 1}★ ${n}`).join("  ");
    console.log(`${c.nome.padEnd(26)} média ${c.media == null ? "-" : c.media.toFixed(2)}  (${c.respostas} notas)   ${barras}`);
  }
  const comentarios = lista.filter((a) => a.comentario);
  if (comentarios.length) {
    console.log("\nComentários:");
    for (const a of comentarios) console.log(`- ${a.em.slice(0, 10)} [${a.origem || "direto"}]: ${a.comentario}`);
  }
})().catch((e) => { console.error("Falhou:", e.message); process.exit(1); });
