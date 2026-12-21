import { describe, expect, it } from "vitest";
import { cleanItemFields, deriveView, putWinner, sanitizeRegs, shelfItems } from "../src/core/crdt";
import { exportRoomJson, exportRoomMarkdown } from "../src/core/export";
import { planImport } from "../src/core/import";
import { BUCKET_CATS, SHELF_STATUS_INFO, STATUSES, bumpProgress, shelfOf, type Status, type Winner } from "../src/core/model";
import { TOGETHER, channelFor, isBoardChannel, shelfOfChannel, statusOfChannel } from "../src/core/store";

const PUB = "a".repeat(64);
const PUB2 = "b".repeat(64);

function makeView() {
  const win = new Map<string, Winner>();
  let t = 1000;
  const set = (key: string, v: unknown, by = PUB) => putWinner(win, key, v, ++t, by);
  set("meta", { name: "Crew", icon: "🍿", color: 0 });
  set("m:" + PUB, { name: "Alice", color: 0, since: 1 });
  set("m:" + PUB2, { name: "Bob", color: 1, since: 1 });

  // Watchlist movie
  set("i:mov1", { title: "Japan", kind: "movie", year: 2024, by: PUB, at: 10 });
  set("s:mov1", { st: "next", at: 10, q: 10 });

  // Readlist manga
  set("i:man1", { title: "Frieren", kind: "book", fmt: "manga", by: PUB, at: 11 });
  set("s:man1", { st: "next", at: 11, q: 11 });

  // Bucketlist goals across all 4 statuses (including one with same title as the movie!)
  set("i:bkt1", { title: "Japan", kind: "other", bucket: true, bcat: "travel", sub: "Kyoto & Tokyo", url: "https://maps.google.com", by: PUB, at: 12 });
  set("s:bkt1", { st: "next", at: 12, q: 12 });
  set("v:bkt1:" + PUB, true, PUB);
  set("v:bkt1:" + PUB2, true, PUB2);
  set("t:bkt1", ["dream", "summer"]);

  set("i:bkt2", { title: "Night road trip", kind: "other", bucket: true, bcat: "adventure", by: PUB, at: 13 });
  set("s:bkt2", { st: "watching", at: 13, q: 13 });
  set("p:bkt2", { at: "Step 2", note: "Car rented" });

  set("i:bkt3", { title: "Try authentic ramen", kind: "other", bucket: true, bcat: "food", by: PUB, at: 14 });
  set("s:bkt3", { st: "backlog", at: 14, q: 14 });

  set("i:bkt4", { title: "Watch sunrise on a mountain", kind: "other", bucket: true, bcat: "milestone", by: PUB, at: 15 });
  set("s:bkt4", { st: "done", at: 15, q: 15 });
  set("r:bkt4:" + PUB, 11, PUB);

  return deriveView(win);
}

describe("Bucketlist shelf & CRDT compatibility", () => {
  it("routes bucket items into bucketByStatus while keeping kind backwards-compatible", () => {
    const view = makeView();
    expect(view.watchByStatus.next.map((i) => i.id)).toEqual(["mov1"]);
    expect(view.readByStatus.next.map((i) => i.id)).toEqual(["man1"]);
    expect(shelfItems(view, "bucket").next.map((i) => i.id)).toEqual(["bkt1"]);
    expect(shelfItems(view, "bucket").watching.map((i) => i.id)).toEqual(["bkt2"]);
    expect(shelfItems(view, "bucket").backlog.map((i) => i.id)).toEqual(["bkt3"]);
    expect(shelfItems(view, "bucket").done.map((i) => i.id)).toEqual(["bkt4"]);
    expect(view.byId.get("bkt1")?.kind).toBe("other");
    expect(shelfOf(view.byId.get("bkt1")!)).toBe("bucket");
    expect(view.byId.get("bkt1")?.votes).toEqual([PUB, PUB2]);
  });

  it("validates bucket & bcat strictly and strips invalid or non-bucket bcat", () => {
    const clean = cleanItemFields({ title: "Skydive", kind: "other", bucket: true, bcat: "adventure" });
    expect(clean).toEqual({ title: "Skydive", kind: "other", bucket: true, bcat: "adventure" });

    const badCat = cleanItemFields({ title: "Skydive", kind: "other", bucket: true, bcat: "invalid" });
    expect(badCat).toEqual({ title: "Skydive", kind: "other", bucket: true });

    const nonBucket = cleanItemFields({ title: "Movie", kind: "movie", bcat: "travel" });
    expect(nonBucket).toEqual({ title: "Movie", kind: "movie" });

    const regs = sanitizeRegs(
      {
        "i:b1234": { v: { title: "Surfing", kind: "other", bucket: true, bcat: "skill", by: PUB, at: 100 }, t: 100 },
      },
      PUB,
    );
    expect(regs["i:b1234"]?.v).toMatchObject({ title: "Surfing", kind: "other", bucket: true, bcat: "skill" });
    expect(BUCKET_CATS).toContain("skill");
  });

  it("maps bucket channels, shelf helpers, labels and progress defaults cleanly", () => {
    for (const st of STATUSES) {
      const ch = channelFor("bucket", st);
      expect(ch).toBe(`bucket-${st}`);
      expect(isBoardChannel(ch)).toBe(true);
      expect(shelfOfChannel(ch)).toBe("bucket");
      expect(statusOfChannel(ch)).toBe(st);
    }
    for (const ch of TOGETHER) {
      expect(isBoardChannel(ch)).toBe(false);
    }
    expect(isBoardChannel("bucket-live")).toBe(false);
    expect(STATUSES.map((s: Status) => SHELF_STATUS_INFO.bucket[s].label)).toEqual([
      "Up Next",
      "In Progress",
      "Someday",
      "Checked Off",
    ]);
    expect(bumpProgress(undefined, "other", true)).toBe("Step 1");
    expect(bumpProgress("Step 2", "other", true)).toBe("Step 3");
  });

  it("exports Bucketlist with Markdown checkboxes and round-trips JSON without colliding with Watchlist titles", () => {
    const view = makeView();
    const md = exportRoomMarkdown(view);
    const [, bucketSection] = md.split("## Bucketlist\n");
    expect(bucketSection).toBeTruthy();
    expect(bucketSection).toContain("### Up Next (1)");
    expect(bucketSection).toContain("- [ ] [**Japan**](https://maps.google.com) (Travel · Kyoto & Tokyo)");
    expect(bucketSection).toContain("### Checked Off (1)");
    expect(bucketSection).toContain("- [x] **Watch sunrise on a mountain** (Milestone)");

    const json = exportRoomJson(view);
    expect(JSON.parse(json).version).toBe(1);

    // Import into an empty room: both "Japan" (movie) and "Japan" (bucket) must be preserved!
    const imported = planImport(json, deriveView(new Map()));
    expect(imported.items).toHaveLength(6);
    const japanItems = imported.items.filter((i) => i.title === "Japan");
    expect(japanItems).toHaveLength(2);
    expect(japanItems.some((i) => i.bucket === true && i.bcat === "travel")).toBe(true);
    expect(japanItems.some((i) => !i.bucket && i.kind === "movie")).toBe(true);

    // Re-importing into the same room skips all 6 duplicates cleanly.
    const dupPlan = planImport(json, view);
    expect(dupPlan.items).toHaveLength(0);
  });
});
