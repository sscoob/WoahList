import { describe, expect, it } from "vitest";
import { deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import { normalizeTags, type Winner } from "../src/core/model";
import { exportRoomJson, exportRoomMarkdown } from "../src/core/export";
import { planImport } from "../src/core/import";

const a = "a".repeat(64);
const b = "b".repeat(64);
const title = { id: "item1", title: "Café Night", kind: "show" };
const site = { name: "Example", url: "https://example.org/" };
const backup = (items: unknown[], sites: unknown[] = []) => JSON.stringify({ version: 1, items, sites });
const empty = deriveView(new Map());

function room() {
  const win = new Map<string, Winner>();
  putWinner(win, "i:item1", { title: title.title, kind: title.kind, at: 1, by: a }, 1, a);
  return win;
}

describe("tags and crew votes", () => {
  it("normalizes before limiting distinct tags and keeps whole Unicode characters", () => {
    expect(normalizeTags(["  ", " Late   NIGHT ", "late-night", "🔥".repeat(24), "A", "B", "C", "D"]))
      .toEqual(["late-night", "🔥".repeat(20), "a", "b", "c"]);
    expect(normalizeTags(["x".repeat(21), "x".repeat(20) + "y"])).toEqual(["x".repeat(20)]);
  });

  it("defaults older items to empty, accepts either editor and allows clearing", () => {
    const win = room();
    expect(deriveView(win).items[0]).toMatchObject({ tags: [], votes: [] });
    for (const author of [a, b]) {
      const regs = sanitizeRegs({ "t:item1": { v: [" Cozy ", "cozy"], t: 5 } }, author);
      expect(regs["t:item1"].v).toEqual(["cozy"]);
      putWinner(win, "t:item1", regs["t:item1"].v, 5, author);
    }
    expect(deriveView(win).items[0].tags).toEqual(["cozy"]);
    putWinner(win, "t:item1", [], 6, a);
    expect(deriveView(win).items[0].tags).toEqual([]);
    for (const v of [null, "tag", [1], { tag: true }])
      expect(sanitizeRegs({ "t:item1": { v, t: 1 } }, a)).toEqual({});
  });

  it("rejects forged votes, forged removals, malformed keys and non-booleans", () => {
    for (const v of [true, false, null]) {
      const regs = { [`v:item1:${a}`]: { v, t: 1 } };
      expect(sanitizeRegs(regs, b)).toEqual({});
      expect(sanitizeRegs(regs, a)).toEqual(regs);
    }
    expect(sanitizeRegs({
      [`v:item1:${a}`]: { v: 1, t: 1 },
      [`v:i:${a}`]: { v: true, t: 1 },
      "v:item1": { v: true, t: 1 },
      [`t:item1:${a}`]: { v: [], t: 1 },
    }, a)).toEqual({});
  });

  it("counts each true vote once in sorted order, ignoring older writes", () => {
    const win = room();
    for (const author of [b, a, b]) putWinner(win, `v:item1:${author}`, true, 2, author);
    expect(deriveView(win).items[0].votes).toEqual([a, b]);
    putWinner(win, `v:item1:${a}`, false, 3, a);
    putWinner(win, `v:item1:${a}`, true, 1, a);
    expect(deriveView(win).items[0].votes).toEqual([b]);
    putWinner(win, `v:item1:${b}`, null, 4, b);
    expect(deriveView(win).items[0].votes).toEqual([]);
  });
});

describe("backup import", () => {
  it("round-trips export fields and excludes all personal writes", () => {
    const win = room();
    const fields = { title: "Read", kind: "book", fmt: "manga", year: 2010, poster: "https://example.org/a", url: "https://example.org/b", sub: "Author" };
    const progress = { at: "Ch. 2", note: "Next page" };
    putWinner(win, "i:book1", { ...fields, by: a, at: 2 }, 2, a);
    putWinner(win, "s:book1", { st: "watching", at: 3, q: 4 }, 3, a);
    putWinner(win, "t:book1", ["cozy", "short"], 4, b);
    putWinner(win, "p:book1", progress, 5, b);
    putWinner(win, "l:site1", site, 6, a);
    putWinner(win, `r:book1:${b}`, 9, 7, b);
    putWinner(win, `n:book1:${a}`, "hello", 8, a);
    putWinner(win, `v:book1:${a}`, true, 9, a);
    const view = deriveView(win);
    const raw = exportRoomJson(view);
    expect(JSON.parse(raw).items[1]).not.toHaveProperty("tags");
    expect(exportRoomMarkdown(view)).toContain("Tags: cozy, short");
    const plan = planImport(raw, empty);
    expect(plan.items[0]).toEqual({ ...fields, id: "book1", status: "watching", progress, tags: ["cozy", "short"] });
    expect(plan.sites).toEqual([site]);
    expect(planImport(raw, view)).toEqual({ total: 2, items: [], sites: [] });
  });

  it("keeps remakes in a backup while merging near-identical release years", () => {
    const plan = planImport(backup([1984, 2021, 2022].map((year) => ({
      id: "dune" + year, title: "Dune", kind: "movie", year,
    }))), empty);
    expect(plan.items.map((i) => i.year)).toEqual([1984, 2021]);
  });

  it("skips exact ids, matching titles and duplicates within the file, keeping adaptations", () => {
    const plan = planImport(backup([
      { ...title, title: "Changed", kind: "game" },
      { ...title, id: "item2", title: "CAFE   night!", kind: "anime" },
      { ...title, id: "item3", kind: "book" },
      { ...title, id: "item4", kind: "book", fmt: "novel" },
      { ...title, id: "item3", title: "Another title" },
    ]), deriveView(room()));
    expect(plan.total).toBe(5);
    expect(plan.items.map((i) => i.id)).toEqual(["item3"]);
  });

  it("cleans optional fields, bad links, tags and duplicate sites", () => {
    const raw = backup([{ ...title, status: "soon", fmt: "manga", poster: "http://example.org", url: "javascript:alert(1)",
      progress: { at: 3 }, year: 3000, tags: [" High   Energy ", 3, "high-energy"], site }],
      [site, { ...site, url: "file:///bad" }, { ...site, name: "Other" }, null]);
    const plan = planImport(raw, empty);
    expect(plan.items[0]).toEqual({ ...title, status: "backlog", tags: ["high-energy"] });
    expect(plan.sites).toEqual([site]);
  });

  it("accepts old exports without progress or tags and empty lists", () => {
    expect(planImport(backup([title]), empty).items[0]).toMatchObject({ tags: [], status: "backlog" });
    expect(planImport(exportRoomJson(empty), empty)).toEqual({ total: 0, items: [], sites: [] });
  });

  it("rejects unreadable files, unknown versions and malformed titles before any write", () => {
    expect(() => planImport("{", empty)).toThrow(/valid JSON/);
    for (const raw of ["null", "[]", "{}", '{"version":2,"items":[]}', '{"version":1,"items":{}}', '{"version":1,"items":[],"sites":1}'])
      expect(() => planImport(raw, empty)).toThrow(/WoahList/);
    for (const entry of [null, [], {}, { ...title, title: " " }, { ...title, kind: "unknown" }, { ...title, id: "bad:id" }])
      expect(() => planImport(backup([title, entry]), empty)).toThrow(/Title 2/);
  });
});
