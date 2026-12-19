import { describe, expect, it } from "vitest";
import { activeParty, countdownText, PARTY_TTL_MS, type PartyPing } from "../src/core/party";
import { exportRoomJson, exportRoomMarkdown } from "../src/core/export";
import { deriveView, putWinner, sanitizeRegs } from "../src/core/crdt";
import type { Winner } from "../src/core/model";
import type { Presence } from "../src/core/store";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

function buildRoom() {
  const win = new Map<string, Winner>();
  const docs: [string, Record<string, { v: unknown; t: number }>][] = [
    [
      A,
      {
        meta: { v: { name: "Friday Night", icon: "🍿", color: 0 }, t: 10 },
        [`m:${A}`]: { v: { name: "Alex", color: 0, since: 10 }, t: 10 },
        "i:item1": { v: { title: "Dune", kind: "movie", year: 2021, url: "https://example.com/dune", by: A, at: 100 }, t: 100 },
        "s:item1": { v: { st: "next", at: 100, q: 1 }, t: 100 },
        "i:item2": { v: { title: "Severance", kind: "show", year: 2022, by: A, at: 200 }, t: 200 },
        "s:item2": { v: { st: "watching", at: 200, q: 2 }, t: 200 },
        "i:item3": { v: { title: "Spirited Away", kind: "anime", year: 2001, by: A, at: 300 }, t: 300 },
        "s:item3": { v: { st: "done", at: 300, q: 3 }, t: 300 },
        [`r:item3:${A}`]: { v: 11, t: 310 },
        [`n:item3:${A}`]: { v: "Timeless masterpiece", t: 311 },
        "l:site1": { v: { name: "Netflix", url: "https://netflix.com" }, t: 50 },
      },
    ],
    [
      B,
      {
        [`m:${B}`]: { v: { name: "Sam", color: 3, since: 20 }, t: 20 },
        [`r:item3:${B}`]: { v: 9, t: 320 },
        [`n:item3:${B}`]: { v: "Gorgeous animation", t: 321 },
        "i:item4": { v: { title: "Oldboy", kind: "movie", year: 2003, by: B, at: 400 }, t: 400 },
        "s:item4": { v: { st: "backlog", at: 400, q: 4 }, t: 400 },
      },
    ],
  ];
  for (const [by, regs] of docs) {
    for (const [k, r] of Object.entries(sanitizeRegs(regs, by))) {
      putWinner(win, k, r.v, r.t, by);
    }
  }
  return deriveView(win);
}

describe("countdownText", () => {
  const now = 1_000_000;

  it("formats future, current, and past start times", () => {
    expect(countdownText(now + 5 * 60_000, now)).toBe("in 5m");
    expect(countdownText(now + 15 * 60_000, now)).toBe("in 15m");
    expect(countdownText(now, now)).toBe("starting now");
    expect(countdownText(now + 20_000, now)).toBe("starting now");
    expect(countdownText(now - 20_000, now)).toBe("starting now");
    expect(countdownText(now - 2 * 60_000, now)).toBe("started 2m ago");
  });
});

