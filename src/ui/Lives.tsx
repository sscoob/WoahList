// Who is live right now. Small on purpose: the whole app shows it, only the Live tab needs the player.
import { useMemo } from "preact/hooks";
import { isOnline, useApp } from "../core/store";
import { cx } from "./common";

export interface LiveEntry {
  pub: string;
  name: string;
  color: number;
  sid: string;
  res: string;
  fps: number;
  since: number;
  viewers: string[];
}

/** Navigation only needs hosts. The stage also shows who's watching. */
export function useLives(tag: string | null, includeViewers = false): LiveEntry[] {
  const presence = useApp((s) => (tag ? s.presence[tag] : undefined));
  const view = useApp((s) => (tag ? s.views[tag] : undefined));
  const me = useApp((s) => s.me?.pub);
  const watching = useApp((s) => includeViewers && s.viewing && s.viewing.phase !== "ended" && s.viewing.phase !== "failed" && s.viewing.tag === tag ? s.viewing.sid : null);
  const tick = useApp((s) => presence ? s.tick : 0);
  return useMemo(() => {
    if (!presence || !view) return [];
    const now = Math.max(tick, Date.now());
    const viewersByStream = new Map<string, string[]>();
    const entries = Object.entries(presence);
    if (includeViewers) for (const [pub, p] of entries) {
      if (!p.v || !isOnline(p, now)) continue;
      const viewers = viewersByStream.get(p.v) ?? [];
      viewers.push(pub);
      viewersByStream.set(p.v, viewers);
    }
    const out: LiveEntry[] = [];
    for (const [pub, p] of entries) {
      if (!p.live || pub === me || !isOnline(p, now)) continue;
      const m = view.memberMap.get(pub);
      const viewers = (viewersByStream.get(p.live.sid) ?? []).filter((v) => v !== pub && v !== me);
      if (me && watching === p.live.sid) viewers.push(me);
      out.push({ pub, name: m?.name ?? "Someone", color: m?.color ?? 0, sid: p.live.sid, res: p.live.res, fps: p.live.fps, since: p.live.since, viewers });
    }
    return out.sort((a, b) => a.since - b.since);
  }, [presence, view, me, watching, tick, includeViewers]);
}

export const LivePill = ({ small }: { small?: boolean }) => <span class={cx("live-pill", small && "live-pill--sm")}>Live</span>;
