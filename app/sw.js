/* StudyNote Offline-First Service Worker (Path-Scoped Cache Cleanup) */
const CACHE_VERSION = "v1.7.2-20261231";
const SCOPE_PATH = new URL(self.registration.scope).pathname;
const SCOPE_PREFIX = `studynote-shell:${SCOPE_PATH}:`;
const CACHE_NAME = `${SCOPE_PREFIX}${CACHE_VERSION}`;

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./styles/main.css",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-192.svg",
  "./icons/icon-512.svg",
  "./icons/sprite.svg",
  "./js/constants.js",
  "./js/mock_exam.js",
  "./js/pack_parser.js",
  "./js/db.js",
  "./js/guard.js",
  "./js/zip_reader.js",
  "./js/math_renderer.js",
  "./js/engine.js",
  "./js/backup.js",
  "./js/past_exam.js",
  "./js/concepts.js",
  "./js/app.js",
];

const OPTIONAL_VENDOR_ASSETS = [
  "./vendor/jszip.min.js",
  "./vendor/katex/katex.min.js",
  "./vendor/katex/katex.min.css",
  "./vendor/katex/fonts/KaTeX_Main-Regular.woff2",
  "./vendor/katex/fonts/KaTeX_Main-Bold.woff2",
  "./vendor/katex/fonts/KaTeX_Math-Italic.woff2",
  "./vendor/katex/fonts/KaTeX_Size1-Regular.woff2",
  "./vendor/katex/fonts/KaTeX_Size2-Regular.woff2",
  "./vendor/katex/fonts/KaTeX_AMS-Regular.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(
        CORE_ASSETS.map(async (url) => {
          const req = new Request(url, { cache: "reload" });
          const res = await fetch(req);
          if (!res.ok) throw new Error(`SW precache failed (${res.status}): ${url}`);
          await cache.put(url, res);
        })
      );
      // Precache optional local vendor JS + CSS + core KaTeX fonts if placed locally
      for (const url of OPTIONAL_VENDOR_ASSETS) {
        try {
          const res = await fetch(url);
          if (res.ok) {
            await cache.put(url, res);
          }
        } catch {
          // Optional local vendor not placed yet; built-in offline fallbacks will be used
        }
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      // Only delete older cache versions belonging to THIS app's installation scope prefix
      await Promise.all(
        keys
          .filter((k) => k.startsWith(SCOPE_PREFIX) && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CHECK_OFFLINE_READY") {
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        const checks = await Promise.all(CORE_ASSETS.map((url) => cache.match(url)));
        const missing = CORE_ASSETS.filter((_, i) => !checks[i]);
        event.ports[0]?.postMessage({
          ready: missing.length === 0,
          missingCount: missing.length,
          cacheName: CACHE_NAME,
        });
      })
      .catch(() => {
        event.ports[0]?.postMessage({ ready: false, missingCount: CORE_ASSETS.length, cacheName: CACHE_NAME });
      });
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      if (cached) return cached;

      try {
        const netRes = await fetch(req);
        if (netRes && netRes.ok && url.pathname.includes("/vendor/")) {
          cache.put(req, netRes.clone());
        }
        return netRes;
      } catch {
        if (req.mode === "navigate") {
          const fallback = await cache.match("./index.html");
          if (fallback) return fallback;
        }
        return new Response("오프라인 상태입니다.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
    })()
  );
});
