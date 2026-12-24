import { describe, expect, it } from "vitest";
import { deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import type { Fmt, Kind, Status, Winner } from "../src/core/model";
import { computeRoomStats } from "../src/core/stats";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const D = "d".repeat(64);

function buildRoom(docs: [string, Record<string, { v: unknown; t: number }>][]) {
  const win = new Map<string, Winner>();
  for (const [by, regs] of docs) {
    for (const [k, r] of Object.entries(sanitizeRegs(regs, by))) {
      putWinner(win, k, r.v, r.t, by);
    }
  }
  return deriveView(win);
}

const member = (name: string, color = 0, left = false) => ({ name, color, since: 100, ...(left ? { left: true } : {}) });
const item = (title: string, kind: Kind = "movie", at = 1000, fmt?: Fmt) => ({ title, kind, by: A, at, ...(fmt ? { fmt } : {}) });
const status = (st: Status, at = 1000) => ({ st, at, q: at });

describe("computeRoomStats", () => {
  it("separates goals from other custom items without changing their saved kind", () => {
    const view = buildRoom([[A, {
      "i:goal1": { v: { ...item("Learn to swim", "other"), bucket: true }, t: 1 },
      "i:film1": { v: item("Swim", "other"), t: 2 },
    }]]);
    expect(computeRoomStats(view).categoryCounts).toEqual([
      expect.objectContaining({ cat: "other", count: 1 }),
      { cat: "bucket", label: "Bucketlist", count: 1 },
    ]);
  });

  it("handles an empty room", () => {
    const view = buildRoom([]);
    const s = computeRoomStats(view);
    expect(s.totalItems).toBe(0);
    expect(s.finishedCount).toBe(0);
    expect(s.totalRatings).toBe(0);
    expect(s.groupAvg).toBeNull();
    expect(s.categoryCounts).toEqual([]);
    expect(s.awards).toEqual({
      toughestCritic: null,
      hypeMachine: null,
      mostElevens: null,
      mostActive: null,
    });
    expect(s.tasteMatches).toEqual([]);
    expect(s.mostControversial).toBeNull();
    expect(s.hallOfFame).toEqual([]);
    expect(s.ratingTiers.every((t) => t.count === 0 && t.pct === 0)).toBe(true);
    expect(s.shelfProgress).toEqual([]);
  });

  it("computes rating tiers and per-shelf completion progress", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex", 0), t: 1 },
          "i:watch1": { v: item("Peak Film", "movie", 1000), t: 1 },
          "s:watch1": { v: status("done", 1000), t: 1 },
          [`r:watch1:${A}`]: { v: 11, t: 2 },
          "i:watch2": { v: item("Good Show", "show", 1100), t: 1 },
          "s:watch2": { v: status("next", 1100), t: 1 },
          [`r:watch2:${A}`]: { v: 6, t: 2 },
          "i:read01": { v: item("Great Manga", "book", 1200, "manga"), t: 1 },
          "s:read01": { v: status("done", 1200), t: 1 },
          [`r:read01:${A}`]: { v: 9, t: 2 },
          "i:buck01": { v: { ...item("Skydive", "other", 1300), bucket: true }, t: 1 },
          "s:buck01": { v: status("backlog", 1300), t: 1 },
          [`r:buck01:${A}`]: { v: -3, t: 2 },
        },
      ],
    ]);
    const s = computeRoomStats(view, A);
    expect(s.ratingTiers.map((t) => [t.key, t.count, t.pct])).toEqual([
      ["woah", 1, 25],
      ["great", 1, 25],
      ["good", 1, 25],
      ["meh", 0, 0],
      ["rough", 1, 25],
    ]);
    expect(s.shelfProgress).toEqual([
      { shelf: "watch", label: "Watchlist", total: 2, done: 1, pct: 50 },
      { shelf: "read", label: "Readlist", total: 1, done: 1, pct: 100 },
      { shelf: "bucket", label: "Bucketlist", total: 1, done: 0, pct: 0 },
    ]);
  });

  it("handles 1 member with >= 2 ratings without pairing critic/hype awards", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex", 0), t: 1 },
          "i:it11": { v: item("Spirited Away", "anime", 1000), t: 1 },
          "s:it11": { v: status("done", 1000), t: 1 },
          [`r:it11:${A}`]: { v: 11, t: 2 },
          "i:it22": { v: item("Dune", "movie", 2000), t: 1 },
          "s:it22": { v: status("done", 2000), t: 1 },
          [`r:it22:${A}`]: { v: 9, t: 2 },
        },
      ],
    ]);

    const s = computeRoomStats(view, A);
    expect(s.totalItems).toBe(2);
    expect(s.finishedCount).toBe(2);
    expect(s.totalRatings).toBe(2);
    expect(s.groupAvg).toBe(10);
    expect(s.tasteMatches).toEqual([]);
    expect(s.awards.toughestCritic).toBeNull();
    expect(s.awards.hypeMachine).toBeNull();
    expect(s.awards.mostActive?.member.pub).toBe(A);
    expect(s.awards.mostActive?.count).toBe(2);
    expect(s.awards.mostElevens?.member.pub).toBe(A);
    expect(s.awards.mostElevens?.elevens).toBe(1);
    expect(s.mostControversial).toBeNull();
  });

  it("computes taste matches for exact, partial, opposite, and insufficient overlap", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex", 0), t: 1 },
          "i:item01": { v: item("Item 1", "movie", 1000), t: 1 },
          "i:item02": { v: item("Item 2", "movie", 2000), t: 1 },
          "i:item03": { v: item("Item 3", "movie", 3000), t: 1 },
          [`r:item01:${A}`]: { v: 10, t: 2 },
          [`r:item02:${A}`]: { v: 8, t: 2 },
          [`r:item03:${A}`]: { v: 6, t: 2 },
        },
      ],
      [
        B,
        {
          [`m:${B}`]: { v: member("Bea", 1), t: 1 },
          // Exact match with A on item01 and item02 -> 100%
          [`r:item01:${B}`]: { v: 10, t: 2 },
          [`r:item02:${B}`]: { v: 8, t: 2 },
        },
      ],
      [
        C,
        {
          [`m:${C}`]: { v: member("Cam", 2), t: 1 },
          // Diff of 2 on item01, 2 on item02 -> ~83% with A and B
          [`r:item01:${C}`]: { v: 8, t: 2 },
          [`r:item02:${C}`]: { v: 6, t: 2 },
        },
      ],
      [
        D,
        {
          [`m:${D}`]: { v: member("Dan", 3), t: 1 },
          // Opposite of A on item01 (-10 vs 10, diff 20) & item02 (-10 vs 8, diff 18) -> 0%
          // Only 1 shared with B? No, shares item01 and item02 with A/B/C; let's test insufficient overlap separately below.
          [`r:item01:${D}`]: { v: -10, t: 2 },
          [`r:item02:${D}`]: { v: -10, t: 2 },
        },
      ],
    ]);

    const s = computeRoomStats(view, B);
    const pairAB = s.tasteMatches.find((m) => [m.a.pub, m.b.pub].includes(A) && [m.a.pub, m.b.pub].includes(B));
    const pairAC = s.tasteMatches.find((m) => [m.a.pub, m.b.pub].includes(A) && [m.a.pub, m.b.pub].includes(C));
    const pairAD = s.tasteMatches.find((m) => [m.a.pub, m.b.pub].includes(A) && [m.a.pub, m.b.pub].includes(D));

    expect(pairAB?.pct).toBe(100);
    expect(pairAB?.shared).toBe(2);
    // myPub (B) should be placed in `a` when involved
    expect(pairAB?.a.pub).toBe(B);
    expect(pairAC?.pct).toBe(83);
    expect(pairAD?.pct).toBe(0);
    // Sorted by pct desc
    expect(s.tasteMatches[0].pct).toBe(100);
    expect(s.tasteMatches[s.tasteMatches.length - 1].pct).toBe(0);
  });

  it("skips taste match when a pair shares fewer than 2 rated items", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex"), t: 1 },
          "i:item01": { v: item("Only Shared", "movie", 1000), t: 1 },
          "i:item02": { v: item("Only A", "movie", 2000), t: 1 },
          "i:item03": { v: item("Only B", "movie", 3000), t: 1 },
          [`r:item01:${A}`]: { v: 9, t: 2 },
          [`r:item02:${A}`]: { v: 7, t: 2 },
        },
      ],
      [
        B,
        {
          [`m:${B}`]: { v: member("Bea"), t: 1 },
          [`r:item01:${B}`]: { v: 9, t: 2 },
          [`r:item03:${B}`]: { v: 8, t: 2 },
        },
      ],
    ]);

    const s = computeRoomStats(view);
    expect(s.tasteMatches).toEqual([]);
  });

  it("computes awards and excludes left members", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex"), t: 1 },
          "i:it01": { v: item("One", "movie", 1000), t: 1 },
          "i:it02": { v: item("Two", "show", 2000), t: 1 },
          "i:it03": { v: item("Three", "book", 3000, "manga"), t: 1 },
          "i:it04": { v: item("Four", "movie", 4000), t: 1 },
          [`r:it01:${A}`]: { v: 11, t: 2 },
          [`r:it02:${A}`]: { v: 11, t: 2 },
          [`r:it03:${A}`]: { v: 8, t: 2 },
        },
      ],
      [
        B,
        {
          [`m:${B}`]: { v: member("Bea"), t: 1 },
          [`r:it01:${B}`]: { v: 2, t: 2 },
          [`r:it02:${B}`]: { v: 4, t: 2 },
          [`r:it03:${B}`]: { v: 3, t: 2 },
          [`r:it04:${B}`]: { v: 3, t: 2 },
        },
      ],
      [
        C,
        {
          // Left member has lowest avg (-10), most 11s if any, and should be excluded from awards and taste match
          [`m:${C}`]: { v: member("Ghost", 2, true), t: 5 },
          [`r:it01:${C}`]: { v: -10, t: 2 },
          [`r:it02:${C}`]: { v: -10, t: 2 },
          [`r:it03:${C}`]: { v: -10, t: 2 },
          [`r:it04:${C}`]: { v: -10, t: 2 },
        },
      ],
    ]);

    const s = computeRoomStats(view);
    expect(s.awards.hypeMachine?.member.pub).toBe(A);
    expect(s.awards.toughestCritic?.member.pub).toBe(B);
    expect(s.awards.mostElevens?.member.pub).toBe(A);
    expect(s.awards.mostElevens?.elevens).toBe(2);
    expect(s.awards.mostActive?.member.pub).toBe(B);
    expect(s.awards.mostActive?.count).toBe(4);
    expect(s.tasteMatches.every((m) => m.a.pub !== C && m.b.pub !== C)).toBe(true);
    expect(s.categoryCounts).toEqual([
      { cat: "movie", label: "Movie", count: 2 },
      { cat: "show", label: "Show", count: 1 },
      { cat: "manga", label: "Manga", count: 1 },
    ]);
  });

  it("picks mostControversial when spread >= 3 and ranks hallOfFame top 3 with tie-breakers", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex"), t: 1 },
          // avg 9.0, 2 ratings, older
          "i:old9": { v: item("Old 9", "movie", 1000), t: 1 },
          // avg 9.0, 2 ratings, newer -> beats Old 9
          "i:new9": { v: item("New 9", "movie", 2000), t: 1 },
          // avg 9.0, 3 ratings -> beats New 9 & Old 9
          "i:pop9": { v: item("Popular 9", "movie", 500), t: 1 },
          // avg 11.0, 1 rating -> #1 overall
          "i:top11": { v: item("Top 11", "anime", 3000), t: 1 },
          // small spread (2) -> not controversial
          "i:mild": { v: item("Mild", "movie", 4000), t: 1 },
          [`r:old9:${A}`]: { v: 10, t: 2 },
          [`r:new9:${A}`]: { v: 10, t: 2 },
          [`r:pop9:${A}`]: { v: 11, t: 2 },
          [`r:top11:${A}`]: { v: 11, t: 2 },
          [`r:mild:${A}`]: { v: 5, t: 2 },
        },
      ],
      [
        B,
        {
          [`m:${B}`]: { v: member("Bea"), t: 1 },
          [`r:old9:${B}`]: { v: 8, t: 2 },
          [`r:new9:${B}`]: { v: 8, t: 2 },
          [`r:pop9:${B}`]: { v: 11, t: 2 },
          [`r:mild:${B}`]: { v: 7, t: 2 },
        },
      ],
      [
        C,
        {
          [`m:${C}`]: { v: member("Cam"), t: 1 },
          // makes pop9 avg (11+11+5)/3 = 9.0, spread = 6
          [`r:pop9:${C}`]: { v: 5, t: 2 },
        },
      ],
    ]);

    const s = computeRoomStats(view);
    expect(s.hallOfFame.map((x) => x.id)).toEqual(["top11", "pop9", "new9"]);
    expect(s.mostControversial?.item.id).toBe("pop9");
    expect(s.mostControversial?.spread).toBe(6);
    expect(s.mostControversial?.min).toBe(5);
    expect(s.mostControversial?.max).toBe(11);
  });

  it("ignores spread < 3 for mostControversial", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex"), t: 1 },
          "i:mild": { v: item("Mild", "movie", 1000), t: 1 },
          [`r:mild:${A}`]: { v: 7, t: 2 },
        },
      ],
      [
        B,
        {
          [`m:${B}`]: { v: member("Bea"), t: 1 },
          [`r:mild:${B}`]: { v: 9, t: 2 },
        },
      ],
    ]);

    const s = computeRoomStats(view);
    expect(s.mostControversial).toBeNull();
  });
});
