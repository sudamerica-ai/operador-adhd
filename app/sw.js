// Service worker mínimo: cachea el shell para que abra offline.
// NO cachea llamadas al backend (/chat, /tts) — siempre van a la red.
const CACHE = "operador-v1";
const SHELL = ["./", "./index.html", "./manifest.json", "./icons/icon-192.png", "./icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // No interceptar el backend ni POSTs.
  if (e.request.method !== "GET" || url.pathname.endsWith("/chat") || url.pathname.endsWith("/tts")) return;
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
