// Shared data model. Everything a watchlist holds is a set of "registers": key -> { v, t }.
// Each member publishes the registers they wrote; everyone merges them (newest t wins).
//
// Keys:
//   meta                 { name, icon, color }        anyone
//   i:<id>               ItemBase (fmt added in 0.4)  anyone
//   s:<id>               StatusVal                    anyone
//   d:<id>               boolean (removed)            anyone
//   r:<id>:<pub>         -10..11 | null (rating)      only <pub>
//   n:<id>:<pub>         string (hot take)            only <pub>
//   l:<id>               { name, url } | null (site)  anyone
//   p:<id>               ProgressVal | null           anyone
//   t:<id>               string[] (tags)              anyone
//   v:<id>:<pub>         boolean | null (upvote)      only <pub>
//   m:<pub>              Member                       only <pub>
//   turn                 Helper | null (1.2)          anyone

export type Status = "next" | "watching" | "backlog" | "done";
export type Shelf = "watch" | "read" | "bucket";
export const SHELVES: Shelf[] = ["watch", "read", "bucket"];
export const SHELF_LABEL: Record<Shelf, string> = { watch: "Watchlist", read: "Readlist", bucket: "Bucketlist" };
export type Kind = "movie" | "show" | "anime" | "video" | "book" | "game" | "other";
/** Finer reading format. Only stored with kind "book" (older apps just show "Book"). */
export type Fmt = "manga" | "manhwa" | "manhua" | "comic" | "novel" | "lnovel" | "wnovel";
/** Bucketlist category. Only stored with bucket: true (older apps just show "Other"). */
export type BucketCat = "travel" | "food" | "adventure" | "skill" | "hangout" | "milestone";
/** What the UI shows: the kind, or the reading format for books. */
export type Cat = Kind | Fmt;

export const BUCKET_CATS: BucketCat[] = ["travel", "adventure", "food", "hangout", "skill", "milestone"];
export const BUCKET_CAT_LABEL: Record<BucketCat, string> = {
  travel: "Travel",
  adventure: "Adventure",
  food: "Food",
  hangout: "Hangout",
  skill: "Skill",
  milestone: "Milestone",
};
export const isBucketCat = (c: unknown): c is BucketCat => BUCKET_CATS.includes(c as BucketCat);

export const MAX_TAGS = 5;
export function normalizeTags(raw: readonly unknown[]): string[] {
  const tags = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const tag = value.trim().toLowerCase().replace(/\s+/g, "-").match(/^.{1,20}/u)?.[0];
    if (tag) tags.add(tag);
    if (tags.size === MAX_TAGS) break;
  }
  return [...tags];
}

export interface ItemBase {
  title: string;
  kind: Kind;
  fmt?: Fmt;
  bucket?: true;
  bcat?: BucketCat;
  year?: number;
  /** Exact runtime in integer minutes (movies only, 1..1440). Additive; older apps ignore it. */
  mins?: number;
  poster?: string;
  url?: string;
  sub?: string;
  src?: string;
  by: string;
  at: number;
}

export interface StatusVal {
  st: Status;
  at: number;
  q: number;
}

export interface Member {
  name: string;
  color: number;
  since?: number;
  left?: boolean;
}

export interface Site {
  name: string;
  url: string;
}

export interface ProgressVal {
  at: string;
  note?: string;
}

/** Optional connection helper (a TURN server) for networks that block direct connections. */
export interface Helper {
  url: string;
  user: string;
  pass: string;
}

export const LIST_FX = ["none", "float", "pulse", "wiggle", "bounce", "spin", "shine"] as const;
export type ListFx = (typeof LIST_FX)[number];
export const LIST_SHAPES = ["squircle", "circle", "ring", "glow"] as const;
export type ListShape = (typeof LIST_SHAPES)[number];
export const LIST_BANNERS = ["none", "amber", "ocean", "sunset", "aurora", "rose", "midnight"] as const;
export type ListBanner = (typeof LIST_BANNERS)[number];

