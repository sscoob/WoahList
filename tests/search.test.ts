import { describe, expect, it } from "vitest";
import {
  aniFmt,
  combine,
  expandQuery,
  extractYearHint,
  kitsuFmt,
  matchScore,
  parseKitsu,
  olFmt,
  parseAnilist,
  parseCinemeta,
  parseOpenLibrary,
  parseTvmaze,
  parseWiki,
  sameWork,
  siteSearchUrl,
  splitTypeWord,
  tabOf,
  wikiFmt,
} from "../src/core/search";
import { cleanValue } from "../src/core/crdt";
import { catOf } from "../src/core/model";

const pub = "a".repeat(64);

describe("reading formats", () => {
  it("maps AniList format + country", () => {
    expect(aniFmt("MANGA", "JP")).toBe("manga");
    expect(aniFmt("MANGA", "KR")).toBe("manhwa");
    expect(aniFmt("MANGA", "CN")).toBe("manhua");
    expect(aniFmt("ONE_SHOT", "TW")).toBe("manhua");
    expect(aniFmt("NOVEL", "JP")).toBe("lnovel");
    expect(aniFmt("NOVEL", "KR")).toBe("wnovel");
    expect(aniFmt("NOVEL", "US")).toBe("novel");
    expect(aniFmt("MANGA", "FR")).toBe("comic");
  });
  it("reads Wikipedia and Open Library hints", () => {
    expect(wikiFmt("South Korean manhwa series")).toBe("manhwa");
    expect(wikiFmt("Chinese manhua")).toBe("manhua");
    expect(wikiFmt("Japanese light novel series")).toBe("lnovel");
    expect(wikiFmt("2021 science-fiction novel by Andy Weir")).toBe("novel");
    expect(olFmt(["Fiction, science fiction", "Astronauts"])).toBe("novel");
    expect(olFmt(["Comics & graphic novels, manga, general"])).toBe("manga");
    expect(olFmt(["History"])).toBeUndefined();
  });
  it("stores fmt only on books, and older items still load", () => {
    expect(cleanValue("i:abcd", { title: "Solo Leveling", kind: "book", fmt: "manhwa", by: pub, at: 1 })).toMatchObject({ fmt: "manhwa" });
    expect(cleanValue("i:abcd", { title: "X", kind: "movie", fmt: "manhwa", by: pub, at: 1 })).not.toHaveProperty("fmt");
    expect(cleanValue("i:abcd", { title: "X", kind: "book", fmt: "nonsense", by: pub, at: 1 })).not.toHaveProperty("fmt");
    expect(cleanValue("i:abcd", { title: "Old", kind: "book", by: pub, at: 1 })).toMatchObject({ title: "Old", kind: "book" });
    expect(catOf({ kind: "book", fmt: "lnovel" })).toBe("lnovel");
    expect(catOf({ kind: "book" })).toBe("book");
  });
});

