// Everything the app does: identity, watchlists, writes, publishing, receiving, presence, persistence.
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { hex, unhex, importKey, sealJson, openJson, hash36, randomBytes } from "./crypto";
import { decodeCode, decodeTransfer, encodeCode, encodeTransfer, newSecret, roomKeys } from "./invite";
import { computeNextOrder, deriveView, putWinner, sanitizeRegs, cleanValue, type RoomView, type Item } from "./crdt";
import type { ItemBase, Meta, Regs, Status, Winner, Member } from "./model";
import * as relay from "./relay";
import type { Event } from "./relay";
import { app, toast, isOnline, type Channel, type Me, type Settings, type Presence } from "./store";
import type { Result } from "./search";
import { sfx } from "./sfx";

// ---------- persistence ----------
const LS = {
  me: "wl:me",
  rooms: "wl:rooms",
  settings: "wl:settings",
  read: "wl:read",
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
    localStorage.setItem(key, JSON.stringify(value));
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

// ---------- rooms ----------
interface Part {
  pub: string;
  d: string;
  ca: number;
  regs: Regs;
  ev: Event;
}

interface RoomData {
  code: string;
  tag: string;
  joinedAt: number;
  parts: Record<string, Part>;
  mine: Regs;
  sent: Record<string, string>;
  lastCa: number;
  dirty: boolean;
  lastRebroadcast: number;
}

interface Rt {
  data: RoomData;
  key: CryptoKey;
  view: RoomView;
  flushTimer?: ReturnType<typeof setTimeout>;
  recomputeTimer?: ReturnType<typeof setTimeout>;
  saveTimer?: ReturnType<typeof setTimeout>;
  flushing?: Promise<void>;
  flushAgain?: boolean;
  openedAt: number;
}

/** Lists whose stored data finished downloading this session. */
const loaded = new Set<string>();
const pendingIngests = new Map<string, number>();
const eoseWaiting = new Set<string>();
let readSaveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSaveRead() {
  clearTimeout(readSaveTimer);
  readSaveTimer = setTimeout(() => save(LS.read, app.get().lastRead), 400);
}

function maybeMarkLoaded(tag: string) {
  if (!eoseWaiting.has(tag) || (pendingIngests.get(tag) ?? 0) > 0) return;
  eoseWaiting.delete(tag);
  if (rooms.has(tag)) loaded.add(tag);
}

function disposeRoom(tag: string) {
  const rt = rooms.get(tag);
  if (rt) {
    clearTimeout(rt.flushTimer);
    clearTimeout(rt.saveTimer);
    clearTimeout(rt.recomputeTimer);
    rooms.delete(tag);
  }
  loaded.delete(tag);
  eoseWaiting.delete(tag);
  pendingIngests.delete(tag);
}

const rooms = new Map<string, Rt>();
let me: Me | null = null;
let sk: Uint8Array | null = null;
let lastT = 0;

export const getRoom = (tag: string | null) => (tag ? rooms.get(tag)?.view ?? null : null);
export const myPub = () => me?.pub ?? "";

function computeView(rt: Rt) {
  const win = new Map<string, Winner>();
  for (const p of Object.values(rt.data.parts)) for (const [k, r] of Object.entries(p.regs)) putWinner(win, k, r.v, r.t, p.pub);
  if (me) for (const [k, r] of Object.entries(rt.data.mine)) putWinner(win, k, r.v, r.t, me.pub);
  rt.view = deriveView(win);
}

function publishView(tag: string) {
  const rt = rooms.get(tag);
  if (!rt) return;
  computeView(rt);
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

function scheduleSave(rt: Rt) {
  clearTimeout(rt.saveTimer);
  rt.saveTimer = setTimeout(() => save(LS.room(rt.data.tag), rt.data), 500);
}

function saveRoomList() {
  save(LS.rooms, app.get().order.map((tag) => rooms.get(tag)?.data.code).filter(Boolean));
}

async function openRoom(code: string, data?: RoomData | null): Promise<Rt | null> {
  const secret = decodeCode(code);
  if (!secret) return null;
  const { tag, key } = await roomKeys(secret);
  const existing = rooms.get(tag);
  if (existing) return existing;
  const d: RoomData = data && data.tag === tag
    ? data
    : { code, tag, joinedAt: Date.now(), parts: {}, mine: {}, sent: {}, lastCa: 0, dirty: false, lastRebroadcast: 0 };
  // Older saves may miss fields.
  d.parts ??= {};
  d.mine ??= {};
  d.sent ??= {};
  const rt: Rt = { data: d, key: await importKey(key), view: deriveView(new Map()), openedAt: Date.now() };
  computeView(rt);
  rooms.set(tag, rt);
  return rt;
}

// ---------- clock + writes ----------
function nextT(rt: Rt) {
  lastT = Math.max(Date.now(), rt.view.maxT + 1, lastT + 1);
  return lastT;
}

function writeRaw(rt: Rt, key: string, v: unknown) {
  const clean = cleanValue(key, v);
  if (clean === undefined) throw new Error("Invalid value for " + key);
  rt.data.mine[key] = { v: clean, t: nextT(rt) };
}

/** Writes registers, refreshes the view right away, then publishes shortly after. */
function write(tag: string, entries: [string, unknown][]) {
  const rt = rooms.get(tag);
  if (!rt || !me) return;
  for (const [k, v] of entries) writeRaw(rt, k, v);
  publishView(tag);
  scheduleSave(rt);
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
  if (!me || !sk || !rooms.has(rt.data.tag)) return;
  const { tag } = rt.data;
  // Never publish before this list's stored data arrived: with the same profile on two devices, an early
  // publish would replace the other device's (bigger) copy on the relays. Give up waiting after 30 s.
  if (!loaded.has(tag) && Date.now() - rt.openedAt < 30_000) {
    rt.data.dirty = true;
    scheduleFlush(rt, 1000);
    return;
  }
  const keys = Object.keys(rt.data.mine).sort();
  let n = 1;
  let sealed: { d: string; json: string; content: string }[] = [];
  for (n = 1; n <= 64; n *= 2) {
    const buckets: Regs[] = Array.from({ length: n }, () => ({}));
    for (const k of keys) buckets[bucketOf(k, n)][k] = rt.data.mine[k];
    sealed = await Promise.all(
      buckets.map(async (regs, k) => {
        const d = `${relay.dPrefix(tag)}${n}:${k}`;
        return { d, json: JSON.stringify(regs), content: await sealJson(rt.key, { v: 1, regs }, d) };
      }),
    );
    if (sealed.every((s) => s.content.length < PART_LIMIT)) break;
  }
  let allOk = true;
  for (const s of sealed) {
    const h = hash36(s.json) + ":" + s.json.length;
    if (rt.data.sent[s.d] === h) continue;
    const createdAt = Math.max(Math.floor(Date.now() / 1000), rt.data.lastCa + 1);
    rt.data.lastCa = createdAt;
    const ev = relay.sign(sk, relay.KIND_DOC, [["d", s.d], ["t", relay.tTag(tag)]], s.content, createdAt);
    const ok = await relay.publish(ev);
    if (!rooms.has(tag)) return;
    if (ok) {
      rt.data.sent[s.d] = h;
      rt.data.parts[me.pub + "|" + s.d] = { pub: me.pub, d: s.d, ca: createdAt, regs: JSON.parse(s.json) as Regs, ev };
    } else allOk = false;
  }
  rt.data.dirty = !allOk;
  scheduleSave(rt);
  if (!allOk) scheduleFlush(rt, 15_000);
}

// ---------- receiving ----------
const D_RE = /^wl:[0-9a-f]{24}:\d{1,2}:\d{1,2}$/;

function hasUnpublishedLocal(rt: Rt, pub: string): boolean {
  const remoteMax = new Map<string, number>();
  for (const p of Object.values(rt.data.parts)) {
    if (p.pub !== pub) continue;
    for (const [k, r] of Object.entries(p.regs)) {
      const cur = remoteMax.get(k);
      if (cur === undefined || r.t > cur) remoteMax.set(k, r.t);
    }
  }
  for (const [k, r] of Object.entries(rt.data.mine)) {
    const rem = remoteMax.get(k);
    if (rem === undefined || r.t > rem) return true;
  }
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
  if (!d || !D_RE.test(d) || !d.startsWith(relay.dPrefix(tag))) return;
  const pk = ev.pubkey + "|" + d;
  const isNewer = () => {
    const cur = rt.data.parts[pk];
    return !cur || ev.created_at > cur.ca;
  };
  if (!isNewer()) return;
  pendingIngests.set(tag, (pendingIngests.get(tag) ?? 0) + 1);
  try {
    let payload: { regs?: unknown };
    try {
      payload = await openJson(rt.key, ev.content, d);
    } catch {
      return;
    }
    if (!isNewer() || !rooms.has(tag)) return;
    const regs = sanitizeRegs(payload?.regs, ev.pubkey);
    rt.data.parts[pk] = { pub: ev.pubkey, d, ca: ev.created_at, regs, ev };
    if (me && ev.pubkey === me.pub) {
      // Same identity on another tab/device: adopt its newer writes, keep timestamps increasing.
      rt.data.lastCa = Math.max(rt.data.lastCa, ev.created_at);
      let adopted = false;
      for (const [k, r] of Object.entries(regs)) {
        const mine = rt.data.mine[k];
        if (!mine || r.t > mine.t) {
          rt.data.mine[k] = r;
          adopted = true;
        }
      }
      if (hasUnpublishedLocal(rt, me.pub) || rt.data.dirty) {
        if (adopted) rt.data.sent = {};
        scheduleFlush(rt, 1500);
      } else if (adopted) {
        const json = JSON.stringify(regs);
        rt.data.sent[d] = hash36(json) + ":" + json.length;
      }
    }
    scheduleRecompute(rt);
  } finally {
    const left = Math.max(0, (pendingIngests.get(tag) ?? 1) - 1);
    if (left === 0) {
      pendingIngests.delete(tag);
      maybeMarkLoaded(tag);
    } else pendingIngests.set(tag, left);
  }
}

const seenPresence = new Set<string>();

async function ingestPresence(rt: Rt, ev: Event) {
  if (me && ev.pubkey === me.pub) return;
  if (seenPresence.has(ev.id)) return;
  if (seenPresence.size > 2000) seenPresence.clear();
  seenPresence.add(ev.id);
  const now = Math.floor(Date.now() / 1000);
  if (ev.created_at < now - 300 || ev.created_at > now + 300) return;
  let p: { w?: unknown; off?: unknown; live?: unknown; v?: unknown; ts?: unknown };
  try {
    p = await openJson(rt.key, ev.content, "p:" + rt.data.tag);
  } catch {
    return;
  }
  const tag = rt.data.tag;
  const prev = app.get().presence[tag]?.[ev.pubkey];
  const ts = typeof p.ts === "number" && Number.isFinite(p.ts) && p.ts > 0 ? p.ts : undefined;
  // Presence events can arrive late, twice (several relays), or within the same second: never let an older one win.
  if (prev) {
    if (ts !== undefined && prev.ts !== undefined) {
      if (ts <= prev.ts) return;
    } else if (prev.ca && ev.created_at < prev.ca) {
      return;
    }
  }
  const pres: Presence = { at: Date.now(), ca: ev.created_at, ...(ts !== undefined ? { ts } : {}) };
  if (typeof p.w === "string" && p.w) pres.w = p.w.slice(0, 200);
  if (p.off === true) pres.off = true;
  const live = p.live as Record<string, unknown> | undefined;
  if (!pres.off && live && typeof live === "object" && typeof live.sid === "string" && SID_RE.test(live.sid)) {
    pres.live = {
      sid: live.sid,
      res: String(live.res ?? "").slice(0, 12),
      fps: Math.min(240, Math.max(1, Number(live.fps) | 0 || 30)),
      since: Math.min(Date.now(), Number(live.since) || Date.now()),
      a: live.a === true,
    };
  }
  if (!pres.off && typeof p.v === "string" && SID_RE.test(p.v)) pres.v = p.v;
  // Fallback guard for older peers without `ts`: don't let a same-second non-live packet wipe a live stream.
  if (ts === undefined && prev?.ca === ev.created_at && prev.live && !pres.live && !pres.off) return;
  app.set((s) => ({ presence: { ...s.presence, [tag]: { ...(s.presence[tag] ?? {}), [ev.pubkey]: pres } } }));
  // Someone just came online: say hi back right away so they see us (and our stream) without waiting a minute.
  if (!pres.off && !isOnline(prev, Date.now())) {
    clearTimeout(helloTimer);
    helloTimer = setTimeout(() => void sendPresence(), 400 + Math.random() * 1200);
  }
}
let helloTimer: ReturnType<typeof setTimeout> | undefined;
let lastPresTs = 0;

// ---------- screen-share signals ----------
export const SID_RE = /^[0-9a-z]{8,24}$/;
type SignalHandler = (tag: string, from: string, msg: Record<string, unknown>) => void;
let signalHandler: SignalHandler | null = null;
const seenSignals = new Set<string>();

export function onSignal(h: SignalHandler) {
  signalHandler = h;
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
  if (msg && typeof msg === "object" && !Array.isArray(msg)) signalHandler?.(rt.data.tag, ev.pubkey, msg as Record<string, unknown>);
}

/** Sends a sealed handshake message to everyone in the list (only the addressed session acts on it). */
export async function sendSignal(tag: string, msg: Record<string, unknown>): Promise<boolean> {
  const rt = rooms.get(tag);
  if (!rt || !sk) return false;
  const content = await sealJson(rt.key, msg, "s:" + tag);
  return relay.publish(relay.sign(sk, relay.KIND_SIGNAL, [["t", relay.tTag(tag)]], content, Math.floor(Date.now() / 1000)));
}

// ---------- subscription ----------
let unsub: (() => void) | null = null;
let rebroadcastTimer: ReturnType<typeof setTimeout> | undefined;
let syncedTimer: ReturnType<typeof setTimeout> | undefined;

function resubscribe() {
  unsub?.();
  clearTimeout(syncedTimer);
  const tags = [...rooms.keys()];
  unsub = relay.subscribe(
    tags,
    (ev) => void ingest(ev),
    () => {
      const liveTags = tags.filter((t) => rooms.has(t));
      for (const t of liveTags) {
        eoseWaiting.add(t);
        maybeMarkLoaded(t);
      }
      if (liveTags.length) app.set((s) => ({ synced: { ...s.synced, ...Object.fromEntries(liveTags.map((t) => [t, true])) } }));
      clearTimeout(rebroadcastTimer);
      rebroadcastTimer = setTimeout(rebroadcast, 6000);
    },
  );
  // If relays are slow, stop showing "syncing" after a while anyway.
  syncedTimer = setTimeout(() => {
    const liveTags = tags.filter((t) => rooms.has(t));
    if (liveTags.length) app.set((s) => ({ synced: { ...s.synced, ...Object.fromEntries(liveTags.map((t) => [t, true])) } }));
  }, 9000);
}

/** Re-sends every stored event (they're signed, so anyone can) so lists survive relays that forget. */
async function rebroadcast() {
  const now = Date.now();
  for (const rt of rooms.values()) {
    if (now - rt.data.lastRebroadcast < 6 * 3600_000) continue;
    rt.data.lastRebroadcast = now;
    scheduleSave(rt);
    for (const p of Object.values(rt.data.parts)) {
      await relay.publish(p.ev);
      await new Promise((r) => setTimeout(r, 120));
    }
  }
}

// ---------- presence ----------
async function sendPresence(off = false) {
  if (!sk || !me) return;
  clearTimeout(helloTimer);
  const st = app.get();
  const ts = (lastPresTs = Math.max(Date.now(), lastPresTs + 1));
  const w = st.watching && st.watching.until > Date.now() ? st.watching.title : undefined;
  for (const rt of rooms.values()) {
    const tag = rt.data.tag;
    const s = st.stream?.tag === tag ? st.stream : null;
    const live = s ? { sid: s.sid, res: s.label, fps: s.opts.fps, since: s.since, a: s.hasAudio } : undefined;
    const v = st.viewing?.tag === tag && st.viewing.phase !== "ended" && st.viewing.phase !== "failed" ? st.viewing.sid : undefined;
    const content = await sealJson(rt.key, off ? { off: true, ts } : { w, live, v, ts }, "p:" + tag);
    void relay.publish(relay.sign(sk, relay.KIND_PRESENCE, [["t", relay.tTag(rt.data.tag)]], content, Math.floor(Date.now() / 1000)));
  }
}

/** Tell the list right now (stream started/stopped, started watching). */
export function sendPresenceNow() {
  void sendPresence();
}

export function setWatching(title: string | null) {
  app.set({ watching: title ? { title, until: Date.now() + 3 * 3600_000 } : null });
  void sendPresence();
}

// ---------- boot ----------
export async function boot() {
  const settings = load<Partial<Settings>>(LS.settings);
  if (settings) app.set((s) => ({ settings: { ...s.settings, ...settings } }));
  app.set({ lastRead: load<Record<string, number>>(LS.read) ?? {} });

  const storedMe = load<Me>(LS.me);
  if (storedMe && /^[0-9a-f]{64}$/.test(storedMe.sk)) {
    me = storedMe;
    sk = unhex(storedMe.sk);
    me.pub = getPublicKey(sk);
  }
  const codes = load<string[]>(LS.rooms) ?? [];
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
  for (const tag of order) views[tag] = rooms.get(tag)!.view;

  const pendingJoin = readJoinFromHash();
  app.set({ me, order, views, boot: me ? "ready" : "onboard", pendingJoin });
  routeFromHash();
  if (!app.get().active && order.length) go(order[0], "next");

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
    if (document.visibilityState === "visible" || st.stream || st.viewing) void sendPresence();
  }, 60_000);
  setTimeout(() => void sendPresence(), 2500);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void sendPresence();
      const a = app.get().active;
      if (a) markRead(a);
    }
  });
  window.addEventListener("pagehide", () => void sendPresence(true));
  window.addEventListener("online", () => {
    app.set({ online: true });
    for (const rt of rooms.values()) if (rt.data.dirty) scheduleFlush(rt, 500);
  });
  window.addEventListener("offline", () => app.set({ online: false }));
  window.addEventListener("hashchange", onHashChange);
  window.addEventListener("storage", (e) => {
    if (e.key === LS.rooms) void syncRoomsFromStorage();
    else if (e.key === LS.settings) {
      const settings = load<Partial<Settings>>(LS.settings);
      if (settings) app.set((s) => ({ settings: { ...s.settings, ...settings } }));
    } else if (e.key === LS.read) {
      const read = load<Record<string, number>>(LS.read);
      if (read) app.set({ lastRead: read });
    }
  });
}

