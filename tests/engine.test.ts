import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Event as RelayEvent } from "../src/core/relay";
import { decodeCode, encodeCode } from "../src/core/invite";
import { importKey, sealJson } from "../src/core/crypto";
import { roomKeys } from "../src/core/invite";
import { putWinner } from "../src/core/crdt";
import { planImport } from "../src/core/import";
import type { Winner } from "../src/core/model";

const relay = vi.hoisted(() => ({
  receive: (_ev: RelayEvent) => {},
  ready: () => {},
  publish: vi.fn(async (_ev: RelayEvent) => true),
}));
vi.mock("../src/core/relay", async (original) => ({
  ...await original<typeof import("../src/core/relay")>(),
  warmUp() {},
  relayStatus: () => ({ connected: 0, total: 7 }),
  publish: relay.publish,
  subscribe: (_tags: string[], receive: typeof relay.receive, ready: typeof relay.ready) => {
    relay.receive = receive;
    relay.ready = ready;
    return () => {};
  },
}));

let engine: typeof import("../src/core/engine");
let app: typeof import("../src/core/store").app;
let storage: Map<string, string>;
const secret = new Uint8Array(16).fill(9);
const code = encodeCode(secret);
const flush = () => (globalThis as unknown as { __woahlist: { flushAll(): Promise<void> } }).__woahlist.flushAll();
const roomData = (tag: string) => JSON.parse(storage.get("wl:room:" + tag)!);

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
  vi.stubGlobal("history", { replaceState: (_s: unknown, _title: string, hash: string) => { location.hash = hash; } });
  relay.publish.mockReset().mockResolvedValue(true);
  engine = await import("../src/core/engine");
  app = (await import("../src/core/store")).app;
  engine.createMe("Friend", 0);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("saves shared tags and toggles only my vote in queue and backlog", async () => {
  const tag = (await engine.createRoom("List", "", 0))!;
  const id = engine.addCustom(tag, "One", "show", undefined, "next");
  engine.setTags(tag, id, [" Cozy ", "cozy", "Late night"]);
  engine.toggleVote(tag, id);
  expect(engine.getRoom(tag)?.byId.get(id)).toMatchObject({ tags: ["cozy", "late-night"], votes: [engine.myPub()] });
  engine.setStatus(tag, id, "backlog");
  engine.toggleVote(tag, id);
  expect(roomData(tag).mine[`v:${id}:${engine.myPub()}`].v).toBeNull();
  engine.setStatus(tag, id, "done");
  engine.toggleVote(tag, id);
  expect(engine.getRoom(tag)?.byId.get(id)?.votes).toEqual([]);
});

it("checks vote authors and tags when merging another tab's saved parts", async () => {
  await engine.boot();
  const tag = (await engine.createRoom("List", "", 0))!;
  const id = engine.addCustom(tag, "One", "show", undefined, "next");
  const stored = roomData(tag);
  const pub = "b".repeat(64);
  stored.parts[pub + "|test"] = {
    pub, d: "test", ev: { pubkey: pub, created_at: 1 }, regs: {
      [`v:${id}:${pub}`]: { v: true, t: 1 },
      [`v:${id}:${engine.myPub()}`]: { v: true, t: 1 },
      [`t:${id}`]: { v: ["My Tag"], t: 1 },
    },
  };
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "wl:room:" + tag, newValue: JSON.stringify(stored) }));
  expect(engine.getRoom(tag)?.byId.get(id)).toMatchObject({ tags: ["my-tag"], votes: [pub] });
});

it("rechecks a preview before writing once and preserves ratings, existing order and deleted items", async () => {
  const tag = (await engine.createRoom("List", "", 0))!;
  const old = engine.addCustom(tag, "Old", "movie", undefined, "next");
  engine.rate(tag, old, 11);
  engine.removeItem(tag, old);
  const plan = planImport(JSON.stringify({ version: 1, items: [
    { id: old, title: "New", kind: "movie", status: "next", tags: ["cry"], progress: { at: "1:23" } },
    { id: "item2", title: "Second", kind: "show", status: "next" },
    { id: "item3", title: "Third", kind: "movie", status: "done" },
  ], sites: [{ name: "Site", url: "https://example.org" }] }), engine.getRoom(tag)!);
  const current = engine.addCustom(tag, "Third", "movie", undefined, "next");
  engine.rate(tag, current, 8);
  expect(engine.importBackup(tag, plan)).toEqual({ titles: 2, sites: 1 });
  expect(engine.importBackup(tag, plan)).toEqual({ titles: 0, sites: 0 });
  const view = engine.getRoom(tag)!;
  expect(view.byStatus.next.map((i) => i.title)).toEqual(["Third", "New", "Second"]);
  expect(view.byId.has(old)).toBe(false);
  expect(view.byId.get(current)?.avg).toBe(8);
  expect(view.byStatus.next[1]).toMatchObject({ tags: ["cry"], progress: { at: "1:23" }, ratings: {} });
  expect(view.sites).toHaveLength(1);
});

