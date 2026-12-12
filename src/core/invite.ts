// Invite codes. A watchlist IS its secret: 16 random bytes.
// code = base58(secret(16) || checksum(2)). Relay tag and AES key are derived from the secret,
// so relays only ever see the tag, never anything that can open the data.
import { b58, unb58, hex, sha256, randomBytes, b64 } from "./crypto";

const LEN = 18;

function check(secret: Uint8Array): [number, number] {
  let h = 0x811c9dc5;
  for (const b of secret) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return [h & 0xff, (h >>> 8) & 0xff];
}

export function newSecret(): Uint8Array {
  return randomBytes(16);
}

export function encodeCode(secret: Uint8Array): string {
  const out = new Uint8Array(LEN);
  out.set(secret);
  out.set(check(secret), 16);
  return b58(out);
}

/** Accepts a full invite link, "WL-<code>" or a bare code. Returns the secret, or null. */
export function decodeCode(text: string): Uint8Array | null {
  let t = text.trim();
  const m = t.match(/join\/([1-9A-HJ-NP-Za-km-z]{20,30})/);
  if (m) t = m[1];
  t = t.replace(/^WL-/i, "").replace(/[^1-9A-HJ-NP-Za-km-z]/g, "");
  if (t.length < 20 || t.length > 30) return null;
  try {
    const bytes = unb58(t, LEN);
    const secret = bytes.slice(0, 16);
    const [a, b] = check(secret);
    return bytes[16] === a && bytes[17] === b ? secret : null;
  } catch {
    return null;
  }
}

export async function roomKeys(secret: Uint8Array): Promise<{ tag: string; key: Uint8Array }> {
  const s = b64(secret);
  const tag = hex((await sha256("woahlist/tag/" + s)).subarray(0, 12));
  const key = await sha256("woahlist/key/" + s);
  return { tag, key };
}

export function inviteLink(code: string): string {
  return `${location.origin}${import.meta.env.BASE_URL}#/join/${code}`;
}
