// Auto-update. Every push to main redeploys the site; installed apps notice within minutes and swap in
// the new version on their own (right away at launch, or the next time the window is hidden).
import { app, toast } from "./store";

declare const __APP_VERSION__: string;
declare const __BUILD_ID__: string;

export const VERSION = __APP_VERSION__;
const BUILD = __BUILD_ID__;
const BASE = import.meta.env.BASE_URL;
const bootAt = Date.now();
let reloading = false;

function busy() {
  const s = app.get();
  return s.stream || s.viewing || s.voice || s.modal || s.boot !== "ready";
}

function reloadNow(automatic = false) {
  if (reloading) return;
  reloading = true;
  document.documentElement.classList.add("is-reloading");
  setTimeout(() => {
    if (automatic && busy()) {
      reloading = false;
      document.documentElement.classList.remove("is-reloading");
      return;
    }
    location.reload();
  }, 180);
}

export function applyUpdate() {
  reloadNow();
}

let latestCheck = 0;
async function check() {
  if (reloading || !navigator.onLine) return;
  const request = ++latestCheck;
  try {
    const res = await fetch(`${BASE}version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const v = (await res.json()) as { version?: string; build?: string };
    if (request !== latestCheck || reloading || !v.build) return;
    if (v.build === BUILD) return app.set({ update: null });
    // Fresh launch: just swap before anyone gets into anything. Never interrupt a live stream.
    app.set({ update: v.version ?? "new" });
    if (busy()) return;
    if (Date.now() - bootAt < 8000) {
      // A CDN can serve the old page alongside a new version.json for several launches.
      const attempt = BUILD + "/" + v.build;
      try {
        if (sessionStorage.getItem("wl:update-attempt") !== attempt) {
          sessionStorage.setItem("wl:update-attempt", attempt);
          return reloadNow(true);
        }
      } catch { /* Show the update button when storage is unavailable. */ }
      return;
    }
    if (document.visibilityState === "hidden") return reloadNow(true);
  } catch {
    /* offline or blocked; try later */
  }
}

export function startUpdates() {
  if (import.meta.env.DEV) return;
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE }).catch(() => {});
  }
  void check();
  setInterval(check, 5 * 60_000);
  document.addEventListener("visibilitychange", () => {
    const s = app.get();
    if (document.visibilityState === "hidden" && s.update && !busy()) reloadNow(true);
    else if (document.visibilityState === "visible") void check();
  });

  // Tell people what changed after an update landed.
  try {
    const seen = localStorage.getItem("wl:version");
    localStorage.setItem("wl:version", VERSION);
    if (seen && seen !== VERSION) {
      setTimeout(async () => {
        const note = await import("./changelog").then((m) => m.CHANGELOG.find((c) => c.version === VERSION)?.notes[0], () => undefined);
        toast(`Updated to v${VERSION}${note ? ` · ${note}` : ""}`, { kind: "ok", ms: 7000 });
      }, 1200);
    }
  } catch {
    /* storage blocked */
  }
}