describe("sources", () => {
  it("parses Cinemeta movies and shows", () => {
    const m = parseCinemeta({ metas: [{ id: "tt1375666", imdb_id: "tt1375666", type: "movie", name: "Inception", releaseInfo: "2010", poster: "https://images.metahub.space/poster/small/tt1375666/img" }] }, "movie", "inception");
    expect(m[0]).toMatchObject({ title: "Inception", kind: "movie", year: 2010, imdb: "tt1375666", url: "https://www.imdb.com/title/tt1375666/", src: "imdb:tt1375666" });
    const s = parseCinemeta({ metas: [{ id: "tt0903747", type: "series", name: "Breaking Bad", releaseInfo: "2008-2013" }, { name: "" }, null] }, "series", "breaking bad");
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: "show", year: 2008, sub: "2008–2013" });
  });
  it("parses AniList anime and manga in one answer", () => {
    const r = parseAnilist(
      {
        data: {
          a: { media: [{ id: 1, title: { romaji: "Ore dake Level Up na Ken", english: "Solo Leveling" }, format: "TV", seasonYear: 2024, episodes: 12, popularity: 400000 }] },
          m: {
            media: [
              { id: 2, title: { romaji: "Na Honjaman Level Up", english: "Solo Leveling" }, format: "MANGA", countryOfOrigin: "KR", startDate: { year: 2018 }, chapters: 201, status: "FINISHED", popularity: 290000 },
              { id: 3, title: { romaji: "Na Honjaman Level Up", english: "Solo Leveling" }, format: "NOVEL", countryOfOrigin: "KR", startDate: { year: 2016 }, volumes: 14 },
            ],
          },
        },
      },
      "solo leveling",
    );
    expect(r.map((x) => [x.kind, x.fmt, x.year])).toEqual([
      ["anime", undefined, 2024],
      ["book", "manhwa", 2018],
      ["book", "wnovel", 2016],
    ]);
    expect(r[1].url).toBe("https://anilist.co/manga/2");
    expect(r[1].sub).toContain("201 ch");
    // Anime, manhwa and web novel of the same name are different works: all three stay.
    expect(combine([r])).toHaveLength(3);
  });
  it("parses Kitsu as the AniList backup", () => {
    const r = parseKitsu(
      { data: [{ id: "46474", attributes: { canonicalTitle: "Sousou no Frieren", titles: { en: "Frieren: Beyond Journey’s End", ja_jp: "葬送のフリーレン" }, subtype: "TV", startDate: "2023-09-29", episodeCount: 28, popularityRank: 779 } }] },
      {
        data: [
          { id: "54114", attributes: { canonicalTitle: "Solo Leveling", titles: { en_us: "Solo Leveling", ko_kr: "나 혼자만 레벨업" }, subtype: "manhwa", startDate: "2018-03-04", chapterCount: 201 } },
          { id: "56076", attributes: { canonicalTitle: "Only I Level Up", titles: { ko_kr: "나 혼자만 레벨업" }, subtype: "novel", startDate: "2014-01-01" } },
          { id: "9", attributes: { canonicalTitle: "Skip me", subtype: "doujin" } },
        ],
      },
      "solo leveling",
    );
    expect(r.map((x) => [x.kind, x.fmt, x.year])).toEqual([
      ["anime", undefined, 2023],
      ["book", "manhwa", 2018],
      ["book", "wnovel", 2014],
    ]);
    expect(kitsuFmt("manga", { ja_jp: "x" })).toBe("manga");
    expect(kitsuFmt("oneshot", { zh_cn: "x" })).toBe("manhua");
  });
  it("drops volumes and coverless one-offs from Open Library", () => {
    const r = parseOpenLibrary(
      {
        docs: [
          { key: "/works/OL1W", title: "Project Hail Mary", author_name: ["Andy Weir"], first_publish_year: 2021, cover_i: 5, subject: ["Fiction"], edition_count: 40 },
          { key: "/works/OL2W", title: "Solo Leveling, Vol. 1", cover_i: 6 },
          { key: "/works/OL3W", title: "Some pamphlet", edition_count: 1 },
          { key: "bad", title: "Bad key", cover_i: 1 },
        ],
      },
      "project hail mary",
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "book", fmt: "novel", sub: "by Andy Weir", poster: "https://covers.openlibrary.org/b/id/5-M.jpg" });
  });
});

