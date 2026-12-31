/* EA FC 27 Fantasy Draft — Image-Only CacheFirst Service Worker
 * - НИКОГДА не кэширует index.html, JS/CSS бандлы, /version.json, /sw.js, /socket.io и /api/db/* (строго мимо SW).
 * - Кэширует ТОЛЬКО картинки: /api/img?... и статичные рамки/иконки (/shells/*.webp, /assets/*.webp|png, /cards/*).
 * - Автоочистка LRU при превышении 2000 записей.
 */

const IMG_CACHE_NAME = 'fc27-img-cache-v1';
const MAX_CACHE_ENTRIES = 2000;
const TRIM_BATCH_SIZE = 160;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('fc27-img-cache-') && key !== IMG_CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isCacheableImageRequest(request) {
  if (!request || request.method !== 'GET') return false;
  // Навигация (HTML) и скрипты/стили строго обходят Service Worker
  if (
    request.mode === 'navigate' ||
    request.destination === 'document' ||
    request.destination === 'script' ||
    request.destination === 'style' ||
    request.destination === 'worker'
  ) {
    return false;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;

  const pathname = url.pathname;
  // Никогда не трогаем version.json, sw.js, сокеты и API БД
  if (
    pathname.endsWith('/version.json') ||
    pathname.endsWith('/sw.js') ||
    pathname.endsWith('.html') ||
    pathname.endsWith('.js') ||
    pathname.endsWith('.mjs') ||
    pathname.endsWith('.css') ||
    pathname.endsWith('.json') ||
    pathname.startsWith('/socket.io/') ||
    pathname.startsWith('/api/db/') ||
    pathname === '/health'
  ) {
    return false;
  }

  // 1. Все запросы через наш WebP image-proxy (/api/img?u=...&w=...)
  if (pathname === '/api/img' && url.searchParams.has('u')) {
    return true;
  }

  // 2. Статичные рамки карт (/shells/*.webp) и статичные картинки того же домена
  if (url.origin === self.location.origin) {
    if (/\/(?:shells|cards)\/[^/]+\.(?:webp|png|jpe?g|avif|svg)$/i.test(pathname)) {
      return true;
    }
    if (/\/assets\/[^/]+\.(?:webp|png|jpe?g|avif)$/i.test(pathname)) {
      return true;
    }
  }

  return false;
}

async function trimCacheLru(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_CACHE_ENTRIES) return;
    const toRemove = Math.max(TRIM_BATCH_SIZE, keys.length - MAX_CACHE_ENTRIES);
    const slice = keys.slice(0, toRemove);
    await Promise.all(slice.map((req) => cache.delete(req)));
  } catch {
    // ignore trim errors
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isCacheableImageRequest(request)) {
    return;
  }

  event.respondWith(
    (async () => {
      let cache = null;
      try {
        cache = await caches.open(IMG_CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
      } catch {
        // Fallback напрямую в сеть при ошибке Cache Storage
      }

      const networkResponse = await fetch(request);
      if (cache && networkResponse && networkResponse.status === 200) {
        const cacheControl = (networkResponse.headers.get('cache-control') || '').toLowerCase();
        if (!cacheControl.includes('no-store')) {
          const clone = networkResponse.clone();
          event.waitUntil(
            cache
              .put(request, clone)
              .then(() => trimCacheLru(cache))
              .catch(() => undefined),
          );
        }
      }
      return networkResponse;
    })(),
  );
});
