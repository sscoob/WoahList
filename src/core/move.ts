// "Reset invite link". A list IS its secret, so a reset means a new secret (a new list) that only the
// people who stay receive. The person who resets leaves one signed note in the old list:
//   kind 30078, d = wl:<old tag>:move, sealed with the old list key, { v: 1, who: { <pub>: { name, color, key } } }
//   key = the new invite code, encrypted for that one member (NIP-44, sender key + receiver key).
// Someone who only has the old link can see that the list moved, but can't read where to.
// Older app versions ignore the note and follow it once they update.
import { decrypt, encrypt, getConversationKey } from "nostr-tools/nip44";
import type { Event } from "./relay";
import { COLORS } from "./model";
import { decodeCode, encodeCode } from "./invite";

export interface Guest {
  name: string;
  color: number;
}

export interface Move {
  by: string;
  who: Record<string, Guest & { key: string }>;
  ev: Event;
}

export const moveD = (tag: string) => `wl:${tag}:move`;

export function sealMove(sk: Uint8Array, code: string, people: Record<string, Guest>) {
  const who: Move["who"] = {};
  for (const [pub, g] of Object.entries(people)) {
    try {
      who[pub] = { name: g.name, color: g.color, key: encrypt(code, getConversationKey(sk, pub)) };
    } catch {
      /* not a real key, so nobody is waiting behind it */
    }
  }
  return { v: 1, who };
}

export function cleanMove(raw: unknown, ev: Event): Move | null {
  const who = (raw as { who?: unknown } | null)?.who;
  if (!who || typeof who !== "object" || Array.isArray(who)) return null;
  const out: Move["who"] = {};
  for (const [pub, value] of Object.entries(who).slice(0, 500)) {
    const g = value as Record<string, unknown> | null;
    if (!/^[0-9a-f]{64}$/.test(pub) || !g || typeof g.key !== "string" || g.key.length > 1000) continue;
    const name = typeof g.name === "string" ? g.name.trim().slice(0, 32) : "";
    const color = Number.isInteger(g.color) && (g.color as number) >= 0 && (g.color as number) < COLORS.length ? (g.color as number) : 0;
    out[pub] = { name: name || "Friend", color, key: g.key };
  }
  return Object.keys(out).length ? { by: ev.pubkey, who: out, ev } : null;
}

/** The new invite code, if this note has one for me. */
export function openMove(sk: Uint8Array, myPub: string, move: Move): string | null {
  const mine = move.who[myPub];
  if (!mine) return null;
  try {
    const secret = decodeCode(decrypt(mine.key, getConversationKey(sk, move.by)));
    return secret && encodeCode(secret);
  } catch {
    return null;
  }
}

/** The notes that count, first written first, so every device follows the same one. */
export function rankMoves(moves: Move[], isMember: (pub: string) => boolean): Move[] {
  return moves.filter((m) => isMember(m.by)).sort((a, b) => a.ev.created_at - b.ev.created_at || a.ev.id.localeCompare(b.ev.id));
}
