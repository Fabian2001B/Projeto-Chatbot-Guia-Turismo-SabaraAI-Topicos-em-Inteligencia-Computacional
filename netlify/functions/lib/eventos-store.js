// Base temporária de eventos no Netlify Blobs (armazenamento do próprio
// Netlify, sem banco de dados). Um único registro JSON:
//   { atualizado_em, eventos: [...] }
// O chat lê com cache de 10 minutos; se o Blobs não estiver disponível
// (testes, dev sem login), o chat simplesmente segue sem eventos.

const STORE = "eventos-sabara", KEY = "lista";
const CACHE_MS = 10 * 60 * 1000;
let cache = { em: 0, valor: null };

function abrir(event) {
  const { getStore, connectLambda } = require("@netlify/blobs");
  if (event && event.blobs) connectLambda(event);
  return getStore(STORE);
}

async function lerEventos(event, { semCache = false } = {}) {
  if (!semCache && cache.valor && Date.now() - cache.em < CACHE_MS) return cache.valor;
  try {
    const valor = (await Promise.race([
      abrir(event).get(KEY, { type: "json" }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 1500))
    ])) || { atualizado_em: null, eventos: [] };
    cache = { em: Date.now(), valor };
    return valor;
  } catch (e) {
    console.warn("[eventos] não consegui ler a base temporária:", e.message);
    return cache.valor || { atualizado_em: null, eventos: [] };
  }
}

async function salvarEventos(event, valor) {
  await abrir(event).setJSON(KEY, valor);
  cache = { em: Date.now(), valor };
}

module.exports = { lerEventos, salvarEventos, STORE, KEY };
