// Everything the app does: identity, watchlists, writes, publishing, receiving, presence, persistence.
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { hex, unhex, importKey, sealJson, openJson, hash36, randomBytes } from "./crypto";
import { decodeCode, decodeTransfer, encodeCode, encodeTransfer, newSecret, roomKeys } from "./invite";
import { computeNextOrder, deriveView, putWinner, sanitizeRegs, cleanValue, shelfItems, type RoomView, type Item } from "./crdt";
import { isMovieItem, shelfOf, type BucketCat } from "./model";
import type { Helper, ItemBase, Meta, ProgressVal, Regs, Status, Winner, Member } from "./model";
import * as relay from "./relay";
import { cleanMove, moveD, openMove, rankMoves, sealMove, type Guest, type Move } from "./move";
import type { Event } from "./relay";
import { app, toast, isOnline, isBoardChannel, isTierChannel, TOGETHER, type Channel, type Me, type Settings, type Presence } from "./store";
import { sameWork } from "./match";
import type { Result } from "./search";
import { missingFrom, type ImportPlan, type PersonalEntry } from "./import";
import { clearRuntimeFailures, fetchRuntimeForItem } from "./runtime";
import { deleteSnapshots, maybeSaveSnapshot, recoverStorageFromVault, requestPersistence, vaultDelete, vaultPut, type RoomSnapshot } from "./vault";
import { activeParty, countdownText, isPartyActive, type PartyPing } from "./party";
import { sfx } from "./sfx";
import { applyCalm, applyTheme, watchSystemTheme } from "./theme";

// ---------- persistence ----------
const LS = {
  me: "wl:me",
  rooms: "wl:rooms",
  settings: "wl:settings",
  read: "wl:read",
  moves: "wl:moves",
  room: (tag: string) => `wl:room:${tag}`,
};

function load<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

let quotaWarned = false;
function save(key: string, value: unknown) {
  try {
    const raw = JSON.stringify(value);
    localStorage.setItem(key, raw);
    void vaultPut(key, raw);
    return raw;
  } catch {
    if (!quotaWarned) {
      quotaWarned = true;
      toast("This device is out of storage space for WoahList. Your changes still sync, but may not survive a restart.", {
        kind: "error",
        ms: 9000,
      });
    }
  }
}

function setDirty(tag: string, dirty: boolean) {
  if (!!app.get().unsynced[tag] === dirty) return;
  app.set((s) => {
    const unsynced = { ...s.unsynced };
    if (dirty) unsynced[tag] = true;
    else delete unsynced[tag];
    return { unsynced };
  });
}

// ---------- rooms ----------
interface Part {
  pub: string;
  d: string;
  ca: number;
  regs: Regs;
  ev: Event;
}

interface RoomData {
  owner?: string;
  code: string;
  tag: string;
  joinedAt: number;
  parts: Record<string, Part>;
  mine: Regs;
  sent: Record<string, string>;
  lastCa: number;
  dirty: boolean;
  lastRebroadcast: number;
  /** People who were kept in an invite reset but haven't opened the app since. */
  expected?: Record<string, Guest>;
}

interface Rt {
  data: RoomData;
  key: CryptoKey;
  view: RoomView;
  /** The newest write of every register, kept so one tap doesn't re-read the whole list. */
  win: Map<string, Winner>;
  flushTimer?: ReturnType<typeof setTimeout>;
  recomputeTimer?: ReturnType<typeof setTimeout>;
  saveTimer?: ReturnType<typeof setTimeout>;
  flushing?: Promise<void>;
  flushAgain?: boolean;
  revision: number;
  leaving?: boolean;
  saved?: string;
  pending: Set<string>;
  loaded: boolean;
  moves: Move[];
  moving?: boolean;
}

let readSaveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSaveRead() {
  clearTimeout(readSaveTimer);
  readSaveTimer = setTimeout(() => save(LS.read, app.get().lastRead), 400);
}

function disposeRoom(tag: string) {
  const rt = rooms.get(tag);
  if (rt) {
    clearTimeout(rt.flushTimer);
    clearTimeout(rt.saveTimer);
    clearTimeout(rt.recomputeTimer);
    rooms.delete(tag);
  }
}

const rooms = new Map<string, Rt>();
let me: Me | null = null;
let sk: Uint8Array | null = null;
let lastT = 0;

// Actions must see relay edits even during the short delay before the next render.
export function getRoom(tag: string | null) {
  const rt = tag ? rooms.get(tag) : null;
  if (rt?.recomputeTimer) publishView(rt.data.tag);
  return rt?.view ?? null;
}
export const myPub = () => me?.pub ?? "";

function computeView(rt: Rt) {
  const win = (rt.win = new Map<string, Winner>());
  for (const p of Object.values(rt.data.parts)) for (const [k, r] of Object.entries(p.regs)) putWinner(win, k, r.v, r.t, p.pub);
  if (me) for (const [k, r] of Object.entries(rt.data.mine)) putWinner(win, k, r.v, r.t, me.pub);
  rt.view = deriveView(win, rt.view);
}

/** `mine`: only these registers of mine changed since the last view. */
function publishView(tag: string, mine?: string[]) {
  const rt = rooms.get(tag);
  if (!rt) return;
  if (mine && me && !rt.recomputeTimer) {
    for (const k of mine) putWinner(rt.win, k, rt.data.mine[k].v, rt.data.mine[k].t, me.pub);
    rt.view = deriveView(rt.win, rt.view);
  } else {
    clearTimeout(rt.recomputeTimer);
    rt.recomputeTimer = undefined;
    computeView(rt);
  }
  let readChanged = false;
  app.set((s) => {
    const views = { ...s.views, [tag]: rt.view };
    const patch: Partial<typeof s> = { views };
    // Reading a list marks it read.
    if (s.active === tag && document.visibilityState === "visible" && (s.lastRead[tag] ?? 0) < rt.view.maxT) {
      patch.lastRead = { ...s.lastRead, [tag]: rt.view.maxT };
      readChanged = true;
    }
    return patch;
  });
  if (readChanged) scheduleSaveRead();
}

function scheduleRecompute(rt: Rt) {
  clearTimeout(rt.recomputeTimer);
  rt.recomputeTimer = setTimeout(() => publishView(rt.data.tag), 40);
  scheduleSave(rt);
}

function scheduleSave(rt: Rt, ms = 500) {
  clearTimeout(rt.saveTimer);
  rt.saveTimer = setTimeout(() => persistRoom(rt), ms);
}

/** The app is going away: save what is still waiting for its timer. */
function saveWaiting() {
  for (const rt of rooms.values()) if (rt.saveTimer) persistRoom(rt);
}

// Another tab may have saved offline edits while this tab was open.
function mergeStored(rt: Rt, stored: RoomData | null) {
  if (!stored || stored.tag !== rt.data.tag || !me || (stored.owner && stored.owner !== me.pub)) return false;
  let changed = false;
  for (const [key, part] of Object.entries(stored.parts ?? {})) {
    const cur = rt.data.parts[key];
    if (!part?.ev || typeof part.pub !== "string" || !part.regs || (cur && !newerEvent(part.ev, cur))) continue;
    rt.data.parts[key] = { ...part, regs: sanitizeRegs(part.regs, part.pub) };
    if (part.pub === me.pub) delete rt.data.sent[part.d];
    changed = true;
  }
  for (const [key, reg] of Object.entries(sanitizeRegs(stored.mine, me.pub, Infinity))) {
    if (!winsRegister(reg, rt.data.mine[key])) continue;
    rt.data.mine[key] = reg;
    changed = true;
  }
  rt.data.lastCa = Math.max(rt.data.lastCa, stored.lastCa || 0);
  if (changed) {
    rt.revision++;
    if (hasUnpublishedLocal(rt, me.pub)) {
      rt.data.dirty = true;
      scheduleFlush(rt);
    }
    publishView(rt.data.tag);
  }
  return changed;
}

function persistRoom(rt: Rt) {
  clearTimeout(rt.saveTimer);
  rt.saveTimer = undefined;
  if (rooms.get(rt.data.tag) !== rt) return;
  const key = LS.room(rt.data.tag);
  try {
    const profile = load<Me>(LS.me);
    if (profile && profile.sk !== me?.sk) return;
    const raw = localStorage.getItem(key);
    if (raw && raw !== rt.saved) mergeStored(rt, JSON.parse(raw));
  } catch { /* Continue with the in-memory copy when storage is unavailable. */ }
  rt.saved = save(key, rt.data);
  if (rt.view.items.length > 0) {
    let ratings = 0;
    for (const it of rt.view.items) ratings += Object.keys(it.ratings).length;
    void maybeSaveSnapshot(
      rt.data.tag,
      { name: rt.view.meta?.name ?? "Watchlist", items: rt.view.items.length, ratings },
      rt.data,
    );
  }
}

function saveRoomList(change: { add?: string; remove?: string } = {}) {
  const prior = storedCodes();
  const local = app.get().order.map((tag) => rooms.get(tag)?.data.code).filter((code): code is string => !!code);
  const keep = new Set(prior);
  if (change.add) keep.add(change.add);
  if (change.remove) keep.delete(change.remove);
  const codes = [...new Set([...local, ...prior].filter((code) => keep.has(code)))];
  save(LS.rooms, codes);
  if (codes.length !== local.length || codes.some((code, i) => local[i] !== code)) void syncRoomsFromStorage();
}

async function openRoom(code: string, data?: RoomData | null): Promise<Rt | null> {
  const owner = me?.pub;
  const secret = decodeCode(code);
  if (!secret) return null;
  const { tag, key } = await roomKeys(secret);
  const existing = rooms.get(tag);
  if (existing) return existing;
  const d: RoomData = data && data.tag === tag && (!data.owner || data.owner === me?.pub)
    ? data
    : { code, tag, joinedAt: Date.now(), parts: {}, mine: {}, sent: {}, lastCa: 0, dirty: false, lastRebroadcast: 0 };
  // Older saves may miss fields.
  d.parts ??= {};
  d.owner = me?.pub;
  d.mine ??= {};
  d.sent ??= {};
  d.lastCa ??= 0;
  const roomKey = await importKey(key);
  if (me?.pub !== owner) return null;
  const concurrent = rooms.get(tag);
  if (concurrent) return concurrent;
  if (data === d && me) {
    d.mine = sanitizeRegs(d.mine, me.pub, Infinity);
    for (const [k, part] of Object.entries(d.parts)) {
      if (!part?.ev || typeof part.pub !== "string" || !part.regs) delete d.parts[k];
      else part.regs = sanitizeRegs(part.regs, part.pub);
    }
  }
  const rt: Rt = { data: d, key: roomKey, view: deriveView(new Map()), win: new Map(), revision: 0, pending: new Set(), loaded: false, moves: [] };
  computeView(rt);
  if (me && hasUnpublishedLocal(rt, me.pub)) d.dirty = true;
  rooms.set(tag, rt);
  return rt;
}

