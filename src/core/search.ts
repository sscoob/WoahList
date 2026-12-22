// Free, keyless title search. Each source fails on its own:
//   Cinemeta (IMDb catalog: movies + shows), TVmaze (shows), AniList (anime, manga, manhwa, manhua,
//   light/web novels), Open Library (books + novels), Wikipedia (anything else, games),
//   and links (YouTube oEmbed, noembed for other sites).
// Results from different sources that are the same title get merged into one row.
import { hash36 } from "./crypto";
import { CAT_LABEL, COMIC_FMTS, catOf, type Cat, type Fmt, type Kind } from "./model";
import { safeUrl } from "./crdt";

export interface Result {
  id: string;
  src: string;
  title: string;
  kind: Kind;
  fmt?: Fmt;
  year?: number;
  poster?: string;
  url?: string;
  /** Details only (network, chapters, author…). The UI puts the type in front. */
  sub?: string;
  source: string;
  score: number;
  /** Other names (romaji, English, synonyms). Used for matching only, never stored. */
  alt?: string[];
  imdb?: string;
  /** How well the name matched the query (0..100), before source weights. */
  match?: number;
}

const TIMEOUT = 8000;

async function getJson<T>(url: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  signal.throwIfAborted();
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
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** norm + no leading article, so "The Batman" and "Batman" can match. */
const bare = (s: string) => s.replace(/^(the|a|an) /, "");

const yearOf = (s: string | undefined | null) => {
  const m = s?.match(/\b(18|19|20)\d{2}\b/);
  return m ? Number(m[0]) : undefined;
};

function clean(u: string | undefined | null) {
  const url = safeUrl(u, true);
  if (!url || !/[?&]utm(?:_[^=&#]*)?=/i.test(url)) return url;
  const parsed = new URL(url);
  parsed.search = parsed.search.slice(1).split("&").filter((p) => !/^utm(?:_[^=]*)?=/i.test(p)).join("&");
  return parsed.href;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const join = (parts: (string | number | null | undefined | false)[]) => parts.filter((p) => p || p === 0).join(" · ");

/** How well any of the names matches the query (0..100). */
export function matchScore(names: string[], q: string): number {
  const nq = norm(q);
  if (!nq) return 0;
  const bq = bare(nq);
  const words = nq.split(" ");
  let best = 0;
  for (const [i, raw] of names.entries()) {
    const n = norm(raw);
    if (!n) continue;
    // The main title counts more than an alternate name ("Parasyte" also goes by "Parasite").
    if (n === nq) best = Math.max(best, i === 0 ? 100 : 88);
    else if (bare(n) === bq) best = Math.max(best, i === 0 ? 92 : 86);
    else if (n.startsWith(nq + " ") || bare(n).startsWith(bq + " ")) best = Math.max(best, 50);
    else if (n.startsWith(nq)) best = Math.max(best, 40);
    else {
      const have = new Set(n.split(" "));
      if (words.every((w) => have.has(w))) best = Math.max(best, 34);
      else if (n.includes(nq)) best = Math.max(best, 20);
    }
  }
  return best;
}

/** Popularity -> 0..max bonus (log scale), so famous titles beat obscure ones with the same name. */
const popBonus = (pop: number | undefined, unit: number, max = 14) => (pop && pop > 0 ? Math.min(max, Math.max(0, Math.log10(pop / unit) * 5)) : 0);

/** Source weights: screen sources first (this is a watchlist), then reading, Wikipedia last. */
const BIAS = { imdbMovie: 14, imdbShow: 12, tvmaze: 10, anime: 12, read: 10, kitsu: 8, ol: 2, wiki: -20, wikiOnly: 10 };

function make(r: Omit<Result, "id" | "score">, rank: number, q: string, bias: number, pop = 0, otherMatch = 0): Result {
  const match = Math.max(otherMatch, matchScore([r.title, ...(r.alt ?? [])], q));
  let score = match + bias - rank * 4 + pop;
  if (r.poster) score += 4;
  if (r.year) score += 1;
  return { ...r, id: idFor(r.src), score, match };
}

// ---------- Cinemeta (IMDb catalog, used by Stremio; keyless, CORS on) ----------
interface CineMeta {
  id?: string;
  imdb_id?: string;
  type?: string;
  name?: string;
  releaseInfo?: string;
  poster?: string;
}

export function parseCinemeta(data: unknown, type: "movie" | "series", q: string): Result[] {
  const metas = ((data as { metas?: CineMeta[] })?.metas ?? []).filter((m) => m && typeof m.name === "string" && m.name.trim());
  const out: Result[] = [];
  for (const m of metas.slice(0, 10)) {
    const imdb = /^tt\d{5,10}$/.test(m.imdb_id ?? m.id ?? "") ? (m.imdb_id ?? m.id)! : undefined;
    const ref = imdb ?? m.id;
    if (!ref) continue;
    const kind: Kind = type === "movie" ? "movie" : "show";
    const ran = String(m.releaseInfo ?? "").trim();
    // No year = unreleased or very obscure, and it looks like a duplicate next to the real one.
    if (!yearOf(ran)) continue;
    out.push(
      make(
        {
          src: `imdb:${ref}`,
          title: m.name!.trim(),
          kind,
          year: yearOf(ran),
          poster: clean(m.poster),
          url: imdb ? `https://www.imdb.com/title/${imdb}/` : undefined,
          sub: kind === "show" && ran && /[-–]/.test(ran) ? ran.replace(/-/g, "–") : undefined,
          source: "IMDb",
          imdb,
        },
        out.length,
        q,
        kind === "movie" ? BIAS.imdbMovie : BIAS.imdbShow,
        // Cinemeta lists the most popular match first.
        Math.max(0, 6 - out.length * 2),
      ),
    );
  }
  return out;
}

async function cinemeta(q: string, type: "movie" | "series", signal: AbortSignal): Promise<Result[]> {
  // The path segment can't hold "/" or "?" (it would break the URL), so those become spaces.
  const s = encodeURIComponent(q.replace(/[/?#\\]+/g, " ").trim());
  return parseCinemeta(await getJson(`https://v3-cinemeta.strem.io/catalog/${type}/top/search=${s}.json`, signal), type, q);
}

// ---------- TVmaze ----------
interface TvShow {
  show: {
    id: number;
    name: string;
    url: string;
    premiered?: string | null;
    genres?: string[];
    weight?: number | null;
    image?: { medium?: string; original?: string } | null;
    network?: { name?: string } | null;
    webChannel?: { name?: string } | null;
    externals?: { imdb?: string | null } | null;
  };
}

export function parseTvmaze(data: unknown, q: string): Result[] {
  return (Array.isArray(data) ? data as TvShow[] : []).filter((row) => row?.show?.id && typeof row.show.name === "string" && row.show.name.trim()).slice(0, 8).map(({ show }, i) => {
    const where = show.network?.name ?? show.webChannel?.name;
    const imdb = show.externals?.imdb && /^tt\d{5,10}$/.test(show.externals.imdb) ? show.externals.imdb : undefined;
    return make(
      {
        src: `tvmaze:${show.id}`,
        title: show.name,
        kind: "show",
        year: yearOf(show.premiered),
        poster: clean(show.image?.medium?.replace(/^http:/, "https:")),
        url: safeUrl(show.url),
        sub: join([where, show.genres?.slice(0, 2).join(", ")]),
        source: "TVmaze",
        imdb,
      },
      i,
      q,
      BIAS.tvmaze,
      popBonus(show.weight ?? 0, 10),
    );
  });
}

async function tvmaze(q: string, signal: AbortSignal): Promise<Result[]> {
  return parseTvmaze(await getJson(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`, signal), q);
}

// ---------- AniList (anime + manga/manhwa/manhua/novels in one request) ----------
interface AniMedia {
  id: number;
  title: { romaji?: string | null; english?: string | null; native?: string | null };
  synonyms?: string[] | null;
  coverImage?: { large?: string | null } | null;
  seasonYear?: number | null;
  startDate?: { year?: number | null } | null;
  format?: string | null;
  status?: string | null;
  episodes?: number | null;
  chapters?: number | null;
  volumes?: number | null;
  countryOfOrigin?: string | null;
  popularity?: number | null;
}

/** AniList format + country -> our reading format. */
export function aniFmt(format: string | null | undefined, country: string | null | undefined): Fmt {
  const c = (country ?? "").toUpperCase();
  if (format === "NOVEL") return c === "JP" ? "lnovel" : c === "KR" || c === "CN" || c === "TW" ? "wnovel" : "novel";
  if (c === "KR") return "manhwa";
  if (c === "CN" || c === "TW" || c === "HK") return "manhua";
  if (c === "JP") return "manga";
  return "comic";
}

const ANI_STATUS: Record<string, string> = { RELEASING: "Ongoing", NOT_YET_RELEASED: "Upcoming", HIATUS: "On hiatus", CANCELLED: "Cancelled" };

function aniNames(m: AniMedia) {
  return [m.title.english, m.title.romaji, m.title.native, ...(m.synonyms ?? []).slice(0, 8)].filter((s): s is string => !!s && !!s.trim());
}

export function parseAnilist(data: unknown, q: string): Result[] {
  const d = (data as { data?: { a?: { media?: AniMedia[] }; m?: { media?: AniMedia[] }; Page?: { media?: AniMedia[] } } })?.data;
  const anime = d?.a?.media ?? d?.Page?.media ?? [];
  const reads = d?.m?.media ?? [];
  const out: Result[] = [];
  anime.forEach((m, i) => {
    const title = m?.title && aniNames(m)[0];
    if (!m?.id || !title) return;
    const fmt = m.format === "MOVIE" ? "Movie" : m.format === "TV" ? "Series" : m.format ? cap(m.format.replace(/_/g, " ").toLowerCase()) : undefined;
    out.push(
      make(
        {
          src: `anilist:${m.id}`,
          title,
          kind: "anime",
          year: m.seasonYear ?? m.startDate?.year ?? undefined,
          poster: clean(m.coverImage?.large),
          url: `https://anilist.co/anime/${m.id}`,
          sub: join([fmt, m.episodes ? `${m.episodes} eps` : m.status ? ANI_STATUS[m.status] : null, m.title.english && m.title.romaji !== m.title.english ? m.title.romaji : null]),
          source: "AniList",
          alt: aniNames(m).filter((n) => n !== title),
        },
        i,
        q,
        BIAS.anime,
        popBonus(m.popularity ?? 0, 300),
      ),
    );
  });
  reads.forEach((m, i) => {
    const title = m?.title && aniNames(m)[0];
    if (!m?.id || !title) return;
    const fmt = aniFmt(m.format, m.countryOfOrigin);
    const isNovel = m.format === "NOVEL";
    const count = isNovel ? (m.volumes ? `${m.volumes} vols` : null) : m.chapters ? `${m.chapters} ch` : null;
    out.push(
      make(
        {
          src: `anilist:${m.id}`,
          title,
          kind: "book",
          fmt,
          year: m.startDate?.year ?? undefined,
          poster: clean(m.coverImage?.large),
          url: `https://anilist.co/manga/${m.id}`,
          sub: join([
            m.format === "ONE_SHOT" ? "One shot" : null,
            count,
            m.status ? ANI_STATUS[m.status] : null,
            m.title.english && m.title.romaji !== m.title.english ? m.title.romaji : null,
          ]),
          source: "AniList",
          alt: aniNames(m).filter((n) => n !== title),
        },
        i,
        q,
        BIAS.read,
        popBonus(m.popularity ?? 0, 300),
      ),
    );
  });
  return out;
}

const ANI_FIELDS = "id title{romaji english native} synonyms coverImage{large} startDate{year} format status popularity countryOfOrigin";

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((ok, fail) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(t);
      fail(signal.reason);
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      ok();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

async function anilist(q: string, signal: AbortSignal, onPartial: () => void): Promise<Result[]> {
  const query =
    "query($s:String){" +
    `a:Page(perPage:6){media(search:$s,type:ANIME,isAdult:false,sort:SEARCH_MATCH){${ANI_FIELDS} seasonYear episodes}}` +
    `m:Page(perPage:12){media(search:$s,type:MANGA,isAdult:false,sort:SEARCH_MATCH){${ANI_FIELDS} chapters volumes}}` +
    "}";
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables: { s: q } }),
  };
  const request = async () => {
    const body = await getJson<{ data?: unknown; errors?: unknown[] }>("https://graphql.anilist.co", signal, init);
    if (!body?.data || body.errors?.length) throw new Error("AniList search failed");
    return parseAnilist(body, q);
  };
  try {
    return await request();
  } catch (e) {
    // AniList allows only a few searches a minute. One short retry, then Kitsu fills in.
    if (signal.aborted) throw e;
    if (String(e).includes("429")) {
      await wait(1500, signal);
      try {
        return await request();
      } catch {
        if (signal.aborted) throw e;
      }
    }
    return kitsu(q, signal, onPartial);
  }
}

// ---------- Kitsu (backup for anime + manga when AniList is busy) ----------
interface KitsuItem {
  id: string;
  attributes?: {
    canonicalTitle?: string;
    titles?: Record<string, string | null>;
    subtype?: string;
    startDate?: string | null;
    episodeCount?: number | null;
    chapterCount?: number | null;
    status?: string | null;
    popularityRank?: number | null;
    posterImage?: { small?: string; medium?: string } | null;
  };
}

export function kitsuFmt(subtype: string | undefined, titles: Record<string, string | null> | undefined): Fmt | null {
  const langs = Object.keys(titles ?? {}).join(" ");
  const origin = /ko_kr|en_kr/.test(langs) ? "KR" : /zh_cn|zh_tw|en_cn/.test(langs) ? "CN" : /ja_jp|en_jp/.test(langs) ? "JP" : "";
  switch (subtype) {
    case "manhwa":
      return "manhwa";
    case "manhua":
      return "manhua";
    case "manga":
    case "oneshot":
      return aniFmt("MANGA", origin || "JP");
    case "novel":
      return aniFmt("NOVEL", origin);
    case "oel":
      return "comic";
    default:
      return null; // doujin and unknown types are skipped
  }
}

export function parseKitsu(anime: unknown, manga: unknown, q: string): Result[] {
  const list = (d: unknown) => ((d as { data?: KitsuItem[] })?.data ?? []).filter((x) => x?.id && x.attributes);
  const name = (a: NonNullable<KitsuItem["attributes"]>) => a.titles?.en || a.titles?.en_us || a.canonicalTitle || "Untitled";
  const alts = (a: NonNullable<KitsuItem["attributes"]>, title: string) =>
    [a.canonicalTitle, ...Object.values(a.titles ?? {})].filter((s): s is string => !!s && s !== title);
  const pop = (rank: number | null | undefined) => (rank ? popBonus(100000 / rank, 1, 12) : 0);
  const out: Result[] = [];
  list(anime).forEach((x, i) => {
    const a = x.attributes!;
    const title = name(a);
    out.push(
      make(
        {
          src: `kitsu:a${x.id}`,
          title,
          kind: "anime",
          year: yearOf(a.startDate),
          poster: clean(a.posterImage?.small ?? a.posterImage?.medium),
          url: `https://kitsu.app/anime/${x.id}`,
          sub: join([a.subtype === "movie" ? "Movie" : a.subtype === "TV" ? "Series" : a.subtype, a.episodeCount ? `${a.episodeCount} eps` : null]),
          source: "Kitsu",
          alt: alts(a, title),
        },
        i,
        q,
        BIAS.kitsu,
        pop(a.popularityRank),
      ),
    );
  });
  list(manga).forEach((x, i) => {
    const a = x.attributes!;
    const fmt = kitsuFmt(a.subtype, a.titles);
    if (!fmt) return;
    const title = name(a);
    out.push(
      make(
        {
          src: `kitsu:m${x.id}`,
          title,
          kind: "book",
          fmt,
          year: yearOf(a.startDate),
          poster: clean(a.posterImage?.small ?? a.posterImage?.medium),
          url: `https://kitsu.app/manga/${x.id}`,
          sub: join([a.chapterCount ? `${a.chapterCount} ch` : null, a.status === "current" ? "Ongoing" : null]),
          source: "Kitsu",
          alt: alts(a, title),
        },
        i,
        q,
        BIAS.kitsu,
        pop(a.popularityRank),
      ),
    );
  });
  return out;
}

async function kitsu(q: string, signal: AbortSignal, onPartial: () => void): Promise<Result[]> {
  const s = encodeURIComponent(q);
  const f = "canonicalTitle,titles,subtype,startDate,status,popularityRank,posterImage";
  const base = "https://kitsu.io/api/edge";
  const [anime, manga] = await Promise.allSettled([
    getJson(`${base}/anime?filter%5Btext%5D=${s}&page%5Blimit%5D=6&fields%5Banime%5D=${f},episodeCount`, signal),
    getJson(`${base}/manga?filter%5Btext%5D=${s}&page%5Blimit%5D=10&fields%5Bmanga%5D=${f},chapterCount`, signal),
  ]);
  if (anime.status === "rejected" && manga.status === "rejected") throw anime.reason;
  if (anime.status === "rejected" || manga.status === "rejected") onPartial();
  return parseKitsu(anime.status === "fulfilled" ? anime.value : null, manga.status === "fulfilled" ? manga.value : null, q);
}

// ---------- Open Library (books + novels) ----------
interface OlDoc {
  key?: string;
  title?: string;
  author_name?: string[];
  first_publish_year?: number;
  cover_i?: number;
  subject?: string[];
  edition_count?: number;
}

/** Volumes and box sets ("Vol. 3", "Books 1-4") are noise: the series is what people add. */
const VOLUME_RE =
  /\b(vol(ume)?\.?|tome|band|books?)\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|\bn\.\s?\d|\bbox(ed)? set\b|\bcollection\b|\bomnibus\b/i;

export function olFmt(subjects: string[] | undefined): Fmt | undefined {
  const s = (subjects ?? []).slice(0, 40).join(" | ").toLowerCase();
  if (/\bmanhwa\b|\bwebtoon/.test(s)) return "manhwa";
  if (/\bmanhua\b/.test(s)) return "manhua";
  if (/\bmanga\b/.test(s)) return "manga";
  if (/\blight novel/.test(s)) return "lnovel";
  if (/\bcomic|\bgraphic novel/.test(s)) return "comic";
  if (/\bfiction\b|\bnovel\b|\bnovels\b/.test(s)) return "novel";
  return undefined;
}

export function parseOpenLibrary(data: unknown, q: string): Result[] {
  const docs = (data as { docs?: OlDoc[] })?.docs ?? [];
  const out: Result[] = [];
  for (const d of docs) {
    if (!d?.key || !/^\/works\/OL\d+W$/.test(d.key) || typeof d.title !== "string" || !d.title.trim()) continue;
    const t = d.title.trim();
    // Volumes ("Vol. 3", "Solo Leveling 02", "... 1 (comic)"), study guides, and loose matches are noise.
    if (VOLUME_RE.test(t) || (/\s0?\d{1,2}$/.test(t) && norm(t) !== norm(q)) || /\((light |web )?(novel|comic|manga|manhwa)\)$/i.test(t) || /^study guide\b/i.test(t)) continue;
    const authorMatch = matchScore(d.author_name?.slice(0, 2) ?? [], q);
    if (matchScore([t], q) < 34 && authorMatch < 34) continue;
    if (!d.cover_i && (d.edition_count ?? 0) < 3) continue;
    const fmt = olFmt(d.subject);
    // Open Library lists manga as single volumes; AniList and Kitsu cover comics properly.
    if (fmt === "manga" || fmt === "manhwa" || fmt === "manhua") continue;
    const author = d.author_name?.[0];
    out.push(
      make(
        {
          src: `ol:${d.key.slice(7)}`,
          title: d.title.trim(),
          kind: "book",
          fmt,
          year: d.first_publish_year && d.first_publish_year > 1000 ? d.first_publish_year : undefined,
          poster: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
          url: `https://openlibrary.org${d.key}`,
          sub: author ? `by ${author}` : undefined,
          source: "Open Library",
        },
        out.length,
        q,
        BIAS.ol,
        popBonus(d.edition_count ?? 0, 1, 9),
        authorMatch,
      ),
    );
    if (out.length >= 8) break;
  }
  return out;
}

async function openLibrary(q: string, signal: AbortSignal): Promise<Result[]> {
  const url =
    "https://openlibrary.org/search.json?limit=14&fields=key,title,author_name,first_publish_year,cover_i,subject,edition_count&q=" + encodeURIComponent(q);
  return parseOpenLibrary(await getJson(url, signal), q);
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
  const d = desc.toLowerCase().split(/\bbased on\b/)[0];
  if (/\b(score|soundtrack|awards?|ceremony|festival|accolades|filmography|discography|episodes)\b/.test(d)) return null;
  if (/\b(person|people|actor|actress|singer|rapper|politician|footballer|player|company|studio|organization|city|town|village|album|song|single|character)\b/.test(d) && !/\b(film|series|show)\b/.test(d)) return null;
  if (/\banime\b/.test(d)) return "anime";
  if (/\bvideo game\b/.test(d)) return "game";
  if (/\byoutube\b/.test(d) && !/\byoutuber\b/.test(d)) return "video";
  if (/\b(manga|manhwa|manhua|webtoon|comic|comics|light novel|web novel|novel series|book series|series of (?:books|novels))\b/.test(d)) return "book";
  if (/\b(series|sitcom|miniseries|show|programme|program|soap opera|serial|season)\b/.test(d)) return "show";
  if (/\b(film|movie|documentary)\b/.test(d)) return "movie";
  if (/\b(novel|book|novella)\b/.test(d)) return "book";
  if (/\bpodcast\b/.test(d)) return "other";
  return null;
}

export function wikiFmt(desc: string): Fmt | undefined {
  const d = desc.toLowerCase();
  if (/\b(manhwa|webtoon)\b/.test(d)) return "manhwa";
  if (/\bmanhua\b/.test(d)) return "manhua";
  if (/\bmanga\b/.test(d)) return "manga";
  if (/\blight novel\b/.test(d)) return "lnovel";
  if (/\bweb novel\b/.test(d)) return "wnovel";
  if (/\b(comic|comics|graphic novel)\b/.test(d)) return "comic";
  if (/\b(novel|novella)\b/.test(d)) return "novel";
  return undefined;
}

export function parseWiki(data: unknown, q: string): Result[] {
  const pages = ((data as { query?: { pages?: WikiPage[] } })?.query?.pages ?? [])
    .filter((p) => p?.pageid && typeof p.title === "string" && typeof p.description === "string").sort((a, b) => a.index - b.index);
  const out: Result[] = [];
  for (const p of pages) {
    const desc = p.description ?? "";
    const kind = wikiKind(desc);
    if (!kind || /^(list of|lists of)\b/i.test(p.title) || /\bseason \d+$|\(season \d+\)$/i.test(p.title)) continue;
    const title = p.title.replace(/\s*\([^)]*\)\s*$/, "").trim();
    // Movies, shows, anime and books have better sources; Wikipedia only adds exact name matches for those.
    const covered = kind === "movie" || kind === "show" || kind === "anime" || kind === "book";
    if (covered && matchScore([title], q) < 86) continue;
    out.push(
      make(
        {
          src: `wiki:${p.pageid}`,
          title,
          kind,
          fmt: kind === "book" ? wikiFmt(desc) : undefined,
          year: yearOf(desc),
          poster: clean(p.thumbnail?.source),
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, "_"))}`,
          sub: cap(desc),
          source: "Wikipedia",
        },
        out.length,
        q,
        covered ? BIAS.wiki : BIAS.wikiOnly,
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

// ---------- links ----------
export function isLink(q: string) {
  const t = q.trim();
  return /^https?:\/\/\S+$/i.test(t) || /^(www\.|(?:m\.|music\.)?youtube\.com\/|youtu\.be\/)\S+$/i.test(t);
}

export function youtubeId(url: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url);
    const id = u.hostname === "youtu.be" ? u.pathname.slice(1)
      : /(^|\.)youtube\.com$/i.test(u.hostname) ? (u.pathname === "/watch" ? u.searchParams.get("v") : u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1]) : null;
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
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

const SITE_SEARCH: [RegExp, (q: string, reading: boolean) => string][] = [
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
  [/(^|\.)anilist\.co$/, (q, r) => `https://anilist.co/search/${r ? "manga" : "anime"}?search=${q}`],
  [/(^|\.)myanimelist\.net$/, (q) => `https://myanimelist.net/search/all?q=${q}`],
  [/(^|\.)twitch\.tv$/, (q) => `https://www.twitch.tv/search?term=${q}`],
  [/(^|\.)bilibili\.tv$/, (q) => `https://www.bilibili.tv/en/search-result?q=${q}`],
  [/(^|\.)mangadex\.org$/, (q) => `https://mangadex.org/search?q=${q}`],
  [/(^|\.)webtoons\.com$/, (q) => `https://www.webtoons.com/en/search?keyword=${q}`],
  [/(^|\.)tapas\.io$/, (q) => `https://tapas.io/search?q=${q}`],
  [/(^|\.)novelupdates\.com$/, (q) => `https://www.novelupdates.com/series-finder/?sf=1&sh=${q}`],
  [/(^|\.)goodreads\.com$/, (q) => `https://www.goodreads.com/search?q=${q}`],
  [/(^|\.)openlibrary\.org$/, (q) => `https://openlibrary.org/search?q=${q}`],
];

/** For known sites, builds a direct search link for the title; otherwise returns the site's own URL. */
export function siteSearchUrl(siteUrl: string, title: string, reading = false): { url: string; direct: boolean } {
  const host = prettyHost(siteUrl).toLowerCase();
  const q = encodeURIComponent(title.trim());
  if (q) {
    for (const [re, build] of SITE_SEARCH) if (re.test(host)) return { url: build(q, reading), direct: true };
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
      sub: o?.author_name || undefined,
      source: provider,
      score: 1000,
    },
  ];
}

// ---------- matching + merging ----------
type Like = { title: string; kind: Kind; bucket?: boolean; fmt?: Fmt; year?: number; alt?: string[]; imdb?: string; src?: string; url?: string };

const TEXT_FMTS: Cat[] = ["novel", "lnovel", "wnovel", "book"];

/** Could two entries of these types be the same work? */
export function catsMatch(a: Cat, b: Cat): boolean {
  if (a === b) return true;
  if (a === "anime" || b === "anime") return a === "show" || b === "show" || a === "movie" || b === "movie";
  const comic = (c: Cat) => (COMIC_FMTS as Cat[]).includes(c);
  if (comic(a) && comic(b)) return true;
  return TEXT_FMTS.includes(a) && TEXT_FMTS.includes(b);
}

const namesOf = (r: Like) => {
  const set = new Set<string>();
  for (const n of [r.title, ...(r.alt ?? [])]) {
    const k = bare(norm(n));
    if (k) set.add(k);
  }
  return set;
};

/** Same work? Same IMDb id, or a shared name + compatible type + years at most 1 apart (or unknown). */
export function sameWork(a: Like, b: Like): boolean {
  if (!!a.bucket !== !!b.bucket) return false;
  if (a.src?.startsWith("url:") && b.src?.startsWith("url:")) return (!!a.url && a.url === b.url) || a.src === b.src;
  const imdbA = a.imdb ?? a.src?.match(/^imdb:(tt\d+)$/)?.[1];
  const imdbB = b.imdb ?? b.src?.match(/^imdb:(tt\d+)$/)?.[1];
  if (imdbA && imdbB) return imdbA === imdbB;
  if (!catsMatch(catOf(a), catOf(b))) return false;
  if (a.year && b.year && Math.abs(a.year - b.year) > 1) return false;
  const an = namesOf(a);
  for (const n of namesOf(b)) if (an.has(n)) return true;
  return false;
}

/** Prefer the more specific type when two sources disagree (anime over show, manhwa over book). */
const specific = (c: Cat) => (c === "anime" ? 3 : c === "book" || c === "other" ? 0 : c === "show" || c === "movie" ? 1 : 2);

export const MAX_RESULTS = 48;

/** Extra points per other source that also found a title: well-known titles show up everywhere. */
const SEEN_BONUS = 5;

export function combine(lists: Result[][]): Result[] {
  const all = lists.flat().sort((a, b) => b.score - a.score);
  const out: Result[] = [];
  const seenBy: Set<string>[] = [];
  for (const r of all) {
    const i = out.findIndex((k) => sameWork(k, r));
    if (i < 0) {
      out.push({ ...r, alt: r.alt ? [...r.alt] : undefined });
      seenBy.push(new Set([r.source]));
      continue;
    }
    seenBy[i].add(r.source);
    // Merge the duplicate into the row that's already there (it scored higher).
    let k = out[i];
    if (specific(catOf(r)) > specific(catOf(k))) {
      k = { ...r, score: k.score, poster: r.poster ?? k.poster, year: r.year ?? k.year, imdb: k.imdb ?? r.imdb, alt: [...(r.alt ?? []), k.title, ...(k.alt ?? [])] };
    } else {
      k = { ...k, poster: k.poster ?? r.poster, year: k.year ?? r.year, imdb: k.imdb ?? r.imdb, sub: k.sub ?? r.sub, alt: [...(k.alt ?? []), r.title, ...(r.alt ?? [])] };
    }
    k.match = Math.max(out[i].match ?? 0, r.match ?? 0);
    out[i] = k;
  }
  out.forEach((r, i) => (r.score += (seenBy[i].size - 1) * SEEN_BONUS));
  out.sort((a, b) => b.score - a.score);
  // When some names really match, drop rows whose name shares nothing with the query ("The Power of God" for
  // "tower of god"). With no real match (a typo like "fireren"), the sources' fuzzy guesses all stay.
  const strong = out.some((r) => (r.match ?? 0) >= 34);
  const kept = out.filter((w) => {
    if (strong && w.match !== undefined && w.match < 20) return false;
    // A short Wikipedia name ("Frieren") is usually the franchise of a better row ("Frieren: Beyond Journey's End").
    if (w.source !== "Wikipedia" || !["movie", "show", "anime", "book"].includes(w.kind)) return true;
    const wn = bare(norm(w.title));
    return !out.some((o) => o.source !== "Wikipedia" && catsMatch(catOf(o), catOf(w)) && [...namesOf(o)].some((n) => n.startsWith(wn + " ")));
  });
  return kept.slice(0, MAX_RESULTS);
}

// ---------- type words in the query ----------
/** Search tabs. Each groups one or more types. */
export const TABS: { id: string; label: string; cats: Cat[] }[] = [
  { id: "movie", label: "Movies", cats: ["movie"] },
  { id: "show", label: "Shows", cats: ["show"] },
  { id: "anime", label: "Anime", cats: ["anime"] },
  { id: "manga", label: "Manga", cats: ["manga"] },
  { id: "manhwa", label: "Manhwa", cats: ["manhwa"] },
  { id: "manhua", label: "Manhua", cats: ["manhua"] },
  { id: "novel", label: "Novels", cats: ["novel", "lnovel", "wnovel"] },
  { id: "book", label: "Books & comics", cats: ["book", "comic"] },
  { id: "game", label: "Games", cats: ["game"] },
  { id: "video", label: "Videos", cats: ["video"] },
  { id: "other", label: "Other", cats: ["other"] },
];

export const tabOf = (r: { kind: Kind; fmt?: Fmt }) => TABS.find((t) => t.cats.includes(catOf(r)))?.id ?? "other";

const TYPE_WORDS: [RegExp, string][] = [
  [/\b(light|web) novels?$/i, "novel"],
  [/\bnovels?$/i, "novel"],
  [/\bmanhwas?$|\bwebtoons?$/i, "manhwa"],
  [/\bmanhuas?$/i, "manhua"],
  [/\bmangas?$/i, "manga"],
  [/\banime$/i, "anime"],
];

/** "solo leveling manhwa" -> { query: "solo leveling", tab: "manhwa" }. Only strips words titles rarely end with. */
export function splitTypeWord(q: string): { query: string; tab?: string } {
  const t = q.trim();
  if (isLink(t)) return { query: t };
  for (const [re, tab] of TYPE_WORDS) {
    const m = t.match(re);
    if (!m) continue;
    const rest = t.slice(0, m.index).replace(/[\s,:;-]+$/, "").trim();
    if (rest.length >= 2) return { query: rest, tab };
  }
  return { query: t };
}

// ---------- combined ----------
export interface SearchOutcome {
  results: Result[];
  failed: string[];
}

const cache = new Map<string, { at: number; out: SearchOutcome }>();
const CACHE_MS = 5 * 60_000;

/** Show what's in once this long has passed, even if a slow source (Open Library) is still loading. */
const EARLY_MS = 1600;

/**
 * Searches every source at once. `onEarly` gets a first answer when the slow sources lag behind
 * (only if there's something to show); the promise resolves with the full answer.
 */
export async function search(q: string, signal: AbortSignal, onEarly?: (o: SearchOutcome) => void): Promise<SearchOutcome> {
  const query = q.trim();
  signal.throwIfAborted();
  if (!query) return { results: [], failed: [] };
  if (isLink(query)) return { results: await resolveLink(query, signal), failed: [] };
  const key = query.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.out;
  const partialFailures: string[] = [];
  const sources: [string, Promise<Result[]>][] = [
    ["IMDb", cinemeta(query, "movie", signal)],
    ["IMDb", cinemeta(query, "series", signal)],
    ["TVmaze", tvmaze(query, signal)],
    ["AniList", anilist(query, signal, () => partialFailures.push("Kitsu"))],
    ["Open Library", openLibrary(query, signal)],
    ["Wikipedia", wikipedia(query, signal)],
  ];
  const lists: (Result[] | undefined)[] = sources.map(() => undefined);
  const errs: boolean[] = sources.map(() => false);
  const outcome = (): SearchOutcome => ({
    results: combine(lists.filter((l): l is Result[] => !!l)),
    failed: [...new Set([...partialFailures, ...sources.filter((_, i) => errs[i]).map(([n]) => n)])],
  });
  let due = false;
  let remaining = sources.length;
  const showEarly = () => {
    if (!due || !onEarly || signal.aborted || !remaining || !lists.some((l) => l?.length)) return;
    const partial = outcome();
    if (partial.results.length) {
      due = false;
      onEarly(partial);
    }
  };
  const early = setTimeout(() => {
    due = true;
    showEarly();
  }, EARLY_MS);
  try {
    await Promise.all(
      sources.map(([, p], i) =>
        p.then(
          (r) => void (lists[i] = r),
          () => void (errs[i] = true),
        ).then(() => { remaining--; showEarly(); }),
      ),
    );
  } finally {
    clearTimeout(early);
  }
  if (signal.aborted) throw new DOMException("aborted", "AbortError");
  const out = outcome();
  // Only remember complete answers, so a flaky source gets another try.
  if (!out.failed.length) {
    cache.set(key, { at: Date.now(), out });
    if (cache.size > 40) cache.delete(cache.keys().next().value!);
  }
  return out;
}

/** "Manhwa · 2018 · 201 ch · Ongoing" style line for a result or item. */
export function detailLine(r: { kind: Kind; fmt?: Fmt; sub?: string }) {
  return join([CAT_LABEL[catOf(r)], r.sub]);
}
