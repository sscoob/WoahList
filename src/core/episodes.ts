// Free, keyless, CORS-safe season & episode guide loader + pure episode rating summaries.
// Sources: Cinemeta (IMDb series), TVmaze, AniList (streamingEpisodes + count), Kitsu, Wikipedia->Wikidata->IMDb,
// and strict Cinemeta series title+year matching for custom shows.
import { fmtEpKey, isEpisodicItem, makeEpKey, parseEpKey, sortEpKeys } from "./model";
import type { Item } from "./crdt";
import { imdbOf } from "./art";
import { compact, norm } from "./match";

export interface EpisodeInfo {
  key: string; // "s1e1"
  season: number; // 1..999 (0 = Specials)
  episode: number; // 1..9999
  title: string;
  aired?: string;
}

export interface SeasonGuide {
  season: number;
  label: string;
  episodes: EpisodeInfo[];
}

export interface EpisodeGuide {
  seasons: SeasonGuide[];
  source: string;
}

const LS_KEY = "wl:ep";
const TTL_MS = 12 * 3600_000;
const MISS_TTL_MS = 30 * 60_000;
const MAX_CACHE = 80;
const MAX_EPS_PER_SHOW = 2500;

interface CacheEntry {
  g: EpisodeGuide | null;
  at: number;
}

const mem = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<EpisodeGuide | null>>();
let cacheLoaded = false;

function loadCache() {
  if (cacheLoaded) return;
  cacheLoaded = true;
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Record<string, CacheEntry>;
    if (!obj || typeof obj !== "object") return;
    const now = Date.now();
    for (const [k, v] of Object.entries(obj)) {
      if (!v || typeof v !== "object" || typeof v.at !== "number") continue;
      const ttl = v.g ? TTL_MS : MISS_TTL_MS;
      if (now - v.at > ttl) continue;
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

export function seasonLabel(season: number): string {
  return season === 0 ? "Specials" : `Season ${season}`;
}

function groupSeasons(list: EpisodeInfo[], source: string): EpisodeGuide | null {
  const byKey = new Map<string, EpisodeInfo>();
  for (const ep of list) {
    if (byKey.size >= MAX_EPS_PER_SHOW) break;
    const prev = byKey.get(ep.key);
    if (!prev || (prev.title === `Episode ${prev.episode}` && ep.title !== `Episode ${ep.episode}`)) {
      byKey.set(ep.key, ep);
    }
  }
  if (!byKey.size) return null;
  const bySeason = new Map<number, EpisodeInfo[]>();
  for (const ep of [...byKey.values()].sort((a, b) => sortEpKeys(a.key, b.key))) {
    const arr = bySeason.get(ep.season) ?? [];
    arr.push(ep);
    bySeason.set(ep.season, arr);
  }
  const seasonNums = [...bySeason.keys()].sort((a, b) => (a === 0 ? 1000 : a) - (b === 0 ? 1000 : b));
  return {
    source,
    seasons: seasonNums.map((s) => ({
      season: s,
      label: seasonLabel(s),
      episodes: bySeason.get(s)!,
    })),
  };
}

// ---------- Parsers (pure, unit-tested) ----------

export function parseCinemetaEpisodes(data: unknown): EpisodeGuide | null {
  const vids = (data as { meta?: { videos?: unknown[] } })?.meta?.videos;
  if (!Array.isArray(vids) || !vids.length) return null;
  const out: EpisodeInfo[] = [];
  for (const raw of vids) {
    const v = raw as { season?: unknown; episode?: unknown; number?: unknown; name?: unknown; title?: unknown; released?: unknown };
    const season = Number(v?.season);
    const episode = Number(v?.episode ?? v?.number);
    const key = makeEpKey(season, episode);
    if (!key) continue;
    const name = typeof v?.name === "string" && v.name.trim() ? v.name.trim() : typeof v?.title === "string" && v.title.trim() ? v.title.trim() : `Episode ${episode}`;
    const aired = typeof v?.released === "string" && /^\d{4}-\d{2}-\d{2}/.test(v.released) ? v.released.slice(0, 10) : undefined;
    out.push({ key, season, episode, title: name.slice(0, 140), ...(aired ? { aired } : {}) });
  }
  return groupSeasons(out, "IMDb");
}

export function parseTvmazeEpisodes(data: unknown): EpisodeGuide | null {
  if (!Array.isArray(data) || !data.length) return null;
  const out: EpisodeInfo[] = [];
  for (const raw of data) {
    const v = raw as { season?: unknown; number?: unknown; name?: unknown; airdate?: unknown };
    const season = Number(v?.season);
    const episode = Number(v?.number);
    const key = makeEpKey(season, episode);
    if (!key) continue;
    const title = typeof v?.name === "string" && v.name.trim() ? v.name.trim().slice(0, 140) : `Episode ${episode}`;
    const aired = typeof v?.airdate === "string" && /^\d{4}-\d{2}-\d{2}/.test(v.airdate) ? v.airdate.slice(0, 10) : undefined;
    out.push({ key, season, episode, title, ...(aired ? { aired } : {}) });
  }
  return groupSeasons(out, "TVmaze");
}

export function parseAnilistEpisodes(data: unknown): EpisodeGuide | null {
  const media = (data as {
    data?: {
      Media?: {
        episodes?: number | null;
        nextAiringEpisode?: { episode?: number | null } | null;
        streamingEpisodes?: { title?: string | null }[] | null;
      };
    };
  })?.data?.Media;
  if (!media) return null;
  const titled = new Map<number, string>();
  let maxNum = 0;
  for (const row of media.streamingEpisodes ?? []) {
    const raw = typeof row?.title === "string" ? row.title.trim() : "";
    if (!raw) continue;
    const m = raw.match(/^(?:episode|ep\.?)\s*(\d{1,4})(?:\s*[-–—:]\s*(.*))?$/i);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 1 && n <= MAX_EPS_PER_SHOW) {
        const name = m[2]?.trim();
        titled.set(n, name ? name.slice(0, 140) : `Episode ${n}`);
        if (n > maxNum) maxNum = n;
      }
    }
  }
  const declared =
    typeof media.episodes === "number" && Number.isInteger(media.episodes) && media.episodes > 0
      ? media.episodes
      : typeof media.nextAiringEpisode?.episode === "number" && media.nextAiringEpisode.episode > 1
        ? media.nextAiringEpisode.episode - 1
        : 0;
  const total = Math.min(MAX_EPS_PER_SHOW, Math.max(declared, maxNum));
  if (total <= 0) return null;
  const out: EpisodeInfo[] = [];
  for (let ep = 1; ep <= total; ep++) {
    const key = makeEpKey(1, ep)!;
    out.push({ key, season: 1, episode: ep, title: titled.get(ep) ?? `Episode ${ep}` });
  }
  return groupSeasons(out, "AniList");
}

