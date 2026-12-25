// WoahList service worker (generated at build from src/sw-template.js).
// Online: pages come from the network, so a new deploy shows up on the next launch.
// Slow or offline: the page and files this worker installed together (always a matching set).
// Built files have new names every build, so serving them from cache first is safe.
const BUILD = __BUILD__;
const ASSETS = __ASSETS__;
// The page is baked in at build time, so the offline page always matches this worker's files.
const PAGE_HTML = __PAGE__;
const PREFIX = "woahlist:" + self.registration.scope + ":";
const CACHE = PREFIX + BUILD;
// A slow network may hold up the page this long. Then the saved page opens, and the app's own update check does the rest.
const PATIENCE = 700;
const PATIENCE_RELOAD = 6000;

const usable = (res) => res.ok && !(res.headers.get("content-type") || "").includes("text/html");

/** Files in assets/ have a new name whenever they change, so a copy this browser already has is as good as a new one. */
async function getFile(u) {
  if (u.startsWith("assets/")) {
    const saved = await caches.match(u, { ignoreVary: true }).catch(() => undefined);
    if (saved) return saved;
    const res = await fetch(u).catch(() => undefined);
    if (res && usable(res)) return res;
  }
  // "reload" skips the browser's HTTP cache.
  const res = await fetch(new Request(u, { cache: "reload" }));
  if (!usable(res)) throw new Error("WoahList: bad file " + u);
  return res;
}

self.addEventListener("install", (event) => {
  // If any file is missing or wrong (a newer deploy already replaced
  // this one), the install fails and the previous version simply stays in charge.
  event.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await Promise.all(
        ASSETS.map(async (u) => cache.put(u, await getFile(u))),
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
    const saved = () => new Response(PAGE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    const online = fetch(req, { cache: "no-cache" }).then((res) => (res.status >= 500 ? saved() : res), saved);
    // A reload means someone (or the update check) wants the newest page, so give it more time.
    const wait = req.cache === "no-cache" || req.cache === "reload" ? PATIENCE_RELOAD : PATIENCE;
    event.respondWith(Promise.race([online, new Promise((r) => setTimeout(() => r(saved()), wait))]));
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
            if (usable(res) && url.pathname.includes("/assets/")) {
              const copy = res.clone();
              event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}));
            }
            return res;
          }),
      ),
  );
});
