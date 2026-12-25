// À CHAQUE NOUVELLE VERSION : augmente ce numéro (1, 2, 3…).
// C'est ce changement qui prévient l'iPhone qu'il y a du nouveau.
const VERSION = '1';

const PREFIX = 'kip-euro-';
const CACHE = PREFIX + VERSION;
const FILES = [
  './', 'index.html', 'style.css', 'core.js', 'app.js', 'manifest.webmanifest',
  'apple-touch-icon.png', 'icon-192.png', 'icon-512.png',
];

self.addEventListener('install', (event) => {
  // « reload » : on prend les vrais fichiers en ligne, pas une copie du navigateur.
  // Si un seul fichier manque, l'installation échoue et l'ancienne version reste.
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      // Ne toucher qu'à nos caches : l'adresse github.io est commune à tous tes projets.
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'activate') self.skipWaiting();
  if (event.data === 'version') event.ports[0].postMessage(VERSION);
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Le taux de change passe toujours par le réseau : jamais mis en cache ici.
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return (await cache.match(request, { ignoreSearch: true })) || fetch(request);
  })());
});
