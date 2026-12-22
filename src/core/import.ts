import { cleanItemFields, cleanProgress, cleanSite, type ItemFields, type RoomView } from "./crdt";
import { catOf, normalizeTags, STATUSES, type Cat, type ProgressVal, type Site, type Status } from "./model";
import { catsMatch, norm } from "./search";

interface BackupItem extends ItemFields {
  id: string;
  status: Status;
  tags: string[];
  progress?: ProgressVal;
}

export interface ImportPlan {
  total: number;
  items: BackupItem[];
  sites: Site[];
}

// Also called just before writing. A friend may have added titles since the preview.
export function missingFrom(view: RoomView, plan: ImportPlan): ImportPlan {
  const ids = new Set(view.byId.keys());
  const titles = new Map<string, { cat: Cat | "bucket"; year?: number }[]>();
  function remember(item: ItemFields, existing = false) {
    const title = norm(item.title) || item.title.toLowerCase();
    const matches = titles.get(title) ?? [];
    const cat: Cat | "bucket" = item.bucket ? "bucket" : catOf(item);
    if (!existing && matches.some(({ cat: other, year }) => {
      if (cat === "bucket" || other === "bucket") return cat === other;
      return catsMatch(cat, other) && (!year || !item.year || Math.abs(year - item.year) <= 1);
    })) return false;
    matches.push({ cat, year: item.year });
    titles.set(title, matches);
    return true;
  }
  for (const item of view.items) remember(item, true);
  const items = plan.items.filter((item) => {
    if (ids.has(item.id)) return false;
    ids.add(item.id);
    return remember(item);
  });
  const urls = new Set(view.sites.map((site) => site.url));
  const names = new Set(view.sites.map((site) => site.name.toLowerCase()));
  const sites = plan.sites.filter(({ name, url }) => {
    if (urls.has(url) || names.has(name.toLowerCase())) return false;
    urls.add(url);
    names.add(name.toLowerCase());
    return true;
  });
  return { total: plan.total, items, sites };
}

export function planImport(text: string, view: RoomView): ImportPlan {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file isn't valid JSON. Try downloading the backup again.");
  }
  if (!data || typeof data !== "object" || !("version" in data) || data.version !== 1 ||
      !("items" in data) || !Array.isArray(data.items) || ("sites" in data && !Array.isArray(data.sites))) {
    throw new Error("Choose a JSON backup downloaded from WoahList.");
  }
  const sites: Site[] = [];
  if ("sites" in data && Array.isArray(data.sites)) {
    for (const entry of data.sites) {
      const site = cleanSite(entry);
      if (site) sites.push(site);
    }
  }
  const items = data.items.map((entry, index): BackupItem => {
    const fields = cleanItemFields(entry);
    if (!fields || typeof entry.id !== "string" || !/^[a-z0-9]{4,24}$/.test(entry.id)) {
      throw new Error(`Title ${index + 1} looks incomplete. Try a different WoahList backup.`);
    }
    const site = cleanSite(entry.site);
    if (site) sites.push(site);
    return {
      ...fields,
      id: entry.id,
      status: STATUSES.includes(entry.status) ? entry.status : "backlog",
      progress: cleanProgress(entry.progress) ?? undefined,
      tags: Array.isArray(entry.tags) ? normalizeTags(entry.tags) : [],
    };
  });
  return missingFrom(view, { total: items.length, items, sites });
}
