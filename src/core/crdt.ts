// Pure merge logic: validate what members publish, merge registers (newest wins), derive the view.
import {
  type Helper,
  type ItemBase,
  type Kind,
  type Member,
  type Meta,
  type ProgressVal,
  type Regs,
  type Site,
  type Shelf,
  shelfOf,
  type Status,
  type StatusVal,
  type Winner,
  COLORS,
  LIST_BANNERS,
  LIST_FX,
  LIST_SHAPES,
  RATING_MAX,
  RATING_MIN,
  STATUSES,
  fmtEpKey,
  isBucketCat,
  isFmt,
  normalizeTags,
  type ListBanner,
  type ListFx,
  type ListShape,
} from "./model";

const KINDS: Kind[] = ["movie", "show", "anime", "video", "book", "game", "other"];
const ID = "[a-z0-9]{4,24}";
const EP = "s\\d{1,3}e(?:[1-9]\\d{0,3})";
const PUB = "[0-9a-f]{64}";
const KEY_RE = new RegExp(`^(?:meta|turn|[isdlpt]:${ID}|[rnv]:${ID}:${PUB}|e[rn]:${ID}:${EP}:${PUB}|m:${PUB})$`);
const MAX_T = 1e13;
/** Rejects wildly future clocks (>7 days ahead) so a hostile or broken clock can never freeze writes. */
const FUTURE_DRIFT_MS = 7 * 86400_000;

const str = (v: unknown, max: number, min = 0): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.trim().slice(0, max);
  return s.length >= min ? s : undefined;
};

export function safeUrl(v: unknown, httpsOnly = false): string | undefined {
  if (typeof v !== "string" || v.length > 2000) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol === "https:" || (!httpsOnly && u.protocol === "http:")) return u.href;
  } catch {
    /* not a url */
  }
  return undefined;
}

