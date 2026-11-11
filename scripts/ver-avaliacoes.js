// Mostra as avaliações do guia: médias por critério e todos os comentários.
//   npm run avaliacoes            (site publicado chatbotguia)
//   npm run avaliacoes -- --csv   (gera avaliacoes.csv para planilha)
// Lê direto do Netlify Blobs usando o login do Netlify CLI deste computador
// (rode `netlify login` antes, se precisar). Só quem tem acesso ao site lê os
// comentários; o endereço público /.netlify/functions/avaliacao mostra só médias.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { getStore } = require("@netlify/blobs");
const { resumir, CRITERIOS } = require("../netlify/functions/lib/avaliacao");

const SITE_ID = process.env.NETLIFY_SITE_ID || "f73a3482-8d01-470a-b11e-a3ab27ed493c"; // chatbotguia

function tokenDoCli() {
  if (process.env.NETLIFY_AUTH_TOKEN) return process.env.NETLIFY_AUTH_TOKEN;
  const candidatos = [
    path.join(process.env.APPDATA || "", "netlify", "Config", "config.json"),
    path.join(os.homedir(), "Library", "Preferences", "netlify", "config.json"),
    path.join(os.homedir(), ".config", "netlify", "config.json")
  ];
  for (const c of candidatos) {
    try {
      const cfg = JSON.parse(fs.readFileSync(c, "utf8"));
      const u = cfg.users && cfg.users[cfg.userId];
      if (u && u.auth && u.auth.token) return u.auth.token;
    } catch {}
  }
  throw new Error("Não achei o login do Netlify. Rode `netlify login` e tente de novo.");
}

(async () => {
  const loja = getStore({ name: "avaliacoes", siteID: SITE_ID, token: tokenDoCli() });
  const { blobs } = await loja.list({ prefix: "av-" });
  const lista = (await Promise.all(blobs.map((b) => loja.get(b.key, { type: "json" })))).filter(Boolean)
    .sort((a, b) => a.em.localeCompare(b.em));

  if (process.argv.includes("--csv")) {
    const esc = (s) => `"${String(s == null ? "" : s).replace(/"/g, '""')}"`;
    const linhas = [["data", ...Object.values(CRITERIOS), "perguntas feitas", "comentário"].map(esc).join(";")];
    for (const a of lista) linhas.push([a.em, ...Object.keys(CRITERIOS).map((k) => a.notas[k]), a.perguntas, a.comentario].map(esc).join(";"));
    fs.writeFileSync("avaliacoes.csv", "﻿" + linhas.join("\n"));
    return console.log(`avaliacoes.csv gerado com ${lista.length} avaliação(ões).`);
  }

  const r = resumir(lista);
  console.log(`\nAvaliações recebidas: ${r.total} (com comentário: ${r.comentarios})\n`);
  for (const c of Object.values(r.criterios)) {
    const barras = c.distribuicao.map((n, i) => `${i + 1}★ ${n}`).join("  ");
    console.log(`${c.nome.padEnd(26)} média ${c.media == null ? "-" : c.media.toFixed(2)}  (${c.respostas} notas)   ${barras}`);
  }
  const comentarios = lista.filter((a) => a.comentario);
  if (comentarios.length) {
    console.log("\nComentários:");
    for (const a of comentarios) console.log(`- ${a.em.slice(0, 10)}: ${a.comentario}`);
  }
})().catch((e) => { console.error("Falhou:", e.message); process.exit(1); });
