import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Event as RelayEvent } from "../src/core/relay";
import { decodeCode, encodeCode, encodeTransfer } from "../src/core/invite";
import { importKey, openJson, sealJson } from "../src/core/crypto";
import { roomKeys } from "../src/core/invite";
import { deriveView, putWinner } from "../src/core/crdt";
import { boardMatches, filterActivity, pickIndex } from "../src/core/board";
import { planImport } from "../src/core/import";
import type { Winner } from "../src/core/model";

const relay = vi.hoisted(() => ({
  receive: (_ev: RelayEvent) => {},
  ready: () => {},
  have: (_id: string): boolean => false,
  publish: vi.fn(async (_ev: RelayEvent) => true),
}));
vi.mock("../src/core/relay", async (original) => ({
  ...await original<typeof import("../src/core/relay")>(),
  warmUp() {},
  relayStatus: () => ({ connected: 0, total: 7 }),
  publish: relay.publish,
  subscribe: (_tags: string[], receive: typeof relay.receive, ready: typeof relay.ready, have: typeof relay.have) => {
    relay.receive = receive;
    relay.ready = ready;
    relay.have = have;
    return () => {};
  },
}));

let engine: typeof import("../src/core/engine");
let app: typeof import("../src/core/store").app;
let storage: Map<string, string>;
const secret = new Uint8Array(16).fill(9);
const code = encodeCode(secret);
const flush = () => (globalThis as unknown as { __woahlist: { flushAll(): Promise<void> } }).__woahlist.flushAll();
const saveWaiting = () => (globalThis as unknown as { __woahlist: { saveWaiting(): void } }).__woahlist.saveWaiting();
const roomData = (tag: string) => (saveWaiting(), JSON.parse(storage.get("wl:room:" + tag)!));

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

it("counts text, tag, place and category matches across tabs, even from an empty shelf", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  engine.addCustom(tag, "Moon", "movie", undefined, "done");
  const book = engine.addCustom(tag, "Orbit", "book", undefined, "watching");
  engine.setTags(tag, book, ["moon light"]);
  engine.addBucketItem(tag, { title: "Climb", sub: "Moon Peak", bcat: "travel" }, "backlog");
  engine.addBucketItem(tag, { title: "Moon walk", bcat: "travel" }, "backlog");
  const view = engine.getRoom(tag)!;
  expect(boardMatches(view, "watch", "next", " Moon ")).toEqual({
    items: [],
    others: [
      { shelf: "watch", status: "done", count: 1 },
      { shelf: "read", status: "watching", count: 1 },
      { shelf: "bucket", status: "backlog", count: 2 },
    ],
  });
  expect(boardMatches(view, "read", "watching", "MOON  LIGHT")).toEqual({ items: [view.byId.get(book)], others: [] });
  expect(boardMatches(view, "bucket", "backlog", "Travel").items).toHaveLength(2);
  expect(boardMatches(view, "watch", "done", "  ")).toEqual({ items: view.watchByStatus.done, others: [] });
});

it("keeps hot takes with ratings and separates completions from ordinary moves", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  const id = engine.addCustom(tag, "Orbit", "book", undefined, "next");
  const goal = engine.addBucketItem(tag, { title: "Hike" }, "backlog")!;
  vi.advanceTimersByTime(100);
  engine.setStatus(tag, id, "watching");
  engine.setStatus(tag, goal, "done");
  engine.rate(tag, goal, 0);
  engine.setTake(tag, id, "Good start");
  engine.setProgress(tag, id, { at: "Ch. 2" });
  const events = engine.getRoom(tag)!.activity;
  expect(filterActivity(events, "All")).toBe(events);
  expect(filterActivity(events, "Ratings").map((a) => a.type).sort()).toEqual(["rated", "take"]);
  expect(filterActivity(events, "Added")).toHaveLength(2);
  expect(filterActivity(events, "Finished").map((a) => a.itemId)).toEqual([goal]);
  expect(filterActivity(events, "Progress").map((a) => a.itemId)).toEqual([id]);
});

it("spins without repeats and keeps every other choice reachable", () => {
  expect(pickIndex(1, 0, 0.8)).toBe(0);
  expect(pickIndex(2, -1, 0.99)).toBe(1);
  expect(pickIndex(2, 1, 0.99)).toBe(0);
  expect(pickIndex(2, 0, 0)).toBe(1);
  expect([0, 0.5, 0.999].map((roll) => pickIndex(4, 1, roll))).toEqual([0, 2, 3]);
});