describe("activeParty", () => {
  const now = 10_000_000;

  it("picks the newest unexpired party across myParty and presence", () => {
    const older: PartyPing = { id: "party1", title: "Old Movie", startAt: now + 5 * 60_000, by: B, at: now - 20_000 };
    const newer: PartyPing = { id: "party2", title: "Dune", itemId: "item1", startAt: now + 5 * 60_000, by: A, at: now - 5_000 };
    const presence: Record<string, Presence> = {
      [B]: { at: now, party: older },
    };
    const res = activeParty(presence, newer, newer.id, A, now);
    expect(res).not.toBeNull();
    expect(res!.party.id).toBe("party2");
    expect(res!.by).toBe(A);
    expect(res!.countdown).toBe("in 5m");
  });

  it("expires parties 15 minutes after startAt", () => {
    const expired: PartyPing = { id: "partyexp", title: "Dune", startAt: now - PARTY_TTL_MS, by: A, at: now - 20 * 60_000 };
    const almostExpired: PartyPing = { id: "partyok", title: "Dune", startAt: now - PARTY_TTL_MS + 1, by: A, at: now - 20 * 60_000 };
    expect(activeParty({ [A]: { at: now, party: expired } }, null, null, B, now)).toBeNull();
    expect(activeParty({ [A]: { at: now, party: almostExpired } }, null, null, B, now)).not.toBeNull();
  });

  it("ignores parties from offline peers", () => {
    const ping: PartyPing = { id: "partyoff", title: "Dune", startAt: now + 5 * 60_000, by: A, at: now };
    const presence: Record<string, Presence> = {
      [A]: { at: now, off: true, party: ping },
    };
    expect(activeParty(presence, null, null, B, now)).toBeNull();
    const stale = { at: now - 150_000, party: ping, ready: ping.id };
    expect(activeParty({ [A]: stale }, null, null, B, now)).toBeNull();
    expect(activeParty({ [B]: stale }, ping, null, A, now)?.readyPubs).toEqual([A]);
  });

  it("automatically includes the host and deduplicates readyPubs", () => {
    const ping: PartyPing = { id: "partydup", title: "Dune", startAt: now + 5 * 60_000, by: A, at: now };
    const presence: Record<string, Presence> = {
      [A]: { at: now, party: ping, ready: "partydup" },
      [B]: { at: now, ready: "partydup" },
      [C]: { at: now, ready: "otherparty" },
    };
    const res = activeParty(presence, ping, "partydup", A, now);
    expect(res!.readyPubs).toEqual([A, B]);

    const asGuest = activeParty(presence, null, "partydup", C, now);
    expect(asGuest!.readyPubs).toEqual([A, C, B]);
  });
});

describe("list export", () => {
  it("exports clean human-readable Markdown grouped by status with ratings and hot takes", () => {
    const md = exportRoomMarkdown(buildRoom());
    expect(md).toContain("# 🍿 Friday Night");
    expect(md).toContain("4 titles · 2 members");
    expect(md).toContain("## Next Up (1)");
    expect(md).toContain("- [**Dune**](https://example.com/dune) (Movie · 2021)");
    expect(md).toContain("## Watching (1)");
    expect(md).toContain("- **Severance** (Show · 2022)");
    expect(md).toContain("## Not Watched (1)");
    expect(md).toContain("- **Oldboy** (Movie · 2003)");
    expect(md).toContain("## Finished (1)");
    expect(md).toContain("- **Spirited Away** (Anime · 2001) — 10/10 (Perfect)");
    expect(md).toContain('  - Alex: 11/10 (WOAH) — "Timeless masterpiece"');
    expect(md).toContain('  - Sam: 9/10 (Great) — "Gorgeous animation"');
  });

  it("exports structured JSON backup", () => {
    const raw = exportRoomJson(buildRoom());
    const parsed = JSON.parse(raw) as {
      version: number;
      meta: { name: string; icon: string };
      members: { name: string }[];
      sites: { name: string; url: string }[];
      items: { id: string; title: string; status: string; avgRating: number | null; ratings: Record<string, { value: number }>; takes: Record<string, { text: string }> }[];
    };
    expect(parsed.version).toBe(1);
    expect(parsed.meta.name).toBe("Friday Night");
    expect(parsed.members.map((m) => m.name)).toEqual(["Alex", "Sam"]);
    expect(parsed.sites).toEqual([{ id: "site1", name: "Netflix", url: "https://netflix.com/" }]);
    expect(parsed.items.map((i) => [i.title, i.status])).toEqual([
      ["Dune", "next"],
      ["Severance", "watching"],
      ["Oldboy", "backlog"],
      ["Spirited Away", "done"],
    ]);
    const doneItem = parsed.items.find((i) => i.id === "item3")!;
    expect(doneItem.avgRating).toBe(10);
    expect(doneItem.ratings[A].value).toBe(11);
    expect(doneItem.takes[B].text).toBe("Gorgeous animation");
  });
});
