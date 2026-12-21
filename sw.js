/**
 * Dungeon PWA Service Worker
 * - ソロプレイのオフライン動作をサポート（コア資産をプリキャッシュ）
 * - バージョン更新時は古いキャッシュを自動破棄し、オンライン時は常に最新の index.html を優先取得
 * - クロスオリジン（PeerJS / WebRTC / CDN）は干渉せずそのまま通過
 */

const SW_VERSION = '1.1.4';
const SW_CACHE_REV = '2';
const CACHE_PREFIX = 'dungeon-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}v${SW_VERSION}-r${SW_CACHE_REV}`;

const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  `./css/style.css?v=${SW_VERSION}`,
  `./js/app.js?v=${SW_VERSION}`,
  `./js/data.js?v=${SW_VERSION}`,
  `./js/battle.js?v=${SW_VERSION}`,
  `./js/storage.js?v=${SW_VERSION}`,
  `./js/network.js?v=${SW_VERSION}`,
  `./js/audio.js?v=${SW_VERSION}`,
  `./js/emojis.js?v=${SW_VERSION}`,
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event?.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!request || request.method !== 'GET') return;

  let reqUrl;
  try {
    reqUrl = new URL(request.url);
  } catch (_) {
    return;
  }

  if (reqUrl.protocol !== 'http:' && reqUrl.protocol !== 'https:') return;
  if (reqUrl.origin !== self.location.origin) return;
  if (reqUrl.pathname.endsWith('/sw.js')) return;

  // ページ遷移（?room=... 招待URL含む）はオンライン優先・オフライン時はキャッシュ済み index.html へフォールバック
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cachedIndex = await caches.match('./index.html');
          if (cachedIndex) return cachedIndex;
          const cachedRoot = await caches.match('./');
          if (cachedRoot) return cachedRoot;
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
    );
    return;
  }

  // 現バージョン固定クエリ付き資産（?v=SW_VERSION）もオンライン優先（ETag再検証＋キャッシュ更新）・オフライン時はキャッシュから即起動
  if (reqUrl.searchParams.get('v') === SW_VERSION) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const res = await fetch(request, { cache: 'no-cache' });
          if (res && res.ok) {
            cache.put(request, res.clone()).catch(() => {});
            return res;
          }
        } catch (_) {}
        const cached = await cache.match(request);
        if (cached) return cached;
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
    );
    return;
  }

  // その他同一オリジン資産（アイコン・マニフェスト・新バージョン移行直後の資産等）はネットワーク優先＋キャッシュフォールバック
  event.respondWith(
    fetch(request, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
  );
});
