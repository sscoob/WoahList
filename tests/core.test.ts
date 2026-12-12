import { describe, expect, it } from "vitest";
import { computeNextOrder, deriveView, putWinner, sanitizeRegs, safeUrl } from "../src/core/crdt";
import { decodeCode, decodeTransfer, encodeCode, encodeTransfer, newSecret, roomKeys } from "../src/core/invite";
import { importKey, openJson, sealJson } from "../src/core/crypto";
import { combine, norm, parseAnilist, parseTvmaze, parseWiki, siteSearchUrl, wikiKind, youtubeId, isLink } from "../src/core/search";
import { ratingLabel, ratingColor, type Winner } from "../src/core/model";

const A = "a".repeat(64);
const B = "b".repeat(64);

const item = (title: string, by = A, at = 1000) => ({ title, kind: "movie", by, at });

function merge(docs: [string, Record<string, { v: unknown; t: number }>][]) {
  const win = new Map<string, Winner>();
  for (const [by, regs] of docs) for (const [k, r] of Object.entries(sanitizeRegs(regs, by))) putWinner(win, k, r.v, r.t, by);
  return deriveView(win);
}

describe("sanitizeRegs", () => {
  it("drops ratings, takes and member entries written for someone else", () => {
    const out = sanitizeRegs(
      {
        [`r:abcd1234:${B}`]: { v: 11, t: 5 },
        [`r:abcd1234:${A}`]: { v: 11, t: 5 },
        [`n:abcd1234:${B}`]: { v: "lol", t: 5 },
        [`m:${B}`]: { v: { name: "Fake", color: 1 }, t: 5 },
        [`m:${A}`]: { v: { name: "Real", color: 1 }, t: 5 },
      },
      A,
    );
    expect(Object.keys(out).sort()).toEqual([`m:${A}`, `r:abcd1234:${A}`]);
  });

  it("rejects out-of-range ratings and bad values", () => {
    const out = sanitizeRegs(
      {
        [`r:abcd1234:${A}`]: { v: 12, t: 5 },
        "i:abcd1234": { v: { title: "", kind: "movie", by: A, at: 1 }, t: 5 },
        "i:zzzz1234": { v: { title: "X", kind: "nope", by: A, at: 1 }, t: 5 },
        "s:abcd1234": { v: { st: "sideways", at: 1, q: 1 }, t: 5 },
        "l:abcd1234": { v: { name: "Evil", url: "javascript:alert(1)" }, t: 5 },
        "x:abcd1234": { v: 1, t: 5 },
        meta: { v: { name: "Ok", icon: "🍿", color: 2 }, t: 0 },
      },
      A,
    );
    expect(out).toEqual({});
  });

  it("keeps -10 and 11 and clears with null", () => {
    const out = sanitizeRegs({ [`r:abcd1234:${A}`]: { v: -10, t: 1 }, [`r:abcd5678:${A}`]: { v: 11, t: 1 }, [`r:abcd9999:${A}`]: { v: null, t: 1 } }, A);
    expect(Object.values(out).map((r) => r.v)).toEqual([-10, 11, null]);
  });

  it("strips non-https posters and keeps http links", () => {
    const out = sanitizeRegs({ "i:abcd1234": { v: { ...item("X"), poster: "http://x.com/a.jpg", url: "http://x.com" }, t: 1 } }, A);
    const v = out["i:abcd1234"].v as { poster?: string; url?: string };
    expect(v.poster).toBeUndefined();
    expect(v.url).toBe("http://x.com/");
  });
});

