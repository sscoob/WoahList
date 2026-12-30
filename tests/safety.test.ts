import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import { exportAllRoomsJson, exportRoomJson } from "../src/core/export";
import { extractPersonalBackup, planImport } from "../src/core/import";
import type { Event as RelayEvent } from "../src/core/relay";
import type { Winner } from "../src/core/model";

const relayMock = vi.hoisted(() => ({
  publish: vi.fn(async (_ev: RelayEvent) => true),
  publishCount: vi.fn(async (_ev: RelayEvent) => ({ acks: 5, total: 7 })),
}));
vi.mock("../src/core/relay", async (original) => ({
  ...await original<typeof import("../src/core/relay")>(),
  warmUp() {},
  relayStatus: () => ({ connected: 5, total: 7 }),
  publish: relayMock.publish,
  publishCount: relayMock.publishCount,
  subscribe: () => () => {},
}));

const A = "a".repeat(64);
const B = "b".repeat(64);

describe("data safety & backup hardening", () => {
  it("rejects far-future poisoned register timestamps while accepting normal clocks", () => {
    const now = Date.now();
    const out = sanitizeRegs(
      {
        "i:good1": { v: { title: "Safe", kind: "movie", by: A, at: now }, t: now + 3600_000 },
        "i:evil1": { v: { title: "Future Bomb", kind: "movie", by: A, at: now }, t: now + 30 * 86400_000 },
        "i:evil2": { v: { title: "Max T Bomb", kind: "movie", by: A, at: now }, t: 1e13 },
      },
      A,
    );
    expect(Object.keys(out)).toEqual(["i:good1"]);
  });

  it("exposes removed items in deriveView so nothing is truly lost", () => {
    const win = new Map<string, Winner>();
    putWinner(win, "i:mv01", { title: "Inception", kind: "movie", by: A, at: 10 }, 10, A);
    putWinner(win, "d:mv01", true, 50, B);
    putWinner(win, "i:mv02", { title: "Dune", kind: "movie", by: A, at: 20 }, 20, A);
    const view = deriveView(win);
    expect(view.items.map((i) => i.title)).toEqual(["Dune"]);
    expect(view.removed).toEqual([{ id: "mv01", title: "Inception", by: B, at: 50, shelf: "watch" }]);
  });

  it("exports mins and extracts only the current user's own ratings and takes from JSON backups", () => {
    const win = new Map<string, Winner>();
    putWinner(win, `m:${A}`, { name: "Scoob", color: 0 }, 1, A);
    putWinner(win, `m:${B}`, { name: "Friend", color: 1 }, 1, B);
    putWinner(win, "i:mv01", { title: "Inception", kind: "movie", year: 2010, mins: 148, by: A, at: 10 }, 10, A);
    putWinner(win, "s:mv01", { st: "done", at: 20, q: 20 }, 20, A);
    putWinner(win, `r:mv01:${A}`, 11, 30, A);
    putWinner(win, `n:mv01:${A}`, "Peak cinema", 31, A);
    putWinner(win, `r:mv01:${B}`, 7, 32, B);
    putWinner(win, `n:mv01:${B}`, "Solid", 33, B);

    const view = deriveView(win);
    const raw = exportRoomJson(view);
    const plan = planImport(raw, deriveView(new Map()));
    expect(plan.items[0].mins).toBe(148);

    // Exact pub match restores ONLY Scoob's rating & take (never Friend's)
    const mine = extractPersonalBackup(raw, { pub: A, name: "Scoob" });
    expect(mine).toEqual([
      expect.objectContaining({ sourceId: "mv01", rating: 11, take: "Peak cinema" }),
    ]);

    // New device profile (different pub, same name) falls back cleanly to exact name match
    const newPub = "c".repeat(64);
    const migrated = extractPersonalBackup(raw, { pub: newPub, name: "scoob" });
    expect(migrated).toEqual([
      expect.objectContaining({ sourceId: "mv01", rating: 11, take: "Peak cinema" }),
    ]);

    // All-lists JSON bundle contains full valid v1 rooms
    const bundle = JSON.parse(exportAllRoomsJson([{ tag: "abc", view }]));
    expect(bundle.version).toBe(1);
    expect(bundle.bundle).toBe("all-lists");
    expect(bundle.lists).toHaveLength(1);
    expect(bundle.lists[0].items[0].mins).toBe(148);
  });
});

describe("engine safety recovery", () => {
  let storage: Map<string, string>;
  let engine: typeof import("../src/core/engine");

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    });
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
    vi.stubGlobal("location", { hash: "", reload: vi.fn() });
    vi.stubGlobal("history", { replaceState: (_s: unknown, _t: string, hash: string) => { location.hash = hash; } });
    engine = await import("../src/core/engine");
    engine.createMe("Scoob", 0);
  });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("restores personal ratings/takes on JSON import and recovers removed items from a local snapshot", async () => {
    const tag = (await engine.createRoom("Crew", "🍿", 0))!;
    const id = engine.addCustom(tag, "Inception", "movie", undefined, "done");
    engine.editItem(tag, engine.getRoom(tag)!.byId.get(id)!, { mins: 148 });
    engine.rate(tag, id, 11);
    engine.setTake(tag, id, "Masterpiece");

    // Take a raw snapshot of room state before accidental removal
    const backupJson = exportRoomJson(engine.getRoom(tag)!);
    vi.advanceTimersByTime(100);
    const snapData = JSON.parse(storage.get("wl:room:" + tag)!);

    // Accidentally remove the movie
    engine.removeItem(tag, id);
    expect(engine.getRoom(tag)!.items).toHaveLength(0);
    expect(engine.getRoom(tag)!.removed).toHaveLength(1);

    // Restore from local snapshot brings it right back with its original rating & runtime!
    const restored = engine.restoreSnapshot(tag, { key: `${tag}:1`, tag, at: Date.now(), name: "Crew", items: 1, ratings: 1, data: snapData });
    expect(restored.restored).toBe(1);
    const recovered = engine.getRoom(tag)!.byId.get(id)!;
    expect(recovered.title).toBe("Inception");
    expect(recovered.mins).toBe(148);
    expect(recovered.ratings[engine.myPub()]).toBe(11);
    expect(recovered.takes[engine.myPub()]?.text).toBe("Masterpiece");

    // Importing the JSON backup into a brand-new list restores title, mins, rating AND hot take!
    const tag2 = (await engine.createRoom("Fresh", "🌙", 1))!;
    const plan = planImport(backupJson, engine.getRoom(tag2)!);
    const personal = extractPersonalBackup(backupJson, { pub: engine.myPub(), name: "Scoob" });
    const res = engine.importBackup(tag2, plan, personal);
    expect(res).toEqual({ titles: 1, sites: 0, ratings: 1 });
    const imported = engine.getRoom(tag2)!.items[0];
    expect(imported.title).toBe("Inception");
    expect(imported.mins).toBe(148);
    expect(imported.ratings[engine.myPub()]).toBe(11);
    expect(imported.takes[engine.myPub()]?.text).toBe("Masterpiece");
  });
});