it("opens a launch invite for an existing profile, even if the saved list index is broken", async () => {
  storage.set("wl:rooms", "{}");
  location.hash = "#/join/" + code;
  await engine.boot();
  expect(app.get()).toMatchObject({ boot: "ready", modal: { type: "join", code }, pendingJoin: null });
});

it("accepts short canonical invites generated from leading zero bytes", async () => {
  const zeros = new Uint8Array(16);
  const short = encodeCode(zeros);
  expect(short.length).toBeLessThan(20);
  expect(decodeCode("https://example.test/#/join/" + short)).toEqual(zeros);
  location.hash = "#/join/" + short;
  await engine.boot();
  expect(app.get().modal).toEqual({ type: "join", code: short });
});

it("waits for the initial download indefinitely and preserves edits if leaving cannot sync", async () => {
  await engine.boot();
  await Promise.all([engine.joinRoom(code), engine.joinRoom(code)]);
  const [tag] = app.get().order;
  expect(app.get().order).toHaveLength(1);
  const item = engine.addCustom(tag, "Offline edit", "movie", undefined, "next");
  expect(roomData(tag)).toMatchObject({ dirty: true, mine: { ["i:" + item]: { v: { title: "Offline edit" } } } });
  await vi.advanceTimersByTimeAsync(35_000);
  await flush();
  expect(relay.publish.mock.calls.filter(([e]) => e.kind === 30078)).toHaveLength(0);
  await engine.leaveRoom(tag);
  expect(app.get().order).toEqual([tag]);
  expect(engine.getRoom(tag)?.byId.has(item)).toBe(true);
  relay.ready();
  await flush();
  await engine.leaveRoom(tag);
  expect(app.get().order).toEqual([]);
});

it("keeps new work dirty when an older publish is acknowledged", async () => {
  const tag = (await engine.createRoom("One", "", 0))!;
  relay.ready();
  let ack!: (ok: boolean) => void;
  const started = new Promise<void>((start) => {
    relay.publish.mockImplementationOnce(() => new Promise((r) => { ack = r; start(); }));
  });
  const sending = flush();
  await started;
  const id = engine.addCustom(tag, "While sending", "game", undefined, "next");
  ack(true);
  await sending;
  expect(roomData(tag).dirty).toBe(true);
  await flush();
  await vi.advanceTimersByTimeAsync(510);
  await vi.waitFor(() => expect(roomData(tag).dirty).toBe(false));
  expect(Object.values<{ regs: Record<string, unknown> }>(roomData(tag).parts)[0].regs["i:" + id]).toBeDefined();
});

it("restores the union after an offline edit from a second tab, even when its save was overwritten", async () => {
  await engine.boot();
  const tag = (await engine.createRoom("List", "", 0))!;
  const stored = roomData(tag);
  engine.addCustom(tag, "From this tab", "show", undefined, "next");
  stored.mine["i:other"] = { v: { title: "Other tab", kind: "book", by: engine.myPub(), at: Date.now() }, t: Date.now() };
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "wl:room:" + tag, newValue: JSON.stringify(stored) }));
  await vi.advanceTimersByTimeAsync(510);
  expect(engine.getRoom(tag)?.items.map((i) => i.title).sort()).toEqual(["From this tab", "Other tab"]);
  expect(roomData(tag).mine["i:other"]).toBeDefined();
});

it("restores an omitted register even if the local bucket was previously acknowledged", async () => {
  const { tag, key } = await roomKeys(secret);
  await engine.joinRoom(code);
  const id = engine.addCustom(tag, "Keep this", "movie", undefined, "next");
  relay.ready();
  await flush();
  const first = relay.publish.mock.calls.find(([ev]) => ev.kind === 30078)![0];
  const d = first.tags[0][1];
  const content = await sealJson(await importKey(key), { regs: {} }, d);
  await relay.receive({ ...first, id: "1".repeat(64), created_at: first.created_at + 1, content });
  await flush();
  expect(relay.publish.mock.calls.filter(([ev]) => ev.kind === 30078)).toHaveLength(2);
  expect(engine.getRoom(tag)?.byId.has(id)).toBe(true);
});

it("deduplicates cross-source selections at write time and keeps different adaptations", async () => {
  const tag = (await engine.createRoom("List", "", 0))!;
  const r = { id: "abcd", title: "Work", src: "one", kind: "book" as const, fmt: "manga" as const, source: "One", score: 1 };
  expect(engine.addResults(tag, [r, { ...r, id: "efgh", src: "two" }, { ...r, id: "ijkl", kind: "anime" }], "next")).toBe(2);
  expect(engine.addResults(tag, [{ ...r, id: "efgh" }], "done")).toBe(0);
  expect(engine.getRoom(tag)?.byId.get(r.id)?.fmt).toBe("manga");
});

