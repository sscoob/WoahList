// Big pictures for a title. Movies and shows from the IMDb catalog have a wide picture and a title logo
// on the same free picture host as their posters, so nothing new is stored and no extra service is asked.
import type { ItemBase } from "./model";

export interface Art {
  /** Sharper poster for big spots. Falls back to the normal one. */
  poster?: string;
  /** 480 px wide, about 25 KB. */
  wideSmall?: string;
  /** 1920 px wide, about 1 MB. Only for big screens. */
  wide?: string;
  logo?: string;
}

const HOST = "https://images.metahub.space";
type Source = Pick<ItemBase, "poster" | "src" | "url" | "bucket">;

export function imdbOf(item: Source): string | undefined {
  return (
    item.src?.match(/^imdb:(tt\d{5,10})$/)?.[1] ??
    item.poster?.match(/^https:\/\/(?:images|live)\.metahub\.space\/poster\/[a-z]+\/(tt\d{5,10})\/img(?:[?#]|$)/)?.[1] ??
    item.url?.match(/^https?:\/\/(?:www\.|m\.)?imdb\.com\/title\/(tt\d{5,10})(?:[/?#]|$)/)?.[1]
  );
}

export function artOf(item: Source): Art {
  if (item.bucket) return {};
  const tt = imdbOf(item);
  if (!tt) return { poster: item.poster };
  return {
    poster: item.poster?.replace(`${HOST}/poster/small/`, `${HOST}/poster/medium/`),
    wideSmall: `${HOST}/background/small/${tt}/img`,
    wide: `${HOST}/background/medium/${tt}/img`,
    logo: `${HOST}/logo/medium/${tt}/img`,
  };
}