export function parseKitsuEpisodes(rows: unknown, totalCount?: number): EpisodeGuide | null {
  const arr = Array.isArray(rows) ? rows : [];
  const out: EpisodeInfo[] = [];
  const seen = new Set<string>();
  let maxEp = 0;
  for (const raw of arr) {
    const a = (raw as { attributes?: { seasonNumber?: unknown; number?: unknown; canonicalTitle?: unknown; airdate?: unknown } })?.attributes;
    if (!a) continue;
    const season = Number.isInteger(Number(a.seasonNumber)) && Number(a.seasonNumber) >= 1 ? Number(a.seasonNumber) : 1;
    const episode = Number(a.number);
    const key = makeEpKey(season, episode);
    if (!key) continue;
    seen.add(key);
    if (season === 1 && episode > maxEp) maxEp = episode;
    const title = typeof a.canonicalTitle === "string" && a.canonicalTitle.trim() ? a.canonicalTitle.trim().slice(0, 140) : `Episode ${episode}`;
    const aired = typeof a.airdate === "string" && /^\d{4}-\d{2}-\d{2}/.test(a.airdate) ? a.airdate.slice(0, 10) : undefined;
    out.push({ key, season, episode, title, ...(aired ? { aired } : {}) });
  }
  const declared = typeof totalCount === "number" && Number.isInteger(totalCount) && totalCount > 0 ? Math.min(MAX_EPS_PER_SHOW, totalCount) : 0;
  if (declared > maxEp) {
    for (let ep = 1; ep <= declared; ep++) {
      const key = makeEpKey(1, ep)!;
      if (!seen.has(key)) out.push({ key, season: 1, episode: ep, title: `Episode ${ep}` });
    }
  }
  return groupSeasons(out, "Kitsu");
}