const int = (v: unknown, lo: number, hi: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function cleanMeta(v: unknown): Meta | undefined {
  const o = obj(v);
  const name = str(o?.name, 40, 1);
  if (!o || !name) return undefined;
  const meta: Meta = { name, icon: str(o.icon, 16) ?? "", color: int(o.color, 0, COLORS.length - 1) ?? 0 };
  const desc = str(o.desc, 80, 1);
  if (desc) meta.desc = desc;
  if (typeof o.bg === "string" && /^#[0-9a-f]{6}$/i.test(o.bg.trim())) meta.bg = o.bg.trim().toLowerCase();
  if (typeof o.fx === "string" && LIST_FX.includes(o.fx as ListFx) && o.fx !== "none") meta.fx = o.fx as ListFx;
  if (typeof o.shape === "string" && LIST_SHAPES.includes(o.shape as ListShape) && o.shape !== "squircle") meta.shape = o.shape as ListShape;
  if (typeof o.banner === "string" && LIST_BANNERS.includes(o.banner as ListBanner) && o.banner !== "none") meta.banner = o.banner as ListBanner;
  return meta;
}

export type ItemFields = Omit<ItemBase, "by" | "at" | "src">;
export function cleanItemFields(v: unknown): ItemFields | undefined {
  const o = obj(v);
  const title = str(o?.title, 200, 1);
  if (!o || !title || !KINDS.includes(o.kind as Kind)) return undefined;
  const item: ItemFields = { title, kind: o.kind as Kind };
  if (item.kind === "book" && isFmt(o.fmt)) item.fmt = o.fmt;
  if (o.bucket === true) {
    item.bucket = true;
    if (isBucketCat(o.bcat)) item.bcat = o.bcat;
  }
  const year = int(o.year, 1800, 2300);
  if (year) item.year = year;
  const mins = int(o.mins, 1, 1440);
  if (mins && !item.bucket) item.mins = mins;
  const poster = safeUrl(o.poster, true);
  if (poster) item.poster = poster;
  const url = safeUrl(o.url);
  if (url) item.url = url;
  const sub = str(o.sub, 160);
  if (sub) item.sub = sub;
  return item;
}

function cleanItem(v: unknown): ItemBase | undefined {
  const o = obj(v);
  const fields = cleanItemFields(o);
  if (!o || !fields || typeof o.by !== "string" || !/^[0-9a-f]{64}$/.test(o.by)) return undefined;
  const at = num(o.at);
  if (at === undefined) return undefined;
  const src = str(o.src, 120);
  const { title, kind, ...extra } = fields;
  return { title, kind, by: o.by, at, ...extra, ...(src ? { src } : {}) };
}

function cleanStatus(v: unknown): StatusVal | undefined {
  const o = obj(v);
  if (!o || !STATUSES.includes(o.st as Status)) return undefined;
  const at = num(o.at);
  const q = num(o.q);
  if (at === undefined || q === undefined) return undefined;
  return { st: o.st as Status, at, q };
}

export function cleanSite(v: unknown): Site | null | undefined {
  if (v === null) return null;
  const o = obj(v);
  const name = str(o?.name, 40, 1);
  const url = safeUrl(o?.url);
  return name && url ? { name, url } : undefined;
}

export function cleanProgress(v: unknown): ProgressVal | null | undefined {
  if (v === null) return null;
  const o = obj(v);
  if (!o || typeof o.at !== "string") return undefined;
  const at = str(o.at, 40) ?? "";
  const note = str(o.note, 140);
  if (!at && !note) return undefined;
  return note ? { at, note } : { at };
}

function cleanMember(v: unknown): Member | undefined {
  const o = obj(v);
  const name = str(o?.name, 32, 1);
  if (!o || !name) return undefined;
  const m: Member = { name, color: int(o.color, 0, COLORS.length - 1) ?? 0 };
  const since = num(o.since);
  if (since !== undefined) m.since = since;
  if (o.left === true) m.left = true;
  return m;
}

export function cleanHelper(v: unknown): Helper | null | undefined {
  if (v === null) return null;
  const o = obj(v);
  const url = str(o?.url, 200, 1);
  const user = str(o?.user, 300, 1);
  const pass = str(o?.pass, 300, 1);
  if (!url || !user || !pass || !/^turns?:[\w.-]+(:\d{1,5})?(\?transport=(udp|tcp))?$/i.test(url)) return undefined;
  // A port no browser accepts would break every stream and call in the list.
  const port = /:(\d+)(?:\?|$)/.exec(url)?.[1];
  if (port && (+port < 1 || +port > 65535)) return undefined;
  return { url, user, pass };
}

/** Validates one register value for its key. undefined = reject. */
export function cleanValue(key: string, v: unknown): unknown {
  if (key === "turn") return cleanHelper(v);
  if (key.startsWith("er:")) return v === null ? null : int(v, RATING_MIN, RATING_MAX);
  if (key.startsWith("en:")) return typeof v === "string" ? v.trim().slice(0, 280) : undefined;
  switch (key[0]) {
    case "m":
      return key === "meta" ? cleanMeta(v) : cleanMember(v);
    case "i":
      return cleanItem(v);
    case "s":
      return cleanStatus(v);
    case "d":
      return typeof v === "boolean" ? v : undefined;
    case "r":
      return v === null ? null : int(v, RATING_MIN, RATING_MAX);
    case "n":
      return typeof v === "string" ? v.trim().slice(0, 280) : undefined;
    case "l":
      return cleanSite(v);
    case "p":
      return cleanProgress(v);
    case "t":
      return Array.isArray(v) && v.every((tag) => typeof tag === "string") ? normalizeTags(v) : undefined;
    case "v":
      return v === null || typeof v === "boolean" ? v : undefined;
  }
  return undefined;
}

/** Keeps only valid registers that `author` is allowed to write. */
export function sanitizeRegs(raw: unknown, author: string, limit = 20000, maxT = Math.min(MAX_T, Date.now() + FUTURE_DRIFT_MS)): Regs {
  const out: Regs = {};
  const o = obj(raw);
  if (!o) return out;
  let n = 0;
  for (const [key, reg] of Object.entries(o)) {
    if (++n > limit) break;
    if (!KEY_RE.test(key)) continue;
    if (("rnv".includes(key[0]) || key.startsWith("er:") || key.startsWith("en:")) && !key.endsWith(":" + author)) continue;
    if (key.startsWith("m:") && key.slice(2) !== author) continue;
    const r = obj(reg);
    const t = num(r?.t);
    if (!r || t === undefined || t <= 0 || t > maxT) continue;
    const v = cleanValue(key, r.v);
    if (v === undefined) continue;
    out[key] = { v, t };
  }
  return out;
}

/** Newest write wins; same time -> higher author key wins (every device picks the same). */
export function putWinner(win: Map<string, Winner>, key: string, v: unknown, t: number, by: string) {
  const cur = win.get(key);
  if (!cur || t > cur.t || (t === cur.t && (by > cur.by || (by === cur.by && JSON.stringify(v) > JSON.stringify(cur.v)))))
    win.set(key, { v, t, by });
}

/**
 * Computes queue `q` updates to move `id` right before `beforeId` (or to the end when null).
 * Returns [] if the target no longer exists or nothing changes. Rebalances if float precision collapses.
 */
export function computeNextOrder(
  list: { id: string; q: number }[],
  id: string,
  beforeId: string | null,
  now = Date.now(),
): { id: string; q: number }[] {
  const from = list.findIndex((x) => x.id === id);
  if (from < 0 || beforeId === id) return [];
  const rest = list.filter((x) => x.id !== id);
  const idx = beforeId === null ? rest.length : rest.findIndex((x) => x.id === beforeId);
  if (idx < 0 || idx === from) return [];
  const prev = rest[idx - 1];
  const next = rest[idx];
  let q: number;
  if (!prev && !next) q = now;
  else if (!prev) q = next.q - 1000;
  else if (!next) q = prev.q + 1000;
  else {
    q = (prev.q + next.q) / 2;
    if (!(q > prev.q && q < next.q)) {
      const ordered = [...rest.slice(0, idx), { id, q: 0 }, ...rest.slice(idx)];
      const base = Math.min(prev.q, now) - ordered.length * 1000;
      return ordered.map((x, i) => ({ id: x.id, q: base + i * 1000 }));
    }
  }
  return [{ id, q }];
}

// ---------------- view ----------------

export interface Item extends ItemBase {
  id: string;
  status: StatusVal;
  statusBy: string;
  ratings: Record<string, number>;
  /** Direct overall ratings (`r:<id>:<pub>`), stored when an item also has episode ratings. */
  directRatings?: Record<string, number>;
  /** Per-episode ratings: epKey ("s1e1") -> { [pub]: -10..11 }. */
  epRatings?: Record<string, Record<string, number>>;
  /** Per-episode hot takes: epKey ("s1e1") -> { [pub]: { text, t } }. */
  epTakes?: Record<string, Record<string, { text: string; t: number }>>;
  tags: string[];
  votes: string[];
  takes: Record<string, { text: string; t: number }>;
  avg: number | null;
  progress?: ProgressVal;
  progressBy?: string;
  progressAt?: number;
}

export interface SiteView extends Site {
  id: string;
  by: string;
  t: number;
}

export interface MemberView extends Member {
  pub: string;
  t: number;
}

export type ActType = "added" | "moved" | "rated" | "take" | "progress" | "removed" | "site" | "renamed" | "joined";
export interface Act {
  key: string;
  type: ActType;
  by: string;
  t: number;
  itemId?: string;
  title?: string;
  status?: Status;
  shelf?: Shelf;
  rating?: number | null;
  text?: string;
  progress?: ProgressVal;
}

export interface RemovedItem {
  id: string;
  title: string;
  by: string;
  at: number;
  shelf: Shelf;
}

export interface RoomView {
  meta: Meta | null;
  items: Item[];
  removed: RemovedItem[];
  byId: Map<string, Item>;
  byStatus: Record<Status, Item[]>;
  watchByStatus: Record<Status, Item[]>;
  readByStatus: Record<Status, Item[]>;
  bucketByStatus: Record<Status, Item[]>;
  sites: SiteView[];
  members: MemberView[];
  memberMap: Map<string, MemberView>;
  activity: Act[];
  turn: Helper | null;
  maxT: number;
}

export const shelfItems = (view: RoomView, shelf: Shelf) =>
  shelf === "read" ? view.readByStatus : shelf === "bucket" ? view.bucketByStatus : view.watchByStatus;

/** Same content, whatever the order of the keys. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k as keyof typeof a], b[k as keyof typeof b]));
}

/** The old array when it holds exactly the same things. */
const keep = <T>(old: T[] | undefined, now: T[]) => (old && old.length === now.length && now.every((x, i) => x === old[i]) ? old : now);

/** Everything that didn't change keeps its identity from `prev`, so the screen only redraws what did. */
export function deriveView(win: Map<string, Winner>, prev?: RoomView): RoomView {
  let maxT = 0;
  const bases = new Map<string, Winner>();
  const statuses = new Map<string, Winner>();
  const removed = new Map<string, Winner>();
  const ratings = new Map<string, Record<string, number>>();
  const epRatings = new Map<string, Record<string, Record<string, number>>>();
  const epTakes = new Map<string, Record<string, Record<string, { text: string; t: number }>>>();
  const votes = new Map<string, string[]>();
  const takes = new Map<string, Record<string, { text: string; t: number }>>();
  const progresses = new Map<string, Winner>();
  const rateWins: [string, string, Winner][] = [];
  const epRateWins: [string, string, string, Winner][] = [];
  const sites: SiteView[] = [];
  const members: MemberView[] = [];
  let meta: Winner | undefined;

  for (const [key, w] of win) {
    if (w.t > maxT) maxT = w.t;
    if (key === "meta") {
      meta = w;
      continue;
    }
    if (key === "turn") continue;
    const [p, id, a, b] = key.split(":");
    switch (p) {
      case "i":
        bases.set(id, w);
        break;
      case "s":
        statuses.set(id, w);
        break;
      case "d":
        removed.set(id, w);
        break;
      case "v":
        if (w.v === true) {
          const voters = votes.get(id) ?? [];
          voters.push(a);
          votes.set(id, voters);
        }
        break;
      case "r":
        if (typeof w.v === "number") {
          let m = ratings.get(id);
          if (!m) ratings.set(id, (m = {}));
          m[a] = w.v;
        }
        rateWins.push([id, a, w]);
        break;
      case "er":
        if (typeof w.v === "number") {
          let byEp = epRatings.get(id);
          if (!byEp) epRatings.set(id, (byEp = {}));
          let byWho = byEp[a];
          if (!byWho) byEp[a] = byWho = {};
          byWho[b] = w.v;
        }
        epRateWins.push([id, a, b, w]);
        break;
      case "en":
        if (typeof w.v === "string" && w.v) {
          let byEp = epTakes.get(id);
          if (!byEp) epTakes.set(id, (byEp = {}));
          let byWho = byEp[a];
          if (!byWho) byEp[a] = byWho = {};
          byWho[b] = { text: w.v, t: w.t };
        }
        break;
      case "n":
        if (typeof w.v === "string" && w.v) {
          let m = takes.get(id);
          if (!m) takes.set(id, (m = {}));
          m[a] = { text: w.v, t: w.t };
        }
        break;
      case "l":
        if (w.v) sites.push({ ...(w.v as Site), id, by: w.by, t: w.t });
        break;
      case "p":
        progresses.set(id, w);
        break;
      case "m":
        members.push({ ...(w.v as Member), pub: id, t: w.t });
        break;
    }
  }

  let items: Item[] = [];
  const removedList: RemovedItem[] = [];
  const byId = new Map<string, Item>();
  const byStatus: Record<Status, Item[]> = { next: [], watching: [], backlog: [], done: [] };
  for (const [id, w] of bases) {
    const rem = removed.get(id);
    if (rem?.v === true) {
      const base = w.v as ItemBase;
      removedList.push({ id, title: base.title, by: rem.by, at: rem.t, shelf: shelfOf(base) });
      continue;
    }
    const base = w.v as ItemBase;
    const sw = statuses.get(id);
    const status = (sw?.v as StatusVal | undefined) ?? { st: "backlog", at: base.at, q: base.at };
    const direct = ratings.get(id) ?? {};
    const eps = epRatings.get(id);
    const eTakes = epTakes.get(id);
    // When a member has rated episodes on this show, their episode mean automatically becomes their show rating.
    let effective: Record<string, number>;
    if (eps) {
      effective = { ...direct };
      const sums = new Map<string, { sum: number; n: number }>();
      for (const byWho of Object.values(eps)) {
        for (const [who, val] of Object.entries(byWho)) {
          const cur = sums.get(who);
          if (cur) {
            cur.sum += val;
            cur.n++;
          } else {
            sums.set(who, { sum: val, n: 1 });
          }
        }
      }
      for (const [who, { sum, n }] of sums) effective[who] = sum / n;
    } else {
      effective = direct;
    }
    const vals = Object.values(effective);
    const pw = progresses.get(id);
    const prog = (pw?.v as ProgressVal | null | undefined) ?? undefined;
    let item: Item = {
      ...base,
      id,
      status,
      statusBy: sw?.by ?? base.by,
      ratings: effective,
      ...(eps ? { epRatings: eps, ...(Object.keys(direct).length ? { directRatings: direct } : {}) } : {}),
      ...(eTakes ? { epTakes: eTakes } : {}),
      tags: (win.get("t:" + id)?.v as string[] | undefined) ?? [],
      votes: votes.get(id)?.sort() ?? [],
      takes: takes.get(id) ?? {},
      avg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null,
      ...(prog ? { progress: prog, progressBy: pw!.by, progressAt: pw!.t } : {}),
    };
    const old = prev?.byId.get(id);
    if (old && same(old, item)) item = old;
    items.push(item);
    byId.set(id, item);
    byStatus[status.st].push(item);
  }
  byStatus.next.sort((a, b) => a.status.q - b.status.q || a.id.localeCompare(b.id));
  for (const st of ["watching", "backlog", "done"] as Status[])
    byStatus[st].sort((a, b) => b.status.at - a.status.at || a.id.localeCompare(b.id));
  const watchByStatus: Record<Status, Item[]> = { next: [], watching: [], backlog: [], done: [] };
  const readByStatus: Record<Status, Item[]> = { next: [], watching: [], backlog: [], done: [] };
  const bucketByStatus: Record<Status, Item[]> = { next: [], watching: [], backlog: [], done: [] };
  for (const st of STATUSES) {
    for (const item of byStatus[st]) {
      const sh = shelfOf(item);
      (sh === "read" ? readByStatus : sh === "bucket" ? bucketByStatus : watchByStatus)[st].push(item);
    }
  }
  sites.sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
  members.sort((a, b) => a.name.localeCompare(b.name));
  removedList.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const sameMembers = !!prev && same(prev.members, members);
  if (prev) {
    items = keep(prev.items, items);
    for (const st of STATUSES) {
      byStatus[st] = keep(prev.byStatus[st], byStatus[st]);
      watchByStatus[st] = keep(prev.watchByStatus[st], watchByStatus[st]);
      readByStatus[st] = keep(prev.readByStatus[st], readByStatus[st]);
      bucketByStatus[st] = keep(prev.bucketByStatus[st], bucketByStatus[st]);
    }
  }

  // Activity: the latest write of every register, as a readable feed.
  const activity: Act[] = [];
  const titleOf = (id: string) => (bases.get(id)?.v as ItemBase | undefined)?.title;
  for (const [id, w] of bases) {
    const b = w.v as ItemBase;
    activity.push({ key: "i:" + id, type: "added", by: b.by, t: b.at, itemId: id, title: b.title, shelf: shelfOf(b) });
  }
  for (const [id, w] of statuses) {
    const s = w.v as StatusVal;
    const title = titleOf(id);
    const base = bases.get(id)?.v as ItemBase | undefined;
    // The first status is written together with the add; don't repeat it.
    if (base && title && s.at !== base.at)
      activity.push({ key: "s:" + id, type: "moved", by: w.by, t: w.t, itemId: id, title, status: s.st, shelf: shelfOf(base) });
  }
  for (const [id, who, w] of rateWins) {
    const title = titleOf(id);
    if (title && w.v !== null)
      activity.push({
        key: `r:${id}:${who}`,
        type: "rated",
        by: who,
        t: w.t,
        itemId: id,
        title,
        rating: w.v as number,
        text: takes.get(id)?.[who]?.text,
      });
  }
  for (const [id, ep, who, w] of epRateWins) {
    const title = titleOf(id);
    if (title && typeof w.v === "number")
      activity.push({
        key: `er:${id}:${ep}:${who}`,
        type: "rated",
        by: who,
        t: w.t,
        itemId: id,
        title: `${title} · ${fmtEpKey(ep)}`,
        rating: w.v,
        text: epTakes.get(id)?.[ep]?.[who]?.text,
      });
  }
  for (const [id, m] of takes) {
    const title = titleOf(id);
    if (!title) continue;
    for (const [who, tk] of Object.entries(m))
      if (typeof ratings.get(id)?.[who] !== "number")
        activity.push({ key: `n:${id}:${who}`, type: "take", by: who, t: tk.t, itemId: id, title, text: tk.text });
  }
  for (const [id, w] of progresses) {
    const prog = w.v as ProgressVal | null;
    const title = titleOf(id);
    if (title && prog)
      activity.push({ key: "p:" + id, type: "progress", by: w.by, t: w.t, itemId: id, title, progress: prog, text: prog.note });
  }
  for (const [id, w] of removed)
    if (w.v === true) activity.push({ key: "d:" + id, type: "removed", by: w.by, t: w.t, itemId: id, title: titleOf(id) });
  for (const s of sites) activity.push({ key: "l:" + s.id, type: "site", by: s.by, t: s.t, title: s.name });
  for (const m of members) if (!m.left) activity.push({ key: "m:" + m.pub, type: "joined", by: m.pub, t: m.since ?? m.t });
  if (meta) activity.push({ key: "meta", type: "renamed", by: meta.by, t: meta.t, title: (meta.v as Meta).name });
  activity.sort((a, b) => b.t - a.t);
  activity.length = Math.min(activity.length, 150);

  return {
    meta: (meta?.v as Meta | undefined) ?? null,
    items,
    removed: prev && same(prev.removed, removedList) ? prev.removed : removedList,
    byId,
    byStatus,
    watchByStatus,
    readByStatus,
    bucketByStatus,
    sites: prev && same(prev.sites, sites) ? prev.sites : sites,
    members: sameMembers ? prev.members : members,
    memberMap: sameMembers ? prev.memberMap : new Map(members.map((m) => [m.pub, m])),
    activity,
    turn: (win.get("turn")?.v as Helper | null | undefined) ?? null,
    maxT,
  };
}