describe("merge + view", () => {
  it("newest write wins, ties go to the higher key on every device", () => {
    const a = { "i:abcd1234": { v: item("Dune"), t: 1 }, "s:abcd1234": { v: { st: "next", at: 2, q: 2 }, t: 2 } };
    const b = { "s:abcd1234": { v: { st: "done", at: 3, q: 3 }, t: 3 } };
    expect(merge([[A, a], [B, b]]).byId.get("abcd1234")!.status.st).toBe("done");
    expect(merge([[B, b], [A, a]]).byId.get("abcd1234")!.status.st).toBe("done");
    const tie = { "s:abcd1234": { v: { st: "watching", at: 2, q: 2 }, t: 2 } };
    expect(merge([[A, a], [B, tie]]).byId.get("abcd1234")!.status.st).toBe("watching");
    expect(merge([[B, tie], [A, a]]).byId.get("abcd1234")!.status.st).toBe("watching");
  });

  it("removed items disappear and come back when restored", () => {
    const a = { "i:abcd1234": { v: item("Dune"), t: 1 }, "d:abcd1234": { v: true, t: 5 } };
    expect(merge([[A, a]]).items).toHaveLength(0);
    const b = { "d:abcd1234": { v: false, t: 6 } };
    expect(merge([[A, a], [B, b]]).items).toHaveLength(1);
  });

  it("averages everyone's ratings and keeps them per person", () => {
    const a = { "i:abcd1234": { v: item("Dune"), t: 1 }, [`r:abcd1234:${A}`]: { v: 11, t: 2 } };
    const b = { [`r:abcd1234:${B}`]: { v: -10, t: 3 } };
    const it = merge([[A, a], [B, b]]).byId.get("abcd1234")!;
    expect(it.ratings).toEqual({ [A]: 11, [B]: -10 });
    expect(it.avg).toBe(0.5);
  });

  it("sorts Next Up by queue position and others newest first", () => {
    const a = {
      "i:aaaa1111": { v: item("One"), t: 1 },
      "i:bbbb2222": { v: item("Two"), t: 1 },
      "i:cccc3333": { v: item("Three"), t: 1 },
      "s:aaaa1111": { v: { st: "next", at: 10, q: 10 }, t: 2 },
      "s:bbbb2222": { v: { st: "next", at: 20, q: 5 }, t: 2 },
      "s:cccc3333": { v: { st: "next", at: 30, q: 30 }, t: 2 },
    };
    expect(merge([[A, a]]).byStatus.next.map((i) => i.title)).toEqual(["Two", "One", "Three"]);
  });

  it("items without a status land in Not Watched; activity is newest first", () => {
    const v = merge([[A, { "i:abcd1234": { v: item("Dune", A, 50), t: 50 }, [`m:${A}`]: { v: { name: "Sam", color: 0, since: 10 }, t: 60 } }]]);
    expect(v.byStatus.backlog).toHaveLength(1);
    expect(v.activity.map((a) => a.type)).toEqual(["added", "joined"]);
  });

  it("computeNextOrder handles front, middle, end, missing targets, and float collapse", () => {
    const list = [
      { id: "a", q: 100 },
      { id: "b", q: 200 },
      { id: "c", q: 300 },
    ];
    expect(computeNextOrder(list, "c", "a")).toEqual([{ id: "c", q: -900 }]);
    expect(computeNextOrder(list, "a", null)).toEqual([{ id: "a", q: 1300 }]);
    expect(computeNextOrder(list, "c", "b")).toEqual([{ id: "c", q: 150 }]);
    expect(computeNextOrder(list, "a", "missing")).toEqual([]);
    expect(computeNextOrder(list, "a", "a")).toEqual([]);

    // Equal q values trigger a clean monotonic rebalance.
    const tied = [
      { id: "a", q: 100 },
      { id: "b", q: 100 },
      { id: "c", q: 200 },
    ];
    const rebalanced = computeNextOrder(tied, "c", "b", 5000);
    expect(rebalanced.map((x) => x.id)).toEqual(["a", "c", "b"]);
    expect(rebalanced[0].q < rebalanced[1].q && rebalanced[1].q < rebalanced[2].q).toBe(true);
  });
});

describe("invites", () => {
  it("round-trips codes and links, rejects typos", async () => {
    const s = newSecret();
    const code = encodeCode(s);
    expect(decodeCode(code)).toEqual(s);
    expect(decodeCode(`https://x.github.io/WoahList/#/join/${code}`)).toEqual(s);
    expect(decodeCode(`  WL-${code} `)).toEqual(s);
    const bad = code.slice(0, -1) + (code.endsWith("2") ? "3" : "2");
    expect(decodeCode(bad)).toBeNull();
    expect(decodeCode("hello")).toBeNull();
    const k1 = await roomKeys(s);
    const k2 = await roomKeys(decodeCode(code)!);
    expect(k1.tag).toBe(k2.tag);
    expect(k1.tag).toMatch(/^[0-9a-f]{24}$/);
  });

  it("round-trips transfer codes with Unicode/emoji names and legacy Latin-1 codes", () => {
    const sk = "a".repeat(64);
    const encoded = encodeTransfer({ sk, name: "Scoob 🍿 映画", color: 2, codes: ["abc"] });
    expect(decodeTransfer(encoded)).toEqual({ sk, name: "Scoob 🍿 映画", color: 2, codes: ["abc"] });
    // Legacy btoa Latin-1 format still decodes cleanly and clamps invalid colors.
    const legacy = "WLT1." + btoa(JSON.stringify({ sk, name: "Amélie", color: 99, codes: ["xyz"] }));
    expect(decodeTransfer(legacy)).toEqual({ sk, name: "Amélie", color: 0, codes: ["xyz"] });
    expect(decodeTransfer("WLT1.notbase64!!")).toBeNull();
    expect(decodeTransfer("bad")).toBeNull();
  });
});

describe("crypto", () => {
  it("seals and opens, and rejects the wrong context", async () => {
    const { key } = await roomKeys(newSecret());
    const k = await importKey(key);
    const sealed = await sealJson(k, { regs: { a: 1 } }, "wl:x:1:0");
    expect(await openJson(k, sealed, "wl:x:1:0")).toEqual({ regs: { a: 1 } });
    await expect(openJson(k, sealed, "wl:x:1:1")).rejects.toBeTruthy();
    const other = await importKey((await roomKeys(newSecret())).key);
    await expect(openJson(other, sealed, "wl:x:1:0")).rejects.toBeTruthy();
  });
});

