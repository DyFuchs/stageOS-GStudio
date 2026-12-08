/**
 * STAGE//OS — Offline-First Service Worker (PWA)
 *
 * Strategy:
 * - Precache core app shell on install for reliable offline startup in venues/backstage.
 * - Network-First with cache fallback for HTML navigations.
 * - Stale-While-Revalidate for same-origin static JS/CSS/icons.
 * - Strict Network-Only pass-through for /api/*, WebSockets, and Firebase cloud endpoints.
 */

const CACHE_VERSION = "stageos-shell-v1";
const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/manifest.json",
  "/styles/theme.css",
  "/styles/mobile.css",
  "/styles/overview-modular.css",
  "/styles/notifications.css",
  "/styles/chat-fixes.css",
  "/styles/context-menu.css",
  "/js/app.js",
  "/js/store.js",
  "/js/utils/dompurify.min.js",
  "/js/utils/marked.min.js",
  "/icons/icon.svg",
  "/icons/pwa-192x192.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Never intercept cross-origin APIs (Firebase, Shotgun, Google Auth, GitHub) or local API routes
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) return;

  // Navigation requests: Network-First with cached shell fallback
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_VERSION).then((c) => c.put("/index.html", copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match("/index.html"))
    );
    return;
  }

  // Same-origin static assets: Stale-While-Revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((resp) => {
          if (resp && resp.ok && resp.type === "basic") {
            const copy = resp.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
