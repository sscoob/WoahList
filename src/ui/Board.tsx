import { useRef, useState } from "preact/hooks";
import { CircleCheck, CircleDashed, CirclePlay, ListOrdered, Plus } from "lucide-preact";
import { openModal, useApp } from "../core/store";
import { reorderNext, setStatus } from "../core/engine";
import { KIND_LABEL, STATUS_INFO, colorOf, type Status } from "../core/model";
import type { Item, RoomView } from "../core/crdt";
import { sfx } from "../core/sfx";
import { Empty, KindIcon, Poster, RatingChip, centerOf, confetti, cx, tip, useFlip } from "./common";

const MOVE_ICON: Record<Status, typeof ListOrdered> = {
  next: ListOrdered,
  watching: CirclePlay,
  backlog: CircleDashed,
  done: CircleCheck,
};

export function moveItem(tag: string, item: Item, st: Status, from?: Element | null) {
  if (item.status.st === st) return;
  setStatus(tag, item.id, st);
  if (st === "done") {
    sfx.finish();
    if (from) {
      const c = centerOf(from);
      confetti(c.x, c.y, 14);
    }
  } else sfx.pop();
}

export function Board({ tag, view, status, filter }: { tag: string; view: RoomView; status: Status; filter: string }) {
  const items = view.byStatus[status];
  const f = filter.trim().toLowerCase();
  const shown = f ? items.filter((i) => i.title.toLowerCase().includes(f)) : items;
  const gridRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<string | null | undefined>(undefined);
  const synced = useApp((s) => s.synced[tag]);
  useFlip(gridRef);

  if (!items.length) {
    if (!synced && !view.items.length)
      return (
        <div class="grid">
          {Array.from({ length: 6 }, (_, i) => (
            <div class="card card--skeleton" key={i} style={{ "--i": i }}>
              <div class="poster skeleton" />
              <div class="skeleton skeleton-line" />
            </div>
          ))}
        </div>
      );
    return (
      <Empty title={STATUS_INFO[status].label + " is empty"} text={STATUS_INFO[status].empty} face={status === "done" ? "sleepy" : "woah"}>
        <button class="btn btn--primary" onClick={() => openModal({ type: "add" })}>
          <Plus size={18} /> Add something
        </button>
      </Empty>
    );
  }
  if (!shown.length) return <Empty title="No matches" text={`Nothing here matches “${filter}”.`} />;

  const canDrag = status === "next" && !f;

  return (
    <div class="grid" ref={gridRef} key={status}>
      {shown.map((item, i) => (
        <Card
          key={item.id}
          tag={tag}
          item={item}
          index={i}
          view={view}
          rank={status === "next" ? i + 1 : undefined}
          draggable={canDrag}
          dragging={dragId === item.id}
          dropBefore={canDrag && dragId !== null && dropAt === item.id && dragId !== item.id}
          onDragStart={() => setDragId(item.id)}
          onDragOver={(before) => setDropAt(before ? item.id : shown[i + 1]?.id ?? null)}
          onDrop={() => {
            if (dragId && dropAt !== undefined && dropAt !== dragId) {
              reorderNext(tag, dragId, dropAt);
              sfx.pop();
            }
            setDragId(null);
            setDropAt(undefined);
          }}
          onDragEnd={() => {
            setDragId(null);
            setDropAt(undefined);
          }}
        />
      ))}
    </div>
  );
}

function Card(props: {
  tag: string;
  item: Item;
  index: number;
  view: RoomView;
  rank?: number;
  draggable: boolean;
  dragging: boolean;
  dropBefore: boolean;
  onDragStart: () => void;
  onDragOver: (before: boolean) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}) {
  const { item, tag, view } = props;
  const me = useApp((s) => s.me?.pub ?? "");
  const mine = item.ratings[me];
  const raters = Object.keys(item.ratings);
  const count = raters.length;
  const ref = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={ref}
      data-flip={item.id}
      class={cx("card", props.dragging && "is-dragging", props.dropBefore && "is-drop")}
      style={{ "--i": Math.min(props.index, 14) }}
      draggable={props.draggable}
      onDragStart={(e) => {
        e.dataTransfer?.setData("text/plain", item.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        props.onDragStart();
      }}
      onDragOver={(e) => {
        if (!props.draggable) return;
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        props.onDragOver(e.clientX < r.left + r.width / 2);
      }}
      onDrop={(e) => {
        e.preventDefault();
        props.onDrop();
      }}
      onDragEnd={props.onDragEnd}
    >
      <button
        class="card-hit"
        onClick={() => {
          sfx.open();
          openModal({ type: "item", id: item.id });
        }}
        aria-label={`Open ${item.title}`}
      >
        <div class="card-poster">
          <Poster src={item.poster} title={item.title} kind={item.kind} />
          {props.rank !== undefined && <span class="card-rank">{props.rank}</span>}
          {item.avg !== null && (
            <span class="card-score">
              <RatingChip value={item.avg} count={count} size="sm" />
            </span>
          )}
          {count > 0 && (
            <span class="card-raters">
              {raters.slice(0, 4).map((p) => {
                const m = view.memberMap.get(p);
                return <i key={p} style={{ background: colorOf(m?.color) }} />;
              })}
            </span>
          )}
          {mine !== undefined && <span class="card-mine" title="Your rating">You {mine}</span>}
        </div>
        <div class="card-title">{item.title}</div>
        <div class="card-meta">
          <KindIcon kind={item.kind} size={12} />
          <span>{[item.year, KIND_LABEL[item.kind]].filter(Boolean).join(" · ")}</span>
        </div>
      </button>
      <div class="card-actions">
        {(["next", "watching", "backlog", "done"] as Status[])
          .filter((st) => st !== item.status.st)
          .map((st) => {
            const I = MOVE_ICON[st];
            return (
              <button
                key={st}
                class={cx("card-act", st === "done" && "card-act--done")}
                {...tip("Move to " + STATUS_INFO[st].label)}
                onClick={(e) => {
                  e.stopPropagation();
                  const el = ref.current;
                  if (el && el.animate) {
                    el.animate([{ transform: "none", opacity: 1 }, { transform: "scale(.88)", opacity: 0 }], { duration: 180, easing: "ease-in", fill: "forwards" });
                    setTimeout(() => moveItem(tag, item, st), 150);
                    if (st === "done") {
                      const c = centerOf(el);
                      confetti(c.x, c.y, 14);
                    }
                  } else moveItem(tag, item, st);
                }}
              >
                <I size={15} />
              </button>
            );
          })}
      </div>
    </div>
  );
}