it("saves the layout locally and skips redundant read writes when changing tabs", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  engine.updateSettings({ layout: "list" });
  expect(JSON.parse(storage.get("wl:settings")!).layout).toBe("list");
  app.set({ lastRead: {} });
  const writes = vi.spyOn(localStorage, "setItem");
  engine.go(tag, "done");
  engine.go(tag, "read-next");
  expect(writes.mock.calls.filter(([k]) => k === "wl:read")).toHaveLength(1);
});

it("appends new picks and moves after a drag even before the clock catches up", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  const goal = (title: string) => engine.addBucketItem(tag, { title }, "next")!;
  const first = goal("First");
  goal("Second");
  engine.reorderNext(tag, first, null);
  goal("Third");
  const more = engine.addBucketItem(tag, { title: "Fourth" }, "backlog")!;
  engine.setStatus(tag, more, "next");
  expect(engine.getRoom(tag)!.bucketByStatus.next.map(i => i.title)).toEqual(["Second", "First", "Third", "Fourth"]);
  engine.addCustom(tag, "One", "book", undefined, "next");
  engine.addResults(tag, ["Two", "Three"].map((title, i) => ({
    id: "book" + i, title, kind: "book", score: 1, source: "test", src: "test:" + i,
  })), "next");
  expect(engine.getRoom(tag)!.readByStatus.next.map(i => i.title)).toEqual(["One", "Two", "Three"]);
});

it("keeps a custom title separate from a goal with the same name", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  engine.addBucketItem(tag, { title: "Sunrise" }, "next");
  const result = { id: "test1", title: "Sunrise", kind: "other" as const, score: 1, source: "test", src: "test:1" };
  expect(engine.addResults(tag, [result], "next")).toBe(1);
  expect(engine.addResults(tag, [result], "next")).toBe(0);
});

it("round trips Readlist hashes on launch and hash changes", async () => {
  const tag = (await engine.createRoom("Library", "", 0))!;
  engine.go(tag, "read-watching");
  expect(location.hash).toBe(`#/l/${tag}/read-watching`);
  app.set({ channel: "next" });
  await engine.boot();
  expect(app.get().channel).toBe("read-watching");
  for (const ch of ["read-next", "read-backlog", "read-done", "live", "done", "read-live"]) {
    location.hash = `#/l/${tag}/${ch}`;
    window.dispatchEvent(new Event("hashchange"));
    expect(app.get().channel).toBe(ch === "read-live" ? "next" : ch);
  }
});

it("isolates drag, arrow and front moves and preserves registers on type edits", async () => {
  const tag = (await engine.createRoom("Library", "", 0))!;
  const results = ["movie", "book", "show", "book", "game", "book"].map((kind, i) => ({
    kind: kind as "movie" | "book" | "show" | "game", title: "Title " + i, id: "item" + i,
    src: "test:" + i, score: 1, source: "test",
  }));
  engine.addResults(tag, results, "next");
  const view = () => engine.getRoom(tag)!;
  const watchRegs = () => view().watchByStatus.next.map((i) => roomData(tag).mine["s:" + i.id]);
  const readIds = () => view().readByStatus.next.map((i) => i.id);
  const initial = watchRegs();
  engine.reorderNext(tag, "item5", "item3");
  expect(readIds()).toEqual(["item1", "item5", "item3"]);
  engine.moveInNext(tag, "item1", 1);
  expect(readIds()).toEqual(["item5", "item1", "item3"]);
  engine.moveInNext(tag, "item3", -1);
  engine.moveToTop(tag, "item3");
  expect(readIds()).toEqual(["item3", "item5", "item1"]);
  expect(watchRegs()).toEqual(initial);
  const before = roomData(tag).mine;
  engine.reorderNext(tag, "item1", "item0");
  expect(roomData(tag).mine).toEqual(before);
  engine.reorderNext(tag, "item0", null);
  expect(view().watchByStatus.next.map((i) => i.id)).toEqual(["item2", "item4", "item0"]);
  expect(readIds()).toEqual(["item3", "item5", "item1"]);
  engine.rate(tag, "item1", 9);
  engine.setProgress(tag, "item1", { at: "Ch. 1" });
  engine.editItem(tag, view().byId.get("item1")!, { kind: "anime" });
  expect(view().watchByStatus.next.find((i) => i.id === "item1")).toMatchObject({ avg: 9, progress: { at: "Ch. 1" } });
  engine.editItem(tag, view().byId.get("item1")!, { kind: "book", fmt: "manga" });
  expect(readIds()).toEqual(["item3", "item5", "item1"]);
  expect(roomData(tag).mine["s:item1"]).toEqual(before["s:item1"]);
  engine.setStatus(tag, "item1", "done");
  engine.reorderNext(tag, "item1", null);
  expect(view().readByStatus.done[0].id).toBe("item1");
});

