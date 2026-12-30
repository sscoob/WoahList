// Small checks the first screen needs too, kept apart from the big search code.
import { COMIC_FMTS, catOf, type Cat, type Fmt, type Kind } from "./model";

export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`´]/g, "")
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Space-collapsed norm so "spiderman", "spider man", and "spider-man" compare equal. */
export const compact = (s: string) => norm(s).replace(/ /g, "");

/** norm + no leading article, so "The Batman" and "Batman" can match. */
export const bare = (s: string) => s.replace(/^(the|a|an) /, "");

export function isLink(q: string) {
  const t = q.trim();
  return /^https?:\/\/\S+$/i.test(t) || /^(www\.|(?:m\.|music\.)?youtube\.com\/|youtu\.be\/)\S+$/i.test(t);
}

export function prettyHost(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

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

export const namesOf = (r: Like) => {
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
  const bn = namesOf(b);
  for (const n of bn) if (an.has(n)) return true;
  const ac = new Set<string>();
  for (const n of an) {
    const c = n.replace(/ /g, "");
    if (c.length >= 4) ac.add(c);
  }
  for (const n of bn) {
    const c = n.replace(/ /g, "");
    if (c.length >= 4 && ac.has(c)) return true;
  }
  return false;
}
