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
  pool ??= new SimplePool({ enablePing: true, enableReconnect: false });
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
    const urls = ev.kind === KIND_DOC ? [...ready] : RELAYS;
    if (!urls.length) return false;
    await Promise.any(getPool().publish(urls, ev, { maxWait: 8000 }));
    return true;
  } catch {
    return false;
  }
}

/** Publishes to every connected relay and counts how many acknowledged storing the event. */
export async function publishCount(ev: Event): Promise<{ acks: number; total: number }> {
  const active = ev.kind === KIND_DOC ? [...new Set([...ready, ...connectedRelays()])] : RELAYS;
  const urls = active.length ? active : RELAYS;
  const results = await Promise.allSettled(getPool().publish(urls, ev, { maxWait: 6000 }));
  const acks = results.filter((r) => r.status === "fulfilled").length;
  return { acks, total: RELAYS.length };
}

function connectedRelays(): string[] {
  if (!pool) return [];
  const out: string[] = [];
  for (const [url, ok] of pool.listConnectionStatus()) {
    const norm = url.endsWith("/") ? url.slice(0, -1) : url;
    if (ok && RELAYS.includes(norm)) out.push(norm);
  }
  return out;
}

const ready = new Set<string>();
/** Live subscription for every watchlist tag at once. Stored docs arrive first, then live updates. */
export function subscribe(tags: string[], onEvent: (ev: Event) => void, onEose?: () => void, have?: (id: string) => boolean): () => void {
  if (!tags.length) return () => {};
  const filter = { kinds: [KIND_DOC, KIND_PRESENCE, KIND_SIGNAL], "#t": tags.map(tTag) };
  const pending = new Set(RELAYS);
  let stopped = false;
  const closers = RELAYS.map((url) => {
    let sub: { close(): void } | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const settled = () => {
      pending.delete(url);
      if (!pending.size && ready.size) onEose?.();
    };
    const retry = () => {
      clearTimeout(timer);
      if (stopped) return;
      ready.delete(url);
      settled();
      timer = setTimeout(connect, 15_000);
    };
    async function connect() {
      try {
        const relay = await getPool().ensureRelay(url, { connectionTimeout: 8000 });
        if (stopped) return;
        // The library also calls oneose on timeout. Close first so only a relay reply enables writes.
        timer = setTimeout(() => sub?.close(), 12_000);
        let active = true;
        sub = relay.subscribe([filter], {
          eoseTimeout: 13_000,
          // Skips the slow signature check for events we already hold.
          alreadyHaveEvent: have,
          onevent: onEvent,
          oneose() {
            if (stopped || !active) return;
            clearTimeout(timer);
            ready.add(url);
            settled();
          },
          onclose() {
            active = false;
            retry();
          },
        });
      } catch {
        retry();
      }
    }
    void connect();
    return () => { clearTimeout(timer); sub?.close(); };
  });
  return () => {
    stopped = true;
    closers.forEach((close) => close());
    ready.clear();
  };
}
