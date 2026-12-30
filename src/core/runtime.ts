// Exact movie runtime resolution & cumulative hour math for Watchlist.
// Strictly uses verified runtimes (item.mins, Cinemeta IMDb, Wikidata P2047, AniList, Kitsu) — never guesses averages.
import { isMovieItem, STATUSES, type Status } from "./model";
import type { Item, RoomView } from "./crdt";
import { imdbOf } from "./art";
import { compact, norm } from "./match";

const LS_KEY = "wl:rt2";
const LEGACY_LS_KEY = "wl:rt";
const MISS_TTL_MS = 12 * 3600_000;
const FAIL_COOLDOWN_MS = 60_000;
const MAX_CACHE = 800;

interface CacheEntry {
  m: number | null; // integer minutes, or null when verified sources have no runtime
  at: number;
}

const mem = new Map<string, CacheEntry>();
let loaded = false;

function loadCache() {
  if (loaded) return;
  loaded = true;
  if (typeof localStorage === "undefined") return;
  try {
    const now = Date.now();
    const readStore = (raw: string | null, keepNulls: boolean) => {
      if (!raw) return;
      const obj = JSON.parse(raw) as Record<string, CacheEntry>;
      if (!obj || typeof obj !== "object") return;
      for (const [k, v] of Object.entries(obj)) {
        if (!v || typeof v !== "object" || typeof v.at !== "number") continue;
        if (v.m === null) {
          if (!keepNulls || now - v.at > MISS_TTL_MS) continue;
        } else if (!Number.isInteger(v.m) || v.m < 1 || v.m > 1440) {
          continue;
        }
        mem.set(k, v);
      }
    };
    const raw2 = localStorage.getItem(LS_KEY);
    if (raw2) {
      readStore(raw2, true);
    } else {
      // Migrate positive integer hits from v1.7.0 while dropping stale null misses so older/2025 films re-check.
      const legacy = localStorage.getItem(LEGACY_LS_KEY);
      if (legacy) {
        readStore(legacy, false);
        try {
          localStorage.removeItem(LEGACY_LS_KEY);
        } catch {
          /* ignore */
        }
        saveCache();
      }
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

/** Parses real runtime strings ("148 min", "2h 28m", "2h28m", "PT2H28M", "2 hr 28 min", "2h", 148) into exact integer minutes. */
export function parseRuntimeMinutes(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && raw <= 1440 ? raw : undefined;
  }
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().replace(/\.+$/, "").toLowerCase();
  if (!s) return undefined;
  // ISO 8601 duration: "pt2h32m", "pt2h", "pt152m"
  const iso = s.match(/^pt(?:(\d{1,2})h)?(?:(\d{1,4})m)?$/);
  if (iso && (iso[1] || iso[2])) {
    const mins = (iso[1] ? Number(iso[1]) * 60 : 0) + (iso[2] ? Number(iso[2]) : 0);
    return mins >= 1 && mins <= 1440 ? mins : undefined;
  }
  // "2h 28min", "2h28m", "2 h 28 m", "2 hrs 28 mins", "2h"
  const hm = s.match(/^(\d{1,2})\s*(?:h|hr|hrs|hour|hours)(?:\s*(\d{1,2})\s*(?:m|min|mins|minute|minutes)?)?$/);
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

interface WdClaim {
  rank?: string;
  mainsnak?: {
    datavalue?: {
      value?: unknown;
    };
  };
}

/** Extracts exact integer minutes from Wikidata claims (P2047 duration with strict unit conversion). */
export function parseWikidataMinutes(claims: Record<string, WdClaim[]> | undefined): number | undefined {
  const list = claims?.P2047;
  if (!Array.isArray(list) || !list.length) return undefined;
  const ordered = [
    ...list.filter((c) => c?.rank === "preferred"),
    ...list.filter((c) => c?.rank !== "preferred" && c?.rank !== "deprecated"),
  ];
  for (const c of ordered) {
    const val = c?.mainsnak?.datavalue?.value as { amount?: string; unit?: string } | undefined;
    if (!val || typeof val.amount !== "string") continue;
    const num = Number(val.amount);
    if (!Number.isFinite(num) || num <= 0) continue;
    const unit = typeof val.unit === "string" ? val.unit : "";
    let mins: number | undefined;
    if (unit.endsWith("/Q7727")) mins = Math.round(num); // minute
    else if (unit.endsWith("/Q11574")) mins = Math.round(num / 60); // second
    else if (unit.endsWith("/Q25235")) mins = Math.round(num * 60); // hour
    if (mins !== undefined && mins >= 1 && mins <= 1440) return mins;
  }
  return undefined;
}

function parseWikidataImdb(claims: Record<string, WdClaim[]> | undefined): string | undefined {
  const list = claims?.P345;
  if (!Array.isArray(list)) return undefined;
  for (const c of list) {
    if (c?.rank === "deprecated") continue;
    const v = c?.mainsnak?.datavalue?.value;
    if (typeof v === "string" && /^tt\d{5,10}$/.test(v)) return v;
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

export type RuntimeHint = Pick<Item, "src" | "poster" | "url" | "bucket" | "kind" | "sub"> & {
  title?: string;
  year?: number;
  mins?: number;
};

/** Stable lookup key for fetching a movie's runtime across every source WoahList supports (IMDb, AniList, Kitsu, Wikipedia, custom). */
export function runtimeKey(item: RuntimeHint): string | null {
  if (!isMovieItem(item)) return null;
  const tt = imdbOf(item);
  if (tt) return `imdb:${tt}`;
  const ani = item.src?.match(/^anilist:(\d+)$/)?.[1] ?? item.url?.match(/^https?:\/\/(?:www\.)?anilist\.co\/anime\/(\d+)/)?.[1];
  if (ani) return `anilist:${ani}`;
  const kit = item.src?.match(/^kitsu:a(\d+)$/)?.[1] ?? item.url?.match(/^https?:\/\/(?:www\.)?kitsu\.(?:app|io)\/anime\/(\d+)/)?.[1];
  if (kit) return `kitsu:${kit}`;
  const wikiId = item.src?.match(/^wiki:(\d+)$/)?.[1];
  if (wikiId) return `wiki:${wikiId}`;
  const wikiSlug = item.url?.match(/^https?:\/\/en\.wikipedia\.org\/wiki\/([^?#]+)/)?.[1];
  if (wikiSlug) {
    try {
      return `wikititle:${decodeURIComponent(wikiSlug)}`;
    } catch {
      return `wikititle:${wikiSlug}`;
    }
  }
  const nt = item.title ? norm(item.title) : "";
  if (nt.length >= 2) return `title:${nt}|${item.year ?? ""}`;
  return null;
}

/** Returns known exact minutes for a movie (stored item.mins takes precedence over cached lookup). */
export function movieMinutes(item: RuntimeHint, resolved?: ReadonlyMap<string, number>): number | undefined {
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
  /** Movies still missing a verified runtime (for transparent UI inspection). */
  missingItems: Item[];
  /** Watchlist items that are not movies (TV shows, anime series, videos, games). */
  nonMovies: number;
}

const emptyBucket = (): RuntimeBucket => ({ mins: 0, counted: 0, total: 0, missing: 0 });

export function computeWatchlistRuntime(view: RoomView, resolved?: ReadonlyMap<string, number>): WatchlistRuntime {
  const byStatus: Record<Status, RuntimeBucket> = {
    next: emptyBucket(),
    watching: emptyBucket(),
    backlog: emptyBucket(),
    done: emptyBucket(),
  };
  const missingItems: Item[] = [];
  let nonMovies = 0;
  for (const st of STATUSES) {
    const b = byStatus[st];
    for (const item of view.watchByStatus[st]) {
      if (!isMovieItem(item)) {
        nonMovies++;
        continue;
      }
      b.total++;
      const mins = movieMinutes(item, resolved);
      if (mins !== undefined) {
        b.mins += mins;
        b.counted++;
      } else {
        b.missing++;
        missingItems.push(item);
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
    missingItems,
    nonMovies,
  };
}

// ---------- live keyless runtime lookup (Cinemeta + Wikidata + AniList + Kitsu) ----------
const inflight = new Map<string, Promise<number | null>>();
/** Transient network failures only (never genuine metadata misses). */
const sessionFail = new Map<string, number>();

export function clearRuntimeFailures(items?: readonly RuntimeHint[]) {
  sessionFail.clear();
  if (!items) return;
  loadCache();
  let changed = false;
  for (const it of items) {
    const key = runtimeKey(it);
    if (key && mem.get(key)?.m === null) {
      mem.delete(key);
      changed = true;
    }
  }
  if (changed) saveCache();
}

const yearOf = (s: unknown): number | undefined => {
  const m = String(s ?? "").match(/\b(18|19|20)\d{2}\b/);
  return m ? Number(m[0]) : undefined;
};

interface FetchOutcome {
  mins?: number;
  netErr?: boolean;
}

async function fetchCinemetaMeta(tt: string, signal?: AbortSignal): Promise<FetchOutcome> {
  try {
    const res = await fetch(`https://v3-cinemeta.strem.io/meta/movie/${tt}.json`, {
      signal: signal ?? AbortSignal.timeout(8000),
    });
    if (res.status >= 500 || res.status === 429) return { netErr: true };
    if (!res.ok) return {};
    const body = (await res.json()) as { meta?: { runtime?: unknown } };
    return { mins: parseRuntimeMinutes(body?.meta?.runtime) };
  } catch {
    return { netErr: true };
  }
}

async function fetchWikidataByImdb(tt: string, signal?: AbortSignal): Promise<FetchOutcome> {
  try {
    const sRes = await fetch(
      `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent("haswbstatement:P345=" + tt)}&srlimit=1&format=json&origin=*`,
      { signal: signal ?? AbortSignal.timeout(8000) },
    );
    if (sRes.status >= 500 || sRes.status === 429) return { netErr: true };
    if (!sRes.ok) return {};
    const sBody = (await sRes.json()) as { query?: { search?: { title?: string }[] } };
    const qid = sBody?.query?.search?.[0]?.title;
    if (!qid || !/^Q\d+$/.test(qid)) return {};
    const eRes = await fetch(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=claims&format=json&origin=*`,
      { signal: signal ?? AbortSignal.timeout(8000) },
    );
    if (eRes.status >= 500 || eRes.status === 429) return { netErr: true };
    if (!eRes.ok) return {};
    const eBody = (await eRes.json()) as { entities?: Record<string, { claims?: Record<string, WdClaim[]> }> };
    return { mins: parseWikidataMinutes(eBody?.entities?.[qid]?.claims) };
  } catch {
    return { netErr: true };
  }
}

/** Strict Cinemeta catalog match by exact normalized/compact title + year (never guesses between remakes when year is missing). */
export function matchCinemetaCatalogImdb(metas: unknown, title: string, year?: number): string | undefined {
  if (!Array.isArray(metas)) return undefined;
  const nt = norm(title);
  const ct = compact(title);
  if (nt.length < 2) return undefined;
  const exact: { tt: string; yr: number }[] = [];
  for (const raw of metas.slice(0, 14)) {
    const m = raw as { id?: string; imdb_id?: string; name?: string; releaseInfo?: string };
    const tt = /^tt\d{5,10}$/.test(m?.imdb_id ?? m?.id ?? "") ? (m.imdb_id ?? m.id)! : undefined;
    if (!tt || typeof m?.name !== "string") continue;
    const mn = norm(m.name);
    const mc = compact(m.name);
    if (mn !== nt && mc !== ct) continue;
    const yr = yearOf(m.releaseInfo);
    if (!yr) continue;
    exact.push({ tt, yr });
  }
  if (!exact.length) return undefined;
  if (year !== undefined) {
    exact.sort((a, b) => Math.abs(a.yr - year) - Math.abs(b.yr - year));
    return Math.abs(exact[0].yr - year) <= 1 ? exact[0].tt : undefined;
  }
  // Without a year, only accept if unambiguous (single exact title or all hits share the same release year).
  const years = new Set(exact.map((e) => e.yr));
  return years.size === 1 ? exact[0].tt : undefined;
}

async function resolveImdbMinutes(tt: string, signal?: AbortSignal): Promise<FetchOutcome> {
  const cine = await fetchCinemetaMeta(tt, signal);
  if (cine.mins !== undefined) return cine;
  if (cine.netErr) return cine;
  // Cinemeta returned 200 without meta.runtime (common on newer/2025+ films) -> fall back to Wikidata P345 -> P2047.
  return fetchWikidataByImdb(tt, signal);
}

async function resolveTitleMinutes(title: string, year?: number, signal?: AbortSignal): Promise<FetchOutcome> {
  const cleanQ = title.replace(/[/?#\\]+/g, " ").trim();
  if (!cleanQ) return {};
  try {
    const res = await fetch(`https://v3-cinemeta.strem.io/catalog/movie/top/search=${encodeURIComponent(cleanQ)}.json`, {
      signal: signal ?? AbortSignal.timeout(8000),
    });
    if (res.status >= 500 || res.status === 429) return { netErr: true };
    if (!res.ok) return {};
    const body = (await res.json()) as { metas?: unknown[] };
    const tt = matchCinemetaCatalogImdb(body?.metas, title, year);
    if (!tt) return {};
    return resolveImdbMinutes(tt, signal);
  } catch {
    return { netErr: true };
  }
}

async function resolveSingleWiki(kind: "pageid" | "title", idOrSlug: string, hint?: { title?: string; year?: number }, signal?: AbortSignal): Promise<FetchOutcome> {
  try {
    const param = kind === "pageid" ? `pageids=${encodeURIComponent(idOrSlug)}` : `titles=${encodeURIComponent(idOrSlug)}`;
    const wpRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&${param}&prop=pageprops&ppprop=wikibase_item&format=json&origin=*`,
      { signal: signal ?? AbortSignal.timeout(8000) },
    );
    if (wpRes.status >= 500 || wpRes.status === 429) return { netErr: true };
    if (!wpRes.ok) return {};
    const wpBody = (await wpRes.json()) as { query?: { pages?: Record<string, { pageprops?: { wikibase_item?: string } }> } };
    const page = Object.values(wpBody?.query?.pages ?? {})[0];
    const qid = page?.pageprops?.wikibase_item;
    if (qid && /^Q\d+$/.test(qid)) {
      const wdRes = await fetch(
        `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=claims&format=json&origin=*`,
        { signal: signal ?? AbortSignal.timeout(8000) },
      );
      if (wdRes.status >= 500 || wdRes.status === 429) return { netErr: true };
      if (wdRes.ok) {
        const wdBody = (await wdRes.json()) as { entities?: Record<string, { claims?: Record<string, WdClaim[]> }> };
        const claims = wdBody?.entities?.[qid]?.claims;
        const tt = parseWikidataImdb(claims);
        const wdMins = parseWikidataMinutes(claims);
        if (tt) {
          const cine = await fetchCinemetaMeta(tt, signal);
          if (cine.mins !== undefined) return cine;
        }
        if (wdMins !== undefined) return { mins: wdMins };
      }
    }
    if (hint?.title) return resolveTitleMinutes(hint.title, hint.year, signal);
    return {};
  } catch {
    return { netErr: true };
  }
}

/** Batch resolves up to 25 Wikipedia pageid movies into Wikidata P345 (IMDb) + P2047 (duration) in 2 HTTP calls total. */
async function resolveWikiBatch(
  entries: { key: string; pageid: string; title?: string; year?: number }[],
): Promise<{ hits: number; netErr: boolean }> {
  if (!entries.length) return { hits: 0, netErr: false };
  try {
    const wpRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&pageids=${entries.map((e) => e.pageid).join("|")}&prop=pageprops&ppprop=wikibase_item&format=json&origin=*`,
      { signal: AbortSignal.timeout(9000) },
    );
    if (!wpRes.ok) {
      for (const e of entries) sessionFail.set(e.key, Date.now());
      return { hits: 0, netErr: true };
    }
    const wpBody = (await wpRes.json()) as { query?: { pages?: Record<string, { pageid?: number; pageprops?: { wikibase_item?: string } }> } };
    const pageToQid = new Map<string, string>();
    const qids: string[] = [];
    for (const p of Object.values(wpBody?.query?.pages ?? {})) {
      const qid = p?.pageprops?.wikibase_item;
      if (p?.pageid && qid && /^Q\d+$/.test(qid)) {
        pageToQid.set(String(p.pageid), qid);
        qids.push(qid);
      }
    }
    let entities: Record<string, { claims?: Record<string, WdClaim[]> }> = {};
    if (qids.length) {
      const wdRes = await fetch(
        `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${[...new Set(qids)].join("|")}&props=claims&format=json&origin=*`,
        { signal: AbortSignal.timeout(9000) },
      );
      if (!wdRes.ok) {
        for (const e of entries) sessionFail.set(e.key, Date.now());
        return { hits: 0, netErr: true };
      }
      const wdBody = (await wdRes.json()) as { entities?: Record<string, { claims?: Record<string, WdClaim[]> }> };
      entities = wdBody?.entities ?? {};
    }
    let hits = 0;
    const now = Date.now();
    // Prefer exact IMDb runtime from Cinemeta when P345 exists, falling back to Wikidata P2047.
    const toCheckImdb: { entry: (typeof entries)[number]; tt: string; wdMins?: number }[] = [];
    for (const entry of entries) {
      const qid = pageToQid.get(entry.pageid);
      const claims = qid ? entities[qid]?.claims : undefined;
      const tt = parseWikidataImdb(claims);
      const wdMins = parseWikidataMinutes(claims);
      if (tt) {
        const cachedImdb = mem.get(`imdb:${tt}`);
        if (cachedImdb && cachedImdb.m !== null) {
          mem.set(entry.key, { m: cachedImdb.m, at: now });
          sessionFail.delete(entry.key);
          hits++;
        } else {
          toCheckImdb.push({ entry, tt, wdMins });
        }
      } else if (wdMins !== undefined) {
        mem.set(entry.key, { m: wdMins, at: now });
        sessionFail.delete(entry.key);
        hits++;
      } else if (entry.title) {
        const fallback = await resolveTitleMinutes(entry.title, entry.year);
        if (fallback.netErr) sessionFail.set(entry.key, now);
        else {
          mem.set(entry.key, { m: fallback.mins ?? null, at: now });
          sessionFail.delete(entry.key);
          if (fallback.mins !== undefined) hits++;
        }
      } else {
        mem.set(entry.key, { m: null, at: now });
      }
    }
    // Check IMDb runtimes with bounded concurrency (4 at a time) for Wikipedia movies that had P345.
    let idx = 0;
    const worker = async () => {
      while (idx < toCheckImdb.length) {
        const { entry, tt, wdMins } = toCheckImdb[idx++];
        const cine = await fetchCinemetaMeta(tt);
        const finalMins = cine.mins ?? wdMins;
        if (finalMins !== undefined) {
          mem.set(`imdb:${tt}`, { m: finalMins, at: Date.now() });
          mem.set(entry.key, { m: finalMins, at: Date.now() });
          sessionFail.delete(entry.key);
          hits++;
        } else if (cine.netErr) {
          sessionFail.set(entry.key, Date.now());
        } else {
          mem.set(entry.key, { m: null, at: Date.now() });
        }
      }
    };
    if (toCheckImdb.length) await Promise.all([worker(), worker(), worker(), worker()]);
    saveCache();
    return { hits, netErr: false };
  } catch {
    for (const e of entries) sessionFail.set(e.key, Date.now());
    return { hits: 0, netErr: true };
  }
}

export async function fetchRuntimeByKey(
  key: string,
  signal?: AbortSignal,
  hint?: { title?: string; year?: number },
): Promise<number | null> {
  loadCache();
  const cached = mem.get(key);
  if (cached && (cached.m !== null || Date.now() - cached.at < MISS_TTL_MS)) return cached.m;
  const failedAt = sessionFail.get(key);
  if (failedAt && Date.now() - failedAt < FAIL_COOLDOWN_MS) return null;
  const active = inflight.get(key);
  if (active) return active;

  const job = (async (): Promise<number | null> => {
    try {
      let out: FetchOutcome = {};
      if (key.startsWith("imdb:")) {
        out = await resolveImdbMinutes(key.slice(5), signal);
      } else if (key.startsWith("anilist:")) {
        const id = Number(key.slice(8));
        if (Number.isInteger(id) && id > 0) {
          try {
            const res = await fetch("https://graphql.anilist.co", {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify({ query: "query($id:Int){Media(id:$id,type:ANIME){format duration}}", variables: { id } }),
              signal: signal ?? AbortSignal.timeout(8000),
            });
            if (res.ok) {
              const body = (await res.json()) as { data?: { Media?: { format?: string; duration?: unknown } } };
              if (body?.data?.Media?.format === "MOVIE") out = { mins: parseRuntimeMinutes(body.data.Media.duration) };
            } else {
              out = { netErr: res.status >= 500 || res.status === 429 };
            }
          } catch {
            out = { netErr: true };
          }
          // If AniList rate-limited (429) or had no duration, fall back to strict Cinemeta title+year match.
          if (out.mins === undefined && hint?.title) {
            const fb = await resolveTitleMinutes(hint.title, hint.year, signal);
            if (fb.mins !== undefined) out = fb;
          }
        }
      } else if (key.startsWith("kitsu:")) {
        const id = key.slice(6);
        try {
          const res = await fetch(`https://kitsu.io/api/edge/anime/${encodeURIComponent(id)}`, {
            signal: signal ?? AbortSignal.timeout(8000),
          });
          if (res.ok) {
            const body = (await res.json()) as {
              data?: { attributes?: { subtype?: string; episodeLength?: unknown; totalLength?: unknown; episodeCount?: unknown } };
            };
            const a = body?.data?.attributes;
            if (a && a.subtype === "movie") {
              out = { mins: parseRuntimeMinutes(a.episodeLength ?? (a.episodeCount === 1 ? a.totalLength : undefined)) };
            }
          } else {
            out = { netErr: res.status >= 500 || res.status === 429 };
          }
        } catch {
          out = { netErr: true };
        }
        if (out.mins === undefined && hint?.title) {
          const fb = await resolveTitleMinutes(hint.title, hint.year, signal);
          if (fb.mins !== undefined) out = fb;
        }
      } else if (key.startsWith("wiki:")) {
        out = await resolveSingleWiki("pageid", key.slice(5), hint, signal);
      } else if (key.startsWith("wikititle:")) {
        out = await resolveSingleWiki("title", key.slice(10), hint, signal);
      } else if (key.startsWith("title:")) {
        const sep = key.lastIndexOf("|");
        const titleStr = hint?.title ?? key.slice(6, sep >= 0 ? sep : undefined);
        const yr = hint?.year ?? (sep >= 0 && key.slice(sep + 1) ? Number(key.slice(sep + 1)) : undefined);
        out = await resolveTitleMinutes(titleStr, yr, signal);
      }

      if (out.netErr && out.mins === undefined) {
        sessionFail.set(key, Date.now());
        return null;
      }
      const val = out.mins ?? null;
      sessionFail.delete(key);
      mem.set(key, { m: val, at: Date.now() });
      saveCache();
      return val;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, job);
  return job;
}

export async function fetchRuntimeForItem(item: RuntimeHint, signal?: AbortSignal): Promise<number | null> {
  const key = runtimeKey(item);
  if (!key) return null;
  return fetchRuntimeByKey(key, signal, { title: item.title, year: item.year });
}

/**
 * Fetches missing movie runtimes in the background:
 * - Batches legacy Wikipedia (`wiki:<pageid>`) movies into 25-at-a-time Wikipedia -> Wikidata lookups.
 * - Fetches IMDb / AniList / Kitsu / custom movies at concurrency 4, throttling UI updates to 180 ms.
 * - Trips a circuit breaker after 6 consecutive real network errors so offline/perf runs stay instant.
 */
export function hydrateMovieRuntimes(
  items: readonly Item[],
  onChange: (loading: boolean) => void,
): () => void {
  loadCache();
  const wikiQueue: { key: string; pageid: string; title?: string; year?: number }[] = [];
  const otherQueue: { key: string; title?: string; year?: number }[] = [];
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
    if (key.startsWith("wiki:")) wikiQueue.push({ key, pageid: key.slice(5), title: item.title, year: item.year });
    else otherQueue.push({ key, title: item.title, year: item.year });
  }
  if (!wikiQueue.length && !otherQueue.length) {
    onChange(false);
    return () => {};
  }

  let cancelled = false;
  let dirty = false;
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

  const run = async () => {
    let consecutiveFails = 0;

    // 1. Batch resolve legacy Wikipedia movies (fast: 2 requests per 25 movies!).
    for (let i = 0; i < wikiQueue.length && !cancelled && consecutiveFails < 6; i += 25) {
      const chunk = wikiQueue.slice(i, i + 25);
      const { hits, netErr } = await resolveWikiBatch(chunk);
      if (cancelled) return;
      if (hits > 0) {
        consecutiveFails = 0;
        dirty = true;
        scheduleNotify();
      }
      if (netErr) consecutiveFails += 6;
    }

    // 2. Resolve IMDb / AniList / Kitsu / custom movies at concurrency 4.
    let next = 0;
    const worker = async () => {
      while (!cancelled && consecutiveFails < 6 && next < otherQueue.length) {
        const entry = otherQueue[next++];
        const val = await fetchRuntimeByKey(entry.key, undefined, { title: entry.title, year: entry.year });
        if (cancelled) return;
        if (val !== null) {
          consecutiveFails = 0;
          dirty = true;
          scheduleNotify();
        } else if (sessionFail.has(entry.key)) {
          consecutiveFails++;
        }
      }
    };
    if (otherQueue.length && consecutiveFails < 6 && !cancelled) {
      await Promise.all([worker(), worker(), worker(), worker()]);
    }

    if (!cancelled) {
      clearTimeout(notifyTimer);
      dirty = false;
      onChange(false);
    }
  };

  // Defer slightly so the initial card paint / tab transition finishes first with zero contention.
  const startTimer = setTimeout(() => {
    if (!cancelled) void run();
  }, 150);

  return () => {
    cancelled = true;
    clearTimeout(startTimer);
    clearTimeout(notifyTimer);
  };
}
