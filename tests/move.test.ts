// Reset invite link: who moves, who doesn't, and that a failure never harms the old list.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { Event as RelayEvent } from "../src/core/relay";
import { decodeCode, encodeCode, roomKeys } from "../src/core/invite";
import { importKey, openJson, sealJson } from "../src/core/crypto";
import { cleanMove, moveD, openMove, rankMoves, sealMove, type Move } from "../src/core/move";
import { cleanHelper } from "../src/core/crdt";
import { moodForRating } from "../src/core/mascot";
import { RATING_MAX, RATING_MIN } from "../src/core/model";

const relay = vi.hoisted(() => ({
  receive: (_ev: RelayEvent): unknown => undefined,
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
let sign: typeof import("../src/core/relay").sign;
let storage: Map<string, string>;
const oldCode = encodeCode(new Uint8Array(16).fill(9));
const sam = generateSecretKey();
const kim = generateSecretKey();
const samPub = getPublicKey(sam);
const kimPub = getPublicKey(kim);
const doc = 30078;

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
  relay.publish.mockReset().mockResolvedValue(true);
  engine = await import("../src/core/engine");
  app = (await import("../src/core/store")).app;
  sign = (await import("../src/core/relay")).sign;
  engine.createMe("Friend", 0);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Registers written by somebody else, as they arrive from a relay. */
async function docFrom(sk: Uint8Array, code: string, regs: Record<string, unknown>) {
  const { tag, key } = await roomKeys(decodeCode(code)!);
  const d = `wl:${tag}:1:0`;
  const content = await sealJson(await importKey(key), { regs }, d);
  return sign(sk, doc, [["d", d], ["t", "wl-" + tag]], content, Math.floor(Date.now() / 1000));
}
const member = (sk: Uint8Array, name: string, t = Date.now()) => ({ ["m:" + getPublicKey(sk)]: { v: { name, color: 1, since: t }, t } });

async function noteFrom(sk: Uint8Array, code: string, people: string[], at = Date.now()) {
  const { tag, key } = await roomKeys(decodeCode(oldCode)!);
  const who = Object.fromEntries(people.map((p) => [p, { name: "X", color: 0 }]));
  const content = await sealJson(await importKey(key), sealMove(sk, code, who), moveD(tag));
  return sign(sk, doc, [["d", moveD(tag)], ["t", "wl-" + tag]], content, Math.floor(at / 1000));
}

/** Me, Sam and Kim in one list with a movie Sam rated 8 and I rated 5. */
async function crew() {
  const { tag } = await roomKeys(decodeCode(oldCode)!);
  await engine.joinRoom(oldCode);
  const id = engine.addCustom(tag, "Dune", "movie", undefined, "done");
  engine.rate(tag, id, 5);
  await relay.receive(await docFrom(sam, oldCode, { ...member(sam, "Sam"), [`r:${id}:${samPub}`]: { v: 8, t: Date.now() } }));
  await relay.receive(await docFrom(kim, oldCode, { ...member(kim, "Kim"), "i:kimsitem": { v: { title: "Heat", kind: "movie", at: 1, by: kimPub }, t: 1 }, "s:kimsitem": { v: { st: "next", at: 1, q: 1 }, t: 1 } }));
  relay.ready();
  await vi.advanceTimersByTimeAsync(3000);
  return { tag, id };
}
const lastNote = (tag: string) => relay.publish.mock.calls.map(([ev]) => ev).reverse().find((ev) => ev.tags[0][1] === moveD(tag))!;

it("moves the list to a new secret that only the people who stay can read", async () => {
  const { tag, id } = await crew();
  expect(Object.keys(engine.peopleOf(tag)).sort()).toEqual([engine.myPub(), samPub, kimPub].sort());
  const r = await engine.resetInvite(tag, [kimPub]);
  if (!r.ok) throw new Error(r.error);
  expect(app.get()).toMatchObject({ order: [r.tag], active: r.tag });
  expect(storage.has("wl:room:" + tag)).toBe(false);
  expect(JSON.parse(storage.get("wl:rooms")!)).toEqual([engine.codeOf(r.tag)]);

  const ev = lastNote(tag);
  const { key } = await roomKeys(decodeCode(oldCode)!);
  const raw = await openJson(await importKey(key), ev.content, moveD(tag));
  const note = cleanMove(raw, ev)!;
  expect(openMove(sam, samPub, note)).toBe(engine.codeOf(r.tag));
  expect(openMove(kim, kimPub, note)).toBeNull();
  // Kim can't open Sam's copy either, and the secret is nowhere in plain text.
  expect(openMove(kim, kimPub, { ...note, who: { [kimPub]: note.who[samPub] } })).toBeNull();
  expect(JSON.stringify(raw)).not.toContain(engine.codeOf(r.tag));

  // Everything shared came along, my rating too. Sam's rating waits for Sam, so nobody can fake it.
  const view = engine.getRoom(r.tag)!;
  expect(view.items.map((i) => i.title).sort()).toEqual(["Dune", "Heat"]);
  expect(view.byId.get(id)!.ratings).toEqual({ [engine.myPub()]: 5 });
  expect(engine.peopleOf(r.tag)[samPub]).toMatchObject({ name: "Sam", waiting: true });
  expect(engine.peopleOf(r.tag)[kimPub]).toBeUndefined();
  expect(view.activity.filter((x) => x.type === "moved")).toEqual([]);
});

it("changes nothing when the relays can't be reached, at either step", async () => {
  const { tag } = await crew();
  relay.publish.mockResolvedValue(false);
  expect((await engine.resetInvite(tag, [kimPub])).ok).toBe(false);
  relay.publish.mockImplementation(async (ev) => ev.tags[0][1] !== moveD(tag));
  expect((await engine.resetInvite(tag, [kimPub])).ok).toBe(false);
  expect(app.get().order).toEqual([tag]);
  expect(engine.codeOf(tag)).toBe(oldCode);
  expect(engine.getRoom(tag)!.items).toHaveLength(2);
  expect([...storage.keys()].filter((k) => k.startsWith("wl:room:"))).toEqual(["wl:room:" + tag]);
  relay.publish.mockResolvedValue(true);
  expect((await engine.resetInvite(tag, [])).ok).toBe(true);
});

it("follows a friend's reset with my own ratings", async () => {
  const { id } = await crew();
  const code = encodeCode(new Uint8Array(16).fill(4));
  const { tag: next } = await roomKeys(decodeCode(code)!);
  await relay.receive(await noteFrom(sam, code, [samPub, engine.myPub()]));
  await vi.waitFor(() => expect(app.get().order).toEqual([next]));
  expect(app.get().active).toBe(next);
  expect(engine.getRoom(next)!.byId.get(id)!.ratings).toEqual({ [engine.myPub()]: 5 });
  // What Sam uploaded to the new list lands on top.
  await relay.receive(await docFrom(sam, code, { ...member(sam, "Sam"), [`r:${id}:${samPub}`]: { v: 8, t: Date.now() } }));
  await vi.advanceTimersByTimeAsync(500);
  expect(engine.getRoom(next)!.byId.get(id)!.ratings).toEqual({ [engine.myPub()]: 5, [samPub]: 8 });
});

it("tells me when I was left out, and keeps my old copy", async () => {
  const { tag } = await crew();
  await relay.receive(await noteFrom(sam, encodeCode(new Uint8Array(16).fill(4)), [samPub]));
  await vi.waitFor(() => expect(app.get().moved[tag]).toBe("Sam"));
  expect(app.get().order).toEqual([tag]);
  expect(engine.getRoom(tag)!.items).toHaveLength(2);
  expect((await engine.resetInvite(tag)).ok).toBe(false);
});

it("ignores a note from someone who was never in the list", async () => {
  const { tag } = await crew();
  await relay.receive(await noteFrom(generateSecretKey(), encodeCode(new Uint8Array(16).fill(4)), [engine.myPub()]));
  await vi.advanceTimersByTimeAsync(1000);
  expect(app.get().order).toEqual([tag]);
  expect(app.get().moved[tag]).toBeUndefined();
});

it("can't be locked out or wiped by a hostile note", async () => {
  const { tag } = await crew();
  // Kim points everyone back at the same list, then Kim's backdated note leaves everybody out.
  await relay.receive(await noteFrom(kim, oldCode, [engine.myPub()], Date.now() - 60_000));
  await vi.advanceTimersByTimeAsync(1000);
  expect(app.get().order).toEqual([tag]);
  expect(engine.getRoom(tag)!.items).toHaveLength(2);
  await relay.receive(await noteFrom(kim, oldCode, [kimPub], Date.now() - 50_000));
  const code = encodeCode(new Uint8Array(16).fill(4));
  await relay.receive(await noteFrom(sam, "WL-" + code + " ", [samPub, engine.myPub()]));
  const { tag: next } = await roomKeys(decodeCode(code)!);
  await vi.waitFor(() => expect(app.get().order).toEqual([next]));
  expect(engine.codeOf(next)).toBe(code);
  // A made-up person nobody can write to must not block the next reset.
  const bad = "0".repeat(64);
  expect(Object.keys(sealMove(sam, code, { [bad]: { name: "Ghost", color: 0 }, [kimPub]: { name: "Kim", color: 0 } }).who)).toEqual([kimPub]);
});

it("keeps edits only this tab had when another tab moves the list", async () => {
  await engine.boot();
  const { tag, id } = await crew();
  const code = encodeCode(new Uint8Array(16).fill(4));
  const { tag: next } = await roomKeys(decodeCode(code)!);
  engine.rate(tag, id, 9);
  const ev = await noteFrom(sam, code, [samPub, engine.myPub()]);
  storage.set("wl:moves", JSON.stringify([{ ev, at: Date.now(), from: tag, to: next }]));
  storage.set("wl:rooms", JSON.stringify([code]));
  storage.delete("wl:room:" + tag);
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "wl:rooms" }));
  await vi.waitFor(() => expect(app.get()).toMatchObject({ order: [next], active: next }));
  expect(JSON.parse(storage.get("wl:room:" + next)!).mine[`r:${id}:${engine.myPub()}`].v).toBe(9);
});

