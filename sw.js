// Service worker : appli utilisable hors connexion (dernière liste consultée) + affiches en cache.
const VERSION = 'vt-v12';
const IMAGES = 'vt-images';
const COQUILLE = ['./', 'index.html', 'styles.css', 'app.js', 'config.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(COQUILLE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(cles => Promise.all(cles.filter(k => k !== VERSION && k !== IMAGES).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Affiches TMDB : le cache d'abord (elles ne changent jamais)
  if (url.hostname === 'image.tmdb.org') {
    e.respondWith(caches.open(IMAGES).then(async c => {
      const deja = await c.match(req);
      if (deja) return deja;
      const rep = await fetch(req);
      if (rep.ok || rep.type === 'opaque') c.put(req, rep.clone());
      return rep;
    }));
    return;
  }

  // Fichiers de l'appli : le réseau d'abord, en revérifiant auprès du serveur (sinon le navigateur garde
  // jusqu'à 10 min l'ancienne version que GitHub Pages autorise à mettre en cache), le cache si hors ligne
  if (url.origin === location.origin || url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(rep => {
      if (rep.ok) { const copie = rep.clone(); caches.open(VERSION).then(c => c.put(req, copie)); }
      return rep;
    }).catch(() => caches.match(req, { ignoreSearch: true })));
  }
});
