// Free, keyless title search: Wikipedia (movies, books, anything), TVmaze (shows), AniList (anime),
// and links (YouTube oEmbed, noembed for other sites). Each source fails on its own.
import { hash36 } from "./crypto";
import type { Kind } from "./model";
import { safeUrl } from "./crdt";

export interface Result {
  id: string;
  src: string;
  title: string;
  kind: Kind;
  year?: number;
  poster?: string;
  url?: string;
  sub?: string;
  source: string;
  score: number;
}

const TIMEOUT = 9000;

async function getJson<T>(url: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  signal.addEventListener("abort", stop);
  const timer = setTimeout(stop, TIMEOUT);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

export const idFor = (src: string) => hash36(src).slice(0, 12).padStart(6, "0");

export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const yearOf = (s: string | undefined | null) => {
  const m = s?.match(/\b(18|19|20)\d{2}\b/);
  return m ? Number(m[0]) : undefined;
};

const clean = (u: string | undefined | null) => safeUrl(u ? u.split("?")[0] : undefined, true);

function make(r: Omit<Result, "id" | "score">, rank: number, q: string, bias = 0): Result {
  const t = norm(r.title);
  const nq = norm(q);
  let score = bias - rank * 6;
  if (t === nq) score += 100;
  else if (t.startsWith(nq)) score += 40;
  else if (t.includes(nq)) score += 20;
  if (r.poster) score += 4;
  return { ...r, id: idFor(r.src), score };
}

// ---------- Wikipedia ----------
interface WikiPage {
  pageid: number;
  title: string;
  index: number;
  description?: string;
  thumbnail?: { source: string };
}

export function wikiKind(desc: string): Kind | null {
  const d = desc.toLowerCase();
  if (/\b(score|soundtrack|awards?|ceremony|festival|accolades|filmography|discography)\b/.test(d)) return null;
  if (/\b(person|people|actor|actress|singer|rapper|politician|footballer|player|company|studio|organization|city|town|village|album|song|single|character)\b/.test(d) && !/\b(film|series|show)\b/.test(d)) return null;
  if (/\banime\b/.test(d)) return "anime";
  if (/\bvideo game\b/.test(d)) return "game";
  if (/\byoutube\b/.test(d) && !/\byoutuber\b/.test(d)) return "video";
  if (/\b(manga|manhwa|webtoon|comic|comics|light novel)\b/.test(d)) return "book";
  if (/\b(series|sitcom|miniseries|show|programme|program|soap opera|serial|season)\b/.test(d)) return "show";
  if (/\b(film|movie|documentary)\b/.test(d)) return "movie";
  if (/\b(novel|book|manga|comic|novella|manhwa|webtoon)\b/.test(d)) return "book";
  if (/\bpodcast\b/.test(d)) return "other";
  return null;
}

export function parseWiki(data: unknown, q: string): Result[] {
  const pages = ((data as { query?: { pages?: WikiPage[] } })?.query?.pages ?? []).slice().sort((a, b) => a.index - b.index);
  const out: Result[] = [];
  for (const p of pages) {
    const desc = p.description ?? "";
    const kind = wikiKind(desc);
    if (!kind || /^(list of|lists of)\b/i.test(p.title)) continue;
    const title = p.title.replace(/\s*\([^)]*\)\s*$/, "").trim();
    out.push(
      make(
        {
          src: `wiki:${p.pageid}`,
          title,
          kind,
          year: yearOf(desc),
          poster: clean(p.thumbnail?.source),
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
          sub: desc.charAt(0).toUpperCase() + desc.slice(1),
          source: "Wikipedia",
        },
        out.length,
        q,
      ),
    );
  }
  return out;
}

async function wikipedia(q: string, signal: AbortSignal): Promise<Result[]> {
  const url =
    "https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=14&prop=pageimages%7Cdescription" +
    "&piprop=thumbnail&pithumbsize=342&pilicense=any&format=json&formatversion=2&origin=*&gsrsearch=" +
    encodeURIComponent(q);
  return parseWiki(await getJson(url, signal), q);
}

// ---------- TVmaze ----------
interface TvShow {
  show: {
    id: number;
    name: string;
    url: string;
    premiered?: string | null;
    genres?: string[];
    image?: { medium?: string; original?: string } | null;
    network?: { name?: string } | null;
    webChannel?: { name?: string } | null;
  };
}

