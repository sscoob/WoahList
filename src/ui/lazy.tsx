// Loads the second half of the app (extras.ts) once the first screen is up.
import { h, type ComponentChildren } from "preact";
import { useEffect, useReducer } from "preact/hooks";
import { toast } from "../core/store";

type Extras = typeof import("./extras");
export const extras: { now?: Extras } = {};
let loading: Promise<Extras> | undefined;

export function loadExtras(): Promise<Extras> {
  loading ??= import("./extras").then(
    (m) => (extras.now = m),
    (e) => {
      loading = undefined; // The next try starts over.
      throw e;
    },
  );
  return loading;
}

let told = 0;
export function extrasFailed() {
  if (Date.now() - told < 9000) return; // Two parts can fail at once. Say it once.
  told = Date.now();
  toast("Part of the app couldn't load. Check your internet, then reload.", { kind: "error", ms: 9000, action: { label: "Reload", run: () => location.reload() } });
}

function later<P extends object>(pick: (m: Extras) => (props: P) => ComponentChildren, quiet = false) {
  return function Later(props: P) {
    const [, redraw] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
      if (!extras.now) loadExtras().then(() => redraw(0), () => quiet || extrasFailed());
    }, []);
    return extras.now ? h(pick(extras.now) as (props: P) => never, props) : null;
  };
}

export const StreamStage = later((m) => m.StreamStage);
export const MiniPlayer = later((m) => m.MiniPlayer, true);
export const StatsPanel = later((m) => m.StatsPanel);
export const TierList = later((m) => m.TierList);