it("keeps another tab's newly joined list when creating a list before its storage event arrives", async () => {
  await engine.boot();
  storage.set("wl:rooms", JSON.stringify([code]));
  const mine = await engine.createRoom("Mine", "", 0);
  expect(JSON.parse(storage.get("wl:rooms")!)).toContain(code);
  await vi.waitFor(() => expect(app.get().order).toHaveLength(2));
  expect(app.get().order).toContain(mine);
});

it("recovers an older snapshot with an unsent edit and ignores an invalid sibling register", async () => {
  const tag = (await engine.createRoom("Older save", "", 0))!;
  const id = engine.addCustom(tag, "Keep this one", "book", undefined, "next");
  const old = roomData(tag);
  delete old.owner;
  delete old.lastCa;
  old.dirty = false;
  old.mine["s:bad1"] = { v: { st: "unknown" }, t: 1 };
  storage.set("wl:room:" + tag, JSON.stringify(old));
  vi.clearAllTimers();
  vi.resetModules();
  engine = await import("../src/core/engine");
  await engine.boot();
  expect(engine.getRoom(tag)?.byId.has(id)).toBe(true);
  relay.ready();
  await flush();
  expect(relay.publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 30078 }));
});

it("returns to onboarding when a saved signing key has the right length but is invalid", async () => {
  const stored = JSON.parse(storage.get("wl:me")!);
  storage.set("wl:me", JSON.stringify({ ...stored, sk: "0".repeat(64) }));
  vi.resetModules();
  await (await import("../src/core/engine")).boot();
  expect((await import("../src/core/store")).app.get().boot).toBe("onboard");
});

it("converges when two devices of one profile write the same register in the same millisecond", () => {
  const winner = (vals: string[]) => {
    const map = new Map<string, Winner>();
    for (const v of vals) putWinner(map, "meta", v, 100, engine.myPub());
    return map.get("meta")?.v;
  };
  expect(winner(["A", "B"])).toBe(winner(["B", "A"]));
});

it("sets, updates, and clears item progress with setProgress", async () => {
  const tag = (await engine.createRoom("Shows", "", 0))!;
  const id = engine.addCustom(tag, "Severance", "show", undefined, "watching");
  engine.setProgress(tag, id, { at: "S2 E5", note: "Mid-episode" });
  expect(engine.getRoom(tag)?.byId.get(id)?.progress).toEqual({ at: "S2 E5", note: "Mid-episode" });
  engine.setProgress(tag, id, { at: "  ", note: "  " });
  expect(engine.getRoom(tag)?.byId.get(id)?.progress).toBeUndefined();
  engine.setProgress(tag, id, { at: "S2 E6" });
  expect(engine.getRoom(tag)?.byId.get(id)?.progress).toEqual({ at: "S2 E6" });
  engine.setProgress(tag, id, null);
  expect(engine.getRoom(tag)?.byId.get(id)?.progress).toBeUndefined();
});

it("broadcasts watch party pings, handles peer ready-check toasts, and cancels cleanly", async () => {
  const { tag, key } = await roomKeys(secret);
  await engine.joinRoom(code);

  engine.startParty(tag, "Dune", 5, "abcd1234");
  const mine = app.get().party[tag];
  expect(mine).toMatchObject({ title: "Dune", itemId: "abcd1234", by: engine.myPub() });
  expect(app.get().partyReady[tag]).toBe(mine.id);
  await vi.waitFor(() => expect(relay.publish).toHaveBeenCalledWith(expect.objectContaining({ kind: 20078 })));

  engine.cancelParty(tag);
  expect(app.get().party[tag]).toBeUndefined();
  expect(app.get().partyReady[tag]).toBeUndefined();

  // Receive a watch party ping from a peer and click the toast action.
  const { generateSecretKey, getPublicKey } = await import("nostr-tools/pure");
  const { sign, KIND_PRESENCE, tTag } = await import("../src/core/relay");
  const peerSk = generateSecretKey();
  const peerPub = getPublicKey(peerSk);
  const now = Date.now();
  const peerParty = { id: "peerparty1", title: "Oldboy", startAt: now + 5 * 60_000, by: peerPub, at: now };
  const content = await sealJson(await importKey(key), { party: peerParty, ready: peerParty.id, ts: now }, "p:" + tag);
  await relay.receive(sign(peerSk, KIND_PRESENCE, [["t", tTag(tag)]], content, Math.floor(now / 1000)));

  expect(app.get().presence[tag]?.[peerPub]?.party?.title).toBe("Oldboy");
  const pingToast = app.get().toasts.find((t) => t.text.includes("Oldboy") && t.action?.label === "I'm in!");
  expect(pingToast).toBeDefined();
  pingToast!.action!.run();
  expect(app.get().partyReady[tag]).toBe("peerparty1");

  // Toggle ready off.
  engine.togglePartyReady(tag, "peerparty1");
  expect(app.get().partyReady[tag]).toBeUndefined();
});