async function syncRoomsFromStorage() {
  const codes = load<string[]>(LS.rooms) ?? [];
  const order: string[] = [];
  for (const code of codes) {
    const secret = decodeCode(code);
    if (!secret) continue;
    const { tag } = await roomKeys(secret);
    const rt = rooms.get(tag) ?? (await openRoom(code, load<RoomData>(LS.room(tag))));
    if (rt && !order.includes(tag)) order.push(tag);
  }
  for (const tag of [...rooms.keys()]) if (!order.includes(tag)) disposeRoom(tag);
  const views: Record<string, RoomView> = {};
  for (const tag of order) views[tag] = rooms.get(tag)!.view;
  const active = app.get().active;
  app.set({ order, views, active: active && order.includes(active) ? active : order[0] ?? null });
  resubscribe();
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

export async function importTransfer(text: string): Promise<boolean> {
  const o = decodeTransfer(text);
  if (!o) return false;
  try {
    const prevPub = me?.pub;
    const nextSk = unhex(o.sk);
    const nextPub = getPublicKey(nextSk);
    // Switching profiles on a device that already had lists: clear the old profile's local rooms first.
    if (prevPub && prevPub !== nextPub) {
      for (const tag of [...rooms.keys()]) {
        disposeRoom(tag);
        try {
          localStorage.removeItem(LS.room(tag));
        } catch {
          /* ignore */
        }
      }
      app.set({ order: [], views: {}, synced: {}, presence: {}, lastRead: {}, active: null });
      save(LS.read, {});
      saveRoomList();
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
export async function createRoom(name: string, icon: string, color: number): Promise<string | null> {
  const code = encodeCode(newSecret());
  const rt = await openRoom(code);
  if (!rt || !me) return null;
  const tag = rt.data.tag;
  loaded.add(tag);
  app.set((s) => ({
    order: [...s.order, tag],
    views: { ...s.views, [tag]: rt.view },
    synced: { ...s.synced, [tag]: true },
    lastRead: { ...s.lastRead, [tag]: Date.now() },
  }));
  saveRoomList();
  write(tag, [["meta", { name: name.trim() || "Watchlist", icon, color } satisfies Meta]]);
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
  app.set((s) => ({
    order: [...s.order, tag],
    views: { ...s.views, [tag]: rt.view },
    lastRead: { ...s.lastRead, [tag]: Date.now() },
  }));
  saveRoomList();
  writeMember(tag);
  resubscribe();
  if (!quiet) go(tag, "next");
  return { ok: true, tag, already: false };
}

export async function leaveRoom(tag: string) {
  const rt = rooms.get(tag);
  if (!rt) return;
  writeMember(tag, true);
  await flush(rt).catch(() => {});
  disposeRoom(tag);
  try {
    localStorage.removeItem(LS.room(tag));
  } catch {
    /* ignore */
  }
  app.set((s) => {
    const order = s.order.filter((t) => t !== tag);
    const views = { ...s.views };
    const synced = { ...s.synced };
    const presence = { ...s.presence };
    const lastRead = { ...s.lastRead };
    delete views[tag];
    delete synced[tag];
    delete presence[tag];
    delete lastRead[tag];
    return { order, views, synced, presence, lastRead, active: s.active === tag ? order[0] ?? null : s.active, modal: null };
  });
  save(LS.read, app.get().lastRead);
  saveRoomList();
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

export function codeOf(tag: string) {
  return rooms.get(tag)?.data.code ?? "";
}

// ---------- items ----------
export function addResults(tag: string, results: Result[], st: Status): number {
  const rt = rooms.get(tag);
  if (!rt || !me) return 0;
  const now = Date.now();
  const entries: [string, unknown][] = [];
  let added = 0;
  results.forEach((r, i) => {
    if (rt.view.byId.has(r.id)) return;
    const base: ItemBase = { title: r.title, kind: r.kind, by: me!.pub, at: now + i };
    if (r.kind === "book" && r.fmt) base.fmt = r.fmt;
    if (r.year) base.year = r.year;
    if (r.poster) base.poster = r.poster;
    if (r.url) base.url = r.url;
    if (r.sub) base.sub = r.sub;
    base.src = r.src;
    entries.push(["i:" + r.id, base], ["s:" + r.id, { st, at: now + i, q: now + i }]);
    if (rt.data.mine["d:" + r.id] || Object.values(rt.data.parts).some((p) => p.regs["d:" + r.id])) entries.push(["d:" + r.id, false]);
    added++;
  });
  if (entries.length) write(tag, entries);
  return added;
}

export function addCustom(tag: string, title: string, kind: ItemBase["kind"], url: string | undefined, st: Status) {
  const id = "c" + hex(randomBytes(6));
  const now = Date.now();
  const base: ItemBase = { title: title.trim().slice(0, 200), kind, by: myPub(), at: now };
  if (url) base.url = url;
  write(tag, [
    ["i:" + id, base],
    ["s:" + id, { st, at: now, q: now }],
  ]);
  return id;
}

export function editItem(tag: string, item: Item, patch: Partial<Pick<ItemBase, "title" | "url" | "kind" | "fmt">>) {
  const base: ItemBase = {
    title: item.title,
    kind: item.kind,
    by: item.by,
    at: item.at,
    ...(item.fmt ? { fmt: item.fmt } : {}),
    ...(item.year ? { year: item.year } : {}),
    ...(item.poster ? { poster: item.poster } : {}),
    ...(item.url ? { url: item.url } : {}),
    ...(item.sub ? { sub: item.sub } : {}),
    ...(item.src ? { src: item.src } : {}),
    ...patch,
  };
  if (!base.url) delete base.url;
  if (!base.fmt || base.kind !== "book") delete base.fmt;
  write(tag, [["i:" + item.id, base]]);
}

export function setStatus(tag: string, id: string, st: Status) {
  const now = Date.now();
  write(tag, [["s:" + id, { st, at: now, q: now }]]);
}

export function moveToTop(tag: string, id: string) {
  const view = getRoom(tag);
  const item = view?.byId.get(id);
  if (!view || !item) return;
  const first = view.byStatus.next[0];
  const q = first ? first.status.q - 1 : Date.now();
  write(tag, [["s:" + id, { st: "next", at: item.status.st === "next" ? item.status.at : Date.now(), q }]]);
}

/** Drag reorder inside Next Up: put `id` right before `beforeId` (or at the end). */
export function reorderNext(tag: string, id: string, beforeId: string | null) {
  const view = getRoom(tag);
  if (!view || !view.byId.has(id)) return;
  const updates = computeNextOrder(
    view.byStatus.next.map((x) => ({ id: x.id, q: x.status.q })),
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
  if (!view) return;
  const list = view.byStatus.next;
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

export function removeItem(tag: string, id: string) {
  write(tag, [["d:" + id, true]]);
}

export function restoreItem(tag: string, id: string) {
  write(tag, [["d:" + id, false]]);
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
  save(LS.settings, app.get().settings);
}

export function markRead(tag: string) {
  const v = rooms.get(tag)?.view;
  if (!v) return;
  app.set((s) => (s.lastRead[tag] ?? 0) >= v.maxT ? {} : { lastRead: { ...s.lastRead, [tag]: v.maxT } });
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
const CHANNELS: Channel[] = ["next", "watching", "backlog", "done", "live", "sites", "activity", "people"];

function setHash(path: string) {
  const want = "#" + path;
  if (location.hash !== want) history.replaceState(null, "", want);
}

function readJoinFromHash(): string | null {
  const m = location.hash.match(/^#\/join\/([1-9A-HJ-NP-Za-km-z]{20,30})/);
  if (m) {
    setHash("/");
    return m[1];
  }
  return null;
}

export function go(tag: string | null, channel?: Channel) {
  const ch = channel ?? app.get().channel;
  app.set({ active: tag, channel: ch, drawer: false });
  if (tag) {
    setHash(`/l/${tag}/${ch}`);
    markRead(tag);
  } else setHash("/");
}

function routeFromHash() {
  const m = location.hash.match(/^#\/l\/([0-9a-f]{24})\/(\w+)/);
  if (m && rooms.has(m[1])) {
    const ch = CHANNELS.includes(m[2] as Channel) ? (m[2] as Channel) : "next";
    app.set({ active: m[1], channel: ch });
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
  flushAll: () => Promise.all([...rooms.values()].map((rt) => flush(rt))),
};
