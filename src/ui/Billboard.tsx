// The big picture on top of Next Up and Watching: what's first, in full width.
import { useRef, useState } from "preact/hooks";
import { Check, Info, Play } from "lucide-preact";
import { openModal, toast, useApp } from "../core/store";
import { bumpProgress, catOf, isReading, CAT_LABEL, SHELF_STATUS_INFO, type Shelf, type Status } from "../core/model";
import { setProgress } from "../core/engine";
import type { Item, RoomView } from "../core/crdt";
import { sfx } from "../core/sfx";
import { Backdrop, TitleArt } from "./Art";
import { moveItem } from "./Board";
import { Avatar, Poster, cx, floatUp, reduceMotion, tip } from "./common";

const MAX = 5;

export function Billboard({ tag, view, shelf, status, items }: { tag: string; view: RoomView; shelf: Shelf; status: Status; items: Item[] }) {
  const reel = items.slice(0, MAX);
  const [id, setId] = useState(reel[0].id);
  const at = Math.max(0, reel.findIndex((i) => i.id === id));
  const item = reel[at];
  const [held, setHeld] = useState(false);
  const calm = useApp((s) => !!s.settings.calm);
  // The last picture stays underneath while the new one fades in.
  const under = useRef<{ now: Item; before: Item | null }>({ now: item, before: null });
  if (under.current.now.id !== item.id) under.current = { now: item, before: under.current.now };
  const before = under.current.before;
  // The amber bar under the small poster is the timer: hovering or an open dialog pauses it (cinema.css).
  const turning = reel.length > 1 && !held && !calm && !reduceMotion();

  const watching = status === "watching";
  const cat = catOf(item);
  const next = bumpProgress(item.progress?.at, cat);
  const byParts = cat === "show" || cat === "anime" || isReading(cat);
  const verb = shelf === "read" ? "reading" : "watching";
  const info = SHELF_STATUS_INFO[shelf];
  const voters = item.votes.map((p) => view.memberMap.get(p)).filter((m) => !!m && !m.left);

  return (
    <section class={cx("bb", turning && "is-turning")} aria-label={watching ? `${info.watching.label} now` : "First in the queue"}>
      {before && <Backdrop item={before} key={"u" + before.id} class="bb-art" />}
      <Backdrop item={item} key={"n" + item.id} class="bb-art" />
      <div class="bb-body" key={"b" + item.id}>
        <TitleArt item={item} class="bb-title" as="h3" />
        <p class="bb-meta">
          {[CAT_LABEL[cat], item.year, watching ? item.progress?.at : `#${at + 1} in the queue`].filter(Boolean).map((t) => <span key={t}>{t}</span>)}
          {voters.length > 0 && !watching && (
            <span class="bb-votes" {...tip(`${voters.map((m) => m!.name).join(", ")} voted for this`)}>
              {voters.slice(0, 5).map((m) => <Avatar key={m!.pub} name={m!.name} color={m!.color} size={22} />)}
            </span>
          )}
        </p>
        {watching && item.progress?.note && <p class="bb-note">“{item.progress.note}”</p>}
        <div class="bb-acts">
          {watching && byParts ? (
            <button class="btn btn--primary" onClick={(e) => {
              sfx.pop();
              floatUp(e.currentTarget, "+1");
              setProgress(tag, item.id, { at: next, ...(item.progress?.note ? { note: item.progress.note } : {}) });
            }}>
              <Check size={17} strokeWidth={2.6} /> {item.progress?.at ? `Done with ${item.progress.at}` : `Start at ${next}`}
            </button>
          ) : watching ? (
            <button class="btn btn--primary" onClick={(e) => moveItem(tag, item, "done", e.currentTarget)}>
              <Check size={17} strokeWidth={2.6} /> Finished it
            </button>
          ) : (
            <button class="btn btn--primary" onClick={(e) => {
              moveItem(tag, item, "watching", e.currentTarget);
              toast(`${item.title} is in ${info.watching.label}`, { kind: "ok" });
            }}>
              <Play size={16} /> Start {verb}
            </button>
          )}
          <button class="btn bb-more" onClick={() => {
            sfx.open();
            openModal({ type: "item", id: item.id, ids: items.map((i) => i.id) });
          }}>
            <Info size={16} /> Details
          </button>
        </div>
      </div>
      {reel.length > 1 && (
        <div class="bb-strip" role="group" aria-label="Choose what the big picture shows">
          {reel.map((i, n) => (
            <button key={i.id} class={cx("bb-thumb", n === at && "is-on")} aria-pressed={n === at} aria-label={`Show ${i.title}`}
              onAnimationEnd={(e) => {
                if (turning && n === at && e.animationName === "fill-x") setId(reel[(at + 1) % reel.length].id);
              }}
              onClick={() => {
                sfx.tap();
                setHeld(true);
                setId(i.id);
              }}>
              <Poster src={i.poster} title={i.title} kind={catOf(i)} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
