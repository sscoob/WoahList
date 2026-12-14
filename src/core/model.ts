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
//   m:<pub>              Member                       only <pub>

export type Status = "next" | "watching" | "backlog" | "done";
export type Kind = "movie" | "show" | "anime" | "video" | "book" | "game" | "other";
/** Finer reading format. Only stored with kind "book" (older apps just show "Book"). */
export type Fmt = "manga" | "manhwa" | "manhua" | "comic" | "novel" | "lnovel" | "wnovel";
/** What the UI shows: the kind, or the reading format for books. */
export type Cat = Kind | Fmt;

export interface ItemBase {
  title: string;
  kind: Kind;
  fmt?: Fmt;
  year?: number;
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

export interface Meta {
  name: string;
  icon: string;
  color: number;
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
    empty: "The backlog is empty. Add anything: movies, shows, anime, manga, novels, YouTube links.",
  },
  done: {
    label: "Finished",
    short: "Finished",
    hint: "Watched it. Now rate it.",
    empty: "Nothing finished yet. Rate things here once you've watched them.",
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

/** Member and watchlist colors. Index is what's stored. */
export const COLORS = ["#ffc53d", "#ff6b6b", "#ff8fd0", "#b18cff", "#5b8cff", "#3dd6f5", "#3ddc97", "#a3e635", "#f2f2f2"];
export const colorOf = (i: number | undefined) => COLORS[(i ?? 0) % COLORS.length] ?? COLORS[0];

export const ROOM_ICONS = ["🍿", "🎬", "📺", "👀", "🔥", "🌙", "⭐", "🎮", "🛸", "🐙", "🍕", "🎧", "👻", "🌊", "🍜", "💀"];

export const RATING_MIN = -10;
export const RATING_MAX = 11;

export function ratingLabel(v: number): string {
  if (v >= 11) return "WOAH";
  if (v === 10) return "Perfect";
  if (v >= 8) return "Great";
  if (v >= 6) return "Good";
  if (v >= 4) return "Fine";
  if (v >= 1) return "Meh";
  if (v === 0) return "Nothing";
  if (v >= -3) return "Not it";
  if (v >= -6) return "Bad";
  if (v >= -9) return "Awful";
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
