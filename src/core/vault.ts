// IndexedDB safety vault: mirrors localStorage asynchronously and keeps rolling local restore snapshots.
// If the browser ever clears localStorage, boot() automatically recovers the profile and lists from here.
// Gracefully no-ops in environments without IndexedDB (e.g. Node unit tests).

const DB_NAME = "woahlist-vault";
const DB_VER = 1;
const STORE_KV = "kv";
const STORE_SNAPS = "snaps";
const MAX_SNAPS_PER_ROOM = 5;
const MIN_SNAP_GAP_MS = 10 * 60_000;

export interface RoomSnapshot {
  key: string; // `${tag}:${at}`
  tag: string;
  at: number;
  name: string;
  items: number;
  ratings: number;
  data: unknown;
}

export interface VaultStatus {
  supported: boolean;
  persisted: boolean | null;
  usageBytes?: number;
  quotaBytes?: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function hasIdb(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIdb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
        if (!db.objectStoreNames.contains(STORE_SNAPS)) {
          const s = db.createObjectStore(STORE_SNAPS, { keyPath: "key" });
          s.createIndex("byTag", "tag", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

function reqVal<T>(req: IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(undefined);
  });
}

/** Mirrors one localStorage key/raw-JSON pair into IndexedDB without blocking the main thread. */
export async function vaultPut(key: string, raw: string): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_KV, "readwrite");
    tx.objectStore(STORE_KV).put(raw, key);
    return await txDone(tx);
  } catch {
    return false;
  }
}

export async function vaultDelete(key: string): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_KV, "readwrite");
    tx.objectStore(STORE_KV).delete(key);
    return await txDone(tx);
  } catch {
    return false;
  }
}

/** Reads every mirrored key from IndexedDB. */
export async function vaultDump(): Promise<Record<string, string>> {
  const db = await openDb();
  if (!db) return {};
  try {
    const tx = db.transaction(STORE_KV, "readonly");
    const store = tx.objectStore(STORE_KV);
    const out: Record<string, string> = {};
    await new Promise<void>((resolve) => {
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return resolve();
        if (typeof cur.key === "string" && typeof cur.value === "string") out[cur.key] = cur.value;
        cur.continue();
      };
      req.onerror = () => resolve();
    });
    return out;
  } catch {
    return {};
  }
}

/**
 * If localStorage lost our profile or list index (e.g. storage eviction), restores them from IndexedDB.
 * Returns true if anything was recovered.
 */
export async function recoverStorageFromVault(): Promise<boolean> {
  if (typeof localStorage === "undefined" || !hasIdb()) return false;
  let hasMe = false;
  let hasRooms = false;
  try {
    hasMe = !!localStorage.getItem("wl:me");
    const rawRooms = localStorage.getItem("wl:rooms");
    hasRooms = !!rawRooms && rawRooms !== "[]";
  } catch {
    return false;
  }
  if (hasMe && hasRooms) return false;
  const dump = await vaultDump();
  if (!dump["wl:me"]) return false;
  let recovered = false;
  try {
    for (const [k, v] of Object.entries(dump)) {
      if (!k.startsWith("wl:")) continue;
      const cur = localStorage.getItem(k);
      if (!cur || (k === "wl:rooms" && cur === "[]" && v !== "[]")) {
        localStorage.setItem(k, v);
        recovered = true;
      }
    }
  } catch {
    return recovered;
  }
  return recovered;
}

const lastSnapMeta = new Map<string, { at: number; items: number; ratings: number }>();

/** Saves a rolling local restore point for a room when its content changes meaningfully. */
export async function maybeSaveSnapshot(
  tag: string,
  meta: { name: string; items: number; ratings: number },
  data: unknown,
  force = false,
): Promise<boolean> {
  if (meta.items === 0 && !force) return false;
  const prev = lastSnapMeta.get(tag);
  const now = Date.now();
  const changed = !prev || prev.items !== meta.items || prev.ratings !== meta.ratings;
  if (!force && prev && (!changed || (now - prev.at < MIN_SNAP_GAP_MS && Math.abs(meta.items - prev.items) < 2))) {
    return false;
  }
  const db = await openDb();
  if (!db) return false;
  // Clone safely via JSON round-trip so callers can mutate `data` afterwards.
  let clone: unknown;
  try {
    clone = JSON.parse(JSON.stringify(data));
  } catch {
    return false;
  }
  const existing = await listSnapshots(tag);
  // Never overwrite the latest snapshot with an empty/shrunk copy right away unless forced.
  const newest = existing[0];
  if (!force && newest && now - newest.at < MIN_SNAP_GAP_MS && meta.items === newest.items && meta.ratings === newest.ratings) {
    lastSnapMeta.set(tag, { at: newest.at, items: newest.items, ratings: newest.ratings });
    return false;
  }
  const snap: RoomSnapshot = {
    key: `${tag}:${now}`,
    tag,
    at: now,
    name: meta.name || "Watchlist",
    items: meta.items,
    ratings: meta.ratings,
    data: clone,
  };
  try {
    const tx = db.transaction(STORE_SNAPS, "readwrite");
    const store = tx.objectStore(STORE_SNAPS);
    store.put(snap);
    const keep = [snap, ...existing].slice(0, MAX_SNAPS_PER_ROOM);
    const keepKeys = new Set(keep.map((s) => s.key));
    for (const old of existing) {
      if (!keepKeys.has(old.key)) store.delete(old.key);
    }
    const ok = await txDone(tx);
    if (ok) lastSnapMeta.set(tag, { at: now, items: meta.items, ratings: meta.ratings });
    return ok;
  } catch {
    return false;
  }
}

export async function listSnapshots(tag: string): Promise<RoomSnapshot[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    const tx = db.transaction(STORE_SNAPS, "readonly");
    const idx = tx.objectStore(STORE_SNAPS).index("byTag");
    const rows = (await reqVal<RoomSnapshot[]>(idx.getAll(tag))) ?? [];
    return rows.sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

export async function deleteSnapshots(tag: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const rows = await listSnapshots(tag);
    if (!rows.length) return;
    const tx = db.transaction(STORE_SNAPS, "readwrite");
    const store = tx.objectStore(STORE_SNAPS);
    for (const r of rows) store.delete(r.key);
    await txDone(tx);
    lastSnapMeta.delete(tag);
  } catch {
    /* ignore */
  }
}

export async function requestPersistence(): Promise<boolean | null> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return null;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}

export async function vaultStatus(): Promise<VaultStatus> {
  const supported = hasIdb();
  let persisted: boolean | null = null;
  let usageBytes: number | undefined;
  let quotaBytes: number | undefined;
  try {
    if (typeof navigator !== "undefined" && navigator.storage) {
      if (navigator.storage.persisted) persisted = await navigator.storage.persisted();
      if (navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        usageBytes = est.usage;
        quotaBytes = est.quota;
      }
    }
  } catch {
    /* ignore */
  }
  return { supported, persisted, usageBytes, quotaBytes };
}
