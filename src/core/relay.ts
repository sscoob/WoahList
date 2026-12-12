// Free public Nostr relays as a tiny shared database. No accounts, no server of our own.
//   kind 30078 (replaceable per author + d): one member's registers for one watchlist, sealed.
//   kind 20078 (ephemeral, not stored): presence ("online", "watching X", "live"), sealed.
//   kind 25078 (ephemeral): screen-share handshakes (WebRTC offers/answers), sealed.
// Tags: d = wl:<tag>:<n>:<k> (part k of n), t = wl-<tag>.
import { SimplePool } from "nostr-tools/pool";
import { finalizeEvent, type Event } from "nostr-tools/pure";

export type { Event };

export const RELAYS = [
  "wss://nos.lol",
  "wss://nostr.mom",
  "wss://relay.primal.net",
  "wss://relay.nostr.net",
  "wss://relay.snort.social",
  "wss://offchain.pub",
  "wss://relay.damus.io",
];

export const KIND_DOC = 30078;
export const KIND_PRESENCE = 20078;
export const KIND_SIGNAL = 25078;
export const tTag = (tag: string) => `wl-${tag}`;
export const dPrefix = (tag: string) => `wl:${tag}:`;

let pool: SimplePool | null = null;
function getPool() {
  pool ??= new SimplePool({ enablePing: true, enableReconnect: true });
  return pool;
}

export function warmUp() {
  for (const url of RELAYS) getPool().ensureRelay(url, { connectionTimeout: 8000 }).catch(() => {});
}

export function relayStatus(): { connected: number; total: number } {
  if (!pool) return { connected: 0, total: RELAYS.length };
  let connected = 0;
  // nostr-tools normalizes relay URLs with a trailing slash.
  for (const [url, ok] of pool.listConnectionStatus()) if (ok && RELAYS.includes(url.endsWith("/") ? url.slice(0, -1) : url)) connected++;
  return { connected, total: RELAYS.length };
}

export function sign(sk: Uint8Array, kind: number, tags: string[][], content: string, createdAt: number): Event {
  return finalizeEvent({ kind, created_at: createdAt, tags, content }, sk);
}

/** Resolves true once at least one relay stored it. Never throws. */
export async function publish(ev: Event): Promise<boolean> {
  try {
    await Promise.any(getPool().publish(RELAYS, ev, { maxWait: 8000 }));
    return true;
  } catch {
    return false;
  }
}

/** Live subscription for every watchlist tag at once. Stored docs arrive first, then live updates. */
export function subscribe(tags: string[], onEvent: (ev: Event) => void, onEose?: () => void): () => void {
  if (!tags.length) return () => {};
  const sub = getPool().subscribeMany(
    RELAYS,
    { kinds: [KIND_DOC, KIND_PRESENCE, KIND_SIGNAL], "#t": tags.map(tTag) },
    { onevent: onEvent, oneose: onEose },
  );
  return () => sub.close();
}
