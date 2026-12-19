import { describe, expect, it } from "vitest";
import { cleanValue, deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import { CATS, bumpProgress, type Cat, type Winner } from "../src/core/model";

const A = "a".repeat(64);
const B = "b".repeat(64);

const baseItem = (title: string, kind: "show" | "book" | "movie" = "show", by = A, at = 1000) => ({ title, kind, by, at });

function merge(docs: [string, Record<string, { v: unknown; t: number }>][]) {
  const win = new Map<string, Winner>();
  for (const [by, regs] of docs) for (const [k, r] of Object.entries(sanitizeRegs(regs, by))) putWinner(win, k, r.v, r.t, by);
  return deriveView(win);
}

describe("progress cleanValue + sanitizeRegs", () => {
  it("accepts valid progress values, trims, and clamps lengths", () => {
    expect(cleanValue("p:abcd1234", { at: "  S2 E5  " })).toEqual({ at: "S2 E5" });
    expect(cleanValue("p:abcd1234", { at: "Ch. 42", note: "  Great cliffhanger  " })).toEqual({
      at: "Ch. 42",
      note: "Great cliffhanger",
    });
    expect(cleanValue("p:abcd1234", { at: "Ep 1", note: "   " })).toEqual({ at: "Ep 1" });
    expect(cleanValue("p:abcd1234", { at: "", note: "Paused after the train scene" })).toEqual({
      at: "",
      note: "Paused after the train scene",
    });

    const long = cleanValue("p:abcd1234", { at: "x".repeat(60), note: "y".repeat(200) }) as { at: string; note: string };
    expect(long.at).toHaveLength(40);
    expect(long.note).toHaveLength(140);
  });

  it("allows null clearing and rejects malformed progress values", () => {
    expect(cleanValue("p:abcd1234", null)).toBeNull();

    for (const bad of [undefined, "S2 E5", 42, [], {}, { at: 5 }, { at: "" }, { at: "   " }, { at: "  ", note: "  " }]) {
      expect(cleanValue("p:abcd1234", bad)).toBeUndefined();
    }
  });

  it("allows any member to write or clear p:<id> and drops bad keys/values", () => {
    const outA = sanitizeRegs(
      {
        "p:abcd1234": { v: { at: "S1 E4", note: "Intro done" }, t: 10 },
        "p:bad": { v: { at: "S1 E1" }, t: 10 },
        "p:abcd1234!": { v: { at: "S1 E1" }, t: 10 },
        "p:efgh5678": { v: { at: "" }, t: 10 },
      },
      A,
    );
    expect(Object.keys(outA)).toEqual(["p:abcd1234"]);

    const outB = sanitizeRegs({ "p:abcd1234": { v: null, t: 20 } }, B);
    expect(outB["p:abcd1234"]).toEqual({ v: null, t: 20 });
  });
});

describe("progress deriveView", () => {
  it("attaches progress metadata on Item and emits progress activity (newest write wins)", () => {
    const a = {
      "i:abcd1234": { v: baseItem("Severance"), t: 100 },
      "s:abcd1234": { v: { st: "watching", at: 100, q: 100 }, t: 100 },
      "p:abcd1234": { v: { at: "S1 E3", note: "In the hallway" }, t: 200 },
    };
    const b = {
      "p:abcd1234": { v: { at: "S2 E5", note: "After the gala" }, t: 300 },
    };
    const view = merge([[A, a], [B, b]]);
    const it = view.byId.get("abcd1234")!;
    expect(it.progress).toEqual({ at: "S2 E5", note: "After the gala" });
    expect(it.progressBy).toBe(B);
    expect(it.progressAt).toBe(300);

    const act = view.activity.find((x) => x.type === "progress");
    expect(act).toMatchObject({
      key: "p:abcd1234",
      type: "progress",
      by: B,
      t: 300,
      itemId: "abcd1234",
      title: "Severance",
      progress: { at: "S2 E5", note: "After the gala" },
      text: "After the gala",
    });
  });

  it("clears progress and omits progress activity when null wins", () => {
    const a = {
      "i:abcd1234": { v: baseItem("Severance"), t: 100 },
      "p:abcd1234": { v: { at: "S1 E3" }, t: 200 },
    };
    const b = {
      "p:abcd1234": { v: null, t: 300 },
    };
    const view = merge([[A, a], [B, b]]);
    const it = view.byId.get("abcd1234")!;
    expect(it.progress).toBeUndefined();
    expect(it.progressBy).toBeUndefined();
    expect(it.progressAt).toBeUndefined();
    expect(view.activity.some((x) => x.type === "progress")).toBe(false);
  });
});

describe("bumpProgress", () => {
  it("carries seconds and minutes and keeps large chapter numbers exact", () => {
    expect(bumpProgress("0:59", "movie")).toBe("1:00");
    expect(bumpProgress("01:09:59", "video")).toBe("01:10:00");
    expect(bumpProgress("1:59:59", "movie")).toBe("2:00:00");
    expect(bumpProgress("9007199254740992", "book")).toBe("9007199254740993");
  });

  it("initializes defaults for every category and format", () => {
    const expected: Record<Cat, string> = {
      show: "S1 E1",
      anime: "S1 E1",
      manga: "Ch. 1",
      manhwa: "Ch. 1",
      manhua: "Ch. 1",
      comic: "Ch. 1",
      novel: "Ch. 1",
      lnovel: "Ch. 1",
      wnovel: "Ch. 1",
      book: "Ch. 1",
      movie: "0:00",
      video: "0:00",
      other: "0:00",
      game: "Part 1",
    };

    for (const cat of CATS) {
      expect(bumpProgress(undefined, cat)).toBe(expected[cat]);
      expect(bumpProgress("", cat)).toBe(expected[cat]);
      expect(bumpProgress("   ", cat)).toBe(expected[cat]);
    }
  });

  it("increments trailing numbers across common progress formats", () => {
    expect(bumpProgress("S2 E5", "show")).toBe("S2 E6");
    expect(bumpProgress("Ch. 42", "manga")).toBe("Ch. 43");
    expect(bumpProgress("Ep 1", "anime")).toBe("Ep 2");
    expect(bumpProgress("S01E05", "show")).toBe("S01E06");
    expect(bumpProgress("S01E09", "show")).toBe("S01E10");
    expect(bumpProgress("12", "book")).toBe("13");
    expect(bumpProgress("50%", "novel")).toBe("51%");
    expect(bumpProgress("  Part 9  ", "game")).toBe("Part 10");
    expect(bumpProgress("Prologue", "wnovel")).toBe("Prologue 2");
    expect(bumpProgress("a".repeat(39) + "9", "show")).toHaveLength(40);
  });
});
