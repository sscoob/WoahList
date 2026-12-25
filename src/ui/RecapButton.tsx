// The card that opens the year recap.
import { useMemo } from "preact/hooks";
import { ArrowRight } from "lucide-preact";
import { useApp } from "../core/store";
import { computeRecap, type Recap, type RecapScene } from "../core/recap";
import { catOf } from "../core/model";
import type { Item, RoomView } from "../core/crdt";
import { artOf } from "../core/art";
import { BucketIcon, Poster } from "./common";

export function Pic({ item, sharp = false }: { item: Item; sharp?: boolean }) {
  if (item.bucket) return <div class="reel-goal"><BucketIcon cat={item.bcat} size={30} /><span>{item.title}</span></div>;
  return <Poster src={item.poster} sharp={sharp ? artOf(item).poster : undefined} title={item.title} kind={catOf(item)} />;
}

function teaser(recap: Recap): string {
  const has = (k: RecapScene["kind"]) => recap.scenes.some((s) => s.kind === k);
  const extra = [has("best") && "one big favorite", has("fight") && "one big argument"].filter(Boolean);
  return `${recap.items.length} finished${extra.length ? `, ${extra.join(" and ")}` : " together"}.`;
}

export function RecapButton({ view, onOpen }: { view: RoomView; onOpen: () => void }) {
  const me = useApp((s) => s.me?.pub ?? "");
  const recap = useMemo(() => computeRecap(view, me), [view, me]);
  if (!recap) return null;
  const pics = recap.items.filter((i) => i.poster).sort((a, b) => (b.avg ?? -99) - (a.avg ?? -99)).slice(0, 5);
  return (
    <button class="recap-card" onClick={onOpen}>
      <span class="recap-card-text">
        <b>{recap.year}{recap.final ? " recap" : " so far"}</b>
        <small>{teaser(recap)}</small>
        <span class="recap-card-go">Play it <ArrowRight size={16} /></span>
      </span>
      <span class="recap-card-fan" aria-hidden="true">
        {pics.map((it, i) => <span key={it.id} style={{ "--i": i - (pics.length - 1) / 2 }}><Pic item={it} /></span>)}
      </span>
    </button>
  );
}
