import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/sw-template.js?raw";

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
