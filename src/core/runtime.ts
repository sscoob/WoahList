// Exact movie runtime resolution & cumulative hour math for Watchlist.
// Strictly uses real runtimes (stored item.mins, Cinemeta IMDb meta, or AniList movie duration) — never guesses.
import { isMovieItem, STATUSES, type Status } from "./model";
import type { Item, RoomView } from "./crdt";
import { imdbOf } from "./art";

const LS_KEY = "wl:rt";
const MISS_TTL_MS = 24 * 3600_000;
const MAX_CACHE = 600;

interface CacheEntry {
  m: number | null; // integer minutes, or null when the source has no runtime
  at: number;
}

const mem = new Map<string, CacheEntry>();
let loaded = false;

function loadCache() {
  if (loaded) return;
  loaded = true;
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Record<string, CacheEntry>;
    if (!obj || typeof obj !== "object") return;
    const now = Date.now();
    for (const [k, v] of Object.entries(obj)) {
      if (!v || typeof v !== "object" || typeof v.at !== "number") continue;
      if (v.m === null && now - v.at > MISS_TTL_MS) continue;
      if (v.m !== null && (!Number.isInteger(v.m) || v.m < 1 || v.m > 1440)) continue;
      mem.set(k, v);
    }
  } catch {
    /* ignore corrupt cache */
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveCache() {
  if (typeof localStorage === "undefined") return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      while (mem.size > MAX_CACHE) {
        const first = mem.keys().next().value;
        if (first === undefined) break;
        mem.delete(first);
      }
      localStorage.setItem(LS_KEY, JSON.stringify(Object.fromEntries(mem)));
    } catch {
      /* ignore quota */
    }
  }, 400);
}

/** Parses real runtime strings ("148 min", "2h 28m", "2 hr 28 min", "2h", 148) into exact integer minutes. */
export function parseRuntimeMinutes(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && raw <= 1440 ? raw : undefined;
  }
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  // "2h 28min", "2 h 28 m", "2 hrs 28 mins", "2h"
  const hm = s.match(/^(\d{1,2})\s*(?:h|hr|hrs|hour|hours)(?:\s+(\d{1,2})\s*(?:m|min|mins|minute|minutes)?)?$/);
  if (hm) {
    const mins = Number(hm[1]) * 60 + (hm[2] ? Number(hm[2]) : 0);
    return mins >= 1 && mins <= 1440 ? mins : undefined;
  }
  // "148 min", "148 mins", "148m", "148"
  const onlyM = s.match(/^(\d{1,4})\s*(?:m|min|mins|minute|minutes)?$/);
  if (onlyM) {
    const mins = Number(onlyM[1]);
    return mins >= 1 && mins <= 1440 ? mins : undefined;
  }
  return undefined;
}

/** Exact hours + minutes formatting from integer total minutes (never rounds individual movies). */
export function formatHours(totalMins: number): string {
  const m = Math.max(0, Math.round(totalMins));
  if (m === 0) return "0m";
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem}m`;
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
}

export function formatDecimalHours(totalMins: number): string {
  const h = Math.max(0, totalMins) / 60;
  const rounded = Math.round(h * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} hrs`;
}

/** Stable lookup key for fetching a movie's runtime when item.mins isn't stored yet. */
export function runtimeKey(item: Pick<Item, "src" | "poster" | "url" | "bucket" | "kind" | "sub">): string | null {
  if (!isMovieItem(item)) return null;
  const tt = imdbOf(item);
  if (tt) return `imdb:${tt}`;
  const ani = item.src?.match(/^anilist:(\d+)$/)?.[1];
  if (ani) return `anilist:${ani}`;
  return null;
}

/** Returns known exact minutes for a movie (stored item.mins takes precedence over cached lookup). */
export function movieMinutes(item: Pick<Item, "mins" | "src" | "poster" | "url" | "bucket" | "kind" | "sub">, resolved?: ReadonlyMap<string, number>): number | undefined {
  if (!isMovieItem(item)) return undefined;
  if (typeof item.mins === "number" && Number.isInteger(item.mins) && item.mins >= 1 && item.mins <= 1440) return item.mins;
  const key = runtimeKey(item);
  if (!key) return undefined;
  if (resolved?.has(key)) return resolved.get(key);
  loadCache();
  const hit = mem.get(key);
  return hit && hit.m !== null ? hit.m : undefined;
}

export interface RuntimeBucket {
  /** Exact sum of integer minutes for all counted movies in this bucket. */
  mins: number;
  /** Number of movies with a verified runtime included in `mins`. */
  counted: number;
  /** Total number of movies in this bucket. */
  total: number;
  /** Movies without a known runtime yet (`total - counted`). */
  missing: number;
}

export interface WatchlistRuntime {
  byStatus: Record<Status, RuntimeBucket>;
  /** Next Up + Watching + Not Watched (everything not yet finished). */
  notFinished: RuntimeBucket;
  /** All 4 Watchlist sections combined. */
  all: RuntimeBucket;
}

const emptyBucket = (): RuntimeBucket => ({ mins: 0, counted: 0, total: 0, missing: 0 });