it("respects a relay move before the delayed render and records a fast reading status change", async () => {
  const { tag, key } = await roomKeys(secret);
  await engine.joinRoom(code);
  const id = engine.addCustom(tag, "Read", "book", undefined, "next");
  engine.addCustom(tag, "Another", "book", undefined, "next");
  expect(engine.getRoom(tag)!.activity.some((a) => a.type === "moved")).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  engine.setStatus(tag, id, "watching");
  expect(engine.getRoom(tag)!.activity.find((a) => a.type === "moved")).toMatchObject({ shelf: "read", status: "watching" });
  engine.setStatus(tag, id, "next");
  const { sign, KIND_DOC, dPrefix, tTag } = await import("../src/core/relay");
  const { generateSecretKey } = await import("nostr-tools/pure");
  const d = dPrefix(tag) + "1:0";
  const now = Date.now();
  const regs = { ["s:" + id]: { v: { st: "done", at: now, q: now }, t: now + 100 } };
  const content = await sealJson(await importKey(key), { regs }, d);
  await relay.receive(sign(generateSecretKey(), KIND_DOC, [["d", d], ["t", tTag(tag)]], content, Math.floor(now / 1000)));
  engine.reorderNext(tag, id, null);
  expect(engine.getRoom(tag)!.readByStatus.done.map((i) => i.id)).toEqual([id]);
});

it("only announces a watching title to its own list and clears obsolete UI on another tab's leave", async () => {
  await engine.boot();
  const other = (await engine.createRoom("Other", "", 0))!;
  const { tag } = await roomKeys(secret);
  await engine.joinRoom(code);
  engine.setWatching("Private movie");
  await vi.waitFor(() => expect(relay.publish.mock.calls.filter(([ev]) => ev.kind === 20078)).toHaveLength(2));
  for (const id of [tag, other]) {
    const { key } = await roomKeys(decodeCode(engine.codeOf(id))!);
    const [event] = relay.publish.mock.calls.find(([ev]) => ev.tags[0][1] === "wl-" + id)!;
    const payload = await openJson<{ w?: string }>(await importKey(key), event.content, "p:" + id);
    expect(payload.w).toBe(id === tag ? "Private movie" : undefined);
  }
  app.set({ modal: { type: "add" }, partyReady: { [tag]: "party1" } });
  storage.set("wl:rooms", JSON.stringify([engine.codeOf(other)]));
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "wl:rooms" }));
  await vi.waitFor(() => expect(app.get().active).toBe(other));
  expect(app.get()).toMatchObject({ watching: null, modal: null, order: [other] });
  expect(app.get().partyReady[tag]).toBeUndefined();
  engine.go(tag, "read-next");
  expect(app.get().active).toBe(other);
});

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

it("keeps a launch invite open after selecting the first saved list", async () => {
  const tag = await engine.createRoom("First", "", 0);
  vi.clearAllTimers();
  vi.resetModules();
  location.hash = "#/join/" + code;
  await (await import("../src/core/engine")).boot();
  const state = (await import("../src/core/store")).app.get();
  expect(state).toMatchObject({ active: tag, modal: { type: "join", code } });
});

it("preserves unsent titles on a profile switch and allows the switch after sync", async () => {
  const tag = (await engine.createRoom("First", "", 0))!;
  const id = engine.addCustom(tag, "Keep", "book", undefined, "next");
  const transfer = encodeTransfer({ sk: "11".repeat(32), name: "New", color: 0, codes: [] });
  const blocked = vi.fn();
  expect(await engine.importTransfer(transfer, blocked)).toBe(false);
  expect(blocked).toHaveBeenCalledWith(expect.stringContaining("sync"));
  expect(roomData(tag).mine["i:" + id].v.title).toBe("Keep");
  relay.ready();
  await flush();
  expect(await engine.importTransfer(transfer)).toBe(true);
  expect(app.get().me?.name).toBe("New");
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
  // The explicit flush must supersede the scheduled retry, so it cannot defer the save again.
  expect(roomData(tag).dirty).toBe(false);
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
  const cancel = await sealJson(await importKey(key), { ts: now + 1 }, "p:" + tag);
  await relay.receive(sign(peerSk, KIND_PRESENCE, [["t", tTag(tag)]], cancel, Math.floor(now / 1000)));
  pingToast!.action!.run();
  expect(app.get().partyReady[tag]).toBeUndefined();
  const late = await sealJson(await importKey(key), { ts: now + 2, party: peerParty }, "p:" + tag);
  await relay.receive(sign(peerSk, KIND_PRESENCE, [["t", tTag(tag)]], late, Math.floor(now / 1000) - 200));
  expect(app.get().presence[tag][peerPub].party).toBeUndefined();
});


