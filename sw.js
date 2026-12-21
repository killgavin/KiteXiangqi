// KiteXiangqi Service Worker：網路優先、失敗用快取，避免使用者卡在舊版。
// 改版時把 CACHE 版本號 +1，舊快取會在 activate 時清掉。
const CACHE = 'kite-xiangqi-v2';
const CORE = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './src/index.js',
  './src/ui/main.js',
  './src/ui/engine-worker.js',
  './src/ui/worker-protocol.js',
  './src/core/board.js',
  './src/core/game.js',
  './src/core/notation.js',
  './src/core/difficulty.js',
  './src/core/opening-book.js',
  './src/core/teaching.js',
  './src/engine/engine.js',
  './src/engine/vendor/wukong.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const fallback = await caches.match('./index.html');
          if (fallback) return fallback;
        }
        throw new Error('離線且無快取');
      }),
  );
});
