import { describe, expect, it } from "vitest";
import { artOf, imdbOf } from "../src/core/art";
import { deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import type { Winner } from "../src/core/model";
import { computeRecap, raterType, recapYear } from "../src/core/recap";
import { REEL_LEN, REEL_STOP, readSpin, reelIds, reelStrip } from "../src/core/spin";
import { fit } from "../src/ui/recapCard";

const POSTER = "https://images.metahub.space/poster/small/tt1375666/img";

describe("big pictures", () => {
  it("finds the IMDb id in the source, the poster or the link", () => {
    expect(imdbOf({ src: "imdb:tt1375666" })).toBe("tt1375666");
    expect(imdbOf({ poster: POSTER })).toBe("tt1375666");
    expect(imdbOf({ url: "https://www.imdb.com/title/tt1375666/?ref=x" })).toBe("tt1375666");
    expect(imdbOf({ url: "https://evil.example/imdb.com/title/tt1375666/", src: "anilist:5" })).toBeUndefined();
  });

  it("leaves other posters alone and never looks up goals", () => {
    expect(artOf({ poster: "https://s4.anilist.co/a.jpg" })).toEqual({ poster: "https://s4.anilist.co/a.jpg" });
    expect(artOf({ poster: POSTER, bucket: true })).toEqual({});
    expect(artOf({ poster: POSTER }).poster).toBe(POSTER.replace("small", "medium"));
    expect(artOf({ poster: POSTER }).logo).toContain("/logo/medium/tt1375666/");
  });
});

describe("the picker", () => {
  const ids = ["a", "b", "c", "d"];

  it("always stops on the winner and is the same for everybody", () => {
    for (let seed = 0; seed < 200; seed++) {
      const win = ids[seed % 4];
      const strip = reelStrip(ids, win, seed);
      expect(strip).toHaveLength(REEL_LEN);
      expect(strip[REEL_STOP]).toBe(win);
      expect(reelStrip(ids, win, seed)).toEqual(strip);
      strip.forEach((id, i) => i && expect(id).not.toBe(strip[i - 1]));
    }
  });

  it("works with two titles and with one", () => {
    expect(new Set(reelStrip(["a", "b"], "b", 7))).toEqual(new Set(["a", "b"]));
    expect(reelStrip(["a"], "a", 7)[REEL_STOP]).toBe("a");
  });

  it("keeps the winner when a long list gets cut", () => {
    const many = Array.from({ length: 80 }, (_, i) => `t${i}`);
    expect(reelIds(many, "t70")).toHaveLength(24);
    expect(reelIds(many, "t70")).toContain("t70");
  });

  it("refuses broken or made-up messages from others", () => {
    const has = (id: string) => ids.includes(id);
    const good = { k: "spin", ids: ["a", "b", "zzz"], win: "a", seed: 5 };
    expect(readSpin(good, has)).toEqual({ ids: ["a", "b"], win: "a", seed: 5 });
    expect(readSpin({ ...good, win: "zzz" }, has)).toBeNull();
    expect(readSpin({ ...good, ids: ["a", "a", 4] }, has)).toBeNull();
    expect(readSpin({ ...good, ids: "ab" }, has)).toBeNull();
    expect(readSpin({ ...good, seed: -1 }, has)).toBeNull();
    expect(readSpin({ ...good, seed: 1.5 }, has)).toBeNull();
    expect(readSpin({ ...good, ids: Array(25).fill("a") }, has)).toBeNull();
    expect(readSpin({ ...good, k: "boop" }, has)).toBeNull();
  });
});

describe("the year recap", () => {
  const A = "a".repeat(64);
  const B = "b".repeat(64);
  const day = (y: number, m: number, d = 5) => new Date(y, m, d, 12).getTime();
  const NOW = new Date(2026, 11, 25);
  type Title = { at: number; a?: number; b?: number; st?: string };

  function room(titles: Title[]) {
    const mine: Record<string, { v: unknown; t: number }> = { [`m:${A}`]: { v: { name: "Ann", color: 0, since: 1 }, t: 1 } };
    const theirs: typeof mine = { [`m:${B}`]: { v: { name: "Ben", color: 1, since: 1 }, t: 1 } };
    titles.forEach(({ at, a, b, st }, i) => {
      mine[`i:t${i}xx`] = { v: { title: `Title ${i}`, kind: "movie", by: A, at }, t: at };
      mine[`s:t${i}xx`] = { v: { st: st ?? "done", at, q: i }, t: at };
      if (a !== undefined) mine[`r:t${i}xx:${A}`] = { v: a, t: at };
      if (b !== undefined) theirs[`r:t${i}xx:${B}`] = { v: b, t: at };
    });
    const win = new Map<string, Winner>();
    for (const [by, regs] of [[A, mine], [B, theirs]] as const)
      for (const [k, r] of Object.entries(sanitizeRegs(regs, by))) putWinner(win, k, r.v, r.t, by);
    return deriveView(win);
  }

  it("looks back at last year during January", () => {
    expect(recapYear(new Date(2027, 0, 3))).toEqual({ year: 2026, final: true });
    expect(recapYear(new Date(2026, 11, 1))).toEqual({ year: 2026, final: true });
    expect(recapYear(new Date(2026, 6, 1))).toEqual({ year: 2026, final: false });
  });

  it("needs three things finished this year", () => {
    const view = room([{ at: day(2026, 1) }, { at: day(2026, 2) }, { at: day(2025, 2) }, { at: day(2026, 3), st: "next" }]);
    expect(computeRecap(view, A, NOW)).toBeNull();
  });

  it("tells the whole story when there is one", () => {
    const view = room([
      { at: day(2026, 1), a: 11, b: 9 },
      { at: day(2026, 2), a: 8, b: 8 },
      { at: day(2026, 2), a: -10, b: 10 },
      { at: day(2026, 4), a: -8, b: -6 },
      { at: day(2025, 4), a: 11, b: 11 },
    ]);
    const recap = computeRecap(view, A, NOW)!;
    expect(recap.items).toHaveLength(4);
    const get = (kind: string) => recap.scenes.find((s) => s.kind === kind) as Record<string, any>;
    expect(recap.scenes[0].kind).toBe("intro");
    expect(recap.scenes.at(-1)!.kind).toBe("outro");
    expect(get("count").busiest).toEqual({ label: "March", n: 2 });
    expect(get("best").item.title).toBe("Title 0");
    expect(get("worst").item.title).toBe("Title 3");
    expect(get("fight")).toMatchObject({ max: 10, min: -10, high: { name: "Ben" }, low: { name: "Ann" } });
    expect(get("you").n).toBe(4);
    expect(get("match").mine).toBe(true);
  });

  it("skips scenes it has nothing to say about", () => {
    const recap = computeRecap(room([1, 2, 3].map((m) => ({ at: day(2026, m) }))), A, NOW)!;
    expect(recap.scenes.map((s) => s.kind)).toEqual(["intro", "count", "outro"]);
  });

  it("gives everybody a type", () => {
    expect(raterType(9, 6, 4, 8).name).toBe("The Hype Machine");
    expect(raterType(-3, 6, 0, 8).name).toBe("The Menace");
    expect(raterType(4, 6, 0, 8).name).toBe("The Critic");
    expect(raterType(7.8, 6, 0, 8).name).toBe("The Softie");
    expect(raterType(6, 6, 0, 8).name).toBe("The Honest One");
  });

  it("cuts long titles for the picture", () => {
    const measure = (s: string) => s.length * 10;
    expect(fit(measure, "Short", 100)).toBe("Short");
    expect(fit(measure, "A very long title", 80)).toBe("A very…");
  });
});