export interface Meta {
  name: string;
  icon: string;
  color: number;
  /** Optional short tagline shown under the list name (v1.9). */
  desc?: string;
  /** Optional custom hex color (#rrggbb) for the list badge & accent (v1.9). */
  bg?: string;
  /** Optional GPU-only list icon animation (v1.9). */
  fx?: ListFx;
  /** Optional list icon badge shape/style (v1.9). */
  shape?: ListShape;
  /** Optional sidebar header mood theme (v1.9). */
  banner?: ListBanner;
}

export interface Reg {
  v: unknown;
  t: number;
}
export type Regs = Record<string, Reg>;

export interface Winner {
  v: unknown;
  t: number;
  by: string;
}

export const STATUSES: Status[] = ["next", "watching", "backlog", "done"];

export const STATUS_INFO: Record<Status, { label: string; short: string; hint: string; empty: string }> = {
  next: {
    label: "Next Up",
    short: "Next",
    hint: "The queue. What we're watching next, in order.",
    empty: "Nothing queued. Pull something from Not Watched, or add a fresh pick.",
  },
  watching: {
    label: "Watching",
    short: "Watching",
    hint: "Started but not done yet.",
    empty: "Nothing in progress. Start something from Next Up.",
  },
  backlog: {
    label: "Not Watched",
    short: "Not watched",
    hint: "Everything we want to see someday.",
    empty: "Save a movie, show, anime, game or video for later.",
  },
  done: {
    label: "Finished",
    short: "Finished",
    hint: "Watched it. Now rate it.",
    empty: "Nothing finished yet. Rate things here once you've watched them.",
  },
};

export const SHELF_STATUS_INFO: Record<Shelf, typeof STATUS_INFO> = {
  watch: STATUS_INFO,
  read: {
    next: {
      label: "Next Up", short: "Next",
      hint: "What we're reading next, in order.",
      empty: "Pick something from Not Read or add a new title to read next.",
    },
    watching: {
      label: "Reading", short: "Reading",
      hint: "Keep track of where you left off.",
      empty: "Move a title here when you start reading it.",
    },
    backlog: {
      label: "Not Read", short: "Not Read",
      hint: "Everything we want to read someday.",
      empty: "Save manga, comics, novels or books to read later.",
    },
    done: {
      label: "Finished", short: "Finished",
      hint: "Read it. Now rate it.",
      empty: "Mark a title as Finished when you reach the last page.",
    },
  },
  bucket: {
    next: {
      label: "Up Next", short: "Next",
      hint: "What we're doing next, in order.",
      empty: "Queue a dream from Someday, or add a new bucket list goal.",
    },
    watching: {
      label: "In Progress", short: "Doing",
      hint: "Being planned or already underway.",
      empty: "Move a goal here once you start planning or working on it.",
    },
    backlog: {
      label: "Someday", short: "Someday",
      hint: "Places to go, things to try, and wild ideas for later.",
      empty: "Add trips, food spots, adventures, or milestones to do together.",
    },
    done: {
      label: "Checked Off", short: "Done",
      hint: "Memories made. Rate how it went.",
      empty: "Check off a goal when you finally do it.",
    },
  },
};

export const KIND_LABEL: Record<Kind, string> = {
  movie: "Movie",
  show: "Show",
  anime: "Anime",
  video: "Video",
  book: "Book",
  game: "Game",
  other: "Other",
};

export const FMTS: Fmt[] = ["manga", "manhwa", "manhua", "comic", "novel", "lnovel", "wnovel"];
export const COMIC_FMTS: Fmt[] = ["manga", "manhwa", "manhua", "comic"];

export const CAT_LABEL: Record<Cat, string> = {
  ...KIND_LABEL,
  manga: "Manga",
  manhwa: "Manhwa",
  manhua: "Manhua",
  comic: "Comic",
  novel: "Novel",
  lnovel: "Light novel",
  wnovel: "Web novel",
};

