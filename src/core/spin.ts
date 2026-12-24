// The picker reel. Everyone gets the same strip from the same seed, so friends watch the same spin.
import { app, isOnline, openModal, toast, type Modal } from "./store";
import { onSignal, sendSignal } from "./engine";
import { shelfOf, type Shelf } from "./model";
import { sfx } from "./sfx";

export type Spin = Extract<Modal, { type: "reel" }>;

/** Where the winner sits. Long enough for a good spin, short enough to stay light. */
export const REEL_STOP = 34;
export const REEL_LEN = 40;
const MAX_IDS = 24;
const GAP = 4000;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A shuffled strip of ids with the winner under the pointer. Neighbours never repeat when there are 2+ titles. */
export function reelStrip(ids: readonly string[], win: string, seed: number): string[] {
  const rand = rng(seed);
  const out: string[] = [];
  let bag: string[] = [];
  for (let i = 0; i < REEL_LEN; i++) {
    if (i === REEL_STOP) {
      out.push(win);
      continue;
    }
    const banned = new Set([out[i - 1], ...(i === REEL_STOP - 1 ? [win] : [])]);
    if (!bag.some((id) => !banned.has(id))) bag = [...bag, ...ids];
    const options = bag.filter((id) => !banned.has(id));
    const id = options.length ? options[Math.floor(rand() * options.length)] : ids[0];
    const at = bag.indexOf(id);
    if (at >= 0) bag.splice(at, 1);
    out.push(id);
  }
  return out;
}

/** Keeps a spin message small: the winner plus a handful of others. */
export function reelIds(ids: readonly string[], win: string): string[] {
  const list = ids.slice(0, MAX_IDS);
  return list.includes(win) ? list : [win, ...list.slice(0, MAX_IDS - 1)];
}

/** Checks a friend's message. Only titles that are really in this list may spin. */
export function readSpin(m: Record<string, unknown>, has: (id: string) => boolean): { ids: string[]; win: string; seed: number } | null {
  if (m.k !== "spin" || !Array.isArray(m.ids) || m.ids.length > MAX_IDS || typeof m.win !== "string") return null;
  if (typeof m.seed !== "number" || !Number.isInteger(m.seed) || m.seed < 0 || m.seed > 0xffffffff) return null;
  const ids = [...new Set(m.ids.filter((id): id is string => typeof id === "string" && has(id)))];
  return ids.length >= 2 && ids.includes(m.win) ? { ids, win: m.win, seed: m.seed } : null;
}

export function startSpin(tag: string, shelf: Shelf, all: readonly string[], win: string) {
  const spin: Spin = { type: "reel", ids: reelIds(all, win), win, seed: Math.floor(Math.random() * 0xffffffff), shelf, all: [...all] };
  openModal(spin);
  const s = app.get();
  const now = Date.now();
  // Nobody around, nothing to send.
  if (Object.entries(s.presence[tag] ?? {}).some(([pub, p]) => pub !== s.me?.pub && isOnline(p, now)))
    void sendSignal(tag, { k: "spin", ids: spin.ids, win, seed: spin.seed });
}

const got = new Map<string, number>();
onSignal((tag, from, m) => {
  if (m.k !== "spin") return;
  const s = app.get();
  const view = s.views[tag];
  const member = view?.memberMap.get(from);
  if (!view || !member || member.left || from === s.me?.pub || s.active !== tag) return;
  const spin = readSpin(m, (id) => view.byId.has(id));
  const now = Date.now();
  if (!spin || now - (got.get(from) ?? 0) < GAP) return;
  got.set(from, now);
  sfx.notify();
  toast(`${member.name} is spinning the picker`, {
    ms: 9000,
    action: {
      label: "Watch it spin",
      run: () => {
        if (app.get().active === tag) openModal({ type: "reel", ...spin, shelf: shelfOf(view.byId.get(spin.win)!), by: member.name });
      },
    },
  });
});
