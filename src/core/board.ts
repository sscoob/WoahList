import { shelfItems, type Act, type Item, type RoomView } from "./crdt";
import { BUCKET_CAT_LABEL, SHELVES, STATUSES, type Shelf, type Status } from "./model";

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
