import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/sw-template.js?raw";
import { copyText } from "../src/ui/common";

declare const __BUILD_ID__: string;

it("reports blocked clipboard access and removes the temporary copy field", async () => {
  const field = { style: {}, select: vi.fn(), remove: vi.fn() };
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Denied")) } });
  vi.stubGlobal("document", {
    createElement: () => field, body: { appendChild: vi.fn() },
    execCommand: vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true),
  });
  expect(await copyText("Test")).toBe(false);
  expect(await copyText("Test")).toBe(true);
  expect(field.remove).toHaveBeenCalledTimes(2);
});

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("serves the baked page on server outages and only handles this app's scope", async () => {
  const scope = "https://example.test/WoahList/";
  const prefix = "woahlist:" + scope + ":";
  const cache = { match: vi.fn(), put: vi.fn() };
  const storage = {
    keys: async () => [prefix + "old", prefix + "new", "wl-another-app"],
    delete: vi.fn(), open: async () => cache,
  };
  const self = Object.assign(new EventTarget(), { registration: { scope }, clients: { claim: vi.fn() } });
  const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
  new Function("self", "caches", "fetch", "__BUILD__", "__ASSETS__", "__PAGE__", worker)(self, storage, fetcher, "new", [], "offline page");
  const waits: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>) => waits.push(p);
  self.dispatchEvent(Object.assign(new Event("activate"), { waitUntil }));
  await Promise.all(waits);
  expect(storage.delete.mock.calls).toEqual([[prefix + "old"]]);
  const respondWith = vi.fn();
  const request = (url: string, mode: string) => self.dispatchEvent(Object.assign(new Event("fetch"), {
    request: { method: "GET", url, mode }, respondWith, waitUntil,
  }));
  request("https://example.test/another/assets/file.js", "cors");
  expect(respondWith).not.toHaveBeenCalled();
  request(scope, "navigate");
  expect(await (await respondWith.mock.lastCall![0]).text()).toBe("offline page");
  fetcher.mockResolvedValueOnce(new Response("script"));
  request(scope + "assets/current.js", "cors");
  expect(await (await respondWith.mock.lastCall![0]).text()).toBe("script");
  await Promise.all(waits);
  expect(cache.put).toHaveBeenCalledTimes(1);
  cache.match.mockRejectedValueOnce(new Error("Storage unavailable"));
  fetcher.mockResolvedValueOnce(new Response("network fallback"));
  request(scope + "assets/next.js", "cors");
  expect(await (await respondWith.mock.lastCall![0]).text()).toBe("network fallback");
});

it("cancels a pending automatic reload when a dialog opens and drops a stale update banner", async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("DEV", false);
  const classList = { add: vi.fn(), remove: vi.fn() };
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible", documentElement: { classList } });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {} });
  vi.stubGlobal("location", { reload: vi.fn() });
  const fetcher = vi.fn(async () => Response.json({ build: "other", version: "new" }));
  vi.stubGlobal("fetch", fetcher);
  const { app } = await import("../src/core/store");
  app.set({ boot: "ready" });
  (await import("../src/core/update")).startUpdates();
  await vi.advanceTimersByTimeAsync(50);
  expect(classList.add).toHaveBeenCalled();
  app.set({ modal: { type: "add" } });
  await vi.advanceTimersByTimeAsync(200);
  expect(classList.remove).toHaveBeenCalled();
  expect(location.reload).not.toHaveBeenCalled();
  expect(app.get().update).toBe("new");
  fetcher.mockResolvedValueOnce(Response.json({ build: __BUILD_ID__ }));
  doc.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(1);
  expect(app.get().update).toBeNull();
});

it("defers automatic updates while editing, and offers the button after a stale reload", async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("DEV", false);
  const doc = Object.assign(new EventTarget(), { visibilityState: "hidden", documentElement: { classList: { add: vi.fn() } } });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {} });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {} });
  vi.stubGlobal("location", { reload: vi.fn() });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ build: "other", version: "new" })));
  const { app } = await import("../src/core/store");
  app.set({ boot: "ready", modal: { type: "add" } });
  const updates = await import("../src/core/update");
  updates.startUpdates();
  await vi.advanceTimersByTimeAsync(500);
  expect(app.get().update).toBe("new");
  doc.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(500);
  expect(location.reload).not.toHaveBeenCalled();
  app.set({ modal: null });
  doc.visibilityState = "visible";
  let attempt = "";
  vi.stubGlobal("sessionStorage", { getItem: () => attempt, setItem: (_k: string, v: string) => { attempt = v; } });
  doc.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(500);
  expect(location.reload).toHaveBeenCalledTimes(1);
  vi.resetModules();
  // A background launch against a stale CDN page must also respect the retry guard.
  doc.visibilityState = "hidden";
  (await import("../src/core/store")).app.set({ boot: "ready" });
  (await import("../src/core/update")).startUpdates();
  await vi.advanceTimersByTimeAsync(500);
  expect(location.reload).toHaveBeenCalledTimes(1);
});