// ---------- Lookup key + network fetch ----------

type EpHint = Pick<Item, "src" | "poster" | "url" | "bucket" | "kind" | "sub" | "title" | "year">;

export function episodeGuideKey(item: EpHint): string | null {
  if (!isEpisodicItem(item)) return null;
  const tt = imdbOf(item);
  if (tt) return `imdb:${tt}`;
  const tv = item.src?.match(/^tvmaze:(\d+)$/)?.[1] ?? item.url?.match(/^https?:\/\/(?:www\.)?tvmaze\.com\/shows\/(\d+)/)?.[1];
  if (tv) return `tvmaze:${tv}`;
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
  const nt = norm(item.title);
  return nt.length >= 2 ? `title:${nt}|${item.year ?? ""}` : null;
}

const yearOf = (s: unknown): number | undefined => {
  const m = String(s ?? "").match(/\b(18|19|20)\d{2}\b/);
  return m ? Number(m[0]) : undefined;
};

async function fetchCinemetaSeries(tt: string, signal?: AbortSignal): Promise<EpisodeGuide | null> {
  try {
    const res = await fetch(`https://v3-cinemeta.strem.io/meta/series/${tt}.json`, { signal: signal ?? AbortSignal.timeout(9000) });
    if (res.ok) {
      const guide = parseCinemetaEpisodes(await res.json());
      if (guide) return guide;
    }
  } catch {
    /* try TVmaze fallback */
  }
  try {
    const lRes = await fetch(`https://api.tvmaze.com/lookup/shows?imdb=${tt}`, { signal: signal ?? AbortSignal.timeout(8000) });
    if (!lRes.ok) return null;
    const show = (await lRes.json()) as { id?: number };
    if (!show?.id) return null;
    const eRes = await fetch(`https://api.tvmaze.com/shows/${show.id}/episodes`, { signal: signal ?? AbortSignal.timeout(8000) });
    return eRes.ok ? parseTvmazeEpisodes(await eRes.json()) : null;
  } catch {
    return null;
  }
}

