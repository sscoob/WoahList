import { describe, expect, it } from "vitest";
import { cleanValue, deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import { exportRoomJson, exportRoomMarkdown } from "../src/core/export";
import { extractPersonalBackup } from "../src/core/import";
import {
  fmtEpKey,
  isEpisodicItem,
  makeEpKey,
  parseEpKey,
  ratingLabel,
  sortEpKeys,
  type Winner,
} from "../src/core/model";
import {
  episodeGuideKey,
  mergeEpisodeGuide,
  parseAnilistEpisodes,
  parseCinemetaEpisodes,
  parseKitsuEpisodes,
  parseProgressEp,
  parseTvmazeEpisodes,
  summarizeEpisodes,
} from "../src/core/episodes";
import { computeRoomStats } from "../src/core/stats";
import { buildTierList } from "../src/core/tiers";

const A = "a".repeat(64);
const B = "b".repeat(64);

function buildRoom(entries: [string, unknown, number, string][]) {
  const win = new Map<string, Winner>();
  for (const [k, v, t, by] of entries) {
    const clean = sanitizeRegs({ [k]: { v, t } }, by);
    for (const [ck, reg] of Object.entries(clean)) putWinner(win, ck, reg.v, reg.t, by);
  }
  return deriveView(win);
}

describe("episodic model helpers", () => {
  it("distinguishes episodic shows/anime from movies and bucket goals", () => {
    expect(isEpisodicItem({ kind: "show" })).toBe(true);
    expect(isEpisodicItem({ kind: "anime", sub: "Series · 28 eps" })).toBe(true);
    expect(isEpisodicItem({ kind: "anime", sub: "Anime series · 24 eps" })).toBe(true);
    expect(isEpisodicItem({ kind: "anime", sub: "Movie · 1 eps" })).toBe(false);
    expect(isEpisodicItem({ kind: "anime", sub: "Anime movie · 1 eps" })).toBe(false);
    expect(isEpisodicItem({ kind: "movie" })).toBe(false);
    expect(isEpisodicItem({ kind: "other", bucket: true })).toBe(false);
  });

  it("formats, parses, and sorts episode keys with Specials after regular seasons", () => {
    expect(makeEpKey(1, 5)).toBe("s1e5");
    expect(makeEpKey(0, 1)).toBe("s0e1");
    expect(makeEpKey(1, 0)).toBeNull();
    expect(makeEpKey(-1, 1)).toBeNull();
    expect(parseEpKey("s2e12")).toEqual({ season: 2, episode: 12 });
    expect(fmtEpKey("s2e5")).toBe("S2 E5");
    expect(fmtEpKey("s0e2")).toBe("Special E2");
    expect(["s0e1", "s2e1", "s1e10", "s1e2"].sort(sortEpKeys)).toEqual(["s1e2", "s1e10", "s2e1", "s0e1"]);
    expect(ratingLabel(10.4)).toBe("Perfect");
    expect(ratingLabel(10.96)).toBe("WOAH");
  });
});

describe("episode CRDT validation, ownership, averages, and backups", () => {
  it("enforces author ownership and derives member show rating from episode average", () => {
    const view = buildRoom([
      ["m:" + A, { name: "Scoob", color: 0 }, 1, A],
      ["m:" + B, { name: "Alex", color: 1 }, 1, B],
      ["i:sh01", { title: "Severance", kind: "show", year: 2022, by: A, at: 10 }, 10, A],
      ["s:sh01", { st: "watching", at: 10, q: 10 }, 10, A],
      // Scoob had an old overall rating of 7, then rated 3 episodes (8, 9, 11 -> avg 9.333...)
      ["r:sh01:" + A, 7, 11, A],
      ["er:sh01:s1e1:" + A, 8, 20, A],
      ["er:sh01:s1e2:" + A, 9, 21, A],
      ["er:sh01:s1e9:" + A, 11, 22, A],
      ["en:sh01:s1e9:" + A, "Unbelievable finale", 23, A],
      // Spoof attempt: B tries to write A's episode rating -> MUST be rejected!
      ["er:sh01:s1e1:" + A, -10, 999, B],
      // Alex only gave an overall rating of 9 (no episode ratings yet) -> preserved!
      ["r:sh01:" + B, 9, 25, B],
    ]);

    const item = view.byId.get("sh01")!;
    expect(item.epRatings?.s1e1?.[A]).toBe(8);
    expect(item.epRatings?.s1e9?.[A]).toBe(11);
    expect(item.epTakes?.s1e9?.[A]?.text).toBe("Unbelievable finale");
    expect(item.directRatings?.[A]).toBe(7);
    // Scoob's effective show rating = (8+9+11)/3 = 9.3333..., Alex's = 9
    expect(item.ratings[A]).toBeCloseTo(28 / 3, 5);
    expect(item.ratings[B]).toBe(9);
    expect(item.avg).toBeCloseTo((28 / 3 + 9) / 2, 5);

    // Episode ratings appear in Activity (and S1 E9 11 triggers WOAH for friends!)
    const epAct = view.activity.find((a) => a.key === `er:sh01:s1e9:${A}`);
    expect(epAct).toMatchObject({ type: "rated", title: "Severance · S1 E9", rating: 11, text: "Unbelievable finale" });

    // Crew Stats, Tier List, Markdown & JSON backup all work cleanly with episode ratings!
    const stats = computeRoomStats(view, A);
    expect(stats.totalRatings).toBe(2);
    const tiers = buildTierList(view, { member: A });
    expect(tiers.rows[0].tier.key).toBe("a");

    const md = exportRoomMarkdown(view);
    expect(md).toContain("S1 E9: Scoob 11/10 (\"Unbelievable finale\")");

    const json = exportRoomJson(view);
    const personal = extractPersonalBackup(json, { pub: A, name: "Scoob" });
    expect(personal).toHaveLength(1);
    expect(personal[0].rating).toBe(7);
    expect(personal[0].epRatings).toEqual({ s1e1: 8, s1e2: 9, s1e9: 11 });
    expect(personal[0].epTakes).toEqual({ s1e9: "Unbelievable finale" });
  });

  it("rejects malformed episode keys and out-of-range scores", () => {
    expect(cleanValue(`er:sh01:s1e1:${A}`, 11)).toBe(11);
    expect(cleanValue(`er:sh01:s1e1:${A}`, null)).toBeNull();
    expect(cleanValue(`er:sh01:s1e1:${A}`, 12)).toBeUndefined();
    expect(cleanValue(`er:sh01:s1e1:${A}`, -11)).toBeUndefined();
    expect(Object.keys(sanitizeRegs({ [`er:sh01:s1e0:${A}`]: { v: 8, t: 100 } }, A))).toEqual([]);
    expect(Object.keys(sanitizeRegs({ [`er:sh01:bad:${A}`]: { v: 8, t: 100 } }, A))).toEqual([]);
  });
});

describe("episode guide parsers & merging", () => {
  it("parses Cinemeta, TVmaze, AniList, and Kitsu episode guides cleanly", () => {
    const cine = parseCinemetaEpisodes({
      meta: {
        videos: [
          { season: 0, episode: 1, name: "Recap" },
          { season: 1, episode: 1, name: "Pilot", released: "2008-01-21T05:00:00Z" },
          { season: 2, episode: 1, name: "Seven Thirty-Seven" },
        ],
      },
    })!;
    expect(cine.seasons.map((s) => s.label)).toEqual(["Season 1", "Season 2", "Specials"]);
    expect(cine.seasons[0].episodes[0]).toEqual({ key: "s1e1", season: 1, episode: 1, title: "Pilot", aired: "2008-01-21" });

    const tv = parseTvmazeEpisodes([
      { season: 1, number: 1, name: "Good News About Hell", airdate: "2022-02-18" },
      { season: 1, number: 2, name: "Half Loop", airdate: "2022-02-18" },
    ])!;
    expect(tv.source).toBe("TVmaze");
    expect(tv.seasons[0].episodes).toHaveLength(2);

    const ani = parseAnilistEpisodes({
      data: {
        Media: {
          episodes: 3,
          streamingEpisodes: [
            { title: "Episode 1 - The Journey's End" },
            { title: "Episode 2: It Didn't Have to Be Magic..." },
          ],
        },
      },
    })!;
    expect(ani.seasons[0].episodes.map((e) => e.title)).toEqual([
      "The Journey's End",
      "It Didn't Have to Be Magic...",
      "Episode 3",
    ]);

    const kit = parseKitsuEpisodes(
      [{ attributes: { seasonNumber: 1, number: 1, canonicalTitle: "To You Two Thousand Years Later" } }],
      3,
    )!;
    expect(kit.seasons[0].episodes.map((e) => e.title)).toEqual(["To You Two Thousand Years Later", "Episode 2", "Episode 3"]);
  });

  it("merges rated & custom episodes when offline and parses Progress episode strings", () => {
    const merged = mergeEpisodeGuide(null, { s2e5: { [A]: 10 }, s1e1: { [A]: 8 } }, undefined, ["s2e6"]);
    expect(merged.map((s) => s.season)).toEqual([1, 2]);
    expect(merged[1].episodes.map((e) => e.key)).toEqual(["s2e5", "s2e6"]);

    expect(parseProgressEp("S2 E5")).toEqual({ season: 2, episode: 5 });
    expect(parseProgressEp("Season 3 Ep. 12")).toEqual({ season: 3, episode: 12 });
    expect(parseProgressEp("Ep 7")).toEqual({ season: 1, episode: 7 });
    expect(parseProgressEp("Ch. 42")).toBeNull();

    expect(episodeGuideKey({ kind: "show", title: "Breaking Bad", src: "imdb:tt0903747" })).toBe("imdb:tt0903747");
    expect(episodeGuideKey({ kind: "show", title: "Severance", src: "tvmaze:44933" })).toBe("tvmaze:44933");
    expect(episodeGuideKey({ kind: "anime", title: "Frieren", sub: "Series · 28 eps", src: "anilist:154587" })).toBe("anilist:154587");
    expect(episodeGuideKey({ kind: "movie", title: "Inception", src: "imdb:tt1375666" })).toBeNull();

    const sum = summarizeEpisodes({ epRatings: { s1e1: { [A]: 8, [B]: 10 }, s1e2: { [A]: 10 }, s2e1: { [B]: 6 } } }, A);
    expect(sum.myCount).toBe(2);
    expect(sum.myAvg).toBe(9);
    expect(sum.ratedEpisodes).toBe(3);
    expect(sum.bySeason.get(1)?.myAvg).toBe(9);
    expect(sum.bySeason.get(1)?.crewAvg).toBe(9.5);
  });
});
