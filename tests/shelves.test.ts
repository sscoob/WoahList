import { describe, expect, it } from "vitest";
import { computeNextOrder, deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import { exportRoomJson, exportRoomMarkdown } from "../src/core/export";
import { planImport } from "../src/core/import";
import { CATS, FMTS, SHELF_STATUS_INFO, STATUSES, shelfOf, splitCat, type Regs, type Winner } from "../src/core/model";
import { channelFor, isBoardChannel, shelfOfChannel, statusOfChannel, TOGETHER } from "../src/core/store";

const pub = "a".repeat(64);
function mixedRoom() {
  const regs: Regs = {};
  for (const [i, st] of STATUSES.entries()) {
    for (const [j, cat] of (["movie", "book", "anime", "manga"] as const).entries()) {
      const id = cat + i;
      regs["i:" + id] = { v: { title: id, ...splitCat(cat), by: pub, at: 10 }, t: 10 };
      regs["s:" + id] = { v: { st, at: 5000 + j, q: j }, t: 5000 + j };
    }
  }
  regs["p:manga1"] = { v: { at: "Ch. 8" }, t: 6000 };
  regs["d:book3"] = { v: true, t: 7000 };
  const win = new Map<string, Winner>();
  for (const [k, r] of Object.entries(sanitizeRegs(regs, pub))) putWinner(win, k, r.v, r.t, pub);
  return deriveView(win);
}

describe("Watchlist and Readlist", () => {
  it("covers every reading format, plain books, and all non-reading types", () => {
    for (const cat of CATS) {
      const reading = ["book", ...FMTS].includes(cat);
      expect(shelfOf(splitCat(cat))).toBe(reading ? "read" : "watch");
    }
    expect(shelfOf({ kind: "anime", fmt: "manga" })).toBe("watch");
  });

  it("partitions each sorted status without duplicating items or losing the combined view", () => {
    const v = mixedRoom();
    for (const st of STATUSES) {
      expect(v.watchByStatus[st]).toEqual(v.byStatus[st].filter((i) => i.kind !== "book"));
      expect(v.readByStatus[st]).toEqual(v.byStatus[st].filter((i) => i.kind === "book"));
    }
    expect(v.byStatus.next.map((i) => i.id)).toEqual(["movie0", "book0", "anime0", "manga0"]);
    expect(v.readByStatus.watching.map((i) => i.id)).toEqual(["manga1", "book1"]);
    expect(v.readByStatus.done.map((i) => i.id)).toEqual(["manga3"]);
    expect(v.activity.find((a) => a.key === "s:book3")).toMatchObject({ shelf: "read", status: "done" });
    expect(v.readByStatus.watching[0]).toBe(v.byId.get("manga1"));
  });

  it("ignores stale drags and drops back into the same slot", () => {
    const queue = [{ id: "one", q: 1 }, { id: "two", q: 2 }];
    expect(computeNextOrder(queue, "gone", null)).toEqual([]);
    expect(computeNextOrder(queue, "one", "two")).toEqual([]);
    expect(computeNextOrder(queue, "two", null)).toEqual([]);
  });

  it("round trips all eight board channels and falls back to Watchlist from Together", () => {
    for (const shelf of ["watch", "read"] as const) {
      for (const st of STATUSES) {
        const ch = channelFor(shelf, st);
        expect(ch).toBe(shelf === "read" ? "read-" + st : st);
        expect(isBoardChannel(ch)).toBe(true);
        expect(shelfOfChannel(ch)).toBe(shelf);
        expect(statusOfChannel(ch)).toBe(st);
      }
    }
    for (const ch of TOGETHER) {
      expect(isBoardChannel(ch)).toBe(false);
      expect(shelfOfChannel(ch)).toBe("watch");
      expect(statusOfChannel(ch)).toBe("next");
    }
    expect(isBoardChannel("read-live")).toBe(false);
    expect(isBoardChannel("read-read-next")).toBe(false);
    expect(STATUSES.map((s) => SHELF_STATUS_INFO.read[s].label)).toEqual(["Next Up", "Reading", "Not Read", "Finished"]);
  });

  it("splits Markdown and keeps the v1 backup readable with both queues and progress", () => {
    const v = mixedRoom();
    const [watch, read] = exportRoomMarkdown(v).split("## Readlist\n");
    expect(watch).toContain("## Watchlist\n");
    expect(watch).toContain("### Watching (2)");
    expect(watch).toContain("### Not Watched (2)");
    expect(watch).not.toContain("manga");
    expect(read).toContain("### Reading (2)");
    expect(read).toContain("### Not Read (2)");
    expect(read).toContain("Progress: Ch. 8");
    expect(read).not.toContain("movie");
    const json = exportRoomJson(v);
    expect(JSON.parse(json).version).toBe(1);
    const imported = planImport(json, deriveView(new Map()));
    expect(imported.items).toHaveLength(v.items.length);
    expect(imported.items.find((i) => i.id === "manga1")).toMatchObject({
      kind: "book", fmt: "manga", status: "watching", progress: { at: "Ch. 8" },
    });
    expect(imported.items.filter((i) => i.status === "next").map((i) => i.id)).toEqual(v.byStatus.next.map((i) => i.id));
  });
});
