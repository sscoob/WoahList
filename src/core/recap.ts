// The year in review. Pure: a RoomView in, a list of scenes out.
import { RATING_MAX, shelfOf } from "./model";
import type { Item, MemberView, RoomView } from "./crdt";
import { computeRoomStats, type TasteMatch } from "./stats";

export const RECAP_MIN = 3;

export type RecapScene =
  | { kind: "intro"; posters: Item[] }
  | { kind: "count"; total: number; parts: { label: string; n: number }[]; busiest?: { label: string; n: number } }
  | { kind: "best"; item: Item; runners: Item[] }
  | { kind: "worst"; item: Item }
  | { kind: "fight"; item: Item; high: MemberView; low: MemberView; max: number; min: number }
  | { kind: "you"; n: number; avg: number; crew: number; type: RaterType; top?: Item }
  | { kind: "match"; match: TasteMatch; mine: boolean }
  | { kind: "crew"; awards: { label: string; detail: string; member: MemberView }[] }
  | { kind: "outro" };

export interface RaterType {
  name: string;
  line: string;
}

export interface Recap {
  year: number;
  /** December and January: the year is wrapped up. Any other month it's "so far". */
  final: boolean;
  items: Item[];
  scenes: RecapScene[];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** January still looks back at the year that just ended. */
export function recapYear(now: Date): { year: number; final: boolean } {
  const m = now.getMonth();
  return m === 0 ? { year: now.getFullYear() - 1, final: true } : { year: now.getFullYear(), final: m === 11 };
}

export function raterType(avg: number, crew: number, elevens: number, n: number): RaterType {
  if (elevens >= 2 && elevens / n >= 0.25) return { name: "The Hype Machine", line: "Everything is a masterpiece and you will defend it." };
  if (avg <= 2) return { name: "The Menace", line: "Movies fear you. Somebody has to say it." };
  if (avg <= crew - 1.5) return { name: "The Critic", line: "Tougher than the rest of the crew. Standards!" };
  if (avg >= crew + 1.5) return { name: "The Softie", line: "Kinder than the rest of the crew. You see the good." };
  if (avg >= 8) return { name: "The Good Picker", line: "You barely watch anything bad. How?" };
  return { name: "The Honest One", line: "Right in the middle of the crew. Trustworthy." };
}

const raters = (item: Item) => Object.keys(item.ratings).length;

export function computeRecap(view: RoomView, me: string, now = new Date()): Recap | null {
  const { year, final } = recapYear(now);
  const items = view.items.filter((i) => i.status.st === "done" && new Date(i.status.at).getFullYear() === year);
  if (items.length < RECAP_MIN) return null;
  const scenes: RecapScene[] = [];

  const withPoster = items.filter((i) => i.poster);
  scenes.push({ kind: "intro", posters: withPoster.length ? withPoster : items });

  const groups: [string, string, (i: Item) => boolean][] = [
    ["movie", "movies", (i) => !i.bucket && i.kind === "movie"],
    ["show", "shows", (i) => !i.bucket && (i.kind === "show" || i.kind === "anime")],
    ["read", "reads", (i) => shelfOf(i) === "read"],
    ["goal", "goals", (i) => !!i.bucket],
    ["other thing", "other things", (i) => shelfOf(i) === "watch" && !["movie", "show", "anime"].includes(i.kind)],
  ];
  const months = new Map<number, number>();
  for (const i of items) {
    const m = new Date(i.status.at).getMonth();
    months.set(m, (months.get(m) ?? 0) + 1);
  }
  const top = [...months].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  scenes.push({
    kind: "count",
    total: items.length,
    parts: groups.map(([one, many, test]) => {
      const n = items.filter(test).length;
      return { label: n === 1 ? one : many, n };
    }).filter((p) => p.n > 0),
    ...(months.size > 1 ? { busiest: { label: MONTHS[top[0]], n: top[1] } } : {}),
  });

  const rated = items.filter((i) => i.avg !== null).sort((a, b) => b.avg! - a.avg! || raters(b) - raters(a) || a.id.localeCompare(b.id));
  if (rated.length) scenes.push({ kind: "best", item: rated[0], runners: rated.slice(1, 4) });
  const last = rated.at(-1);
  if (last && rated.length > 1 && last.avg! < 4) scenes.push({ kind: "worst", item: last });

  // Everything below only counts this year's finished titles.
  const stats = computeRoomStats({ ...view, items }, me);
  const fight = stats.mostControversial;
  if (fight) {
    const votes = Object.entries(fight.item.ratings);
    const high = view.memberMap.get(votes.find(([, v]) => v === fight.max)![0]);
    const low = view.memberMap.get(votes.find(([, v]) => v === fight.min)![0]);
    if (high && low) scenes.push({ kind: "fight", item: fight.item, high, low, max: fight.max, min: fight.min });
  }

  const mine = items.filter((i) => i.ratings[me] !== undefined).sort((a, b) => b.ratings[me] - a.ratings[me] || b.status.at - a.status.at);
  if (mine.length >= 2 && stats.groupAvg !== null) {
    const avg = mine.reduce((n, i) => n + i.ratings[me], 0) / mine.length;
    const elevens = mine.filter((i) => i.ratings[me] === RATING_MAX).length;
    scenes.push({ kind: "you", n: mine.length, avg, crew: stats.groupAvg, type: raterType(avg, stats.groupAvg, elevens, mine.length), top: mine[0] });
  }

  const ours = stats.tasteMatches.find((m) => m.a.pub === me || m.b.pub === me);
  const match = ours ?? stats.tasteMatches[0];
  if (match) scenes.push({ kind: "match", match, mine: !!ours });

  const a = stats.awards;
  const awards = [
    a.hypeMachine && { label: "Hype machine", detail: `gives ${a.hypeMachine.avg.toFixed(1)} on average`, member: a.hypeMachine.member },
    a.toughestCritic && { label: "Toughest critic", detail: `gives ${a.toughestCritic.avg.toFixed(1)} on average`, member: a.toughestCritic.member },
    a.mostElevens && { label: "Biggest WOAH fan", detail: `${a.mostElevens.elevens} ${a.mostElevens.elevens === 1 ? "eleven" : "elevens"}`, member: a.mostElevens.member },
    a.mostActive && { label: "Most active", detail: `${a.mostActive.count} rated`, member: a.mostActive.member },
  ].filter((x) => !!x);
  if (awards.length > 1) scenes.push({ kind: "crew", awards });

  scenes.push({ kind: "outro" });
  return { year, final, items, scenes };
}