describe("search parsing", () => {
  const wiki = {
    query: {
      pages: [
        { pageid: 1, title: "Andy Weir", index: 4, description: "American novelist (born 1972)" },
        { pageid: 2, title: "Project Hail Mary", index: 2, description: "2021 science-fiction novel by Andy Weir", thumbnail: { source: "https://upload.wikimedia.org/a.jpg?utm=1" } },
        { pageid: 3, title: "Project Hail Mary (film)", index: 1, description: "2026 film by Phil Lord and Christopher Miller", thumbnail: { source: "https://upload.wikimedia.org/b.jpg" } },
        { pageid: 4, title: "Severance (TV series)", index: 3, description: "American television series" },
      ],
    },
  };
  it("keeps media, drops people, cleans titles", () => {
    const r = parseWiki(wiki, "project hail mary");
    expect(r.map((x) => [x.title, x.kind, x.year])).toEqual([
      ["Project Hail Mary", "movie", 2026],
      ["Project Hail Mary", "book", 2021],
      ["Severance", "show", undefined],
    ]);
    expect(r[1].poster).toBe("https://upload.wikimedia.org/a.jpg");
  });
  it("classifies descriptions", () => {
    expect(wikiKind("2023 Japanese anime television series")).toBe("anime");
    expect(wikiKind("American YouTuber")).toBeNull();
    expect(wikiKind("2019 video game")).toBe("game");
    expect(wikiKind("American singer")).toBeNull();
    expect(wikiKind("2026 film score by Daniel Pemberton")).toBeNull();
    expect(wikiKind("Film award")).toBeNull();
    expect(wikiKind("Astra Midseason Movie Awards")).toBeNull();
    expect(wikiKind("2021 science-fiction novel by Andy Weir")).toBe("book");
    expect(wikiKind("Japanese manga series")).toBe("book");
    expect(wikiKind("2023 Japanese anime television series based on the manga")).toBe("anime");
  });
  it("dedupes the same show from two sources", () => {
    const tv = parseTvmaze([{ show: { id: 9, name: "Severance", url: "https://www.tvmaze.com/shows/9", premiered: "2022-02-18", image: { medium: "http://static.tvmaze.com/a.jpg" } } }], "severance");
    expect(tv[0].poster).toBe("https://static.tvmaze.com/a.jpg");
    const wikiSev = parseWiki({ query: { pages: [{ pageid: 4, title: "Severance (TV series)", index: 1, description: "2022 American television series" }] } }, "severance");
    const out = combine([wikiSev, tv]);
    expect(out).toHaveLength(1);
    expect(out[0].source).toBe("TVmaze");
  });
  it("keeps different years apart and still dedupes duplicate years", () => {
    const a = parseWiki({ query: { pages: [{ pageid: 1, title: "Dune (1984 film)", index: 1, description: "1984 film by David Lynch" }, { pageid: 2, title: "Dune (2021 film)", index: 2, description: "2021 film by Denis Villeneuve" }] } }, "dune");
    const dup = parseWiki({ query: { pages: [{ pageid: 99, title: "Dune (1984)", index: 3, description: "1984 film" }] } }, "dune");
    expect(combine([a, dup])).toHaveLength(2);
  });
  it("preserves Unicode/CJK titles in norm and builds direct site search URLs", () => {
    expect(norm("Amélie")).toBe("amelie");
    expect(norm("千と千尋")).toBe("千と千尋");
    expect(norm("千と千尋")).not.toBe(norm("もののけ姫"));
    expect(siteSearchUrl("https://www.youtube.com", "Frieren")).toEqual({
      url: "https://www.youtube.com/results?search_query=Frieren",
      direct: true,
    });
    expect(siteSearchUrl("https://www.netflix.com", "Project Hail Mary")).toEqual({
      url: "https://www.netflix.com/search?q=Project%20Hail%20Mary",
      direct: true,
    });
    expect(siteSearchUrl("https://mycustomsite.example", "Frieren")).toEqual({
      url: "https://mycustomsite.example",
      direct: false,
    });
  });
  it("parses AniList", () => {
    const r = parseAnilist({ data: { Page: { media: [{ id: 5, title: { romaji: "Sousou no Frieren", english: "Frieren" }, coverImage: { large: "https://s4.anilist.co/x.jpg" }, seasonYear: 2023, format: "TV", episodes: 28 }] } } }, "frieren");
    expect(r[0]).toMatchObject({ title: "Frieren", kind: "anime", year: 2023, src: "anilist:5" });
  });
  it("finds YouTube ids and links", () => {
    expect(youtubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeId("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(isLink("https://example.com/x")).toBe(true);
    expect(isLink("youtu.be/dQw4w9WgXcQ")).toBe(true);
    expect(isLink("m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(true);
    expect(isLink("music.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(true);
    expect(isLink("project hail mary")).toBe(false);
  });
});

describe("ratings", () => {
  it("labels the ends", () => {
    expect(ratingLabel(11)).toBe("WOAH");
    expect(ratingLabel(-10)).toBe("A crime");
    expect(ratingLabel(0)).toBe("Nothing");
    expect(ratingColor(0)).toMatch(/^#|rgb/);
  });
  it("safeUrl blocks script links", () => {
    expect(safeUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeUrl("data:text/html,hi")).toBeUndefined();
    expect(safeUrl("https://ok.com")).toBe("https://ok.com/");
  });
});