export function parseTvmaze(data: unknown, q: string): Result[] {
  return ((data as TvShow[]) ?? []).slice(0, 8).map(({ show }, i) => {
    const year = yearOf(show.premiered);
    const where = show.network?.name ?? show.webChannel?.name;
    return make(
      {
        src: `tvmaze:${show.id}`,
        title: show.name,
        kind: "show",
        year,
        poster: clean(show.image?.medium?.replace(/^http:/, "https:")),
        url: safeUrl(show.url),
        sub: ["TV show", where, show.genres?.slice(0, 2).join(", ")].filter(Boolean).join(" · "),
        source: "TVmaze",
      },
      i,
      q,
      4,
    );
  });
}

async function tvmaze(q: string, signal: AbortSignal): Promise<Result[]> {
  return parseTvmaze(await getJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`, signal), q);
}

// ---------- AniList ----------
interface AniMedia {
  id: number;
  title: { romaji?: string | null; english?: string | null };
  coverImage?: { large?: string | null } | null;
  seasonYear?: number | null;
  format?: string | null;
  episodes?: number | null;
}

export function parseAnilist(data: unknown, q: string): Result[] {
  const media = (data as { data?: { Page?: { media?: AniMedia[] } } })?.data?.Page?.media ?? [];
  return media.map((m, i) => {
    const title = m.title.english || m.title.romaji || "Untitled";
    const fmt = m.format === "MOVIE" ? "Anime movie" : m.format === "TV" ? "Anime series" : m.format ? `Anime · ${m.format.replace(/_/g, " ")}` : "Anime";
    return make(
      {
        src: `anilist:${m.id}`,
        title,
        kind: "anime",
        year: m.seasonYear ?? undefined,
        poster: clean(m.coverImage?.large),
        url: `https://anilist.co/anime/${m.id}`,
        sub: [fmt, m.episodes ? `${m.episodes} eps` : null, m.title.english && m.title.romaji !== m.title.english ? m.title.romaji : null]
          .filter(Boolean)
          .join(" · "),
        source: "AniList",
      },
      i,
      q,
    );
  });
}

async function anilist(q: string, signal: AbortSignal): Promise<Result[]> {
  const query =
    "query($s:String){Page(perPage:6){media(search:$s,type:ANIME,sort:SEARCH_MATCH){id title{romaji english} coverImage{large} seasonYear format episodes}}}";
  return parseAnilist(
    await getJson("https://graphql.anilist.co", signal, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { s: q } }),
    }),
    q,
  );
}

// ---------- links ----------
export function isLink(q: string) {
  const t = q.trim();
  return /^https?:\/\/\S+$/i.test(t) || /^(www\.|(?:m\.|music\.)?youtube\.com\/|youtu\.be\/)\S+$/i.test(t);
}

export function youtubeId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/i);
  return m ? m[1] : null;
}

interface OEmbed {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
  provider_name?: string;
  error?: string;
}

