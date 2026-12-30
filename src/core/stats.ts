// Pure crew statistics and taste match calculation from a derived RoomView.
import { CATS, CAT_LABEL, SHELVES, SHELF_LABEL, STATUSES, catOf, type Cat, type Shelf } from "./model";
import { shelfItems, type Item, type MemberView, type RoomView } from "./crdt";

export interface CategoryCount {
  cat: Cat | "bucket";
  label: string;
  count: number;
}

export interface MemberStat {
  member: MemberView;
  count: number;
  avg: number;
  elevens: number;
}

export interface RoomAwards {
  toughestCritic: MemberStat | null;
  hypeMachine: MemberStat | null;
  mostElevens: MemberStat | null;
  mostActive: MemberStat | null;
}

export interface TasteMatch {
  a: MemberView;
  b: MemberView;
  pct: number;
  shared: number;
}

export interface ControversialItem {
  item: Item;
  spread: number;
  min: number;
  max: number;
}

export interface RatingTier {
  key: "woah" | "great" | "good" | "meh" | "rough";
  label: string;
  count: number;
  pct: number;
}

export interface ShelfProgress {
  shelf: Shelf;
  label: string;
  total: number;
  done: number;
  pct: number;
}

export interface RoomStats {
  totalItems: number;
  finishedCount: number;
  totalRatings: number;
  groupAvg: number | null;
  categoryCounts: CategoryCount[];
  ratingTiers: RatingTier[];
  shelfProgress: ShelfProgress[];
  awards: RoomAwards;
  tasteMatches: TasteMatch[];
  mostControversial: ControversialItem | null;
  hallOfFame: Item[];
}

const MIN_RATINGS_FOR_AWARD = 2;
const MIN_SHARED_FOR_MATCH = 2;
const MIN_CONTROVERSY_SPREAD = 3;
// Max diff on the -10..11 scale is 21, but 12 pts average disagreement already means ~0% taste match.
const MATCH_DIFF_SCALE = 12;

