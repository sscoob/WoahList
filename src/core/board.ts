import { shelfItems, type Act, type Item, type RoomView } from "./crdt";
import { BUCKET_CAT_LABEL, CAT_LABEL, SHELF_LABEL, SHELF_STATUS_INFO, SHELVES, STATUSES, catOf, shelfOf, type Shelf, type Status } from "./model";

export function boardMatches(view: RoomView, shelf: Shelf, status: Status, filter: string) {
  const query = filter.trim().toLowerCase();
  const others: { shelf: Shelf; status: Status; count: number }[] = [];
  const items = shelfItems(view, shelf)[status];
  if (!query) return { items, others };
  const tag = query.replace(/\s+/g, "-");
  const matches = (i: Item) =>
    i.title.toLowerCase().includes(query) ||
    i.sub?.toLowerCase().includes(query) ||
    (i.bcat && BUCKET_CAT_LABEL[i.bcat].toLowerCase().includes(query)) ||
    i.tags.some((t) => t.includes(tag));
  for (const other of SHELVES) {
    const groups = shelfItems(view, other);
    for (const st of STATUSES) {
      if (other === shelf && st === status) continue;
      let count = 0;
      for (const item of groups[st]) if (matches(item)) count++;
      if (count) others.push({ shelf: other, status: st, count });
    }
  }
  return { items: items.filter(matches), others };
}

export function pickIndex(length: number, previous: number, roll: number) {
  if (length < 2 || previous < 0 || previous >= length) return Math.floor(roll * length);
  const index = Math.floor(roll * (length - 1));
  return index < previous ? index : index + 1;
}

export const ACTIVITY_FILTERS = ["All", "Ratings", "Added", "Finished", "Progress"] as const;
export type ActivityFilter = typeof ACTIVITY_FILTERS[number];

export function filterActivity(events: Act[], filter: ActivityFilter) {
  switch (filter) {
    case "All": return events;
    case "Ratings": return events.filter((a) => a.type === "rated" || a.type === "take");
    case "Added": return events.filter((a) => a.type === "added");
    case "Finished": return events.filter((a) => a.type === "moved" && a.status === "done");
    case "Progress": return events.filter((a) => a.type === "progress");
  }
}

/** Resolves prev/next siblings for ItemSheet stepping, dropping removed/duplicate IDs cleanly. */
export function neighborIds(ids: readonly string[] | undefined, currentId: string, exists: (id: string) => boolean) {
  if (!ids || ids.length < 2) return { list: [] as string[], index: -1, prev: null as string | null, next: null as string | null };
  const list: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id) || !exists(id)) continue;
    seen.add(id);
    list.push(id);
  }
  const index = list.indexOf(currentId);
  if (index < 0 || list.length < 2) return { list: [] as string[], index: -1, prev: null as string | null, next: null as string | null };
  return {
    list,
    index,
    prev: index > 0 ? list[index - 1] : null,
    next: index < list.length - 1 ? list[index + 1] : null,
  };
}

/** Ranked multi-word search across Watchlist, Readlist, and Bucketlist for Quick Jump. */
export function quickSearchItems(view: RoomView, rawQuery: string, limit = 16): Item[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    const rankSt: Record<Status, number> = { watching: 0, next: 1, backlog: 2, done: 3 };
    return [...view.items]
      .sort((a, b) => rankSt[a.status.st] - rankSt[b.status.st] || b.status.at - a.status.at || a.title.localeCompare(b.title))
      .slice(0, limit);
  }
  const terms = q.split(/\s+/).filter(Boolean);
  const fullTag = q.replace(/\s+/g, "-");
  const scored: { item: Item; score: number }[] = [];
  for (const item of view.items) {
    const t = item.title.toLowerCase();
    const sub = item.sub?.toLowerCase() ?? "";
    const shelf = shelfOf(item);
    const shelfName = SHELF_LABEL[shelf].toLowerCase();
    const statusName = SHELF_STATUS_INFO[shelf][item.status.st].label.toLowerCase();
    const catName = item.bucket
      ? (item.bcat ? BUCKET_CAT_LABEL[item.bcat].toLowerCase() : "bucketlist")
      : CAT_LABEL[catOf(item)].toLowerCase();
    const yearStr = item.year ? String(item.year) : "";
    const takes = Object.values(item.takes).map((v) => v.text.toLowerCase());

    let total = 0;
    let matchedAll = true;
    for (const term of terms) {
      let s = 0;
      if (t === term) s = 100;
      else if (t.startsWith(term)) s = 85;
      else if (t.includes(" " + term)) s = 72;
      else if (t.includes(term)) s = 60;
      else if (item.tags.some((tag) => tag === term)) s = 55;
      else if (item.tags.some((tag) => tag.includes(term))) s = 45;
      else if (sub.includes(term)) s = 40;
      else if (catName.includes(term)) s = 34;
      else if (shelfName.includes(term) || shelf === term) s = 30;
      else if (yearStr === term) s = 30;
      else if (statusName.includes(term)) s = 28;
      else if (takes.some((tk) => tk.includes(term))) s = 24;
      if (!s) {
        matchedAll = false;
        break;
      }
      total += s;
    }
    if (!matchedAll && item.tags.some((tag) => tag === fullTag || tag.includes(fullTag))) {
      matchedAll = true;
      total = 50;
    }
    if (!matchedAll) continue;
    if (terms.length > 1 && t.includes(q)) total += 35;
    scored.push({ item, score: total });
  }
  scored.sort((a, b) => b.score - a.score || b.item.status.at - a.item.status.at || a.item.title.localeCompare(b.item.title));
  return scored.slice(0, limit).map((s) => s.item);
}