/** Every type a title can have, in the order the UI lists them. */
export const CATS: Cat[] = ["movie", "show", "anime", "manga", "manhwa", "manhua", "novel", "lnovel", "wnovel", "comic", "book", "video", "game", "other"];

export const catOf = (i: { kind: Kind; fmt?: Fmt }): Cat => (i.kind === "book" && i.fmt ? i.fmt : i.kind);
export const isFmt = (c: unknown): c is Fmt => FMTS.includes(c as Fmt);
export const splitCat = (c: Cat): { kind: Kind; fmt?: Fmt } => (isFmt(c) ? { kind: "book", fmt: c } : { kind: c });
export const isReading = (c: Cat) => c === "book" || isFmt(c);
export const shelfOf = (item: Pick<ItemBase, "kind" | "fmt" | "bucket">): Shelf =>
  item.bucket ? "bucket" : isReading(catOf(item)) ? "read" : "watch";
/** True for feature films on the Watchlist (movies + anime movies, including legacy v0.1-v0.3 subtitles, excluding TV/series). */
export const isMovieItem = (item: Pick<ItemBase, "kind" | "bucket" | "sub">): boolean => {
  if (item.bucket) return false;
  if (item.kind === "movie") return true;
  if (item.kind !== "anime") return false;
  const sub = item.sub ?? "";
  return /^(?:anime\s+)?movie\b/i.test(sub) || (/\b(?:anime|animated)\s+(?:feature\s+)?film\b/i.test(sub) && !/\b(?:series|television|tv)\b/i.test(sub));
};

/** True for TV shows and anime series (media with seasons and episodes). */
export const isEpisodicItem = (item: Pick<ItemBase, "kind" | "bucket" | "sub">): boolean =>
  !item.bucket && (item.kind === "show" || (item.kind === "anime" && !isMovieItem(item)));

export const EP_KEY_RE = /^s(\d{1,3})e(\d{1,4})$/;

export function makeEpKey(season: number, episode: number): string | null {
  if (!Number.isInteger(season) || season < 0 || season > 999) return null;
  if (!Number.isInteger(episode) || episode < 1 || episode > 9999) return null;
  return `s${season}e${episode}`;
}

export function parseEpKey(key: string): { season: number; episode: number } | null {
  const m = EP_KEY_RE.exec(key);
  if (!m) return null;
  const season = Number(m[1]);
  const episode = Number(m[2]);
  return episode >= 1 ? { season, episode } : null;
}

export function fmtEpKey(key: string): string {
  const p = parseEpKey(key);
  if (!p) return key;
  return p.season === 0 ? `Special E${p.episode}` : `S${p.season} E${p.episode}`;
}

export function sortEpKeys(a: string, b: string): number {
  const pa = parseEpKey(a);
  const pb = parseEpKey(b);
  if (!pa || !pb) return a.localeCompare(b);
  // Regular seasons (1, 2, ...) come before Specials (0).
  const sa = pa.season === 0 ? 1000 : pa.season;
  const sb = pb.season === 0 ? 1000 : pb.season;
  return sa - sb || pa.episode - pb.episode;
}

/** Member and watchlist colors. Index is what's stored. */
export const COLORS = ["#ffc53d", "#ff6b6b", "#ff8fd0", "#b18cff", "#5b8cff", "#3dd6f5", "#3ddc97", "#a3e635", "#f2f2f2"];
export const colorOf = (i: number | undefined) => COLORS[(i ?? 0) % COLORS.length] ?? COLORS[0];
export const metaColorOf = (meta: Pick<Meta, "color" | "bg"> | null | undefined) => meta?.bg ?? colorOf(meta?.color);

/** Rich hex palette for Edit List customization (v1.9). */
export const LIST_SWATCHES = [
  "#ffc53d", "#f59e0b", "#fb923c", "#ff6b6b", "#f43f5e", "#ff5ca8",
  "#e879f9", "#a855f7", "#818cf8", "#5b8cff", "#38bdf8", "#22d3ee",
  "#14b8a6", "#3ddc97", "#a3e635", "#94a3b8", "#f2f2f2", "#3f3f46",
] as const;

