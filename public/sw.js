// Lets WindowSeat open without a connection. Data and script addresses change when their content does,
// so anything already stored under the same address is still right and is served first.
const APP = "app-v1";
const DATA = "data-v1";
const TILES = "tiles-v1";
const TILE_HOST = "https://s3.amazonaws.com/elevation-tiles-prod/";
const NAVIGATION_TIMEOUT_MS = 4000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const key of await caches.keys()) if (![APP, DATA, TILES].includes(key)) await caches.delete(key);
  await self.clients.claim();
})()));

// Both workers start from one script and find their own code through the part of the address after "#". A stored
// response remembers the full address it was fetched from, so without this one worker would run the other's code.
const nameless = (res) => new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });

async function stored(request, name, keep) {
  const cache = await caches.open(name);
  const hit = await cache.match(request);
  if (hit) return request.destination === "worker" ? nameless(hit) : hit;
  try {
    const res = await fetch(request);
    if (res.ok && keep) await cache.put(request, res.clone()).catch(() => {}); // storage may be full
    return res;
  } catch (e) {
    // Offline after an update: an older version of the same file beats nothing.
    const older = await cache.match(request, { ignoreSearch: true });
    if (older) return older;
    throw e;
  }
}

async function page(request) {
  const cache = await caches.open(APP);
  try {
    const res = await fetch(request, { signal: AbortSignal.timeout(NAVIGATION_TIMEOUT_MS) });
    // Every flight is the same page; the query is read in the browser.
    if (res.ok) await cache.put("/", res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match("/");
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (request.url.startsWith(TILE_HOST)) return e.respondWith(stored(request, TILES, false));
  if (url.origin !== location.origin) return;
  if (request.mode === "navigate") {
    if (url.pathname === "/") e.respondWith(page(request));
  } else if (url.pathname.startsWith("/data/")) e.respondWith(stored(request, DATA, true));
  else if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/vendor/")) e.respondWith(stored(request, APP, true));
});