// ---------- clock + writes ----------
const MAX_CLOCK = 9.9e12;
function nextT(rt: Rt) {
  lastT = Math.min(MAX_CLOCK, Math.max(Date.now(), rt.view.maxT + 1, lastT + 1));
  return lastT;
}

/** Writes registers, refreshes the view right away, then publishes shortly after. */
function write(tag: string, entries: [string, unknown][]) {
  const rt = rooms.get(tag);
  if (!rt || !me) return;
  const regs = entries.map(([key, v]) => {
    const value = cleanValue(key, v);
    if (value === undefined) throw new Error("Invalid value for " + key);
    return { key, value };
  });
  for (const { key, value } of regs) rt.data.mine[key] = { v: value, t: nextT(rt) };
  rt.revision++;
  rt.data.dirty = true;
  setDirty(tag, true);
  publishView(tag, regs.map((r) => r.key));
  // Right after the change is on screen, not before it: saving a big list takes a moment.
  scheduleSave(rt, 60);
  scheduleFlush(rt);
}

function scheduleFlush(rt: Rt, ms = 700) {
  clearTimeout(rt.flushTimer);
  rt.flushTimer = setTimeout(() => void flush(rt), ms);
}

const PART_LIMIT = 46_000;
function bucketOf(key: string, n: number) {
  if (n === 1) return 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  return h % n;
}

async function flush(rt: Rt): Promise<void> {
  // An explicit flush supersedes the pending debounce for this same snapshot.
  clearTimeout(rt.flushTimer);
  rt.flushTimer = undefined;
  if (rt.flushing) {
    rt.flushAgain = true;
    return rt.flushing;
  }
  rt.flushing = (async () => {
    try {
      await doFlush(rt);
    } finally {
      rt.flushing = undefined;
      if (rt.flushAgain) {
        rt.flushAgain = false;
        scheduleFlush(rt, 100);
      }
    }
  })();
  return rt.flushing;
}

async function doFlush(rt: Rt) {
  if (!me || !sk || rooms.get(rt.data.tag) !== rt) return;
  const { tag } = rt.data;
  // Never publish before this list's stored data arrived: with the same profile on two devices, an early
  // publish would replace the other device's (bigger) copy on the relays.
  if (!rt.loaded || rt.pending.size) {
    rt.data.dirty = true;
    return;
  }
  const revision = rt.revision;
  const keys = Object.keys(rt.data.mine).sort();
  let sealed: { d: string; json: string; h: string; content: string }[] = [];
  // Start where the last upload ended, and only seal the parts that changed.
  const last = Math.max(1, ...Object.keys(rt.data.sent).map((d) => Number(d.split(":")[2]) || 1));
  for (let n = last; n <= 64; n *= 2) {
    const buckets: Regs[] = Array.from({ length: n }, () => ({}));
    for (const k of keys) buckets[bucketOf(k, n)][k] = rt.data.mine[k];
    sealed = await Promise.all(
      buckets.map(async (regs, k) => {
        const d = `${relay.dPrefix(tag)}${n}:${k}`;
        const json = JSON.stringify(regs);
        const h = hash36(json) + ":" + json.length;
        return { d, json, h, content: rt.data.sent[d] === h ? "" : await sealJson(rt.key, { v: 1, regs }, d) };
      }),
    );
    if (sealed.every((s) => s.content.length < PART_LIMIT)) break;
  }
  let allOk = true;
  for (const s of sealed) {
    if (rooms.get(tag) !== rt) return;
    if (rt.revision !== revision || rt.pending.size || !rt.loaded) {
      scheduleFlush(rt, 500);
      return;
    }
    if (!s.content) continue;
    const createdAt = Math.max(Math.floor(Date.now() / 1000), rt.data.lastCa + 1);
    rt.data.lastCa = createdAt;
    const ev = relay.sign(sk, relay.KIND_DOC, [["d", s.d], ["t", relay.tTag(tag)]], s.content, createdAt);
    const ok = await relay.publish(ev);
    if (rooms.get(tag) !== rt) return;
    const current = rt.data.parts[me.pub + "|" + s.d];
    if (ok && (!current || newerEvent(ev, current) || current.ev.id === ev.id)) {
      rt.data.sent[s.d] = s.h;
      rt.data.parts[me.pub + "|" + s.d] = { pub: me.pub, d: s.d, ca: createdAt, regs: JSON.parse(s.json) as Regs, ev };
    } else allOk = false;
  }
  rt.data.dirty = !allOk || revision !== rt.revision;
  setDirty(tag, rt.data.dirty);
  scheduleSave(rt);
  if (rt.data.dirty) scheduleFlush(rt, allOk ? 500 : 15_000);
}

// ---------- receiving ----------
const D_RE = /^wl:[0-9a-f]{24}:\d{1,2}:\d{1,2}$/;

function newerEvent(ev: Event, current: Part) {
  return ev.created_at > current.ca || (ev.created_at === current.ca && ev.id < current.ev.id);
}

function winsRegister(a: Regs[string], b?: Regs[string]) {
  return !b || a.t > b.t || (a.t === b.t && JSON.stringify(a.v) > JSON.stringify(b.v));
}

function hasUnpublishedLocal(rt: Rt, pub: string): boolean {
  const remoteMax = new Map<string, Regs[string]>();
  for (const p of Object.values(rt.data.parts)) {
    if (p.pub !== pub) continue;
    for (const [k, r] of Object.entries(p.regs)) {
      const cur = remoteMax.get(k);
      if (winsRegister(r, cur)) remoteMax.set(k, r);
    }
  }
  for (const [k, r] of Object.entries(rt.data.mine)) {
    const rem = remoteMax.get(k);
    if (winsRegister(r, rem)) return true;
  }
  return false;
}

/** Events we already hold. Every relay sends all of them again on each launch, and checking a signature is slow. */
let known = new Set<string>();
function have(id: string) {
  if (known.has(id) || seenPresence.has(id) || seenSignals.has(id)) return true;
  for (const rt of rooms.values()) if (rt.pending.has(id)) return true;
  return false;
}

async function ingest(ev: Event) {
  const t = ev.tags.find((x) => x[0] === "t")?.[1];
  if (!t || !t.startsWith("wl-")) return;
  const tag = t.slice(3);
  const rt = rooms.get(tag);
  if (!rt) return;
  if (ev.kind === relay.KIND_PRESENCE) return ingestPresence(rt, ev);
  if (ev.kind === relay.KIND_SIGNAL) return ingestSignal(rt, ev);
  if (ev.kind !== relay.KIND_DOC) return;
  const d = ev.tags.find((x) => x[0] === "d")?.[1];
  if (d === moveD(tag)) return ingestMove(rt, ev);
  if (!d || !D_RE.test(d) || !d.startsWith(relay.dPrefix(tag))) return;
  const pk = ev.pubkey + "|" + d;
  const isNewer = () => {
    const cur = rt.data.parts[pk];
    return !cur || newerEvent(ev, cur);
  };
  if (!isNewer() || rt.pending.has(ev.id)) return;
  rt.pending.add(ev.id);
  try {
    let payload: { regs?: unknown };
    try {
      payload = await openJson(rt.key, ev.content, d);
    } catch {
      return;
    }
    if (!isNewer() || rooms.get(tag) !== rt || !payload?.regs || typeof payload.regs !== "object" || Array.isArray(payload.regs)) return;
    const regs = sanitizeRegs(payload?.regs, ev.pubkey);
    for (const r of Object.values(regs)) lastT = Math.max(lastT, r.t);
    rt.data.parts[pk] = { pub: ev.pubkey, d, ca: ev.created_at, regs, ev };
    known.add(ev.id);
    if (me && ev.pubkey === me.pub) {
      // Same identity on another tab/device: adopt its newer writes, keep timestamps increasing.
      rt.data.lastCa = Math.max(rt.data.lastCa, ev.created_at);
      const json = JSON.stringify(regs);
      rt.data.sent[d] = hash36(json) + ":" + json.length;
      let adopted = false;
      for (const [k, r] of Object.entries(regs)) {
        const mine = rt.data.mine[k];
        if (winsRegister(r, mine)) {
          rt.data.mine[k] = r;
          adopted = true;
        }
      }
      if (adopted) rt.revision++;
      if (hasUnpublishedLocal(rt, me.pub) || rt.data.dirty) {
        rt.data.dirty = true;
        scheduleFlush(rt, 1500);
      }
    }
    scheduleRecompute(rt);
  } finally {
    rt.pending.delete(ev.id);
    if (!rt.pending.size && rt.loaded && rt.data.dirty && rooms.get(tag) === rt) scheduleFlush(rt, 500);
    void followMove(rt);
  }
}

// ---------- reset invite link (see move.ts) ----------
async function ingestMove(rt: Rt, ev: Event) {
  if (rt.moves.some((m) => m.ev.id === ev.id) || rt.pending.has(ev.id)) return;
  rt.pending.add(ev.id);
  try {
    const move = cleanMove(await openJson(rt.key, ev.content, moveD(rt.data.tag)), ev);
    // One note per person, like the relays keep it.
    if (move && !rt.moves.some((m) => m.by === move.by && m.ev.created_at > move.ev.created_at))
      rt.moves = [...rt.moves.filter((m) => m.by !== move.by), move];
  } catch {
    /* not a note we can read */
  } finally {
    rt.pending.delete(ev.id);
    if (!rt.pending.size && rt.loaded && rt.data.dirty && rooms.get(rt.data.tag) === rt) scheduleFlush(rt, 500);
    void followMove(rt);
  }
}

