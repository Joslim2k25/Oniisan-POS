// Oniisan POS – offline support.
// Pages (POS, Kitchen): always try the internet first so updates arrive right away; if there is no internet,
// open the last saved copy. Libraries and images: saved copy first. Database calls (supabase.co) are never touched.
const CACHE = 'oniisan-pos-v1';
const PAGES = ['/', '/kitchen.html'];
const ASSETS = [
  '/call.js?v=4', '/manifest.webmanifest', '/img/logo.jpg', '/img/pos-icon-192.png', '/img/pos-icon-512.png',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
  'https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js',
  'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js'
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all([...PAGES, ...ASSETS].map(u => c.add(new Request(u, {cache: 'reload'})).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
function pageKey(url) {
  const p = url.pathname;
  if (p === '/' || p === '/index.html') return '/';
  if (p === '/kitchen.html' || p === '/kitchen') return '/kitchen.html';
  return null;
}
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('supabase.co') || url.hostname.endsWith('supabase.in')) return; // live data only
  const key = url.origin === self.location.origin ? pageKey(url) : null;
  if (req.mode === 'navigate' || key) {
    if (!key) return; // other pages (website, voucher…) behave normally
    e.respondWith((async () => {
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
        const res = await fetch(req, {signal: ctl.signal, cache: 'no-store'}); clearTimeout(t);
        if (res && res.ok) { const c = await caches.open(CACHE); c.put(key, res.clone()); }
        return res;
      } catch (err) {
        const hit = await caches.match(key);
        if (hit) return hit;
        return new Response('<h2 style="font-family:sans-serif;padding:24px">Walang internet at wala pang naka-save na kopya ng POS sa tablet na ito. Buksan muna ang POS habang may internet.</h2>', {headers: {'content-type': 'text/html; charset=utf-8'}});
      }
    })());
    return;
  }
  const cacheable = (url.origin === self.location.origin && (url.pathname.startsWith('/img/') || url.pathname.endsWith('.js') || url.pathname.endsWith('.webmanifest'))) || url.hostname === 'cdn.jsdelivr.net';
  if (!cacheable) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req);
    const net = fetch(req).then(res => { if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone()); return res; }).catch(() => null);
    return hit || (await net) || new Response('', {status: 504});
  })());
});