export function computeRoomStats(view: RoomView, myPub?: string): RoomStats {
  const totalItems = view.items.length;
  const finishedCount = view.byStatus.done.length;

  let totalRatings = 0;
  let ratingSum = 0;
  const tierCounts = { woah: 0, great: 0, good: 0, meh: 0, rough: 0 };
  const catMap = new Map<CategoryCount["cat"], number>();
  const rated = new Map<string, Item[]>();

  for (const item of view.items) {
    const cat = item.bucket ? "bucket" : catOf(item);
    catMap.set(cat, (catMap.get(cat) ?? 0) + 1);
    for (const [pub, val] of Object.entries(item.ratings)) {
      const list = rated.get(pub) ?? [];
      list.push(item);
      rated.set(pub, list);
      totalRatings++;
      ratingSum += val;
      if (val >= 10.95) tierCounts.woah++;
      else if (val >= 8) tierCounts.great++;
      else if (val >= 4) tierCounts.good++;
      else if (val >= 0) tierCounts.meh++;
      else tierCounts.rough++;
    }
  }

  const groupAvg = totalRatings > 0 ? ratingSum / totalRatings : null;

  const ratingTiers: RatingTier[] = (
    [
      ["woah", "11 · WOAH"],
      ["great", "8–10 · Great"],
      ["good", "4–7 · Good"],
      ["meh", "0–3 · Meh"],
      ["rough", "< 0 · Rough"],
    ] as const
  ).map(([key, label]) => ({
    key,
    label,
    count: tierCounts[key],
    pct: totalRatings > 0 ? Math.round((tierCounts[key] / totalRatings) * 100) : 0,
  }));

  const shelfProgress: ShelfProgress[] = [];
  for (const shelf of SHELVES) {
    const groups = shelfItems(view, shelf);
    const total = STATUSES.reduce((n, st) => n + groups[st].length, 0);
    if (!total) continue;
    const done = groups.done.length;
    shelfProgress.push({
      shelf,
      label: SHELF_LABEL[shelf],
      total,
      done,
      pct: Math.round((done / total) * 100),
    });
  }

  const categories: CategoryCount["cat"][] = [...CATS, "bucket"];
  const categoryCounts: CategoryCount[] = [...catMap.entries()]
    .map(([cat, count]) => ({ cat, label: cat === "bucket" ? "Bucketlist" : CAT_LABEL[cat], count }))
    .sort((a, b) => b.count - a.count || categories.indexOf(a.cat) - categories.indexOf(b.cat));

  const activeMembers = view.members.filter((m) => !m.left);

  // Per-member rating stats (active members only).
  const memberStats: MemberStat[] = [];
  for (const member of activeMembers) {
    let count = 0;
    let sum = 0;
    let elevens = 0;
    for (const item of rated.get(member.pub) ?? []) {
      const r = item.ratings[member.pub];
      if (r !== undefined) {
        count++;
        sum += r;
        if (r >= 10.95) elevens++;
      }
    }
    if (count >= MIN_RATINGS_FOR_AWARD) {
      memberStats.push({ member, count, avg: sum / count, elevens });
    }
  }

  let toughestCritic: MemberStat | null = null;
  let hypeMachine: MemberStat | null = null;
  let mostElevens: MemberStat | null = null;
  let mostActive: MemberStat | null = null;

  if (memberStats.length > 0) {
    const byLowest = [...memberStats].sort(
      (a, b) => a.avg - b.avg || b.count - a.count || a.member.pub.localeCompare(b.member.pub),
    );
    const byHighest = [...memberStats].sort(
      (a, b) => b.avg - a.avg || b.count - a.count || a.member.pub.localeCompare(b.member.pub),
    );
    if (memberStats.length >= 2 && byLowest[0].avg < byHighest[0].avg) {
      toughestCritic = byLowest[0];
      hypeMachine = byHighest[0];
    }

    const withElevens = memberStats
      .filter((s) => s.elevens >= 1)
      .sort((a, b) => b.elevens - a.elevens || b.avg - a.avg || b.count - a.count || a.member.pub.localeCompare(b.member.pub));
    if (withElevens.length > 0) mostElevens = withElevens[0];

    const byActive = [...memberStats].sort(
      (a, b) => b.count - a.count || b.avg - a.avg || a.member.pub.localeCompare(b.member.pub),
    );
    mostActive = byActive[0];
  }

  // Pairwise taste matches for active members sharing >= 2 rated items.
  const tasteMatches: TasteMatch[] = [];
  const eligible = activeMembers.filter((m) => (rated.get(m.pub)?.length ?? 0) >= MIN_SHARED_FOR_MATCH);
  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      let a = eligible[i];
      let b = eligible[j];
      if (myPub && b.pub === myPub) {
        [a, b] = [b, a];
      }
      let shared = 0;
      let diffSum = 0;
      const left = rated.get(a.pub)!;
      const right = rated.get(b.pub)!;
      for (const item of left.length < right.length ? left : right) {
        const ra = item.ratings[a.pub];
        const rb = item.ratings[b.pub];
        if (ra !== undefined && rb !== undefined) {
          shared++;
          diffSum += Math.abs(ra - rb);
        }
      }
      if (shared >= MIN_SHARED_FOR_MATCH) {
        const meanAbsDiff = diffSum / shared;
        const pct = Math.round(Math.max(0, 100 - (meanAbsDiff / MATCH_DIFF_SCALE) * 100));
        tasteMatches.push({ a, b, pct, shared });
      }
    }
  }
  tasteMatches.sort(
    (x, y) => y.pct - x.pct || y.shared - x.shared || x.a.name.localeCompare(y.a.name) || x.b.name.localeCompare(y.b.name),
  );

  // Most controversial: largest rating spread (>= 3) among items with >= 2 ratings.
  let mostControversial: ControversialItem | null = null;
  let bestControversialCount = 0;
  for (const item of view.items) {
    const vals = Object.values(item.ratings);
    if (vals.length < 2) continue;
    let min = Infinity;
    let max = -Infinity;
    for (const v of vals) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const spread = Math.round((max - min) * 10) / 10;
    if (spread < MIN_CONTROVERSY_SPREAD) continue;
    if (
      !mostControversial ||
      spread > mostControversial.spread ||
      (spread === mostControversial.spread &&
        (vals.length > bestControversialCount ||
          (vals.length === bestControversialCount &&
            (item.at > mostControversial.item.at ||
              (item.at === mostControversial.item.at && item.id.localeCompare(mostControversial.item.id) < 0)))))
    ) {
      mostControversial = { item, spread, min, max };
      bestControversialCount = vals.length;
    }
  }

  // Hall of fame: top 3 highest-rated items, tie-broken by more ratings then newest.
  const hallOfFame = view.items
    .filter((item) => item.avg !== null && Object.keys(item.ratings).length >= 1)
    .sort((a, b) => {
      const avgDiff = (b.avg ?? -Infinity) - (a.avg ?? -Infinity);
      if (avgDiff !== 0) return avgDiff;
      const countDiff = Object.keys(b.ratings).length - Object.keys(a.ratings).length;
      if (countDiff !== 0) return countDiff;
      return b.at - a.at || a.id.localeCompare(b.id);
    })
    .slice(0, 3);

  return {
    totalItems,
    finishedCount,
    totalRatings,
    groupAvg,
    categoryCounts,
    ratingTiers,
    shelfProgress,
    awards: {
      toughestCritic,
      hypeMachine,
      mostElevens,
      mostActive,
    },
    tasteMatches,
    mostControversial,
    hallOfFame,
  };
}