it("waits for a call to end before moving", async () => {
  const { tag } = await crew();
  app.set({ voice: { tag, vid: "voice001", muted: false, talking: [], linked: [] } });
  await relay.receive(await noteFrom(sam, encodeCode(new Uint8Array(16).fill(4)), [samPub, engine.myPub()]));
  await vi.advanceTimersByTimeAsync(1000);
  expect(app.get().order).toEqual([tag]);
  expect((await engine.resetInvite(tag)).ok).toBe(false);
});

it("can reset twice in a row and still knows who hasn't arrived", async () => {
  const { tag } = await crew();
  const one = await engine.resetInvite(tag, [kimPub]);
  if (!one.ok) throw new Error(one.error);
  relay.ready();
  const two = await engine.resetInvite(one.tag, []);
  if (!two.ok) throw new Error(two.error);
  const { key } = await roomKeys(decodeCode(JSON.parse(storage.get("wl:rooms")!)[0])!);
  expect(key).toBeDefined();
  expect(engine.peopleOf(two.tag)[samPub]).toMatchObject({ waiting: true });
  expect(engine.getRoom(two.tag)!.items).toHaveLength(2);
});

it("picks the same note on every device and survives junk", () => {
  const ev = (id: string, created_at: number) => ({ id, created_at }) as RelayEvent;
  const m = (by: string, id: string, at: number): Move => ({ by, who: {}, ev: ev(id, at) });
  const all = [m("b", "2", 5), m("a", "1", 5), m("x", "0", 1)];
  expect(rankMoves(all, (p) => p !== "x").map((x) => x.ev.id)).toEqual(["1", "2"]);
  expect(rankMoves([...all].reverse(), (p) => p !== "x").map((x) => x.ev.id)).toEqual(["1", "2"]);
  expect(rankMoves(all, () => false)).toEqual([]);
  for (const junk of [null, 5, "x", [], {}, { who: [] }, { who: null }]) expect(cleanMove(junk, ev("1", 1))).toBeNull();
  expect(cleanMove({ who: { bad: {}, [samPub]: null, [kimPub]: { key: 5 } } }, ev("1", 1))).toBeNull();
});

it("only accepts a real connection helper", () => {
  expect(cleanHelper({ url: "turn:a.example:3478", user: "u", pass: "p" })).toEqual({ url: "turn:a.example:3478", user: "u", pass: "p" });
  for (const bad of [null, {}, { url: "https://x.com", user: "u", pass: "p" }, { url: "turn:a.example", user: "", pass: "p" }, { url: "turn:a.example:99999", user: "u", pass: "p" }]) expect(cleanHelper(bad) ?? null).toBeNull();
});

it("has a face for every rating", () => {
  expect(moodForRating(RATING_MAX)).toBe("star");
  expect(moodForRating(RATING_MIN)).toBe("shock");
  expect(moodForRating(null)).toBe("curious");
  for (let v = RATING_MIN; v <= RATING_MAX; v += 0.5) expect(moodForRating(v)).toBeTruthy();
});