/** Copies what belongs in the new list. Members bring their own registers, so ratings keep their real author. */
function copyRegs(from: Rt, to: Rt, everything: boolean) {
  if (!me) return;
  const win = new Map<string, Winner>();
  if (everything) {
    for (const p of Object.values(from.data.parts)) for (const [k, r] of Object.entries(p.regs)) putWinner(win, k, r.v, r.t, p.pub);
    for (const [k, r] of Object.entries(from.data.mine)) putWinner(win, k, r.v, r.t, me.pub);
    for (const [k, w] of win) {
      if (w.by === me.pub || (k !== "meta" && ("rnvm".includes(k[0]) || k.startsWith("er:") || k.startsWith("en:")))) continue;
      // Half a tick older than the original, so its author stays the author once they arrive.
      const reg = { v: w.v, t: w.t - 0.5 };
      if (winsRegister(reg, to.data.mine[k])) to.data.mine[k] = reg;
    }
  }
  for (const [k, r] of Object.entries(from.data.mine)) {
    // Same-millisecond tie that somebody else won: their value is the one everybody sees.
    if (everything && win.get(k)?.by !== me.pub) continue;
    if (winsRegister(r, to.data.mine[k])) to.data.mine[k] = r;
  }
  to.data.dirty = true;
  to.revision++;
}

/** Puts the new list exactly where the old one was. */
function swapRoom(from: Rt, to: Rt, ev: Event) {
  const old = from.data.tag;
  const tag = to.data.tag;
  computeView(to);
  persistRoom(to);
  const wasActive = app.get().active === old;
  // First, so another open tab knows where its own copy went (see refreshRoomList). Passing the note on also
  // means friends who are away for weeks still find the way.
  save(LS.moves, [...storedMoves().filter((m) => m.ev.id !== ev.id), { ev, at: Date.now(), from: old, to: tag }]);
  app.set((s) => ({
    order: [...new Set(s.order.map((t) => (t === old ? tag : t)))],
    views: { ...s.views, [tag]: to.view },
    lastRead: { ...s.lastRead, [tag]: Math.max(s.lastRead[old] ?? 0, s.lastRead[tag] ?? 0) },
    ...(wasActive ? { active: tag } : {}),
  }));
  // Swap it in the saved list too, keeping anything another tab just added.
  const codes = storedCodes().map((c) => (c === from.data.code ? to.data.code : c));
  save(LS.rooms, [...new Set([...codes, to.data.code])]);
  disposeRoom(old);
  try {
    localStorage.removeItem(LS.room(old));
  } catch {
    /* ignore */
  }
  void vaultDelete(LS.room(old));
  void deleteSnapshots(old);
  applyRoomOrder(app.get().order);
  save(LS.read, app.get().lastRead);
  resubscribe();
  if (wasActive) setHash(`/l/${tag}/${app.get().channel}`);
}

interface StoredMove {
  ev: Event;
  at: number;
  from?: string;
  to?: string;
}
function storedMoves(): StoredMove[] {
  const list = load<StoredMove[]>(LS.moves);
  return Array.isArray(list) ? list.filter((m) => m?.ev?.id && Date.now() - m.at < 120 * 24 * 3600_000).slice(-20) : [];
}

const inUse = (tag: string) => {
  const s = app.get();
  return s.stream?.tag === tag || s.viewing?.tag === tag || s.voice?.tag === tag;
};

async function followMove(rt: Rt) {
  const old = rt.data.tag;
  if (!me || !sk || !rt.moves.length || !rt.loaded || rt.pending.size || rt.moving || rt.leaving || rooms.get(old) !== rt) return;
  const view = getRoom(old)!;
  const moves = rankMoves(rt.moves, (pub) => !!view.memberMap.get(pub) && !view.memberMap.get(pub)!.left);
  if (!moves.length) return;
  // A note that has a way for me always beats one that doesn't, so nobody can lock others out with a fake.
  let move = moves[0];
  let code: string | null = null;
  for (const m of moves) {
    code = openMove(sk, me.pub, m);
    if (code === rt.data.code) code = null;
    if (code) {
      move = m;
      break;
    }
  }
  const name = move.by === me.pub ? "You" : view.memberMap.get(move.by)?.name ?? "Someone";
  if (!code) {
    if (app.get().moved[old] !== name) app.set((s) => ({ moved: { ...s.moved, [old]: name } }));
    return;
  }
  // Don't cut off a stream or a call. The minute timer tries again.
  if (inUse(old)) return;
  rt.moving = true;
  try {
    const secret = decodeCode(code)!;
    const { tag } = await roomKeys(secret);
    const next = await openRoom(code, load<RoomData>(LS.room(tag)));
    if (!next || next === rt || rooms.get(old) !== rt) return;
    // Left it in another tab a moment ago.
    const codes = storedCodes();
    if (codes.length && !codes.includes(rt.data.code) && !codes.includes(code)) return disposeRoom(tag);
    copyRegs(rt, next, false);
    const expected = { ...move.who, ...next.data.expected };
    delete expected[me.pub];
    next.data.expected = Object.fromEntries(Object.entries(expected).map(([pub, g]) => [pub, { name: g.name, color: g.color }]));
    swapRoom(rt, next, move.ev);
    if (move.by !== me.pub) toast(`${name} reset the invite link. You're already moved over, nothing to do.`, { kind: "ok", ms: 7000 });
  } finally {
    rt.moving = false;
  }
}

/** Everyone who would keep access if the invite link is reset: members plus people who haven't arrived yet. */
export function peopleOf(tag: string): Record<string, Guest & { waiting?: boolean }> {
  const rt = rooms.get(tag);
  const out: Record<string, Guest & { waiting?: boolean }> = {};
  if (!rt) return out;
  for (const [pub, g] of Object.entries(rt.data.expected ?? {})) out[pub] = { ...g, waiting: true };
  for (const m of getRoom(tag)!.members) {
    if (m.left) delete out[m.pub];
    else out[m.pub] = { name: m.name, color: m.color };
  }
  return out;
}

export type ResetResult = { ok: true; tag: string } | { ok: false; error: string };

/** New invite link. Everyone except `remove` moves over by themselves; the old link stops working. */
export async function resetInvite(tag: string, remove: string[] = []): Promise<ResetResult> {
  const rt = rooms.get(tag);
  if (!rt || !me || !sk) return { ok: false, error: "Open the list again and retry." };
  if (rt.moving || rt.leaving) return { ok: false, error: "Already working on it." };
  if (inUse(tag)) return { ok: false, error: "Leave the stream or voice chat in this list first." };
  if (app.get().moved[tag]) return { ok: false, error: "This is an old copy of the list. Ask for the new link instead." };
  if (!rt.loaded || rt.pending.size) return { ok: false, error: "Still syncing this list. Try again in a few seconds." };
  rt.moving = true;
  let next: Rt | null = null;
  const stop = (error: string): ResetResult => {
    if (next) disposeRoom(next.data.tag);
    return { ok: false, error };
  };
  const offline = "Couldn't reach the sync servers, so nothing changed. Check your internet and try again.";
  try {
    const people: Record<string, Guest> = Object.fromEntries(
      Object.entries(peopleOf(tag)).filter(([pub]) => !remove.includes(pub)).map(([pub, g]) => [pub, { name: g.name, color: g.color }]),
    );
    people[me.pub] = { name: me.name, color: me.color };
    const code = encodeCode(newSecret());
    next = await openRoom(code);
    if (!next || rooms.get(tag) !== rt) return stop("Open the list again and retry.");
    copyRegs(rt, next, true);
    next.data.expected = Object.fromEntries(Object.entries(people).filter(([pub]) => pub !== me!.pub));
    // Nobody else knows this secret yet, so there is nothing to download first.
    next.loaded = true;
    await flush(next);
    // Only point people to the new list once it is safely stored.
    if (next.data.dirty) return stop(offline);
    const d = moveD(tag);
    const content = await sealJson(rt.key, sealMove(sk, code, people), d);
    const ev = relay.sign(sk, relay.KIND_DOC, [["d", d], ["t", relay.tTag(tag)]], content, Math.floor(Date.now() / 1000));
    if (!(await relay.publish(ev))) return stop(offline);
    if (rooms.get(tag) !== rt) return stop("Open the list again and retry.");
    copyRegs(rt, next, true); // Anything that arrived while we were saving.
    swapRoom(rt, next, ev);
    return { ok: true, tag: next.data.tag };
  } finally {
    rt.moving = false;
  }
}

const seenPresence = new Set<string>();
const seenParties = new Set<string>();
const PARTY_ID_RE = /^[0-9a-z]{4,32}$/;
const ITEM_ID_RE = /^[a-z0-9]{4,24}$/;

function cleanPartyPing(raw: unknown, author: string, now: number): PartyPing | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !PARTY_ID_RE.test(o.id)) return undefined;
  const title = typeof o.title === "string" ? o.title.trim().slice(0, 120) : "";
  if (!title) return undefined;
  const startAt = typeof o.startAt === "number" && Number.isFinite(o.startAt) ? o.startAt : undefined;
  const at = typeof o.at === "number" && Number.isFinite(o.at) ? o.at : undefined;
  if (startAt === undefined || at === undefined) return undefined;
  if (startAt > now + 24 * 3600_000) return undefined;
  const ping: PartyPing = { id: o.id, title, startAt, by: author, at: Math.min(now + 60_000, at) };
  if (typeof o.itemId === "string" && ITEM_ID_RE.test(o.itemId)) ping.itemId = o.itemId;
  return isPartyActive(ping, now) ? ping : undefined;
}

