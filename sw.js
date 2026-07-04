// Service Worker simples do "Guia de Sabará"
// Faz cache do "app shell" para o app abrir rápido e funcionar offline
// (a resposta da IA continua exigindo internet, pois depende da API do Gemini).

const CACHE_NAME = "guia-sabara-v1";
const ASSETS = [
  "./index.html",
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  // Não cacheia chamadas à API do Gemini — só o app shell
  if (event.request.url.includes("generativelanguage.googleapis.com")) {
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