describe("merging duplicates", () => {
  it("merges the same show from IMDb, TVmaze and Wikipedia into one row", () => {
    const imdb = parseCinemeta({ metas: [{ id: "tt11280740", type: "series", name: "Severance", releaseInfo: "2022-", poster: "https://images.metahub.space/p.jpg" }] }, "series", "severance");
    const tv = parseTvmaze([{ show: { id: 9, name: "Severance", url: "https://www.tvmaze.com/shows/9", premiered: "2022-02-18", externals: { imdb: "tt11280740" } } }], "severance");
    const wiki = parseWiki({ query: { pages: [{ pageid: 4, title: "Severance (TV series)", index: 1, description: "American television series" }] } }, "severance");
    const out = combine([imdb, tv, wiki]);
    expect(out).toHaveLength(1);
    expect(out[0].poster).toBeTruthy();
  });
  it("keeps remakes and same-name shows from different years apart", () => {
    const imdb = parseCinemeta(
      { metas: [{ id: "tt0087182", name: "Dune", releaseInfo: "1984" }, { id: "tt1160419", name: "Dune", releaseInfo: "2021" }] },
      "movie",
      "dune",
    );
    const wiki = parseWiki({ query: { pages: [{ pageid: 2, title: "Dune (2021 film)", index: 1, description: "2021 film by Denis Villeneuve" }] } }, "dune");
    expect(combine([imdb, wiki])).toHaveLength(2);
  });
  it("drops a short Wikipedia franchise name when a fuller row exists", () => {
    const wiki = parseWiki({ query: { pages: [{ pageid: 7, title: "Frieren", index: 1, description: "Japanese anime television series" }] } }, "frieren");
    const ani = parseAnilist({ data: { a: { media: [{ id: 154587, title: { romaji: "Sousou no Frieren", english: "Frieren: Beyond Journey's End" }, format: "TV", seasonYear: 2023 }] } } }, "frieren");
    const out = combine([wiki, ani]);
    expect(out.map((r) => r.source)).toEqual(["AniList"]);
  });
  it("prefers the anime row when IMDb lists an anime as a show", () => {
    const imdb = parseCinemeta({ metas: [{ id: "tt22248376", type: "series", name: "Frieren: Beyond Journey's End", releaseInfo: "2023" }] }, "series", "frieren");
    const ani = parseAnilist({ data: { a: { media: [{ id: 154587, title: { romaji: "Sousou no Frieren", english: "Frieren: Beyond Journey's End" }, format: "TV", seasonYear: 2023 }] } } }, "frieren");
    const out = combine([imdb, ani]);
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe("anime");
  });
  it("drops unrelated names only when something really matches", () => {
    const meta = (names: string[]) => ({ metas: names.map((name, i) => ({ id: `tt100000${i}`, name, releaseInfo: "2020" })) });
    const good = combine([parseCinemeta(meta(["Tower of God", "The Power of God"]), "movie", "tower of god")]);
    expect(good.map((r) => r.title)).toEqual(["Tower of God"]);
    const typo = combine([parseCinemeta(meta(["Frieren", "Frozen"]), "movie", "fireren")]);
    expect(typo).toHaveLength(2);
  });
  it("matches by alternate titles and ignores a leading 'The'", () => {
    expect(sameWork({ title: "Solo Leveling", kind: "book", fmt: "manhwa", year: 2018 }, { title: "Na Honjaman Level Up", kind: "book", fmt: "manga", alt: ["Solo Leveling"], year: 2018 })).toBe(true);
    expect(sameWork({ title: "The Batman", kind: "movie", year: 2022 }, { title: "Batman", kind: "movie", year: 2022 })).toBe(true);
    expect(sameWork({ title: "Solo Leveling", kind: "book", fmt: "manhwa" }, { title: "Solo Leveling", kind: "book", fmt: "wnovel" })).toBe(false);
    expect(sameWork({ title: "Dune", kind: "movie", imdb: "tt1" }, { title: "Dune", kind: "movie", imdb: "tt2" })).toBe(false);
  });
});

describe("query helpers", () => {
  it("pulls a type word off the end", () => {
    expect(splitTypeWord("solo leveling manhwa")).toEqual({ query: "solo leveling", tab: "manhwa" });
    expect(splitTypeWord("Frieren anime")).toEqual({ query: "Frieren", tab: "anime" });
    expect(splitTypeWord("omniscient reader web novel")).toEqual({ query: "omniscient reader", tab: "novel" });
    expect(splitTypeWord("berserk manga")).toEqual({ query: "berserk", tab: "manga" });
    expect(splitTypeWord("manga")).toEqual({ query: "manga" });
    expect(splitTypeWord("Bee Movie")).toEqual({ query: "Bee Movie" });
  });
  it("ranks exact names first", () => {
    expect(matchScore(["Inception"], "inception")).toBe(100);
    expect(matchScore(["The Batman"], "batman")).toBeGreaterThan(matchScore(["Batman Begins"], "batman"));
    expect(matchScore(["Na Honjaman Level Up", "Solo Leveling"], "solo leveling")).toBe(88);
    expect(matchScore(["Parasite"], "parasite")).toBeGreaterThan(matchScore(["Parasyte", "Parasite"], "parasite"));
  });
  it("groups types into tabs", () => {
    expect(tabOf({ kind: "book", fmt: "lnovel" })).toBe("novel");
    expect(tabOf({ kind: "book" })).toBe("book");
    expect(tabOf({ kind: "book", fmt: "comic" })).toBe("book");
    expect(tabOf({ kind: "movie" })).toBe("movie");
  });
  it("searches AniList for manga when reading", () => {
    expect(siteSearchUrl("https://anilist.co", "Berserk", true).url).toBe("https://anilist.co/search/manga?search=Berserk");
    expect(siteSearchUrl("https://anilist.co", "Frieren").url).toBe("https://anilist.co/search/anime?search=Frieren");
    expect(siteSearchUrl("https://www.webtoons.com", "Tower of God").direct).toBe(true);
  });
});