async function ingestPresence(rt: Rt, ev: Event) {
  if (me && ev.pubkey === me.pub) return;
  if (seenPresence.has(ev.id)) return;
  if (seenPresence.size > 2000) seenPresence.clear();
  seenPresence.add(ev.id);
  const now = Math.floor(Date.now() / 1000);
  if (ev.created_at < now - 300 || ev.created_at > now + 300) return;
  let p: { w?: unknown; off?: unknown; live?: unknown; v?: unknown; vc?: unknown; vm?: unknown; ts?: unknown; party?: unknown; ready?: unknown };
  try {
    p = await openJson(rt.key, ev.content, "p:" + rt.data.tag);
  } catch {
    return;
  }
  const tag = rt.data.tag;
  if (!p || typeof p !== "object" || rooms.get(tag) !== rt) return;
  const prev = app.get().presence[tag]?.[ev.pubkey];
  const ts = typeof p.ts === "number" && Number.isFinite(p.ts) && p.ts > 0 && p.ts <= Date.now() + 300_000 ? p.ts : undefined;
  // Presence events can arrive late, twice (several relays), or within the same second: never let an older one win.
  if (prev) {
    if (ts !== undefined && prev.ts !== undefined) {
      if (ts <= prev.ts) return;
    } else if (prev.ca && ev.created_at < prev.ca) {
      return;
    }
  }
  const nowMs = Date.now();
  const pres: Presence = { at: Math.min(nowMs, ev.created_at * 1000 + 999), ca: ev.created_at, ...(ts !== undefined ? { ts } : {}) };
  if (!isOnline(pres, nowMs)) return;
  if (typeof p.w === "string" && p.w) pres.w = p.w.slice(0, 200);
  if (p.off === true) pres.off = true;
  const live = p.live as Record<string, unknown> | undefined;
  if (!pres.off && live && typeof live === "object" && typeof live.sid === "string" && SID_RE.test(live.sid)) {
    pres.live = {
      sid: live.sid,
      res: String(live.res ?? "").slice(0, 12),
      fps: Math.min(240, Math.max(1, Number(live.fps) | 0 || 30)),
      since: Math.min(nowMs, Number(live.since) || nowMs),
      a: live.a === true,
      ...(live.q === true ? { q: true } : {}),
    };
  }
  if (!pres.off && typeof p.v === "string" && SID_RE.test(p.v)) pres.v = p.v;
  if (!pres.off && typeof p.vc === "string" && SID_RE.test(p.vc)) {
    pres.vc = p.vc;
    if (p.vm === true) pres.vm = true;
  }
  if (!pres.off) {
    const party = cleanPartyPing(p.party, ev.pubkey, nowMs);
    if (party) pres.party = party;
    if (typeof p.ready === "string" && PARTY_ID_RE.test(p.ready)) pres.ready = p.ready;
  }
  // Fallback guard for older peers without `ts`: don't let a same-second non-live packet wipe a live stream.
  if (ts === undefined && prev?.ca === ev.created_at && prev.live && !pres.live && !pres.off) return;
  app.set((s) => ({ presence: { ...s.presence, [tag]: { ...(s.presence[tag] ?? {}), [ev.pubkey]: pres } } }));

  if (pres.party && prev?.party?.id !== pres.party.id) {
    const seenKey = `${tag}:${pres.party.id}`;
    if (!seenParties.has(seenKey)) {
      if (seenParties.size > 500) seenParties.clear();
      seenParties.add(seenKey);
      const st = app.get();
      if (st.partyReady[tag] !== pres.party.id) {
        const who = rt.view.memberMap.get(ev.pubkey)?.name ?? "Someone";
        const when = countdownText(pres.party.startAt, nowMs);
        const roomName = rt.view.meta?.name;
        const suffix = st.active !== tag && roomName ? ` in ${roomName}` : "";
        const partyId = pres.party.id;
        sfx.notify();
        toast(`${who} · ${pres.party.title} ${when}${suffix}`, {
          kind: "info",
          ms: 10_000,
          action: {
            label: "I'm in!",
            run: () => {
              const s = app.get();
              const current = activeParty(s.presence[tag], s.party[tag], s.partyReady[tag], myPub(), Date.now());
              if (!rooms.has(tag) || current?.party.id !== partyId) {
                toast("That watch party has ended.");
                return;
              }
              if (app.get().partyReady[tag] !== partyId) togglePartyReady(tag, partyId);
              if (app.get().active !== tag) go(tag);
            },
          },
        });
      }
    }
  }

  // Someone just came online: say hi back right away so they see us (and our stream) without waiting a minute.
  if (!pres.off && !isOnline(prev, nowMs)) {
    clearTimeout(helloTimer);
    helloTimer = setTimeout(() => void sendPresence(), 400 + Math.random() * 1200);
  }
}
let helloTimer: ReturnType<typeof setTimeout> | undefined;
let lastPresTs = 0;

// ---------- screen-share signals ----------
export const SID_RE = /^[0-9a-z]{8,24}$/;
type SignalHandler = (tag: string, from: string, msg: Record<string, unknown>) => void;
const signalHandlers: SignalHandler[] = [];
const seenSignals = new Set<string>();

export function onSignal(h: SignalHandler) {
  signalHandlers.push(h);
}

async function ingestSignal(rt: Rt, ev: Event) {
  if (seenSignals.has(ev.id)) return;
  if (seenSignals.size > 2000) seenSignals.clear();
  seenSignals.add(ev.id);
  const now = Math.floor(Date.now() / 1000);
  if (ev.created_at < now - 90 || ev.created_at > now + 90) return;
  let msg: unknown;
  try {
    msg = await openJson(rt.key, ev.content, "s:" + rt.data.tag);
  } catch {
    return;
  }
  if (rooms.get(rt.data.tag) !== rt || !msg || typeof msg !== "object" || Array.isArray(msg)) return;
  for (const h of signalHandlers) h(rt.data.tag, ev.pubkey, msg as Record<string, unknown>);
}

/** Sends a sealed handshake message to everyone in the list (only the addressed session acts on it). */
export async function sendSignal(tag: string, msg: Record<string, unknown>): Promise<boolean> {
  const rt = rooms.get(tag);
  if (!rt || !sk) return false;
  const content = await sealJson(rt.key, msg, "s:" + tag);
  if (rooms.get(tag) !== rt) return false;
  return relay.publish(relay.sign(sk, relay.KIND_SIGNAL, [["t", relay.tTag(tag)]], content, Math.floor(Date.now() / 1000)));
}

// ---------- subscription ----------
let unsub: (() => void) | null = null;
let rebroadcastTimer: ReturnType<typeof setTimeout> | undefined;
let syncedTimer: ReturnType<typeof setTimeout> | undefined;

function resubscribe() {
  unsub?.();
  known = new Set();
  for (const rt of rooms.values()) {
    rt.loaded = false;
    for (const p of Object.values(rt.data.parts)) known.add(p.ev.id);
    for (const m of rt.moves) known.add(m.ev.id);
  }
  clearTimeout(syncedTimer);
  const tags = [...rooms.keys()];
  unsub = relay.subscribe(
    tags,
    ingest,
    () => {
      const liveTags = tags.filter((t) => rooms.has(t));
      for (const t of liveTags) {
        const rt = rooms.get(t)!;
        rt.loaded = true;
        if (rt.data.dirty) scheduleFlush(rt, 500);
        void followMove(rt);
      }
      if (liveTags.length) app.set((s) => ({ synced: { ...s.synced, ...Object.fromEntries(liveTags.map((t) => [t, true])) } }));
      clearTimeout(rebroadcastTimer);
      rebroadcastTimer = setTimeout(rebroadcast, 6000);
    },
    have,
  );
  // If relays are slow, stop showing "syncing" after a while anyway.
  syncedTimer = setTimeout(() => {
    const liveTags = tags.filter((t) => rooms.has(t));
    if (liveTags.length) app.set((s) => ({ synced: { ...s.synced, ...Object.fromEntries(liveTags.map((t) => [t, true])) } }));
  }, 9000);
}

let movesSentAt = 0;
/** Re-sends every stored event (they're signed, so anyone can) so lists survive relays that forget. */
async function rebroadcast() {
  const now = Date.now();
  const moves = storedMoves();
  if (moves.length && now - movesSentAt > 6 * 3600_000) {
    movesSentAt = now;
    for (const m of moves) await relay.publish(m.ev);
  }
  for (const rt of rooms.values()) {
    if (now - rt.data.lastRebroadcast < 6 * 3600_000) continue;
    const previous = rt.data.lastRebroadcast;
    rt.data.lastRebroadcast = now;
    let ok = true;
    for (const p of Object.values(rt.data.parts)) {
      if (rooms.get(rt.data.tag) !== rt) break;
      if (!await relay.publish(p.ev)) { ok = false; break; }
      await new Promise((r) => setTimeout(r, 120));
    }
    if (rooms.get(rt.data.tag) !== rt) continue;
    if (!ok) rt.data.lastRebroadcast = previous;
    scheduleSave(rt);
  }
}

// ---------- presence ----------
async function sendPresence(off = false) {
  if (!sk || !me) return;
  clearTimeout(helloTimer);
  const st = app.get();
  const now = Date.now();
  const ts = (lastPresTs = Math.max(now, lastPresTs + 1));
  for (const rt of [...rooms.values()]) {
    const tag = rt.data.tag;
    const w = st.watching?.tag === tag && st.watching.until > now ? st.watching.title : undefined;
    const s = st.stream?.tag === tag ? st.stream : null;
    const live = s ? { sid: s.sid, res: s.label, fps: s.opts.fps, since: s.since, a: s.hasAudio, q: true } : undefined;
    const v = st.viewing?.tag === tag && st.viewing.phase !== "ended" && st.viewing.phase !== "failed" ? st.viewing.sid : undefined;
    const vc = st.voice?.tag === tag ? st.voice.vid : undefined;
    const vm = vc && st.voice?.muted ? true : undefined;
    const myParty = st.party[tag];
    const party = myParty && isPartyActive(myParty, now) ? myParty : undefined;
    const myReady = st.partyReady[tag];
    const act = activeParty(st.presence[tag], party ?? null, myReady ?? null, me.pub, now);
    const ready = act && myReady === act.party.id ? myReady : undefined;
    const content = await sealJson(rt.key, off ? { off: true, ts } : { w, live, v, vc, vm, party, ready, ts }, "p:" + tag);
    if (rooms.get(tag) !== rt) continue;
    void relay.publish(relay.sign(sk, relay.KIND_PRESENCE, [["t", relay.tTag(rt.data.tag)]], content, Math.floor(Date.now() / 1000)));
  }
}

/** Tell the list right now (stream started/stopped, started watching). */
export function sendPresenceNow() {
  void sendPresence();
}

export function setWatching(title: string | null) {
  const tag = app.get().active;
  app.set({ watching: tag && title ? { tag, title, until: Date.now() + 3 * 3600_000 } : null });
  void sendPresence();
}

