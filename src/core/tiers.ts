// Pure tier list builder from a derived RoomView. Zero new registers; works on all existing lists.
import { shelfOf, SHELVES, type Shelf } from "./model";
import type { Item, MemberView, RoomView } from "./crdt";

export type TierKey = "woah" | "s" | "a" | "b" | "c" | "d" | "f";

export interface TierDef {
  key: TierKey;
  label: string;
  range: string;
  hint: string;
}

export const TIERS: readonly TierDef[] = [
  { key: "woah", label: "WOAH", range: "11", hint: "Instant classics" },
  { key: "s", label: "S", range: "9.5–10.9", hint: "Perfect" },
  { key: "a", label: "A", range: "7.5–9.4", hint: "Great" },
  { key: "b", label: "B", range: "5–7.4", hint: "Good" },
  { key: "c", label: "C", range: "2–4.9", hint: "Fine" },
  { key: "d", label: "D", range: "-2–1.9", hint: "Meh" },
  { key: "f", label: "F", range: "< -2", hint: "Rough" },
];

export function tierFor(score: number): TierKey {
  const v = Math.round(score * 10) / 10;
  if (v >= 10.95) return "woah";
  if (v >= 9.5) return "s";
  if (v >= 7.5) return "a";
  if (v >= 5.0) return "b";
  if (v >= 2.0) return "c";
  if (v >= -2.0) return "d";
  return "f";
}

export interface TierEntry {
  item: Item;
  score: number;
  count: number;
}

export interface TierRow {
  tier: TierDef;
  items: TierEntry[];
}

export interface TierRater {
  member: MemberView;
  count: number;
}

export interface TierListOptions {
  shelf?: Shelf | "all";
  member?: string | "crew";
}

export interface TierListData {
  rows: TierRow[];
  total: number;
  shelves: Shelf[];
  raters: TierRater[];
  orderedIds: string[];
}

export function buildTierList(view: RoomView, opts: TierListOptions = {}): TierListData {
  const shelf = opts.shelf ?? "all";
  const member = opts.member ?? "crew";

  // Count ratings per active member across the whole list so the person switcher stays stable.
  const memberCounts = new Map<string, number>();
  for (const item of view.items) {
    for (const pub of Object.keys(item.ratings)) {
      memberCounts.set(pub, (memberCounts.get(pub) ?? 0) + 1);
    }
  }
  const raters: TierRater[] = view.members
    .filter((m) => !m.left && (memberCounts.get(m.pub) ?? 0) > 0)
    .map((m) => ({ member: m, count: memberCounts.get(m.pub)! }))
    .sort((a, b) => b.count - a.count || a.member.name.localeCompare(b.member.name));

  const shelfSet = new Set<Shelf>();
  const buckets = new Map<TierKey, TierEntry[]>(TIERS.map((t) => [t.key, []]));

  for (const item of view.items) {
    let score: number | null;
    let count: number;
    if (member === "crew") {
      score = item.avg;
      count = Object.keys(item.ratings).length;
    } else {
      const r = item.ratings[member];
      score = r !== undefined ? r : null;
      count = r !== undefined ? 1 : 0;
    }
    if (score === null) continue;
    const itemShelf = shelfOf(item);
    shelfSet.add(itemShelf);
    if (shelf !== "all" && itemShelf !== shelf) continue;
    buckets.get(tierFor(score))!.push({ item, score, count });
  }

  const rows: TierRow[] = [];
  const orderedIds: string[] = [];
  let total = 0;

  for (const tier of TIERS) {
    const entries = buckets.get(tier.key)!;
    entries.sort(
      (a, b) =>
        b.score - a.score ||
        b.count - a.count ||
        b.item.status.at - a.item.status.at ||
        a.item.title.localeCompare(b.item.title),
    );
    if (entries.length > 0) {
      rows.push({ tier, items: entries });
      total += entries.length;
      for (const e of entries) orderedIds.push(e.item.id);
    }
  }

  const shelves = SHELVES.filter((s) => shelfSet.has(s));
  return { rows, total, shelves, raters, orderedIds };
}
