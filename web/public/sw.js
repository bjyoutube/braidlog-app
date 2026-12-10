/**
 * Braidlog service worker: an offline-capable app shell.
 *
 * - Navigation is network-first and falls back to the cached shell ("/"), which is an HTML
 *   document. A failed JS/CSS request must never receive that HTML (the old worker did, and the
 *   browser then tried to execute index.html as a module).
 * - Content-hashed build output under /assets/ and /viewer/ is cache-first and kept for a year.
 * - Other same-origin static files use stale-while-revalidate.
 * - /api/ is never intercepted: a note body is private data with its own cache in the app.
 */
const VERSION = "v5";
const SHELL_CACHE = `braidlog-shell-${VERSION}`;
const RUNTIME_CACHE = `braidlog-runtime-${VERSION}`;
const SHELL_URLS = ["/", "/manifest.webmanifest"];
const STATIC_FILE_RE = /\.(?:css|js|mjs|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|webmanifest)$/i;
/** Old hashed assets must not pile up forever in the runtime cache across deploys. */
const RUNTIME_LIMIT = 120;

self.addEventListener("install", (event) => {
  // The install fails (and the previous worker stays in charge) when the shell itself cannot be
  // cached. A half-installed worker that activates and deletes the last good cache is worse than
  // an old worker: offline would then show a blank page.
  event.waitUntil(precacheShell());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE && /^braidlog-(shell|runtime)-/.test(key))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  // One unreachable URL must not fail the whole install.
  await Promise.all(SHELL_URLS.map((url) => cache.add(url).catch(() => null)));
  const shell = await cache.match("/");
  if (!shell) throw new Error("shell_not_cached");
  // The shell's hashed entry files are what make it usable offline. A browser that installs the
  // worker after the first paint never fetched them through it, so cache them from the HTML.
  const html = await shell.clone().text();
  const refs = new Set();
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) refs.add(match[1]);
  await Promise.all([...refs].map((ref) => cache.add(ref).catch(() => null)));
}

function isCacheable(response) {
  // Only a real, complete, same-origin answer is worth keeping.
  return Boolean(response) && response.ok && response.type === "basic" && !response.redirected;
}

async function trimRuntime(cache) {
  const keys = await cache.keys();
  if (keys.length <= RUNTIME_LIMIT) return;
  // Cache.keys() is insertion order: drop the oldest entries first.
  await Promise.all(keys.slice(0, keys.length - RUNTIME_LIMIT).map((request) => cache.delete(request))).catch(
    () => null,
  );
}

async function networkFirstNavigation(event) {
  try {
    const response = await fetch(event.request);
    // A 5xx is not a page the reader can use either: fall back to the shell, as when offline.
    if (response.ok || response.status < 500) return response;
  } catch {
    // offline: the cached shell below
  }
  const cached = (await caches.match("/", { cacheName: SHELL_CACHE })) || (await caches.match("/"));
  return cached || Response.error();
}

async function cacheFirstAsset(event) {
  const runtime = await caches.open(RUNTIME_CACHE);
  // The shell pre-caches its entry files into SHELL_CACHE; checking only the runtime cache made
  // an installed worker fail to serve exactly the files it had already stored.
  const cached = (await runtime.match(event.request)) || (await caches.match(event.request));
  if (cached) return cached;
  try {
    const response = await fetch(event.request);
    if (isCacheable(response)) {
      event.waitUntil(runtime.put(event.request, response.clone()).then(() => trimRuntime(runtime)).catch(() => null));
    }
    return response;
  } catch {
    return Response.error();
  }
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = (await cache.match(event.request)) || (await caches.match(event.request));
  const network = fetch(event.request)
    .then(async (response) => {
      if (isCacheable(response)) {
        await cache.put(event.request, response.clone()).catch(() => null);
        await trimRuntime(cache);
      }
      return response;
    })
    .catch(() => cached || Response.error());
  // The revalidation belongs to this event's lifetime even when the cached copy answers.
  event.waitUntil(network);
  return cached || network;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/sw.js") return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(event));
    return;
  }
  // The 3D graph stage is a fixed URL that changes with every deploy (the app asks for it with the
  // build id as a query). Left to stale-while-revalidate it would draw yesterday's stage on the
  // first visit after a release, so it stays out of the worker entirely.
  if (url.pathname.startsWith("/graph3d/")) return;
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/viewer/")) {
    event.respondWith(cacheFirstAsset(event));
    return;
  }
  if (STATIC_FILE_RE.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(event));
  }
});