export const ROOM_ICON_GROUPS: readonly { id: string; label: string; icons: readonly string[] }[] = [
  { id: "screen", label: "Watch", icons: ["🍿", "🎬", "📺", "👀", "🎞️", "📽️", "🎭", "🎪", "🎟️", "📼"] },
  { id: "read", label: "Reading", icons: ["⛩️", "🌸", "📚", "📖", "🐉", "⚡", "🗡️", "🦊", "🍥", "🎴"] },
  { id: "vibes", label: "Vibes", icons: ["🔥", "🌙", "⭐", "✨", "💫", "🌊", "🌈", "❄️", "☁️", "☄️"] },
  { id: "fun", label: "Hangout", icons: ["🎮", "🎧", "🍕", "🍜", "☕", "🧋", "🎲", "🏆", "🎸", "🚀"] },
  { id: "wild", label: "Wild", icons: ["👻", "💀", "🛸", "🐙", "👽", "🦖", "🖤", "💎", "🦋", "🧸"] },
];

export const ROOM_ICONS = ROOM_ICON_GROUPS.flatMap((g) => [...g.icons]);

export const RATING_MIN = -10;
export const RATING_MAX = 11;

export function ratingLabel(v: number): string {
  if (v >= 10.95) return "WOAH";
  const n = Math.round(v);
  if (n >= 10) return "Perfect";
  if (n >= 8) return "Great";
  if (n >= 6) return "Good";
  if (n >= 4) return "Fine";
  if (n >= 1) return "Meh";
  if (n === 0) return "Nothing";
  if (n >= -3) return "Not it";
  if (n >= -6) return "Bad";
  if (n >= -9) return "Awful";
  return "A crime";
}

/** -10 deep rose -> 0 grey -> 10 amber, 11 is amber + glow (handled in CSS). */
export function ratingColor(v: number): string {
  if (v === 0) return "#9a9aa3";
  if (v > 0) {
    const k = Math.min(v, 10) / 10;
    return mix([154, 154, 163], [255, 197, 61], 0.35 + k * 0.65);
  }
  const k = Math.min(-v, 10) / 10;
  return mix([154, 154, 163], [255, 92, 110], 0.35 + k * 0.65);
}

function mix(a: number[], b: number[], k: number) {
  const c = a.map((x, i) => Math.round(x + (b[i] - x) * k));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export function fmtRating(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function defaultProgress(cat: Cat, bucket?: boolean): string {
  if (bucket) return "Step 1";
  if (cat === "show" || cat === "anime") return "S1 E1";
  if (isReading(cat)) return "Ch. 1";
  if (cat === "game") return "Part 1";
  return "0:00";
}

/** Smartly increments the trailing number (e.g. "S2 E5" -> "S2 E6", "Ch. 42" -> "Ch. 43"), or initializes by category. */
export function bumpProgress(cur: string | undefined, cat: Cat, bucket?: boolean): string {
  const s = cur?.trim() ?? "";
  if (!s) return defaultProgress(cat, bucket);
  const clock = s.match(/^(\d{1,6}):(?:([0-5]\d):)?59$/);
  if (clock) {
    const [, first, middle] = clock;
    const carry = middle === undefined || middle === "59";
    const head = carry ? String(Number(first) + 1).padStart(first.length, "0") : first;
    return middle === undefined ? `${head}:00` : `${head}:${String((Number(middle) + 1) % 60).padStart(2, "0")}:00`;
  }
  const m = s.match(/^(.*?)(\d+)([^\d]*)$/);
  if (!m) {
    const next = `${s} 2`;
    return next.length <= 40 ? next : s.slice(0, 40);
  }
  const [, prefix, digits, suffix] = m;
  const raw = String(BigInt(digits) + 1n);
  const padded = digits.length > 1 && digits.startsWith("0") ? raw.padStart(digits.length, "0") : raw;
  const out = `${prefix}${padded}${suffix}`;
  return out.length <= 40 ? out : s.slice(0, 40);
}
