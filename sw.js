// 離線快取：本站檔案 stale-while-revalidate；Tesseract（CDN）cache-first。
// 改版時把 VERSION 加一，舊快取會在 activate 時清掉。
const VERSION = 'v4';
const APP_CACHE = 'lsh-app-' + VERSION;
const CDN_CACHE = 'lsh-cdn-' + VERSION;
const APP_FILES = ['./', './index.html', './core.js', './manifest.webmanifest', './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];
const CDN_HOSTS = ['cdn.jsdelivr.net', 'tessdata.projectnaptha.com', 'unpkg.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('lsh-') && k !== APP_CACHE && k !== CDN_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith(
      caches.open(CDN_CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok || res.type === 'opaque') c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // 帶 ?t= 的捷徑網址也要能離線打開 → 導覽請求一律對應 index.html
  const key = req.mode === 'navigate' ? './index.html' : req;
  e.respondWith(
    caches.open(APP_CACHE).then((c) => c.match(key, { ignoreSearch: true }).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res.ok) c.put(key, res.clone());
        return res;
      }).catch(() => hit);
      if (hit) e.waitUntil(net);
      return hit || net;
    }))
  );
});
