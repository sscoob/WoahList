import { isOnline, type Presence } from "./store";

export interface PartyPing {
  id: string;
  title: string;
  itemId?: string;
  startAt: number;
  by: string;
  at: number;
}

export interface ActiveParty {
  party: PartyPing;
  by: string;
  countdown: string;
  readyPubs: string[];
}

export const PARTY_TTL_MS = 15 * 60_000;

export function isPartyActive(party: PartyPing | null | undefined, now: number): party is PartyPing {
  return !!party && party.startAt + PARTY_TTL_MS > now;
}

export function countdownText(startAt: number, now: number): string {
  const diff = startAt - now;
  if (diff > 30_000) {
    const mins = Math.max(1, Math.round(diff / 60_000));
    return `in ${mins}m`;
  }
  if (diff <= -45_000) {
    const mins = Math.max(1, Math.round(-diff / 60_000));
    return `started ${mins}m ago`;
  }
  return "starting now";
}

export function activeParty(
  presence: Record<string, Presence> | undefined,
  myParty: PartyPing | null,
  myReady: string | null,
  myPub: string,
  now: number,
): ActiveParty | null {
  let best: PartyPing | null = null;
  let bestBy = "";

  const consider = (p: PartyPing | null | undefined, fallbackBy: string) => {
    if (!isPartyActive(p, now)) return;
    const by = p.by || fallbackBy;
    if (
      !best ||
      p.at > best.at ||
      (p.at === best.at && (p.startAt > best.startAt || (p.startAt === best.startAt && p.id > best.id)))
    ) {
      best = p;
      bestBy = by;
    }
  };

  if (myParty) consider(myParty, myPub);
  if (presence) {
    for (const [pub, p] of Object.entries(presence)) {
      if (isOnline(p, now) && p.party) consider(p.party, pub);
    }
  }

  if (!best) return null;
  const party: PartyPing = best;

  const readySet = new Set<string>();
  if (bestBy) readySet.add(bestBy);
  if (myPub && myReady === party.id) readySet.add(myPub);
  if (presence) {
    for (const [pub, p] of Object.entries(presence)) {
      if (isOnline(p, now) && p.ready === party.id) readySet.add(pub);
    }
  }

  return {
    party,
    by: bestBy,
    countdown: countdownText(party.startAt, now),
    readyPubs: [...readySet],
  };
}