export function startParty(tag: string, title: string, mins: number, itemId?: string) {
  if (!me || !rooms.has(tag)) return;
  const clean = title.trim().slice(0, 120);
  if (!clean) return;
  const now = Date.now();
  const ping: PartyPing = {
    id: hex(randomBytes(6)),
    title: clean,
    ...(itemId ? { itemId } : {}),
    startAt: now + Math.max(0, Math.round(mins)) * 60_000,
    by: me.pub,
    at: now,
  };
  app.set((s) => ({
    party: { ...s.party, [tag]: ping },
    partyReady: { ...s.partyReady, [tag]: ping.id },
  }));
  void sendPresence();
}

export function togglePartyReady(tag: string, partyId: string) {
  if (!me || !rooms.has(tag)) return;
  const isReady = app.get().partyReady[tag] === partyId;
  app.set((s) => {
    const partyReady = { ...s.partyReady };
    if (isReady) delete partyReady[tag];
    else partyReady[tag] = partyId;
    return { partyReady };
  });
  if (isReady) sfx.unpop();
  else sfx.pop();
  void sendPresence();
}

export function cancelParty(tag: string) {
  if (!me || !rooms.has(tag)) return;
  app.set((s) => {
    const party = { ...s.party };
    const partyReady = { ...s.partyReady };
    const prevId = party[tag]?.id;
    delete party[tag];
    if (prevId && partyReady[tag] === prevId) delete partyReady[tag];
    return { party, partyReady };
  });
  void sendPresence();
}

// ---------- boot ----------
let unwatchTheme: (() => void) | null = null;

export async function boot() {
  const recovered = await recoverStorageFromVault();
  void requestPersistence();
  const settings = load<Partial<Settings>>(LS.settings);
  if (settings) app.set((s) => ({ settings: { ...s.settings, ...settings } }));
  applyTheme(app.get().settings.theme ?? "dark");
  applyCalm(app.get().settings.calm);
  unwatchTheme?.();
  unwatchTheme = watchSystemTheme(() => app.get().settings.theme ?? "dark");
  app.set({ lastRead: load<Record<string, number>>(LS.read) ?? {} });

  const storedMe = load<Me>(LS.me);
  if (storedMe && /^[0-9a-f]{64}$/.test(storedMe.sk)) {
    try {
      const key = unhex(storedMe.sk);
      me = { ...storedMe, pub: getPublicKey(key), name: typeof storedMe.name === "string" && storedMe.name.trim() ? storedMe.name : "Friend" };
      sk = key;
    } catch {
      toast("This device couldn't open your profile. Paste your transfer code to recover it.", { kind: "error" });
    }
  }
  const codes = me ? storedCodes() : [];
  const order: string[] = [];
  for (const code of codes) {
    try {
      const secret = decodeCode(code);
      if (!secret) continue;
      const { tag } = await roomKeys(secret);
      const rt = await openRoom(code, load<RoomData>(LS.room(tag)));
      if (rt && !order.includes(rt.data.tag)) order.push(rt.data.tag);
    } catch {
      /* skip broken entry */
    }
  }
  const views: Record<string, RoomView> = {};
  const unsynced: Record<string, boolean> = {};
  for (const tag of order) {
    const rt = rooms.get(tag)!;
    views[tag] = rt.view;
    if (rt.data.dirty) unsynced[tag] = true;
  }

  const pendingJoin = readJoinFromHash();
  app.set({ me, order, views, unsynced, boot: me ? "ready" : "onboard", pendingJoin: me ? null : pendingJoin });
  if (recovered) toast("Recovered your profile and lists from this device's safety vault.", { kind: "ok", ms: 7000 });
  routeFromHash();
  if (!app.get().active && order.length) go(order[0], "next");
  if (me && pendingJoin) app.set({ modal: { type: "join", code: pendingJoin } });

  relay.warmUp();
  resubscribe();
  for (const rt of rooms.values()) if (rt.data.dirty) scheduleFlush(rt, 2000);

  setInterval(() => {
    const r = relay.relayStatus();
    const prev = app.get().relays;
    if (r.connected !== prev.connected || r.total !== prev.total) app.set({ relays: r });
    if (prev.connected === 0 && r.connected > 0) for (const rt of rooms.values()) if (rt.data.dirty) scheduleFlush(rt, 500);
  }, 2500);
  setInterval(() => {
    app.set({ tick: Date.now() });
    const st = app.get();
    if (document.visibilityState === "visible" || st.stream || st.viewing || st.voice) void sendPresence();
    for (const rt of [...rooms.values()]) void followMove(rt);
  }, 60_000);
  setTimeout(() => void sendPresence(), 2500);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveWaiting();
    else {
      void sendPresence();
      const a = app.get().active;
      if (a) markRead(a);
    }
  });
  window.addEventListener("pagehide", () => {
    saveWaiting();
    void sendPresence(true);
  });
  window.addEventListener("online", () => {
    app.set({ online: true });
    clearRuntimeFailures();
    for (const rt of rooms.values()) if (rt.data.dirty) scheduleFlush(rt, 500);
  });
  window.addEventListener("offline", () => app.set({ online: false }));
  window.addEventListener("hashchange", onHashChange);
  window.addEventListener("storage", (e) => {
    if (e.key === LS.me) {
      const profile = load<Me>(LS.me);
      if (profile?.sk !== me?.sk) location.reload();
      else if (profile) app.set({ me: me = profile });
    } else if (e.key === LS.rooms) void syncRoomsFromStorage();
    else if (e.key?.startsWith("wl:room:") && e.newValue) {
      const rt = rooms.get(e.key.slice(8));
      if (rt) {
        try {
          if (mergeStored(rt, JSON.parse(e.newValue))) scheduleSave(rt);
        } catch { /* Ignore a broken storage entry. */ }
      }
    } else if (e.key === LS.settings) {
      const settings = load<Partial<Settings>>(LS.settings);
      if (settings) {
        app.set((s) => ({ settings: { ...s.settings, ...settings } }));
        applyTheme(app.get().settings.theme ?? "dark");
        applyCalm(app.get().settings.calm);
      }
    } else if (e.key === LS.read) {
      const read = load<Record<string, number>>(LS.read);
      if (read) app.set({ lastRead: read });
    }
  });
}

function storedCodes(): string[] {
  const codes = load<unknown>(LS.rooms);
  return Array.isArray(codes) ? codes.filter((c): c is string => typeof c === "string") : [];
}

let syncingRooms = false;
let syncAgain = false;
async function syncRoomsFromStorage() {
  if (syncingRooms) { syncAgain = true; return; }
  syncingRooms = true;
  try {
    do {
      syncAgain = false;
      await refreshRoomList();
    } while (syncAgain);
  } finally {
    syncingRooms = false;
  }
}

async function refreshRoomList() {
  const codes = storedCodes();
  const order: string[] = [];
  for (const code of codes) {
    const secret = decodeCode(code);
    if (!secret) continue;
    const { tag } = await roomKeys(secret);
    const rt = rooms.get(tag) ?? (await openRoom(code, load<RoomData>(LS.room(tag))));
    if (rt && !order.includes(tag)) order.push(tag);
  }
  if (JSON.stringify(storedCodes()) !== JSON.stringify(codes)) {
    syncAgain = true;
    return;
  }
  // A list that moved to a new invite link in another tab: bring along what only this tab knew.
  for (const m of storedMoves()) {
    const from = m.from && !order.includes(m.from) ? rooms.get(m.from) : undefined;
    const to = m.to && order.includes(m.to) ? rooms.get(m.to) : undefined;
    if (!from || !to) continue;
    copyRegs(from, to, false);
    computeView(to);
    persistRoom(to);
    scheduleFlush(to, 500);
    if (app.get().active === m.from) app.set({ active: m.to! });
  }
  for (const tag of [...rooms.keys()]) if (!order.includes(tag)) disposeRoom(tag);
  const active = app.get().active;
  applyRoomOrder(order);
  if (active !== app.get().active) go(app.get().active);
  resubscribe();
}

// Apply identical cleanup whether we left here or in a different tab.
function applyRoomOrder(order: string[]) {
  const keep = new Set(order);
  const remaining = <T>(values: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(values).filter(([tag]) => keep.has(tag)));
  const views = Object.fromEntries(order.map((tag) => [tag, rooms.get(tag)!.view]));
  app.set((s) => ({
    order, views,
    active: s.active && keep.has(s.active) ? s.active : order[0] ?? null,
    ...(s.active && !keep.has(s.active) ? { modal: null, drawer: false } : {}),
    watching: s.watching && keep.has(s.watching.tag) ? s.watching : null,
    presence: remaining(s.presence),
    synced: remaining(s.synced),
    unsynced: remaining(s.unsynced),
    party: remaining(s.party),
    partyReady: remaining(s.partyReady),
    moved: remaining(s.moved),
    lastRead: remaining(s.lastRead),
  }));
}

// ---------- identity ----------
export function createMe(name: string, color: number) {
  sk = generateSecretKey();
  me = { sk: hex(sk), pub: getPublicKey(sk), name: name.trim().slice(0, 32), color };
  save(LS.me, me);
  app.set({ me, boot: "ready" });
}

export function updateMe(name: string, color: number) {
  if (!me) return;
  me = { ...me, name: name.trim().slice(0, 32) || me.name, color };
  save(LS.me, me);
  app.set({ me });
  for (const tag of rooms.keys()) writeMember(tag);
}

function writeMember(tag: string, left = false) {
  const rt = rooms.get(tag);
  if (!me || !rt) return;
  const prev = rt.data.mine["m:" + me.pub]?.v as Member | undefined;
  const m: Member = { name: me.name, color: me.color, since: prev?.since ?? Date.now() };
  if (left) m.left = true;
  write(tag, [["m:" + me.pub, m]]);
}

/** Moving to another device: identity + list codes. Treat like a password. */
export function exportTransfer(): string {
  if (!me) return "";
  const codes = app.get().order.map((t) => rooms.get(t)?.data.code).filter((c): c is string => !!c);
  return encodeTransfer({ sk: me.sk, name: me.name, color: me.color, codes });
}