it("batches multi-item moves, removals, restores, and edits year cleanly", async () => {
  const tag = (await engine.createRoom("Batch", "", 0))!;
  const a = engine.addCustom(tag, "First", "movie", undefined, "backlog");
  const b = engine.addCustom(tag, "Second", "show", undefined, "backlog");
  const c = engine.addCustom(tag, "Third", "anime", undefined, "backlog");

  // Batch move preserves selection order in Next Up.
  expect(engine.batchSetStatus(tag, [c, a], "next")).toBe(2);
  expect(engine.getRoom(tag)!.watchByStatus.next.map((i) => i.id)).toEqual([c, a]);
  expect(engine.getRoom(tag)!.watchByStatus.backlog.map((i) => i.id)).toEqual([b]);

  // Moving items already in target status is a no-op.
  expect(engine.batchSetStatus(tag, [c, a], "next")).toBe(0);

  // Batch remove + restore works atomically.
  const removed = engine.batchRemoveItems(tag, [a, b, "missing"]);
  expect(removed).toEqual([a, b]);
  expect(engine.getRoom(tag)!.items.map((i) => i.id)).toEqual([c]);
  engine.batchRestoreItems(tag, removed);
  expect(engine.getRoom(tag)!.items).toHaveLength(3);

  // Edit year adds and clears cleanly.
  const item = engine.getRoom(tag)!.byId.get(a)!;
  engine.editItem(tag, item, { year: 2024 });
  expect(engine.getRoom(tag)!.byId.get(a)!.year).toBe(2024);
  engine.editItem(tag, engine.getRoom(tag)!.byId.get(a)!, { year: undefined });
  expect(engine.getRoom(tag)!.byId.get(a)!.year).toBeUndefined();
});

it("draws a change at once, saves it a moment later, and saves right away when the app is closed", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  const saved = () => storage.get("wl:room:" + tag) ?? "";
  engine.addCustom(tag, "Orbit", "movie", undefined, "next");
  expect(app.get().views[tag].items).toHaveLength(1);
  expect(saved()).not.toContain("Orbit");
  vi.advanceTimersByTime(60);
  expect(saved()).toContain("Orbit");
  engine.addCustom(tag, "Moon", "movie", undefined, "next");
  saveWaiting();
  expect(saved()).toContain("Moon");
});

it("updates the view step by step to exactly what a fresh start would show, and keeps unchanged titles as they are", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  const ids = ["Orbit", "Moon", "River"].map((title) => engine.addCustom(tag, title, "movie", undefined, "next"));
  const steps = [
    () => engine.rate(tag, ids[0], 11),
    () => engine.setStatus(tag, ids[0], "done"),
    () => engine.toggleVote(tag, ids[1]),
    () => engine.setTags(tag, ids[1], ["cozy"]),
    () => engine.setTake(tag, ids[0], "Wow"),
    () => void engine.batchRemoveItems(tag, [ids[1]]),
  ];
  for (const step of steps) {
    vi.advanceTimersByTime(5);
    const before = engine.getRoom(tag)!.byId.get(ids[2]);
    step();
    const view = engine.getRoom(tag)!;
    const win = new Map<string, Winner>();
    for (const [k, r] of Object.entries(roomData(tag).mine as Record<string, { v: unknown; t: number }>)) putWinner(win, k, r.v, r.t, app.get().me!.pub);
    expect(view).toEqual(deriveView(win));
    expect(view.byId.get(ids[2])).toBe(before);
  }
});