export function computeWatchlistRuntime(view: RoomView, resolved?: ReadonlyMap<string, number>): WatchlistRuntime {
  const byStatus: Record<Status, RuntimeBucket> = {
    next: emptyBucket(),
    watching: emptyBucket(),
    backlog: emptyBucket(),
    done: emptyBucket(),
  };
  for (const st of STATUSES) {
    const b = byStatus[st];
    for (const item of view.watchByStatus[st]) {
      if (!isMovieItem(item)) continue;
      b.total++;
      const mins = movieMinutes(item, resolved);
      if (mins !== undefined) {
        b.mins += mins;
        b.counted++;
      } else {
        b.missing++;
      }
    }
  }
  const sum = (list: RuntimeBucket[]): RuntimeBucket => {
    const out = emptyBucket();
    for (const b of list) {
      out.mins += b.mins;
      out.counted += b.counted;
      out.total += b.total;
      out.missing += b.missing;
    }
    return out;
  };
  return {
    byStatus,
    notFinished: sum([byStatus.next, byStatus.watching, byStatus.backlog]),
    all: sum([byStatus.next, byStatus.watching, byStatus.backlog, byStatus.done]),
  };
}

// ---------- live keyless runtime lookup (Cinemeta IMDb meta + AniList) ----------
const inflight = new Map<string, Promise<number | null>>();
/** Avoid re-hammering failed lookups on every tab switch during offline/flaky sessions. */
const sessionFail = new Map<string, number>();
const FAIL_COOLDOWN_MS = 10 * 60_000;

export async function fetchRuntimeByKey(key: string, signal?: AbortSignal): Promise<number | null> {
  loadCache();
  const cached = mem.get(key);
  if (cached && (cached.m !== null || Date.now() - cached.at < MISS_TTL_MS)) return cached.m;
  const failedAt = sessionFail.get(key);
  if (failedAt && Date.now() - failedAt < FAIL_COOLDOWN_MS) return null;
  const active = inflight.get(key);
  if (active) return active;

  const job = (async (): Promise<number | null> => {
    try {
      let mins: number | undefined;
      if (key.startsWith("imdb:")) {
        const tt = key.slice(5);
        const res = await fetch(`https://v3-cinemeta.strem.io/meta/movie/${tt}.json`, {
          signal: signal ?? AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          sessionFail.set(key, Date.now());
          return null;
        }
        const body = (await res.json()) as { meta?: { runtime?: unknown } };
        mins = parseRuntimeMinutes(body?.meta?.runtime);
      } else if (key.startsWith("anilist:")) {
        const id = Number(key.slice(8));
        if (!Number.isInteger(id) || id <= 0) return null;
        const res = await fetch("https://graphql.anilist.co", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ query: "query($id:Int){Media(id:$id,type:ANIME){format duration}}", variables: { id } }),
          signal: signal ?? AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          sessionFail.set(key, Date.now());
          return null;
        }
        const body = (await res.json()) as { data?: { Media?: { format?: string; duration?: unknown } } };
        if (body?.data?.Media?.format === "MOVIE") mins = parseRuntimeMinutes(body.data.Media.duration);
      }
      const val = mins ?? null;
      sessionFail.delete(key);
      mem.set(key, { m: val, at: Date.now() });
      saveCache();
      return val;
    } catch {
      sessionFail.set(key, Date.now());
      return null;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, job);
  return job;
}

/**
 * Fetches missing movie runtimes in the background with polite concurrency (3 at a time),
 * yielding briefly so tab switches stay instant, and throttling UI updates to only when values land.
 */
export function hydrateMovieRuntimes(
  items: readonly Item[],
  onChange: (loading: boolean) => void,
): () => void {
  loadCache();
  const keys: string[] = [];
  const seen = new Set<string>();
  const now = Date.now();
  for (const item of items) {
    if (!isMovieItem(item) || item.mins !== undefined) continue;
    const key = runtimeKey(item);
    if (!key || seen.has(key)) continue;
    const hit = mem.get(key);
    if (hit && (hit.m !== null || now - hit.at < MISS_TTL_MS)) continue;
    const failedAt = sessionFail.get(key);
    if (failedAt && now - failedAt < FAIL_COOLDOWN_MS) continue;
    seen.add(key);
    keys.push(key);
  }
  if (!keys.length) {
    onChange(false);
    return () => {};
  }
  let cancelled = false;
  let next = 0;
  let active = 0;
  let dirty = false;
  let consecutiveFails = 0;
  let notifyTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleNotify = () => {
    if (notifyTimer || cancelled) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined;
      if (!cancelled && dirty) {
        dirty = false;
        onChange(true);
      }
    }, 180);
  };

  onChange(true);

  const pump = () => {
    // If offline or upstream is unreachable (6 straight failures), stop burning CPU/network this pass.
    if (consecutiveFails >= 6) {
      if (active === 0 && !cancelled) {
        clearTimeout(notifyTimer);
        onChange(false);
      }
      return;
    }
    while (!cancelled && active < 3 && next < keys.length) {
      const key = keys[next++];
      active++;
      void fetchRuntimeByKey(key).then((val) => {
        active--;
        if (cancelled) return;
        if (val !== null) {
          consecutiveFails = 0;
          dirty = true;
          scheduleNotify();
        } else if (sessionFail.has(key)) {
          consecutiveFails++;
        }
        if (next < keys.length && consecutiveFails < 6) {
          pump();
        } else if (active === 0) {
          clearTimeout(notifyTimer);
          dirty = false;
          onChange(false);
        }
      });
    }
  };

  // Defer slightly so the initial card paint / tab transition finishes first with zero contention.
  const startTimer = setTimeout(() => {
    if (!cancelled) pump();
  }, 150);

  return () => {
    cancelled = true;
    clearTimeout(startTimer);
    clearTimeout(notifyTimer);
  };
}
