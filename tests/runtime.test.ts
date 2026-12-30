import { describe, expect, it } from "vitest";
import { cleanValue, deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import type { Kind, Status, Winner } from "../src/core/model";
import { computeWatchlistRuntime, formatDecimalHours, formatHours, parseRuntimeMinutes, runtimeKey } from "../src/core/runtime";

const A = "a".repeat(64);

function buildRoom(regs: Record<string, { v: unknown; t: number }>) {
  const win = new Map<string, Winner>();
  for (const [k, r] of Object.entries(sanitizeRegs(regs, A))) {
    putWinner(win, k, r.v, r.t, A);
  }
  return deriveView(win);
}

const mv = (title: string, extra: Record<string, unknown> = {}) => ({ title, kind: "movie" as Kind, by: A, at: 1000, ...extra });
const st = (status: Status, at = 1000) => ({ st: status, at, q: at });

describe("parseRuntimeMinutes", () => {
  it("parses exact IMDb/AniList runtime strings and numbers", () => {
    expect(parseRuntimeMinutes("148 min")).toBe(148);
    expect(parseRuntimeMinutes("121m")).toBe(121);
    expect(parseRuntimeMinutes("2h 28m")).toBe(148);
    expect(parseRuntimeMinutes("2h 28min")).toBe(148);
    expect(parseRuntimeMinutes("2 hrs 5 mins")).toBe(125);
    expect(parseRuntimeMinutes("3h")).toBe(180);
    expect(parseRuntimeMinutes("90")).toBe(90);
    expect(parseRuntimeMinutes(169)).toBe(169);
  });

  it("rejects empty, invalid, fractional, or out-of-range runtimes", () => {
    for (const bad of [undefined, null, "", "N/A", "0 min", 0, -10, 1441, 95.5, "9999 min"]) {
      expect(parseRuntimeMinutes(bad)).toBeUndefined();
    }
  });
});

describe("formatHours & exact math", () => {
  it("formats exact integer minutes without per-movie rounding drift", () => {
    expect(formatHours(0)).toBe("0m");
    expect(formatHours(45)).toBe("45m");
    expect(formatHours(60)).toBe("1h");
    expect(formatHours(148)).toBe("2h 28m");
    // 10 movies of 115 min each = 1150 min = 19h 10m (NOT 19h 0m or 20h)
    const tenMovies = Array.from({ length: 10 }, () => 115).reduce((a, b) => a + b, 0);
    expect(formatHours(tenMovies)).toBe("19h 10m");
    expect(formatDecimalHours(90)).toBe("1.5 hrs");
    expect(formatDecimalHours(120)).toBe("2 hrs");
  });
});

describe("computeWatchlistRuntime", () => {
  it("computes exact cumulative totals across next, watching, backlog, done, notFinished, and all", () => {
    const view = buildRoom({
      // Next Up: Inception (148) + Spider-Man (121 via resolved map) + custom movie without runtime
      "i:mv01": { v: mv("Inception", { mins: 148, src: "imdb:tt1375666" }), t: 1 },
      "s:mv01": { v: st("next", 1), t: 1 },
      "i:mv02": { v: mv("Spider-Man", { src: "imdb:tt0145487" }), t: 1 },
      "s:mv02": { v: st("next", 2), t: 1 },
      "i:mv03": { v: mv("Unreleased Mystery"), t: 1 },
      "s:mv03": { v: st("next", 3), t: 1 },
      // Watching: Spirited Away anime movie (125) + TV Show (must be excluded!)
      "i:an01": { v: { title: "Spirited Away", kind: "anime", sub: "Movie · 1 eps", mins: 125, by: A, at: 1000 }, t: 1 },
      "s:an01": { v: st("watching", 4), t: 1 },
      "i:tv01": { v: { title: "Breaking Bad", kind: "show", mins: 50, by: A, at: 1000 }, t: 1 },
      "s:tv01": { v: st("watching", 5), t: 1 },
      "i:an02": { v: { title: "Frieren", kind: "anime", sub: "Series · 28 eps", mins: 24, by: A, at: 1000 }, t: 1 },
      "s:an02": { v: st("watching", 6), t: 1 },
      // Not Watched (backlog): Dune (155)
      "i:mv04": { v: mv("Dune", { mins: 155 }), t: 1 },
      "s:mv04": { v: st("backlog", 7), t: 1 },
      // Finished (done): Oppenheimer (181) + Interstellar (169)
      "i:mv05": { v: mv("Oppenheimer", { mins: 181 }), t: 1 },
      "s:mv05": { v: st("done", 8), t: 1 },
      "i:mv06": { v: mv("Interstellar", { mins: 169 }), t: 1 },
      "s:mv06": { v: st("done", 9), t: 1 },
      // Readlist + Bucketlist (must be excluded!)
      "i:bk01": { v: { title: "Dune Book", kind: "book", fmt: "novel", mins: 300, by: A, at: 1000 }, t: 1 },
      "s:bk01": { v: st("done", 10), t: 1 },
      "i:gl01": { v: { title: "Watch sunrise", kind: "other", bucket: true, by: A, at: 1000 }, t: 1 },
      "s:gl01": { v: st("next", 11), t: 1 },
    });

    const resolved = new Map<string, number>([
      ["imdb:tt0145487", 121],
      // Stored item.mins (148) must override resolved map (999)
      ["imdb:tt1375666", 999],
    ]);

    const rt = computeWatchlistRuntime(view, resolved);
    expect(rt.byStatus.next).toEqual({ mins: 269, counted: 2, total: 3, missing: 1 });
    expect(rt.byStatus.watching).toEqual({ mins: 125, counted: 1, total: 1, missing: 0 });
    expect(rt.byStatus.backlog).toEqual({ mins: 155, counted: 1, total: 1, missing: 0 });
    expect(rt.byStatus.done).toEqual({ mins: 350, counted: 2, total: 2, missing: 0 });
    expect(rt.notFinished).toEqual({ mins: 549, counted: 4, total: 5, missing: 1 });
    expect(rt.all).toEqual({ mins: 899, counted: 6, total: 7, missing: 1 });
    expect(formatHours(rt.notFinished.mins)).toBe("9h 9m");
    expect(formatHours(rt.byStatus.done.mins)).toBe("5h 50m");
    expect(formatHours(rt.all.mins)).toBe("14h 59m");
  });

  it("validates mins in cleanValue and derives runtimeKey safely", () => {
    expect(cleanValue("i:abcd", mv("Film", { mins: 120 }))).toMatchObject({ mins: 120 });
    expect(cleanValue("i:abcd", mv("Film", { mins: 0 }))).not.toHaveProperty("mins");
    expect(cleanValue("i:abcd", mv("Film", { mins: 2000 }))).not.toHaveProperty("mins");
    expect(cleanValue("i:abcd", { title: "Goal", kind: "other", bucket: true, mins: 60, by: A, at: 1 })).not.toHaveProperty("mins");
    expect(runtimeKey({ kind: "movie", src: "imdb:tt1375666" })).toBe("imdb:tt1375666");
    expect(runtimeKey({ kind: "anime", sub: "Movie · 1 eps", src: "anilist:199" })).toBe("anilist:199");
    expect(runtimeKey({ kind: "anime", sub: "Series · 28 eps", src: "anilist:154587" })).toBeNull();
    expect(runtimeKey({ kind: "show", src: "imdb:tt0903747" })).toBeNull();
  });
});
