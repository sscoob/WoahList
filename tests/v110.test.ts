import { describe, expect, it } from "vitest";
import { deriveView, type RoomView } from "../src/core/crdt";
import { neighborIds, quickSearchItems } from "../src/core/board";
import type { Winner } from "../src/core/model";

function makeView(): RoomView {
  const win = new Map<string, Winner>([
    ["m:p1", { v: { name: "Alex", color: 0, since: 1 }, t: 1, by: "p1" }],
    ["i:m1", { v: { title: "Inception", kind: "movie", year: 2010, by: "p1", at: 100 }, t: 100, by: "p1" }],
    ["s:m1", { v: { st: "done", at: 200, q: 100 }, t: 200, by: "p1" }],
    ["t:m1", { v: ["hype", "late-night"], t: 205, by: "p1" }],
    ["i:r1", { v: { title: "Solo Leveling", kind: "book", fmt: "manhwa", year: 2018, by: "p1", at: 110 }, t: 110, by: "p1" }],
    ["s:r1", { v: { st: "watching", at: 300, q: 110 }, t: 300, by: "p1" }],
    ["i:b1", { v: { title: "Try ramen in Tokyo", kind: "other", bucket: true, bcat: "food", sub: "Shinjuku, Japan", by: "p1", at: 120 }, t: 120, by: "p1" }],
    ["s:b1", { v: { st: "next", at: 250, q: 120 }, t: 250, by: "p1" }],
  ]);
  return deriveView(win);
}

describe("neighborIds (ItemSheet prev/next stepping)", () => {
  it("resolves prev and next across active items", () => {
    const ids = ["a", "b", "c"];
    expect(neighborIds(ids, "b", () => true)).toEqual({ list: ["a", "b", "c"], index: 1, prev: "a", next: "c" });
    expect(neighborIds(ids, "a", () => true)).toEqual({ list: ["a", "b", "c"], index: 0, prev: null, next: "b" });
    expect(neighborIds(ids, "c", () => true)).toEqual({ list: ["a", "b", "c"], index: 2, prev: "b", next: null });
  });

  it("drops removed and duplicate IDs cleanly", () => {
    const exists = (id: string) => id !== "gone";
    expect(neighborIds(["a", "gone", "b", "a", "c"], "b", exists)).toEqual({
      list: ["a", "b", "c"],
      index: 1,
      prev: "a",
      next: "c",
    });
  });

  it("returns empty when fewer than 2 valid items remain", () => {
    expect(neighborIds(["a", "gone"], "a", (id) => id === "a")).toEqual({ list: [], index: -1, prev: null, next: null });
    expect(neighborIds(undefined, "a", () => true)).toEqual({ list: [], index: -1, prev: null, next: null });
  });
});

describe("quickSearchItems (Quick Jump across all 3 shelves)", () => {
  it("prioritizes active watching/next items when query is empty", () => {
    const view = makeView();
    const res = quickSearchItems(view, "");
    expect(res.map((i) => i.id)).toEqual(["r1", "b1", "m1"]);
  });

  it("matches across title, tags, place/subtitle, bucket category, media type, and year", () => {
    const view = makeView();
    expect(quickSearchItems(view, "incep").map((i) => i.id)).toEqual(["m1"]);
    expect(quickSearchItems(view, "late night").map((i) => i.id)).toEqual(["m1"]);
    expect(quickSearchItems(view, "shinjuku").map((i) => i.id)).toEqual(["b1"]);
    expect(quickSearchItems(view, "food").map((i) => i.id)).toEqual(["b1"]);
    expect(quickSearchItems(view, "manhwa").map((i) => i.id)).toEqual(["r1"]);
    expect(quickSearchItems(view, "2010").map((i) => i.id)).toEqual(["m1"]);
  });

  it("supports multi-word queries across shelf, category, year, status, and hot takes", () => {
    const win = new Map<string, Winner>([
      ["m:p1", { v: { name: "Alex", color: 0, since: 1 }, t: 1, by: "p1" }],
      ["i:m1", { v: { title: "Inception", kind: "movie", year: 2010, by: "p1", at: 100 }, t: 100, by: "p1" }],
      ["s:m1", { v: { st: "done", at: 200, q: 100 }, t: 200, by: "p1" }],
      ["n:m1:p1", { v: "Mind bending ending", t: 210, by: "p1" }],
      ["i:r1", { v: { title: "Solo Leveling", kind: "book", fmt: "manhwa", year: 2018, by: "p1", at: 110 }, t: 110, by: "p1" }],
      ["s:r1", { v: { st: "watching", at: 300, q: 110 }, t: 300, by: "p1" }],
      ["i:b1", { v: { title: "Try ramen in Tokyo", kind: "other", bucket: true, bcat: "food", sub: "Shinjuku", by: "p1", at: 120 }, t: 120, by: "p1" }],
      ["s:b1", { v: { st: "next", at: 250, q: 120 }, t: 250, by: "p1" }],
    ]);
    const view = deriveView(win);
    expect(quickSearchItems(view, "movie 2010").map((i) => i.id)).toEqual(["m1"]);
    expect(quickSearchItems(view, "bucket food").map((i) => i.id)).toEqual(["b1"]);
    expect(quickSearchItems(view, "readlist reading").map((i) => i.id)).toEqual(["r1"]);
    expect(quickSearchItems(view, "mind bending").map((i) => i.id)).toEqual(["m1"]);
    expect(quickSearchItems(view, "movie 2018")).toEqual([]);
  });

  it("ranks exact and prefix title matches ahead of substring matches", () => {
    const win = new Map<string, Winner>([
      ["i:a", { v: { title: "The Solo Quest", kind: "movie", by: "p1", at: 300 }, t: 300, by: "p1" }],
      ["s:a", { v: { st: "next", at: 300, q: 300 }, t: 300, by: "p1" }],
      ["i:b", { v: { title: "Solo Leveling", kind: "book", fmt: "manhwa", by: "p1", at: 100 }, t: 100, by: "p1" }],
      ["s:b", { v: { st: "backlog", at: 100, q: 100 }, t: 100, by: "p1" }],
    ]);
    const res = quickSearchItems(deriveView(win), "solo");
    expect(res.map((i) => i.id)).toEqual(["b", "a"]);
  });
});
