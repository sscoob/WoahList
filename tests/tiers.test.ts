import { describe, expect, it } from "vitest";
import { cleanValue, deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import { metaColorOf, type Fmt, type Kind, type Status, type Winner } from "../src/core/model";
import { isTierChannel, shelfOfChannel, tierChannelFor } from "../src/core/store";
import { buildTierList, tierFor } from "../src/core/tiers";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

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

describe("tierFor", () => {
  it("maps the full -10..11 scale cleanly into WOAH..F tiers", () => {
    expect(tierFor(11)).toBe("woah");
    expect(tierFor(10.96)).toBe("woah");
    expect(tierFor(10.5)).toBe("s");
    expect(tierFor(9.5)).toBe("s");
    expect(tierFor(9.4)).toBe("a");
    expect(tierFor(7.5)).toBe("a");
    expect(tierFor(7.4)).toBe("b");
    expect(tierFor(5.0)).toBe("b");
    expect(tierFor(4.9)).toBe("c");
    expect(tierFor(2.0)).toBe("c");
    expect(tierFor(1.9)).toBe("d");
    expect(tierFor(0)).toBe("d");
    expect(tierFor(-2)).toBe("d");
    expect(tierFor(-2.1)).toBe("f");
    expect(tierFor(-10)).toBe("f");
  });
});

describe("buildTierList", () => {
  it("handles an empty or unrated room", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex", 0), t: 1 },
          "i:unr1": { v: item("Unrated Movie", "movie", 1000), t: 1 },
          "s:unr1": { v: status("next", 1000), t: 1 },
        },
      ],
    ]);
    const res = buildTierList(view);
    expect(res.rows).toEqual([]);
    expect(res.total).toBe(0);
    expect(res.shelves).toEqual([]);
    expect(res.raters).toEqual([]);
    expect(res.orderedIds).toEqual([]);
  });

  it("groups crew averages into tiers, filters by shelf and member, and excludes left members from raters", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex", 0), t: 1 },
          "i:m111": { v: item("Spirited Away", "anime", 1000), t: 1 },
          "s:m111": { v: status("done", 1000), t: 1 },
          [`r:m111:${A}`]: { v: 11, t: 2 },
          "i:m222": { v: item("Good Flick", "movie", 1100), t: 1 },
          "s:m222": { v: status("done", 1100), t: 1 },
          [`r:m222:${A}`]: { v: 8, t: 2 },
          "i:r111": { v: item("Vagabond", "book", 1200, "manga"), t: 1 },
          "s:r111": { v: status("done", 1200), t: 1 },
          [`r:r111:${A}`]: { v: 10, t: 2 },
          "i:b111": { v: { ...item("Bad Trip", "other", 1300), bucket: true }, t: 1 },
          "s:b111": { v: status("done", 1300), t: 1 },
          [`r:b111:${A}`]: { v: -6, t: 2 },
        },
      ],
      [
        B,
        {
          [`m:${B}`]: { v: member("Bea", 2), t: 1 },
          [`r:m111:${B}`]: { v: 11, t: 3 },
          [`r:m222:${B}`]: { v: 4, t: 3 },
        },
      ],
      [
        C,
        {
          [`m:${C}`]: { v: member("Ghost", 4, true), t: 1 },
          [`r:m222:${C}`]: { v: 6, t: 4 },
        },
      ],
    ]);

    const crew = buildTierList(view);
    expect(crew.total).toBe(4);
    expect(crew.shelves).toEqual(["watch", "read", "bucket"]);
    expect(crew.raters.map((r) => [r.member.name, r.count])).toEqual([
      ["Alex", 4],
      ["Bea", 2],
    ]);
    expect(crew.rows.map((r) => [r.tier.key, r.items.map((x) => x.item.id)])).toEqual([
      ["woah", ["m111"]],
      ["s", ["r111"]],
      ["b", ["m222"]], // avg (8+4+6)/3 = 6 -> B
      ["f", ["b111"]],
    ]);
    expect(crew.orderedIds).toEqual(["m111", "r111", "m222", "b111"]);

    // Shelf filter
    const readOnly = buildTierList(view, { shelf: "read" });
    expect(readOnly.total).toBe(1);
    expect(readOnly.rows.map((r) => r.tier.key)).toEqual(["s"]);
    expect(readOnly.shelves).toEqual(["watch", "read", "bucket"]);

    // Member filter (Bea only rated Watchlist titles)
    const bea = buildTierList(view, { member: B });
    expect(bea.total).toBe(2);
    expect(bea.shelves).toEqual(["watch"]);
    expect(bea.rows.map((r) => [r.tier.key, r.items.map((x) => [x.item.id, x.score, x.count])])).toEqual([
      ["woah", [["m111", 11, 1]]],
      ["c", [["m222", 4, 1]]],
    ]);
  });

  it("sorts ties within a tier by higher score, then rating count, then newest", () => {
    const view = buildRoom([
      [
        A,
        {
          [`m:${A}`]: { v: member("Alex", 0), t: 1 },
          "i:old1": { v: item("Alpha", "movie", 1000), t: 1 },
          "s:old1": { v: status("done", 1000), t: 1 },
          [`r:old1:${A}`]: { v: 8, t: 2 },
          "i:new1": { v: item("Beta", "movie", 2000), t: 1 },
          "s:new1": { v: status("done", 2000), t: 1 },
          [`r:new1:${A}`]: { v: 8, t: 2 },
          "i:hi01": { v: item("Gamma", "movie", 500), t: 1 },
          "s:hi01": { v: status("done", 500), t: 1 },
          [`r:hi01:${A}`]: { v: 9, t: 2 },
        },
      ],
      [
        B,
        {
          [`m:${B}`]: { v: member("Bea", 1), t: 1 },
          [`r:old1:${B}`]: { v: 8, t: 3 },
        },
      ],
    ]);

    const res = buildTierList(view);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].tier.key).toBe("a");
    // hi01 (9.0) > old1 (8.0, 2 ratings) > new1 (8.0, 1 rating)
    expect(res.rows[0].items.map((e) => e.item.id)).toEqual(["hi01", "old1", "new1"]);
  });

  it("maps Watchlist and Readlist tier channels cleanly and validates rich list Meta customization", () => {
    expect(tierChannelFor("watch")).toBe("tiers");
    expect(tierChannelFor("read")).toBe("read-tiers");
    expect(isTierChannel("tiers")).toBe(true);
    expect(isTierChannel("read-tiers")).toBe(true);
    expect(isTierChannel("next")).toBe(false);
    expect(shelfOfChannel("tiers")).toBe("watch");
    expect(shelfOfChannel("read-tiers")).toBe("read");

    expect(
      cleanValue("meta", {
        name: "Our List",
        icon: "🌊",
        color: 4,
        desc: "Late night watches",
        bg: "#38BDF8",
        fx: "bounce",
        shape: "glow",
        banner: "aurora",
      }),
    ).toEqual({
      name: "Our List",
      icon: "🌊",
      color: 4,
      desc: "Late night watches",
      bg: "#38bdf8",
      fx: "bounce",
      shape: "glow",
      banner: "aurora",
    });

    // Strips invalid optional style fields and default values while preserving valid base meta
    expect(
      cleanValue("meta", {
        name: "Safe List",
        icon: "🍿",
        color: 0,
        bg: "javascript:alert(1)",
        fx: "explode",
        shape: "triangle",
        banner: "none",
      }),
    ).toEqual({ name: "Safe List", icon: "🍿", color: 0 });
    expect(metaColorOf({ color: 0, bg: "#38bdf8" })).toBe("#38bdf8");
    expect(metaColorOf({ color: 0 })).toBe("#ffc53d");
  });
});
