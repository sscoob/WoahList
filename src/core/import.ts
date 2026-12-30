import { cleanItemFields, cleanProgress, cleanSite, cleanValue, type ItemFields, type RoomView } from "./crdt";
import { EP_KEY_RE, catOf, normalizeTags, RATING_MAX, RATING_MIN, STATUSES, type Cat, type ProgressVal, type Site, type Status } from "./model";
import { catsMatch, norm } from "./match";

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

export interface PersonalEntry {
  sourceId: string;
  fields: ItemFields;
  rating?: number;
  take?: string;
  epRatings?: Record<string, number>;
  epTakes?: Record<string, string>;
}

/**
 * Extracts only the current user's own ratings and hot takes from a v1 JSON backup.
 * Matches by exact pubkey first; if none exist (e.g. a brand-new profile), falls back to exact name match.
 * Never writes ratings for anyone else.
 */
export function extractPersonalBackup(text: string, me: { pub: string; name?: string }): PersonalEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (!data || typeof data !== "object" || (data as { version?: unknown }).version !== 1 || !Array.isArray((data as { items?: unknown }).items)) {
    return [];
  }
  const items = (data as { items: unknown[] }).items;
  const pickFor = (map: Record<string, unknown> | null | undefined, byName: boolean): unknown => {
    if (!map || typeof map !== "object" || Array.isArray(map)) return undefined;
    if (!byName) return map[me.pub];
    const target = me.name?.trim().toLowerCase();
    if (!target) return undefined;
    for (const val of Object.values(map)) {
      if (val && typeof val === "object" && typeof (val as { name?: unknown }).name === "string" && (val as { name: string }).name.trim().toLowerCase() === target) {
        return val;
      }
    }
    return undefined;
  };
  const hasOwnPub = items.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const e = entry as { ratings?: Record<string, unknown>; takes?: Record<string, unknown>; episodes?: Record<string, { ratings?: Record<string, unknown>; takes?: Record<string, unknown> }> };
    if ((!!e.ratings && me.pub in e.ratings) || (!!e.takes && me.pub in e.takes)) return true;
    if (e.episodes && typeof e.episodes === "object") {
      return Object.values(e.episodes).some((ep) => (!!ep?.ratings && me.pub in ep.ratings) || (!!ep?.takes && me.pub in ep.takes));
    }
    return false;
  });
  const byName = !hasOwnPub;
  const out: PersonalEntry[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    const fields = cleanItemFields(e);
    if (!fields || typeof e.id !== "string" || !/^[a-z0-9]{4,24}$/.test(e.id)) continue;
    const rObj = pickFor(e.ratings as Record<string, unknown> | undefined, byName) as { value?: unknown } | undefined;
    const tObj = pickFor(e.takes as Record<string, unknown> | undefined, byName) as { text?: unknown } | undefined;
    const rVal = typeof rObj?.value === "number" && Number.isInteger(rObj.value) && rObj.value >= RATING_MIN && rObj.value <= RATING_MAX ? rObj.value : undefined;
    const tVal = typeof tObj?.text === "string" ? (cleanValue(`n:${e.id}:${me.pub}`, tObj.text) as string | undefined) : undefined;
    const take = tVal || undefined;
    const epRatings: Record<string, number> = {};
    const epTakes: Record<string, string> = {};
    if (e.episodes && typeof e.episodes === "object" && !Array.isArray(e.episodes)) {
      for (const [ep, epRaw] of Object.entries(e.episodes as Record<string, unknown>)) {
        if (!EP_KEY_RE.test(ep) || !epRaw || typeof epRaw !== "object" || Array.isArray(epRaw)) continue;
        const epObj = epRaw as { ratings?: Record<string, unknown>; takes?: Record<string, unknown> };
        const er = pickFor(epObj.ratings, byName) as { value?: unknown } | undefined;
        const et = pickFor(epObj.takes, byName) as { text?: unknown } | undefined;
        if (typeof er?.value === "number" && Number.isInteger(er.value) && er.value >= RATING_MIN && er.value <= RATING_MAX) {
          epRatings[ep] = er.value;
        }
        const cleanEt = typeof et?.text === "string" ? (cleanValue(`en:${e.id}:${ep}:${me.pub}`, et.text) as string | undefined) : undefined;
        if (cleanEt) epTakes[ep] = cleanEt;
      }
    }
    const hasEpR = Object.keys(epRatings).length > 0;
    const hasEpT = Object.keys(epTakes).length > 0;
    if (rVal !== undefined || take || hasEpR || hasEpT) {
      out.push({
        sourceId: e.id,
        fields,
        ...(rVal !== undefined ? { rating: rVal } : {}),
        ...(take ? { take } : {}),
        ...(hasEpR ? { epRatings } : {}),
        ...(hasEpT ? { epTakes } : {}),
      });
    }
  }
  return out;
}