export function prettyHost(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const SITE_SEARCH: [RegExp, (q: string) => string][] = [
  [/(^|\.)youtube\.com$/, (q) => `https://www.youtube.com/results?search_query=${q}`],
  [/(^|\.)netflix\.com$/, (q) => `https://www.netflix.com/search?q=${q}`],
  [/(^|\.)primevideo\.com$/, (q) => `https://www.primevideo.com/search/ref=atv_nb_sr?phrase=${q}`],
  [/(^|\.)crunchyroll\.com$/, (q) => `https://www.crunchyroll.com/search?q=${q}`],
  [/(^|\.)disneyplus\.com$/, (q) => `https://www.disneyplus.com/search?q=${q}`],
  [/(^|\.)max\.com$/, (q) => `https://play.max.com/search?q=${q}`],
  [/(^|\.)hulu\.com$/, (q) => `https://www.hulu.com/search?q=${q}`],
  [/(^|\.)tv\.apple\.com$/, (q) => `https://tv.apple.com/search?term=${q}`],
  [/(^|\.)imdb\.com$/, (q) => `https://www.imdb.com/find/?q=${q}`],
  [/(^|\.)letterboxd\.com$/, (q) => `https://letterboxd.com/search/${q}/`],
  [/(^|\.)anilist\.co$/, (q) => `https://anilist.co/search/anime?search=${q}`],
  [/(^|\.)myanimelist\.net$/, (q) => `https://myanimelist.net/search/all?q=${q}`],
  [/(^|\.)twitch\.tv$/, (q) => `https://www.twitch.tv/search?term=${q}`],
  [/(^|\.)bilibili\.tv$/, (q) => `https://www.bilibili.tv/en/search-result?q=${q}`],
];

/** For known streaming sites, builds a direct search link for the title; otherwise returns the site's own URL. */
export function siteSearchUrl(siteUrl: string, title: string): { url: string; direct: boolean } {
  const host = prettyHost(siteUrl).toLowerCase();
  const q = encodeURIComponent(title.trim());
  if (q) {
    for (const [re, build] of SITE_SEARCH) if (re.test(host)) return { url: build(q), direct: true };
  }
  return { url: siteUrl, direct: false };
}

async function resolveLink(raw: string, signal: AbortSignal): Promise<Result[]> {
  const url = safeUrl(/^https?:/i.test(raw) ? raw.trim() : "https://" + raw.trim());
  if (!url) return [];
  const yt = youtubeId(url);
  const isYt = /(^|\.)(youtube\.com|youtu\.be)$/.test(prettyHost(url));
  let o: OEmbed | null = null;
  try {
    o = isYt
      ? await getJson<OEmbed>(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, signal)
      : await getJson<OEmbed>(`https://noembed.com/embed?url=${encodeURIComponent(url)}`, signal);
    if (o?.error) o = null;
  } catch {
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
  }
  const host = prettyHost(url);
  const title = o?.title?.trim() || (yt ? "YouTube video" : host);
  const provider = o?.provider_name || (isYt ? "YouTube" : host);
  return [
    {
      id: idFor("url:" + (yt ? `yt:${yt}` : url)),
      src: "url:" + (yt ? `yt:${yt}` : url),
      title,
      kind: isYt || /vimeo|twitch|tiktok|dailymotion/i.test(provider) ? "video" : "other",
      poster: clean(o?.thumbnail_url) ?? (yt ? `https://i.ytimg.com/vi/${yt}/hqdefault.jpg` : undefined),
      url,
      sub: [provider, o?.author_name].filter(Boolean).join(" · "),
      source: provider,
      score: 1000,
    },
  ];
}

// ---------- combined ----------
export interface SearchOutcome {
  results: Result[];
  failed: string[];
}

export function combine(lists: Result[][]): Result[] {
  const all = lists.flat().sort((a, b) => b.score - a.score);
  const seen = new Map<string, Result[]>();
  const out: Result[] = [];
  for (const r of all) {
    const key = norm(r.title) || r.title.trim().toLowerCase();
    const prevs = seen.get(key);
    // Same title + same year (or a missing year) from two sources: keep the better one only.
    const dup = prevs?.some(
      (prev) =>
        (prev.kind === r.kind || (prev.kind === "show" && r.kind === "anime") || (prev.kind === "anime" && r.kind === "show")) &&
        (!prev.year || !r.year || prev.year === r.year),
    );
    if (dup) continue;
    if (prevs) prevs.push(r);
    else seen.set(key, [r]);
    out.push(r);
  }
  return out.slice(0, 24);
}

export async function search(q: string, signal: AbortSignal): Promise<SearchOutcome> {
  const query = q.trim();
  if (!query) return { results: [], failed: [] };
  if (isLink(query)) return { results: await resolveLink(query, signal), failed: [] };
  const sources: [string, Promise<Result[]>][] = [
    ["Wikipedia", wikipedia(query, signal)],
    ["TVmaze", tvmaze(query, signal)],
    ["AniList", anilist(query, signal)],
  ];
  const settled = await Promise.allSettled(sources.map(([, p]) => p));
  if (signal.aborted) throw new DOMException("aborted", "AbortError");
  const failed = sources.filter((_, i) => settled[i].status === "rejected").map(([n]) => n);
  return {
    results: combine(settled.map((s) => (s.status === "fulfilled" ? s.value : []))),
    failed,
  };
}