it("consumes a dismissed install prompt once and accepts a fresh browser prompt", async () => {
  vi.resetModules();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("navigator", { userAgent: "", platform: "" });
  const install = await import("../src/ui/install");
  install.initInstall();
  const prompt = vi.fn(async () => {});
  const offer = () => window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), {
    prompt, userChoice: Promise.resolve({ outcome: "dismissed" }),
  }));
  offer();
  await install.promptInstall();
  expect(install.canPromptInstall()).toBe(false);
  await install.promptInstall();
  expect(prompt).toHaveBeenCalledTimes(1);
  offer();
  expect(install.canPromptInstall()).toBe(true);
});

/** A service worker with pretend caches and network. */
function startWorker(assets: string[], network: (url: string, cache?: string) => Promise<Response>, saved: Record<string, string> = {}) {
  const scope = "https://example.test/WoahList/";
  const put = vi.fn();
  const storage = { keys: async () => [], delete: vi.fn(), open: async () => ({ match: vi.fn(), put }), match: async (u: string) => (u in saved ? new Response(saved[u]) : undefined) };
  const self = Object.assign(new EventTarget(), { registration: { scope }, clients: { claim: vi.fn() }, skipWaiting: vi.fn() });
  class Req { constructor(public url: string, public init?: { cache?: string }) {} }
  const fetcher = vi.fn((r: string | Req) => (typeof r === "string" ? network(r) : network(r.url, r.init?.cache)));
  new Function("self", "caches", "fetch", "Request", "__BUILD__", "__ASSETS__", "__PAGE__", worker)(self, storage, fetcher, Req, "new", assets, "saved page");
  const install = () => {
    let done: Promise<unknown> = Promise.resolve();
    self.dispatchEvent(Object.assign(new Event("install"), { waitUntil: (p: Promise<unknown>) => (done = p) }));
    return done;
  };
  const visit = (cache = "default") => {
    let page!: Promise<Response>;
    self.dispatchEvent(Object.assign(new Event("fetch"), { request: { method: "GET", url: scope, mode: "navigate", cache }, respondWith: (p: Promise<Response>) => (page = p), waitUntil() {} }));
    return page.then((r) => r.text());
  };
  return { self, fetcher, put, install, visit };
}

it("opens the saved page when the network is slow, but waits longer on a reload", async () => {
  vi.useFakeTimers();
  const slow = () => new Promise<Response>((r) => setTimeout(() => r(new Response("new page")), 3000));
  const w = startWorker([], slow);
  const first = w.visit();
  const again = w.visit("no-cache");
  await vi.advanceTimersByTimeAsync(700);
  expect(await first).toBe("saved page");
  await vi.advanceTimersByTimeAsync(2300);
  expect(await again).toBe("new page");
  expect(await startWorker([], async () => new Response("new page")).visit()).toBe("new page");
});

it("installs an update without downloading files it already has, and never accepts a web page as a file", async () => {
  const network = async (u: string) => new Response("net " + u);
  const w = startWorker(["assets/font-abc.woff2", "assets/app-def.js", "favicon.svg"], network, { "assets/font-abc.woff2": "saved font" });
  await w.install();
  expect(w.fetcher.mock.calls.map(([r]) => (typeof r === "string" ? r : r.url)).sort()).toEqual(["assets/app-def.js", "favicon.svg"]);
  expect(w.put).toHaveBeenCalledTimes(3);
  expect(w.self.skipWaiting).toHaveBeenCalled();
  const page = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
  const bad = startWorker(["assets/app-def.js"], page);
  await expect(bad.install()).rejects.toThrow("bad file");
  expect(bad.self.skipWaiting).not.toHaveBeenCalled();
});