async function fetchSeriesByTitle(title: string, year?: number, signal?: AbortSignal): Promise<EpisodeGuide | null> {
  const cleanQ = title.replace(/[/?#\\]+/g, " ").trim();
  if (!cleanQ) return null;
  try {
    const res = await fetch(`https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(cleanQ)}.json`, {
      signal: signal ?? AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { metas?: { id?: string; imdb_id?: string; name?: string; releaseInfo?: string }[] };
    const nt = norm(title);
    const ct = compact(title);
    const exact: { tt: string; yr?: number }[] = [];
    for (const m of (body?.metas ?? []).slice(0, 12)) {
      const tt = /^tt\d{5,10}$/.test(m?.imdb_id ?? m?.id ?? "") ? (m.imdb_id ?? m.id)! : undefined;
      if (!tt || typeof m?.name !== "string") continue;
      if (norm(m.name) !== nt && compact(m.name) !== ct) continue;
      exact.push({ tt, yr: yearOf(m.releaseInfo) });
    }
    if (!exact.length) return null;
    let picked: string | undefined;
    if (year !== undefined) {
      const withYr = exact.filter((e) => e.yr !== undefined).sort((a, b) => Math.abs(a.yr! - year) - Math.abs(b.yr! - year));
      if (withYr.length && Math.abs(withYr[0].yr! - year) <= 1) picked = withYr[0].tt;
    } else if (exact.length === 1 || new Set(exact.map((e) => e.yr)).size === 1) {
      picked = exact[0].tt;
    }
    return picked ? fetchCinemetaSeries(picked, signal) : null;
  } catch {
    return null;
  }
}

async function fetchWikiSeries(kind: "pageid" | "title", val: string, item: EpHint, signal?: AbortSignal): Promise<EpisodeGuide | null> {
  try {
    const param = kind === "pageid" ? `pageids=${encodeURIComponent(val)}` : `titles=${encodeURIComponent(val)}`;
    const wp = await fetch(`https://en.wikipedia.org/w/api.php?action=query&${param}&prop=pageprops&ppprop=wikibase_item&format=json&origin=*`, {
      signal: signal ?? AbortSignal.timeout(8000),
    });
    if (wp.ok) {
      const body = (await wp.json()) as { query?: { pages?: Record<string, { pageprops?: { wikibase_item?: string } }> } };
      const qid = Object.values(body?.query?.pages ?? {})[0]?.pageprops?.wikibase_item;
      if (qid && /^Q\d+$/.test(qid)) {
        const wd = await fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${qid}&props=claims&format=json&origin=*`, {
          signal: signal ?? AbortSignal.timeout(8000),
        });
        if (wd.ok) {
          const wb = (await wd.json()) as { entities?: Record<string, { claims?: { P345?: { mainsnak?: { datavalue?: { value?: unknown } } }[] } }> };
          const tt = wb?.entities?.[qid]?.claims?.P345?.[0]?.mainsnak?.datavalue?.value;
          if (typeof tt === "string" && /^tt\d{5,10}$/.test(tt)) {
            const g = await fetchCinemetaSeries(tt, signal);
            if (g) return g;
          }
        }
      }
    }
  } catch {
    /* fallback below */
  }
  return fetchSeriesByTitle(item.title, item.year, signal);
}

export async function fetchEpisodeGuide(item: EpHint, signal?: AbortSignal): Promise<EpisodeGuide | null> {
  const key = episodeGuideKey(item);
  if (!key) return null;
  loadCache();
  const cached = mem.get(key);
  if (cached && Date.now() - cached.at < (cached.g ? TTL_MS : MISS_TTL_MS)) return cached.g;
  const active = inflight.get(key);
  if (active) return active;

  const job = (async (): Promise<EpisodeGuide | null> => {
    let guide: EpisodeGuide | null = null;
    try {
      if (key.startsWith("imdb:")) {
        guide = await fetchCinemetaSeries(key.slice(5), signal);
      } else if (key.startsWith("tvmaze:")) {
        const res = await fetch(`https://api.tvmaze.com/shows/${key.slice(7)}/episodes`, { signal: signal ?? AbortSignal.timeout(8000) });
        if (res.ok) guide = parseTvmazeEpisodes(await res.json());
      } else if (key.startsWith("anilist:")) {
        const id = Number(key.slice(8));
        if (Number.isInteger(id) && id > 0) {
          try {
            const res = await fetch("https://graphql.anilist.co", {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify({
                query: "query($id:Int){Media(id:$id,type:ANIME){episodes nextAiringEpisode{episode} streamingEpisodes{title}}}",
                variables: { id },
              }),
              signal: signal ?? AbortSignal.timeout(8000),
            });
            if (res.ok) guide = parseAnilistEpisodes(await res.json());
          } catch {
            /* fallback below */
          }
        }
        if (!guide) guide = await fetchSeriesByTitle(item.title, item.year, signal);
      } else if (key.startsWith("kitsu:")) {
        const id = encodeURIComponent(key.slice(6));
        const [metaRes, p1Res, p2Res] = await Promise.allSettled([
          fetch(`https://kitsu.io/api/edge/anime/${id}`, { signal: signal ?? AbortSignal.timeout(8000) }),
          fetch(`https://kitsu.io/api/edge/anime/${id}/episodes?page%5Blimit%5D=20&page%5Boffset%5D=0`, { signal: signal ?? AbortSignal.timeout(8000) }),
          fetch(`https://kitsu.io/api/edge/anime/${id}/episodes?page%5Blimit%5D=20&page%5Boffset%5D=20`, { signal: signal ?? AbortSignal.timeout(8000) }),
        ]);
        let count: number | undefined;
        if (metaRes.status === "fulfilled" && metaRes.value.ok) {
          const mb = (await metaRes.value.json()) as { data?: { attributes?: { episodeCount?: number } } };
          count = mb?.data?.attributes?.episodeCount;
        }
        const rows: unknown[] = [];
        for (const pr of [p1Res, p2Res]) {
          if (pr.status === "fulfilled" && pr.value.ok) {
            const pb = (await pr.value.json()) as { data?: unknown[] };
            if (Array.isArray(pb?.data)) rows.push(...pb.data);
          }
        }
        guide = parseKitsuEpisodes(rows, count);
        if (!guide) guide = await fetchSeriesByTitle(item.title, item.year, signal);
      } else if (key.startsWith("wiki:")) {
        guide = await fetchWikiSeries("pageid", key.slice(5), item, signal);
      } else if (key.startsWith("wikititle:")) {
        guide = await fetchWikiSeries("title", key.slice(10), item, signal);
      } else if (key.startsWith("title:")) {
        guide = await fetchSeriesByTitle(item.title, item.year, signal);
      }
      mem.set(key, { g: guide, at: Date.now() });
      saveCache();
      return guide;
    } catch {
      return null;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, job);
  return job;
}

// ---------- Pure merging, progress parsing & summary math ----------

/** Parses progress labels like "S2 E5", "s2e5", "Season 2 Ep 5", "Ep 12" into season + episode numbers. */
export function parseProgressEp(at?: string): { season: number; episode: number } | null {
  if (!at) return null;
  const s = at.trim();
  const se = s.match(/\bs(?:eason)?\s*(\d{1,3})\s*[.,\-:/ ]*\s*e(?:p(?:isode)?)?\.?\s*(\d{1,4})\b/i);
  if (se) return { season: Number(se[1]), episode: Number(se[2]) };
  const onlyE = s.match(/^\s*(?:ep(?:isode)?\.?|#)\s*(\d{1,4})\b/i);
  if (onlyE) return { season: 1, episode: Number(onlyE[1]) };
  return null;
}

/** Merges an online episode guide with any already-rated or manually added episodes so nothing ever vanishes offline. */
export function mergeEpisodeGuide(
  guide: EpisodeGuide | null,
  epRatings?: Record<string, Record<string, number>>,
  epTakes?: Record<string, Record<string, { text: string; t: number }>>,
  extraKeys?: readonly string[],
): SeasonGuide[] {
  const byKey = new Map<string, EpisodeInfo>();
  for (const s of guide?.seasons ?? []) {
    for (const ep of s.episodes) byKey.set(ep.key, ep);
  }
  const addKey = (k: string) => {
    if (byKey.has(k)) return;
    const p = parseEpKey(k);
    if (!p) return;
    byKey.set(k, { key: k, season: p.season, episode: p.episode, title: `Episode ${p.episode}` });
  };
  for (const k of Object.keys(epRatings ?? {})) addKey(k);
  for (const k of Object.keys(epTakes ?? {})) addKey(k);
  for (const k of extraKeys ?? []) addKey(k);
  return groupSeasons([...byKey.values()], guide?.source ?? "Manual")?.seasons ?? [];
}

export interface EpisodeSummary {
  myCount: number;
  myAvg: number | null;
  /** Number of distinct episodes that have at least one rating from anyone. */
  ratedEpisodes: number;
  /** Per-season averages (for me and for the crew). */
  bySeason: Map<number, { myCount: number; myAvg: number | null; crewCount: number; crewAvg: number | null }>;
}

export function summarizeEpisodes(item: Pick<Item, "epRatings">, mePub: string): EpisodeSummary {
  const bySeason = new Map<number, { mySum: number; myN: number; crewSum: number; crewN: number }>();
  let mySum = 0;
  let myCount = 0;
  let ratedEpisodes = 0;

  for (const [epKey, byWho] of Object.entries(item.epRatings ?? {})) {
    const parsed = parseEpKey(epKey);
    if (!parsed) continue;
    const vals = Object.values(byWho);
    if (!vals.length) continue;
    ratedEpisodes++;
    let s = bySeason.get(parsed.season);
    if (!s) bySeason.set(parsed.season, (s = { mySum: 0, myN: 0, crewSum: 0, crewN: 0 }));
    const epMean = vals.reduce((a, b) => a + b, 0) / vals.length;
    s.crewSum += epMean;
    s.crewN++;
    if (byWho[mePub] !== undefined) {
      mySum += byWho[mePub];
      myCount++;
      s.mySum += byWho[mePub];
      s.myN++;
    }
  }

  const out = new Map<number, { myCount: number; myAvg: number | null; crewCount: number; crewAvg: number | null }>();
  for (const [season, s] of bySeason) {
    out.set(season, {
      myCount: s.myN,
      myAvg: s.myN ? s.mySum / s.myN : null,
      crewCount: s.crewN,
      crewAvg: s.crewN ? s.crewSum / s.crewN : null,
    });
  }
  return {
    myCount,
    myAvg: myCount ? mySum / myCount : null,
    ratedEpisodes,
    bySeason: out,
  };
}

export function epProgressText(key: string): string {
  return fmtEpKey(key);
}
