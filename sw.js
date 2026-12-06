// Neige Sud : cache de l'appli et des dernières prévisions pour l'usage hors réseau
const SHELL = 'neige-shell-v2';
const DATA = 'neige-data-v1';
const FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

const norm = u => {
  const x = new URL(u);
  ['start_date', 'end_date'].forEach(p => x.searchParams.delete(p));
  x.searchParams.sort();
  return x.toString();
};

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== DATA).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Prévisions météo : réseau d'abord, dernière réponse en secours
  if (url.hostname === 'api.open-meteo.com') {
    e.respondWith((async () => {
      const cache = await caches.open(DATA);
      try {
        const res = await fetch(req);
        if (res.ok) {
          const body = await res.clone().blob();
          const h = new Headers({ 'content-type': 'application/json', 'x-sw-time': String(Date.now()) });
          await cache.put(req, new Response(body, { status: 200, headers: h }));
          const keys = await cache.keys();
          for (const old of keys.slice(0, Math.max(0, keys.length - 40))) await cache.delete(old);
        }
        return res;
      } catch (err) {
        let hit = await cache.match(req);
        if (!hit) {
          // même station, autres dates : on reprend la dernière prévision enregistrée
          const k = norm(req.url); let bt = 0;
          for (const r of await cache.keys()) {
            if (norm(r.url) !== k) continue;
            const m = await cache.match(r); const t = Number(m.headers.get('x-sw-time')) || 0;
            if (t > bt) { bt = t; hit = m; }
          }
        }
        if (!hit) throw err;
        const h = new Headers(hit.headers);
        h.set('x-sw-cache', '1');
        return new Response(await hit.blob(), { status: 200, headers: h });
      }
    })());
    return;
  }

  // Fichiers de l'appli : réseau d'abord (pour recevoir les mises à jour), cache sinon
  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(req).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req).then(r => r || caches.match('./index.html')))
    );
  }
});