describe("user-friendly search optimization", () => {
  it("matches hyphenated and spaced titles even when typed as one word ('spiderman', 'ironman', 'starwars')", () => {
    expect(matchScore(["Spider-Man"], "spiderman")).toBeGreaterThanOrEqual(90);
    expect(matchScore(["Spider-Man: No Way Home"], "spiderman")).toBeGreaterThanOrEqual(55);
    expect(matchScore(["Spider-Man: No Way Home"], "spiderman no way home")).toBeGreaterThanOrEqual(90);
    expect(matchScore(["The Amazing Spider-Man"], "spiderman")).toBeGreaterThanOrEqual(45);
    expect(matchScore(["Spider-Man: Into the Spider-Verse"], "spiderverse")).toBeGreaterThanOrEqual(45);
    expect(matchScore(["Iron Man"], "ironman")).toBeGreaterThanOrEqual(90);
    expect(matchScore(["X-Men"], "xmen")).toBeGreaterThanOrEqual(90);
    expect(matchScore(["Star Wars: Episode IV"], "starwars")).toBeGreaterThanOrEqual(55);
  });

  it("never drops real Spider-Man movies when an obscure literal 'Spiderman' title also matches", () => {
    const metas = [
      { id: "tt0145487", name: "Spider-Man", releaseInfo: "2002", poster: "https://images.metahub.space/p1.jpg" },
      { id: "tt10872600", name: "Spider-Man: No Way Home", releaseInfo: "2021", poster: "https://images.metahub.space/p2.jpg" },
      { id: "tt0316654", name: "Spider-Man 2", releaseInfo: "2004", poster: "https://images.metahub.space/p3.jpg" },
      { id: "tt9999998", name: "Italian Spiderman", releaseInfo: "2007" },
      { id: "tt9999999", name: "Discount Spiderman 2", releaseInfo: "2018" },
    ];
    const allSpidey = combine([parseCinemeta({ metas }, "movie", "spiderman")]);
    expect(allSpidey[0].title).toBe("Spider-Man");
    expect(allSpidey.map((r) => r.title)).toContain("Spider-Man: No Way Home");
    expect(allSpidey.map((r) => r.title)).toContain("Spider-Man 2");

    const spidey2 = combine([parseCinemeta({ metas }, "movie", "spiderman 2")]);
    expect(spidey2[0].title).toBe("Spider-Man 2");
  });

  it("handles apostrophes, numerals, leetspeak, stopwords, typos, trailing years, and shorthands", () => {
    expect(matchScore(["Schindler's List"], "schindlers list")).toBe(100);
    expect(matchScore(["Ocean's Eleven"], "oceans 11")).toBeGreaterThanOrEqual(90);
    expect(matchScore(["Seven"], "se7en")).toBeGreaterThanOrEqual(90);
    expect(matchScore(["The Lord of the Rings: The Fellowship of the Ring"], "lord of rings")).toBeGreaterThanOrEqual(40);
    expect(matchScore(["Interstellar"], "interstelar")).toBeGreaterThanOrEqual(34);
    expect(matchScore(["Harry Potter and the Sorcerer's Stone"], "harry poter")).toBeGreaterThanOrEqual(34);
    // Year boost ranks Dune (2021) cleanly above Dune (1984)
    const dunes = parseCinemeta(
      {
        metas: [
          { id: "tt0087182", name: "Dune", releaseInfo: "1984" },
          { id: "tt1160419", name: "Dune", releaseInfo: "2021" },
        ],
      },
      "movie",
      "dune 2021",
    );
    expect(combine([dunes])[0].year).toBe(2021);
    expect(extractYearHint("dune 2021")).toEqual({ base: "dune", year: 2021 });
    expect(expandQuery("lotr")).toBe("the lord of the rings");
    expect(expandQuery("jjk")).toBe("jujutsu kaisen");
    expect(expandQuery("inception")).toBe("inception");
  });

  it("drops Cinemeta red-carpet/rifftrax noise and captures AniList movie duration", () => {
    const cm = parseCinemeta(
      {
        metas: [
          { id: "tt4154796", name: "Avengers: Endgame", releaseInfo: "2019" },
          { id: "tt9000001", name: "Rifftrax: Avengers: Endgame", releaseInfo: "2020" },
          { id: "tt9000002", name: "Avengers: Endgame Red Carpet Premiere", releaseInfo: "2019" },
        ],
      },
      "movie",
      "avengers endgame",
    );
    expect(cm.map((r) => r.title)).toEqual(["Avengers: Endgame"]);

    const ani = parseAnilist(
      {
        data: {
          a: {
            media: [
              { id: 199, title: { english: "Spirited Away" }, format: "MOVIE", seasonYear: 2001, duration: 125 },
              { id: 200, title: { english: "Frieren" }, format: "TV", seasonYear: 2023, episodes: 28, duration: 24 },
            ],
          },
        },
      },
      "spirited away",
    );
    expect(ani[0].mins).toBe(125);
    expect(ani[1].mins).toBeUndefined();
  });
});