it("skips events it already holds, and asks for them again after leaving and rejoining", async () => {
  const { tag, key } = await roomKeys(secret);
  await engine.joinRoom(code);
  const { sign, KIND_DOC, dPrefix, tTag } = await import("../src/core/relay");
  const { generateSecretKey } = await import("nostr-tools/pure");
  const d = dPrefix(tag) + "1:0";
  const sk = generateSecretKey();
  const content = await sealJson(await importKey(key), { regs: { "i:pal": { v: { title: "Pal pick", kind: "movie", by: "x", at: 1 }, t: 1000 } } }, d);
  const ev = sign(sk, KIND_DOC, [["d", d], ["t", tTag(tag)]], content, 1000);
  expect(relay.have(ev.id)).toBe(false);
  await relay.receive(ev);
  expect(relay.have(ev.id)).toBe(true);
  relay.ready();
  await flush();
  await engine.leaveRoom(tag);
  await engine.joinRoom(code);
  expect(relay.have(ev.id)).toBe(false);
});

it("uploads only the parts that changed", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  let noise = 5;
  const text = () => Array.from({ length: 280 }, () => String.fromCharCode(97 + ((noise = (noise * 48271) % 2147483647) % 26))).join("");
  const ids = Array.from({ length: 160 }, (_, i) => engine.addCustom(tag, "Title " + i, "movie", undefined, "done"));
  for (const id of ids) engine.setTake(tag, id, text());
  relay.ready();
  await flush();
  const parts = relay.publish.mock.calls.length;
  expect(parts).toBeGreaterThan(1);
  relay.publish.mockClear();
  vi.advanceTimersByTime(5);
  engine.rate(tag, ids[0], 7);
  await flush();
  expect(relay.publish).toHaveBeenCalledTimes(1);
});

it("copies titles and bucket goals to another list with tags, skipping duplicates", async () => {
  const from = (await engine.createRoom("Main", "🍿", 0))!;
  const to = (await engine.createRoom("Solo", "🌙", 1))!;
  engine.addResults(from, [{ id: "m100", src: "imdb:tt1375666", title: "Inception", kind: "movie", year: 2010, poster: "https://images.metahub.space/poster/small/tt1375666/img", source: "IMDb", score: 10 }], "done");
  engine.setTags(from, "m100", ["hype", "rewatch"]);
  const goalId = engine.addBucketItem(from, { title: "Climb Fuji", bcat: "adventure", sub: "Japan" }, "next")!;

  // Finished title copies into Not Watched (backlog) by default and keeps tags + src ID
  const r1 = engine.copyItemToRoom(from, to, "m100");
  expect(r1).toEqual({ ok: true, id: "m100", status: "backlog" });
  const copiedMovie = engine.getRoom(to)!.byId.get("m100")!;
  expect(copiedMovie.title).toBe("Inception");
  expect(copiedMovie.tags).toEqual(["hype", "rewatch"]);
  expect(copiedMovie.status.st).toBe("backlog");

  // Duplicate is skipped
  expect(engine.copyItemToRoom(from, to, "m100")).toEqual({ ok: false, reason: "exists" });

  // Bucket goal copies into Up Next (next) and generates a fresh bucket id
  const r2 = engine.copyItemToRoom(from, to, goalId);
  expect(r2.ok).toBe(true);
  if (r2.ok) {
    expect(r2.status).toBe("next");
    const copiedGoal = engine.getRoom(to)!.byId.get(r2.id)!;
    expect(copiedGoal.bucket).toBe(true);
    expect(copiedGoal.bcat).toBe("adventure");
    expect(copiedGoal.sub).toBe("Japan");
  }
  expect(engine.copyItemToRoom(from, to, goalId)).toEqual({ ok: false, reason: "exists" });
  expect(engine.copyItemToRoom(from, from, "m100")).toEqual({ ok: false, reason: "missing" });
});

it("lets editItem update and clear a title's poster and subtitle", async () => {
  const tag = (await engine.createRoom("Crew", "", 0))!;
  const id = engine.addCustom(tag, "My Film", "movie", undefined, "next");
  const item = engine.getRoom(tag)!.byId.get(id)!;
  engine.editItem(tag, item, { poster: "https://example.com/poster.jpg", sub: "Director's cut" });
  const updated = engine.getRoom(tag)!.byId.get(id)!;
  expect(updated.poster).toBe("https://example.com/poster.jpg");
  expect(updated.sub).toBe("Director's cut");

  engine.editItem(tag, updated, { poster: undefined, sub: undefined });
  const cleared = engine.getRoom(tag)!.byId.get(id)!;
  expect(cleared.poster).toBeUndefined();
  expect(cleared.sub).toBeUndefined();
});
