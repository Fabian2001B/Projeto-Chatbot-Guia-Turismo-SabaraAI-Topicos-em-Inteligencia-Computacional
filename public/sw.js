// Service Worker do "Guia de Sabará".
// - HTML/navegação: rede primeiro (usuário sempre pega a versão nova do app
//   quando online), cache só como reserva offline. Antes era cache primeiro
//   com versão fixa, o que podia deixar quem já instalou preso num
//   index.html antigo.
// - Ícones/manifest: cache com atualização em segundo plano.
// - A API do chat (/.netlify/functions/...) nunca é cacheada.
// Ao mudar este arquivo ou os assets, incremente CACHE_VERSION.

const CACHE_VERSION = "v2";
const CACHE_NAME = `guia-sabara-${CACHE_VERSION}`;
const ASSETS = ["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("guia-sabara-") && k !== CACHE_NAME).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/.netlify/")) return;

  if (req.mode === "navigate" || url.pathname.endsWith(".html")) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          return resp;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match("./index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((resp) => {
          if (resp.ok) { const copy = resp.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copy)); }
          return resp;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