export async function importTransfer(text: string, onBlocked?: (reason: string) => void): Promise<boolean> {
  const o = decodeTransfer(text);
  if (!o) return false;
  try {
    const prevPub = me?.pub;
    const nextSk = unhex(o.sk);
    const nextPub = getPublicKey(nextSk);
    // Switching profiles on a device that already had lists: clear the old profile's local rooms first.
    if (prevPub && prevPub !== nextPub) {
      if ([...rooms.values()].some((rt) => hasUnpublishedLocal(rt, prevPub))) {
        onBlocked?.("Some changes are only on this device. Wait for them to sync before switching profiles.");
        return false;
      }
      for (const tag of [...rooms.keys()]) {
        disposeRoom(tag);
        try {
          localStorage.removeItem(LS.room(tag));
        } catch {
          /* ignore */
        }
      }
      app.set({ order: [], views: {}, synced: {}, presence: {}, lastRead: {}, party: {}, partyReady: {}, active: null, watching: null });
      save(LS.read, {});
      save(LS.rooms, []);
      resubscribe();
    }
    sk = nextSk;
    me = { sk: o.sk, pub: nextPub, name: o.name, color: o.color };
    save(LS.me, me);
    app.set({ me, boot: "ready" });
    for (const c of o.codes) await joinRoom(c, true);
    const first = app.get().order[0];
    if (first && !app.get().active) go(first, "next");
    return true;
  } catch {
    return false;
  }
}

// ---------- watchlists ----------
export async function createRoom(
  name: string,
  icon: string,
  color: number,
  extra?: Partial<Omit<Meta, "name" | "icon" | "color">>,
): Promise<string | null> {
  const code = encodeCode(newSecret());
  const rt = await openRoom(code);
  if (!rt || !me) return null;
  const tag = rt.data.tag;
  app.set((s) => ({
    order: [...s.order, tag],
    views: { ...s.views, [tag]: rt.view },
    synced: { ...s.synced, [tag]: true },
    lastRead: { ...s.lastRead, [tag]: Date.now() },
  }));
  saveRoomList({ add: code });
  const meta: Meta = {
    name: name.trim() || "Watchlist",
    icon,
    color,
    ...(extra?.desc?.trim() ? { desc: extra.desc.trim() } : {}),
    ...(extra?.bg ? { bg: extra.bg } : {}),
    ...(extra?.fx && extra.fx !== "none" ? { fx: extra.fx } : {}),
    ...(extra?.shape && extra.shape !== "squircle" ? { shape: extra.shape } : {}),
    ...(extra?.banner && extra.banner !== "none" ? { banner: extra.banner } : {}),
  };
  write(tag, [["meta", meta]]);
  writeMember(tag);
  resubscribe();
  go(tag, "next");
  return tag;
}

export type JoinResult = { ok: true; tag: string; already: boolean } | { ok: false; error: string };

export async function joinRoom(input: string, quiet = false): Promise<JoinResult> {
  const secret = decodeCode(input);
  if (!secret) return { ok: false, error: "That invite link or code doesn't look right. Copy the whole thing and try again." };
  const code = encodeCode(secret);
  const { tag } = await roomKeys(secret);
  if (rooms.has(tag) && app.get().order.includes(tag)) {
    if (!quiet) go(tag, "next");
    return { ok: true, tag, already: true };
  }
  const rt = await openRoom(code);
  if (!rt) return { ok: false, error: "Couldn't open that watchlist." };
  if (app.get().order.includes(tag)) {
    if (!quiet) go(tag, "next");
    return { ok: true, tag, already: true };
  }
  app.set((s) => ({
    order: [...s.order, tag],
    views: { ...s.views, [tag]: rt.view },
    lastRead: { ...s.lastRead, [tag]: Date.now() },
  }));
  saveRoomList({ add: code });
  writeMember(tag);
  resubscribe();
  if (!quiet) go(tag, "next");
  return { ok: true, tag, already: false };
}

export async function leaveRoom(tag: string) {
  const rt = rooms.get(tag);
  if (!rt || rt.leaving) return;
  rt.leaving = true;
  if (rt.flushing) await rt.flushing;
  if (rooms.get(tag) !== rt) return;
  const hadUnsyncedChanges = hasUnpublishedLocal(rt, myPub());
  writeMember(tag, true);
  const leaveRevision = rt.revision;
  await flush(rt).catch(() => {});
  if (rooms.get(tag) !== rt) return;
  if (rt.data.dirty && (hadUnsyncedChanges || rt.revision !== leaveRevision)) {
    rt.leaving = false;
    writeMember(tag);
    toast("Your changes are still on this device. Try leaving again after they sync.", { kind: "error" });
    return;
  }
  disposeRoom(tag);
  try {
    localStorage.removeItem(LS.room(tag));
  } catch {
    /* ignore */
  }
  void vaultDelete(LS.room(tag));
  void deleteSnapshots(tag);
  applyRoomOrder(app.get().order.filter((t) => t !== tag));
  save(LS.read, app.get().lastRead);
  saveRoomList({ remove: rt.data.code });
  resubscribe();
  const a = app.get().active;
  setHash(a ? `/l/${a}/${app.get().channel}` : "/");
}

export function moveRoom(tag: string, toIndex: number) {
  app.set((s) => {
    const order = s.order.filter((t) => t !== tag);
    order.splice(Math.max(0, Math.min(toIndex, order.length)), 0, tag);
    return { order };
  });
  saveRoomList();
}

export function renameRoom(tag: string, meta: Meta) {
  write(tag, [["meta", meta]]);
}

/** The list's connection helper for streams and calls. null removes it. */
export function setHelper(tag: string, helper: Helper | null) {
  write(tag, [["turn", helper]]);
}

export function codeOf(tag: string) {
  return rooms.get(tag)?.data.code ?? "";
}

