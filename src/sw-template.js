// WoahList service worker (generated at build from src/sw-template.js).
// Online: pages always come from the network, so a new deploy shows up on the next launch.
// Offline: the page and files this worker installed together (always a matching set).
// Built files have new names every build, so serving them from cache first is safe.
const BUILD = __BUILD__;
const ASSETS = __ASSETS__;
// The page is baked in at build time, so the offline page always matches this worker's files.
const PAGE_HTML = __PAGE__;
const PREFIX = "woahlist:" + self.registration.scope + ":";
const CACHE = PREFIX + BUILD;

self.addEventListener("install", (event) => {
  // "reload" skips the browser's HTTP cache. If any file is missing or wrong (a newer deploy already replaced
  // this one), the install fails and the previous version simply stays in charge.
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await Promise.all(
        ASSETS.map(async (u) => {
          const res = await fetch(new Request(u, { cache: "reload" }));
          const type = res.headers.get("content-type") || "";
          if (!res.ok || type.includes("text/html")) throw new Error("WoahList: bad file " + u);
          await cache.put(u, res);
        }),
      );
      await self.skipWaiting();
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!url.href.startsWith(self.registration.scope)) return;
  if (url.pathname.endsWith("/version.json") || url.pathname.endsWith("/sw.js")) return;

  if (req.mode === "navigate") {
    const offline = () => new Response(PAGE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    event.respondWith(fetch(req, { cache: "no-cache" }).then((res) => res.status >= 500 ? offline() : res, offline));
    return;
  }

  event.respondWith(
    caches
      .open(CACHE)
      .then((c) => c.match(req, { ignoreVary: true }))
      .catch(() => undefined)
      .then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok && url.pathname.includes("/assets/") && !(res.headers.get("content-type") || "").includes("text/html")) {
              const copy = res.clone();
              event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}));
            }
            return res;
          }),
      ),
  );
});
