// Abre uma loja do Netlify Blobs do site publicado (chatbotguia) usando o
// login do Netlify CLI deste computador. Usado por `npm run avaliacoes` e
// `npm run uso`. Só quem tem acesso ao site no Netlify consegue ler.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { getStore } = require("@netlify/blobs");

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

const abrirLoja = (name) => getStore({ name, siteID: SITE_ID, token: tokenDoCli() });

async function lerTodos(loja, prefix) {
  const { blobs } = await loja.list({ prefix });
  const itens = [];
  // em lotes de 25 para não abrir centenas de conexões de uma vez
  for (let i = 0; i < blobs.length; i += 25) {
    itens.push(...await Promise.all(blobs.slice(i, i + 25).map((b) => loja.get(b.key, { type: "json" }).catch(() => null))));
  }
  return itens.filter(Boolean);
}

// --origem=banca  ->  "banca"
const argOrigem = () => { const a = process.argv.find((x) => x.startsWith("--origem=")); return a ? a.slice(9) : null; };

module.exports = { abrirLoja, lerTodos, argOrigem };