// ---------- data safety & backup ----------
/** Forces pending writes out, rebroadcasts every signed event to all connected relays, and saves a local vault snapshot. */
export async function backupNow(tag: string): Promise<{ ok: boolean; relays: number; total: number; events: number }> {
  const rt = rooms.get(tag);
  const total = relay.RELAYS.length;
  if (!rt || !me) return { ok: false, relays: 0, total, events: 0 };
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  if (online) {
    // Respect the loaded gate so two devices on the same profile never clobber each other.
    const deadline = Date.now() + 13_000;
    while ((!rt.loaded || rt.pending.size > 0) && rooms.get(tag) === rt && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    if (rooms.get(tag) !== rt) return { ok: false, relays: 0, total, events: 0 };
    // Drain any in-flight flush and queued flushAgain so every recent change is signed into parts.
    for (let tries = 0; tries < 4 && rooms.get(tag) === rt; tries++) {
      if (rt.flushing) {
        await rt.flushing.catch(() => {});
      } else if (rt.data.dirty && rt.loaded && !rt.pending.size) {
        await flush(rt).catch(() => {});
      } else {
        break;
      }
      if (!rt.data.dirty && !rt.flushing && !rt.flushAgain) break;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (rooms.get(tag) !== rt) return { ok: false, relays: 0, total, events: 0 };
  persistRoom(rt);
  let ratings = 0;
  for (const it of rt.view.items) ratings += Object.keys(it.ratings).length;
  await maybeSaveSnapshot(
    tag,
    { name: rt.view.meta?.name ?? "Watchlist", items: rt.view.items.length, ratings },
    rt.data,
    true,
  );
  const parts = Object.values(rt.data.parts);
  if (!parts.length) return { ok: !rt.data.dirty, relays: relay.relayStatus().connected, total, events: 0 };
  let minAcks = Infinity;
  for (const p of parts) {
    if (rooms.get(tag) !== rt) return { ok: false, relays: 0, total, events: 0 };
    const { acks } = await relay.publishCount(p.ev);
    if (acks < minAcks) minAcks = acks;
  }
  const relays = Number.isFinite(minAcks) ? minAcks : 0;
  if (relays > 0) {
    rt.data.lastRebroadcast = Date.now();
    scheduleSave(rt);
  }
  return { ok: relays > 0 && !rt.data.dirty, relays, total, events: parts.length };
}

/** Merges missing or accidentally removed titles (and your own missing ratings/takes) back from a local vault snapshot. */
export function restoreSnapshot(tag: string, snap: RoomSnapshot): { restored: number; ratings: number } {
  const rt = rooms.get(tag);
  const live = getRoom(tag);
  if (!rt || !live || !me || !snap?.data || typeof snap.data !== "object") return { restored: 0, ratings: 0 };
  const raw = snap.data as Partial<RoomData>;
  const win = new Map<string, Winner>();
  for (const p of Object.values(raw.parts ?? {})) {
    if (!p?.regs || typeof p.pub !== "string") continue;
    for (const [k, r] of Object.entries(sanitizeRegs(p.regs, p.pub))) putWinner(win, k, r.v, r.t, p.pub);
  }
  for (const [k, r] of Object.entries(sanitizeRegs(raw.mine ?? {}, me.pub, Infinity))) putWinner(win, k, r.v, r.t, me.pub);
  const old = deriveView(win);
  const entries: [string, unknown][] = [];
  const removedIds = new Set(live.removed.map((r) => r.id));
  let restored = 0;
  let ratings = 0;
  const now = Date.now();
  let q = Math.max(now, live.byStatus.next.at(-1)?.status.q ?? 0);

  for (const item of old.items) {
    if (removedIds.has(item.id)) {
      entries.push(["d:" + item.id, false]);
      restored++;
      continue;
    }
    const existing = live.byId.get(item.id) ?? live.items.find((x) => sameWork(x, item));
    if (!existing) {
      const id = item.id;
      const base: ItemBase = {
        title: item.title,
        kind: item.kind,
        by: me.pub,
        at: item.at,
        ...(item.fmt ? { fmt: item.fmt } : {}),
        ...(item.bucket ? { bucket: true } : {}),
        ...(item.bucket && item.bcat ? { bcat: item.bcat } : {}),
        ...(item.year ? { year: item.year } : {}),
        ...(item.mins ? { mins: item.mins } : {}),
        ...(item.poster ? { poster: item.poster } : {}),
        ...(item.url ? { url: item.url } : {}),
        ...(item.sub ? { sub: item.sub } : {}),
        ...(item.src ? { src: item.src } : {}),
      };
      entries.push(["i:" + id, base], ["s:" + id, { st: item.status.st, at: item.status.at, q: item.status.st === "next" ? ++q : item.status.q }]);
      if (item.progress) entries.push(["p:" + id, item.progress]);
      if (item.tags.length) entries.push(["t:" + id, item.tags]);
      const directRating = item.directRatings ? item.directRatings[me.pub] : !item.epRatings ? item.ratings[me.pub] : undefined;
      if (directRating !== undefined) {
        entries.push([`r:${id}:${me.pub}`, directRating]);
        ratings++;
      }
      if (item.takes[me.pub]?.text) entries.push([`n:${id}:${me.pub}`, item.takes[me.pub].text]);
      if (item.epRatings) {
        for (const [ep, byWho] of Object.entries(item.epRatings)) {
          if (byWho[me.pub] !== undefined) {
            entries.push([`er:${id}:${ep}:${me.pub}`, byWho[me.pub]]);
            ratings++;
          }
        }
      }
      if (item.epTakes) {
        for (const [ep, byWho] of Object.entries(item.epTakes)) {
          if (byWho[me.pub]?.text) entries.push([`en:${id}:${ep}:${me.pub}`, byWho[me.pub].text]);
        }
      }
      restored++;
    } else {
      const directRating = item.directRatings ? item.directRatings[me.pub] : !item.epRatings ? item.ratings[me.pub] : undefined;
      const existingDirect = existing.directRatings ? existing.directRatings[me.pub] : !existing.epRatings ? existing.ratings[me.pub] : undefined;
      if (directRating !== undefined && existingDirect === undefined) {
        entries.push([`r:${existing.id}:${me.pub}`, directRating]);
        ratings++;
      }
      if (item.takes[me.pub]?.text && !existing.takes[me.pub]?.text) {
        entries.push([`n:${existing.id}:${me.pub}`, item.takes[me.pub].text]);
      }
      if (item.epRatings) {
        for (const [ep, byWho] of Object.entries(item.epRatings)) {
          if (byWho[me.pub] !== undefined && existing.epRatings?.[ep]?.[me.pub] === undefined) {
            entries.push([`er:${existing.id}:${ep}:${me.pub}`, byWho[me.pub]]);
            ratings++;
          }
        }
      }
      if (item.epTakes) {
        for (const [ep, byWho] of Object.entries(item.epTakes)) {
          if (byWho[me.pub]?.text && !existing.epTakes?.[ep]?.[me.pub]?.text) {
            entries.push([`en:${existing.id}:${ep}:${me.pub}`, byWho[me.pub].text]);
          }
        }
      }
    }
  }
  if (entries.length) write(tag, entries);
  return { restored, ratings };
}

// ---------- items ----------
export function importBackup(tag: string, preview: ImportPlan, personal?: PersonalEntry[]) {
  const rt = rooms.get(tag);
  if (!rt || !me) throw new Error("Open the list again to import your backup.");
  const live = getRoom(tag)!;
  const { items, sites } = missingFrom(live, preview);
  const personalById = new Map((personal ?? []).map((p) => [p.sourceId, p]));
  const entries: [string, unknown][] = [];
  const now = Date.now();
  let q = Math.max(now, rt.view.byStatus.next.at(-1)?.status.q ?? 0);
  let ratings = 0;
  const importedSourceIds = new Set<string>();
  // Fresh keys keep old removals, ratings and edits separate, even while offline.
  for (const [i, { id: sourceId, status, progress, tags, ...fields }] of items.entries()) {
    const id = "c" + hex(randomBytes(8));
    const at = now - i;
    entries.push(["i:" + id, { ...fields, by: me.pub, at }], ["s:" + id, { st: status, at, q: ++q }]);
    if (progress) entries.push(["p:" + id, progress]);
    if (tags.length) entries.push(["t:" + id, tags]);
    const mine = personalById.get(sourceId);
    if (mine) {
      importedSourceIds.add(sourceId);
      if (mine.rating !== undefined) {
        entries.push([`r:${id}:${me.pub}`, mine.rating]);
        ratings++;
      }
      if (mine.take) entries.push([`n:${id}:${me.pub}`, mine.take]);
      if (mine.epRatings) {
        for (const [ep, val] of Object.entries(mine.epRatings)) {
          entries.push([`er:${id}:${ep}:${me.pub}`, val]);
          ratings++;
        }
      }
      if (mine.epTakes) {
        for (const [ep, txt] of Object.entries(mine.epTakes)) entries.push([`en:${id}:${ep}:${me.pub}`, txt]);
      }
    }
  }
  // Restore your missing own ratings/takes onto items already in the list without overwriting existing ones.
  for (const p of personal ?? []) {
    if (importedSourceIds.has(p.sourceId)) continue;
    const match = live.byId.get(p.sourceId) ?? live.items.find((it) => sameWork(it, p.fields));
    if (!match) continue;
    const existingDirect = match.directRatings ? match.directRatings[me.pub] : !match.epRatings ? match.ratings[me.pub] : undefined;
    if (p.rating !== undefined && existingDirect === undefined) {
      entries.push([`r:${match.id}:${me.pub}`, p.rating]);
      ratings++;
    }
    if (p.take && !match.takes[me.pub]?.text) entries.push([`n:${match.id}:${me.pub}`, p.take]);
    if (p.epRatings) {
      for (const [ep, val] of Object.entries(p.epRatings)) {
        if (match.epRatings?.[ep]?.[me.pub] === undefined) {
          entries.push([`er:${match.id}:${ep}:${me.pub}`, val]);
          ratings++;
        }
      }
    }
    if (p.epTakes) {
      for (const [ep, txt] of Object.entries(p.epTakes)) {
        if (!match.epTakes?.[ep]?.[me.pub]?.text) entries.push([`en:${match.id}:${ep}:${me.pub}`, txt]);
      }
    }
  }
  for (const site of sites) entries.push(["l:s" + hex(randomBytes(8)), site]);
  if (entries.length) write(tag, entries);
  return personal ? { titles: items.length, sites: sites.length, ratings } : { titles: items.length, sites: sites.length };
}

// Dragging to the end can put the last position ahead of the clock.
function appendPosition(tag: string, st: Status, now: number) {
  const tail = st === "next" ? getRoom(tag)?.byStatus.next.at(-1) : undefined;
  return tail ? Math.max(now, tail.status.q + 1) : now;
}

export function addResults(tag: string, results: Result[], st: Status): number {
  const rt = rooms.get(tag);
  if (!rt || !me) return 0;
  const now = Date.now();
  const entries: [string, unknown][] = [];
  const accepted = freshResults(getRoom(tag)!, results);
  const q = appendPosition(tag, st, now);
  const needRuntime: { id: string; base: ItemBase }[] = [];
  accepted.forEach((r, i) => {
    const base: ItemBase = { title: r.title, kind: r.kind, by: me!.pub, at: now + i };
    if (r.kind === "book" && r.fmt) base.fmt = r.fmt;
    if (r.year) base.year = r.year;
    if (r.mins) base.mins = r.mins;
    if (r.poster) base.poster = r.poster;
    if (r.url) base.url = r.url;
    if (r.sub) base.sub = r.sub;
    base.src = r.src;
    entries.push(["i:" + r.id, base], ["s:" + r.id, { st, at: now + i, q: q + i }]);
    if (rt.data.mine["d:" + r.id] || Object.values(rt.data.parts).some((p) => p.regs["d:" + r.id])) entries.push(["d:" + r.id, false]);
    if (!base.mins && isMovieItem(base)) needRuntime.push({ id: r.id, base });
  });
  if (entries.length) write(tag, entries);
  // Silently save exact IMDb/Wikidata/AniList/Kitsu runtime onto newly added movies in real browser sessions.
  if (needRuntime.length && typeof document !== "undefined" && typeof (document as unknown as { createElement?: unknown }).createElement === "function") {
    for (const { id, base } of needRuntime) {
      void fetchRuntimeForItem(base).then((mins) => {
        if (!mins || !rooms.has(tag)) return;
        const cur = getRoom(tag)?.byId.get(id);
        if (cur && cur.mins === undefined && isMovieItem(cur)) editItem(tag, cur, { mins });
      });
    }
  }
  return accepted.length;
}

export function freshResults(view: RoomView, results: Result[]) {
  const accepted: Result[] = [];
  for (const r of results) {
    if (!view.byId.has(r.id) && !view.items.some((i) => sameWork(i, r)) &&
        !accepted.some((p) => p.id === r.id || sameWork(p, r))) accepted.push(r);
  }
  return accepted;
}

export function addCustom(tag: string, title: string, kind: ItemBase["kind"], url: string | undefined, st: Status) {
  const id = "c" + hex(randomBytes(6));
  const now = Date.now();
  const base: ItemBase = { title: title.trim().slice(0, 200), kind, by: myPub(), at: now };
  if (url) base.url = url;
  write(tag, [
    ["i:" + id, base],
    ["s:" + id, { st, at: now, q: appendPosition(tag, st, now) }],
  ]);
  return id;
}

export function addBucketItem(
  tag: string,
  input: { title: string; bcat?: BucketCat; sub?: string; url?: string },
  st: Status,
) {
  const title = input.title.trim().slice(0, 200);
  if (!title) return null;
  const id = "b" + hex(randomBytes(6));
  const now = Date.now();
  const base: ItemBase = { title, kind: "other", bucket: true, by: myPub(), at: now };
  if (input.bcat) base.bcat = input.bcat;
  const sub = input.sub?.trim().slice(0, 160);
  if (sub) base.sub = sub;
  if (input.url) base.url = input.url;
  write(tag, [
    ["i:" + id, base],
    ["s:" + id, { st, at: now, q: appendPosition(tag, st, now) }],
  ]);
  return id;
}

export function editItem(tag: string, item: Item, patch: Partial<Pick<ItemBase, "title" | "url" | "kind" | "fmt" | "bcat" | "sub" | "year" | "poster" | "mins">>) {
  const base: ItemBase = {
    title: item.title,
    kind: item.kind,
    by: item.by,
    at: item.at,
    ...(item.fmt ? { fmt: item.fmt } : {}),
    ...(item.bucket ? { bucket: true } : {}),
    ...(item.bucket && item.bcat ? { bcat: item.bcat } : {}),
    ...(item.year ? { year: item.year } : {}),
    ...(item.mins ? { mins: item.mins } : {}),
    ...(item.poster ? { poster: item.poster } : {}),
    ...(item.url ? { url: item.url } : {}),
    ...(item.sub ? { sub: item.sub } : {}),
    ...(item.src ? { src: item.src } : {}),
    ...patch,
  };
  if (!base.url) delete base.url;
  if (!base.sub) delete base.sub;
  if (!base.year) delete base.year;
  if (!base.mins || base.bucket) delete base.mins;
  if (!base.poster) delete base.poster;
  if (!base.fmt || base.kind !== "book") delete base.fmt;
  if (!base.bucket) delete base.bcat;
  else if (!base.bcat) delete base.bcat;
  write(tag, [["i:" + item.id, base]]);
}

export type CopyItemResult = { ok: true; id: string; status: Status } | { ok: false; reason: "missing" | "exists" };

/** Copies a title or bucket goal (with its tags) into another list, skipping duplicates. */
export function copyItemToRoom(fromTag: string, toTag: string, itemId: string, st?: Status): CopyItemResult {
  if (!me || fromTag === toTag) return { ok: false, reason: "missing" };
  const from = getRoom(fromTag);
  const to = getRoom(toTag);
  const toRt = rooms.get(toTag);
  const item = from?.byId.get(itemId);
  if (!from || !to || !toRt || !item) return { ok: false, reason: "missing" };
  if (to.byId.has(item.id) || to.items.some((other) => sameWork(other, item))) return { ok: false, reason: "exists" };
  const id = item.src ? item.id : (item.bucket ? "b" : "c") + hex(randomBytes(6));
  const now = Date.now();
  const targetSt: Status = st ?? (item.status.st === "done" ? "backlog" : item.status.st);
  const base: ItemBase = {
    title: item.title,
    kind: item.kind,
    by: me.pub,
    at: now,
    ...(item.fmt ? { fmt: item.fmt } : {}),
    ...(item.bucket ? { bucket: true } : {}),
    ...(item.bucket && item.bcat ? { bcat: item.bcat } : {}),
    ...(item.year ? { year: item.year } : {}),
    ...(item.mins ? { mins: item.mins } : {}),
    ...(item.poster ? { poster: item.poster } : {}),
    ...(item.url ? { url: item.url } : {}),
    ...(item.sub ? { sub: item.sub } : {}),
    ...(item.src ? { src: item.src } : {}),
  };
  const entries: [string, unknown][] = [
    ["i:" + id, base],
    ["s:" + id, { st: targetSt, at: now, q: appendPosition(toTag, targetSt, now) }],
  ];
  if (item.tags.length) entries.push(["t:" + id, item.tags]);
  if (toRt.data.mine["d:" + id] || Object.values(toRt.data.parts).some((p) => p.regs["d:" + id])) entries.push(["d:" + id, false]);
  write(toTag, entries);
  return { ok: true, id, status: targetSt };
}

export function setStatus(tag: string, id: string, st: Status) {
  const now = Date.now();
  write(tag, [["s:" + id, { st, at: now, q: appendPosition(tag, st, now) }]]);
}

/** Moves multiple items to a status in one batched write, preserving selection order in Next Up. */
export function batchSetStatus(tag: string, ids: readonly string[], st: Status): number {
  const view = getRoom(tag);
  if (!view || !ids.length) return 0;
  const now = Date.now();
  let q = appendPosition(tag, st, now);
  const pairs: [string, unknown][] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const item = view.byId.get(id);
    if (!item || item.status.st === st) continue;
    pairs.push(["s:" + id, { st, at: now, q }]);
    if (st === "next") q++;
  }
  if (!pairs.length) return 0;
  write(tag, pairs);
  return pairs.length;
}

export function moveToTop(tag: string, id: string) {
  const view = getRoom(tag);
  const item = view?.byId.get(id);
  if (!view || !item) return;
  const first = shelfItems(view, shelfOf(item)).next[0];
  if (first?.id === id) return;
  const q = first ? first.status.q - 1 : Date.now();
  write(tag, [["s:" + id, { st: "next", at: item.status.st === "next" ? item.status.at : Date.now(), q }]]);
}

/** Drag reorder inside Next Up: put `id` right before `beforeId` (or at the end). */
export function reorderNext(tag: string, id: string, beforeId: string | null) {
  const view = getRoom(tag);
  const item = view?.byId.get(id);
  if (!view || !item || item.status.st !== "next") return;
  const updates = computeNextOrder(
    shelfItems(view, shelfOf(item)).next.map((x) => ({ id: x.id, q: x.status.q })),
    id,
    beforeId,
  );
  if (!updates.length) return;
  write(
    tag,
    updates.map((u) => ["s:" + u.id, { st: "next" as Status, at: view.byId.get(u.id)?.status.at ?? Date.now(), q: u.q }]),
  );
}

/** Moves an item one slot earlier (-1) or later (+1) inside Next Up (handy on phones and keyboard). */
export function moveInNext(tag: string, id: string, delta: -1 | 1) {
  const view = getRoom(tag);
  const item = view?.byId.get(id);
  if (!view || !item) return;
  const list = shelfItems(view, shelfOf(item)).next;
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) return;
  const to = idx + delta;
  if (to < 0 || to >= list.length) return;
  const beforeId = delta < 0 ? list[to].id : list[to + 1]?.id ?? null;
  reorderNext(tag, id, beforeId);
}

export function rate(tag: string, id: string, v: number | null) {
  write(tag, [[`r:${id}:${myPub()}`, v]]);
}

export function setTake(tag: string, id: string, text: string) {
  write(tag, [[`n:${id}:${myPub()}`, text]]);
}

export function rateEpisode(tag: string, id: string, epKey: string, v: number | null) {
  write(tag, [[`er:${id}:${epKey}:${myPub()}`, v]]);
}

export function setEpisodeTake(tag: string, id: string, epKey: string, text: string) {
  write(tag, [[`en:${id}:${epKey}:${myPub()}`, text]]);
}

export function setTags(tag: string, id: string, tags: string[]) {
  write(tag, [["t:" + id, tags]]);
}

export function toggleVote(tag: string, id: string) {
  const item = getRoom(tag)?.byId.get(id);
  if (!item || !me) return;
  const ok = item.status.st === "next" || item.status.st === "backlog" || (item.bucket && item.status.st === "watching");
  if (!ok) return;
  write(tag, [[`v:${id}:${me.pub}`, item.votes.includes(me.pub) ? null : true]]);
  sfx.tap();
}

export function setProgress(tag: string, id: string, prog: ProgressVal | null) {
  if (!prog) return write(tag, [["p:" + id, null]]);
  const at = prog.at.trim().slice(0, 40);
  const note = prog.note?.trim().slice(0, 140);
  write(tag, [["p:" + id, at || note ? { at, ...(note ? { note } : {}) } : null]]);
}

export function removeItem(tag: string, id: string) {
  write(tag, [["d:" + id, true]]);
}

export function restoreItem(tag: string, id: string) {
  write(tag, [["d:" + id, false]]);
}

export function batchRemoveItems(tag: string, ids: readonly string[]): string[] {
  const view = getRoom(tag);
  if (!view || !ids.length) return [];
  const valid = [...new Set(ids)].filter((id) => view.byId.has(id));
  if (!valid.length) return [];
  write(tag, valid.map((id) => ["d:" + id, true]));
  return valid;
}

export function batchRestoreItems(tag: string, ids: readonly string[]) {
  if (!ids.length) return;
  write(tag, [...new Set(ids)].map((id) => ["d:" + id, false]));
}

// ---------- sites ----------
export function saveSite(tag: string, id: string | undefined, name: string, url: string) {
  write(tag, [["l:" + (id ?? "s" + hex(randomBytes(5))), { name: name.trim(), url }]]);
}

export function removeSite(tag: string, id: string) {
  write(tag, [["l:" + id, null]]);
}

// ---------- settings ----------
export function updateSettings(patch: Partial<Settings>) {
  app.set((s) => ({ settings: { ...s.settings, ...patch } }));
  if ("theme" in patch) applyTheme(app.get().settings.theme ?? "dark");
  if ("calm" in patch) applyCalm(patch.calm);
  save(LS.settings, app.get().settings);
}

export function markRead(tag: string) {
  const v = rooms.get(tag)?.view;
  if (!v || (app.get().lastRead[tag] ?? 0) >= v.maxT) return;
  app.set((s) => ({ lastRead: { ...s.lastRead, [tag]: v.maxT } }));
  save(LS.read, app.get().lastRead);
}

export function unreadCount(view: RoomView | undefined, lastRead: number, mePub: string) {
  if (!view) return 0;
  let n = 0;
  for (const a of view.activity) {
    if (a.t <= lastRead) break;
    if (a.by !== mePub) n++;
  }
  return n;
}

// ---------- routing ----------

function setHash(path: string) {
  const want = "#" + path;
  if (location.hash !== want) history.replaceState(null, "", want);
}

function readJoinFromHash(): string | null {
  const m = location.hash.match(/^#\/join\/([1-9A-HJ-NP-Za-km-z]{18,30})/);
  if (m) {
    setHash("/");
    return m[1];
  }
  return null;
}

export function go(tag: string | null, channel?: Channel) {
  if (tag && !rooms.has(tag)) return;
  const ch = channel ?? app.get().channel;
  app.set({ active: tag, channel: ch, drawer: false, modal: null });
  if (tag) {
    setHash(`/l/${tag}/${ch}`);
    markRead(tag);
  } else setHash("/");
}

function routeFromHash() {
  const m = location.hash.match(/^#\/l\/([0-9a-f]{24})\/([^/?#]+)/);
  if (m && rooms.has(m[1])) {
    const ch = isBoardChannel(m[2]) || isTierChannel(m[2]) ? m[2] : TOGETHER.find((ch) => ch === m[2]) ?? "next";
    app.set({ active: m[1], channel: ch, drawer: false, modal: null });
    markRead(m[1]);
  }
}

function onHashChange() {
  const code = readJoinFromHash();
  if (code) {
    if (app.get().boot === "ready") app.set({ modal: { type: "join", code } });
    else app.set({ pendingJoin: code });
    return;
  }
  routeFromHash();
}

export async function finishOnboarding() {
  const code = app.get().pendingJoin;
  app.set({ pendingJoin: null });
  if (code) {
    const r = await joinRoom(code);
    if (r.ok) {
      sfx.success();
      toast("You're in! Say hi to the list.", { kind: "ok" });
    } else toast(r.error, { kind: "error" });
  }
}

// Debug handle for tests (read-only views + flush).
(globalThis as Record<string, unknown>).__woahlist = {
  rooms,
  saveWaiting,
  flushAll: () => Promise.all([...rooms.values()].map((rt) => flush(rt))),
};
