import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ArrowUp, ArrowUpDown, BookOpen, ChevronDown, CircleCheck, CircleDashed, CirclePlay, Dices, ListOrdered, Plus } from "lucide-preact";
import { app, channelFor, openModal, toast, useApp } from "../core/store";
import { getRoom, reorderNext, setProgress, setStatus, toggleVote } from "../core/engine";
import { CATS, CAT_LABEL, SHELF_STATUS_INFO, shelfOf, type Shelf, bumpProgress, catOf, colorOf, type Cat, type Status } from "../core/model";
import { shelfItems, type Item, type RoomView } from "../core/crdt";
import { sfx } from "../core/sfx";
import { Empty, KindIcon, Poster, RatingChip, centerOf, confetti, cx, reduceMotion, tip, useFlip } from "./common";

const MOVE_ICON: Record<Status, typeof ListOrdered> = {
  next: ListOrdered,
  watching: CirclePlay,
  backlog: CircleDashed,
  done: CircleCheck,
};

type SortKey = "default" | "votes" | "rating" | "year" | "az";

export function VoteButton({ tag, item, view, me, showNames }: {
  tag: string;
  item: Item;
  view: RoomView;
  me: string;
  showNames?: boolean;
}) {
  if (item.status.st !== "next" && item.status.st !== "backlog") return null;
  const voted = item.votes.includes(me);
  const names = item.votes.map((pub) => pub === me ? "You" : view.memberMap.get(pub)?.name ?? "Someone");
  const vote = `Vote to ${shelfOf(item)} this next`;
  const label = `${voted ? "Remove vote for" : vote + " ·"} ${item.title} · ${names.length ? names.length + " voted: " + names.join(", ") : "No votes yet"}`;
  const button = (
    <button type="button" class={cx("chip upvote", voted && "is-on")} aria-pressed={voted} {...tip(label)}
      onClick={(e) => {
        e.stopPropagation();
        toggleVote(tag, item.id);
      }}>
      <ArrowUp size={15} />{names.length}
    </button>
  );
  return showNames ? (
    <div class="sheet-voters">
      {button}
      <span>{names.length ? names.join(", ") : vote}</span>
    </div>
  ) : button;
}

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

export function Board({ tag, view, shelf, status, filter }: { tag: string; view: RoomView; shelf: Shelf; status: Status; filter: string }) {
  const items = shelfItems(view, shelf)[status];
  const info = SHELF_STATUS_INFO[shelf][status];
  const tags = useMemo(() => [...new Set(items.flatMap((i) => i.tags))].sort(), [items]);
  const [mood, setMood] = useState("");
  useEffect(() => {
    if (mood && !tags.includes(mood)) setMood("");
  }, [tags, mood]);
  const [kind, setKind] = useState<Cat | "all">("all");
  const [sort, setSort] = useState<SortKey>("default");
  const [spotId, setSpotId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const pickTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const gridRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<string | null | undefined>(undefined);
  const synced = useApp((s) => s.synced[tag]);

  const kinds = useMemo(() => {
    const present = new Set<Cat>();
    for (const it of items) present.add(catOf(it));
    return CATS.filter((c) => present.has(c));
  }, [items]);

  // Reset kind filter if that kind disappears from this channel.
  useEffect(() => {
    if (kind !== "all" && !kinds.includes(kind)) setKind("all");
  }, [kinds, kind]);

  useEffect(() => {
    return () => {
      for (const t of pickTimers.current) clearTimeout(t);
    };
  }, []);

  const f = filter.trim().toLowerCase();
  const shown = useMemo(() => {
    let list = items;
    if (kind !== "all") list = list.filter((i) => catOf(i) === kind);
    if (mood) list = list.filter((i) => i.tags.includes(mood));
    const query = f.replace(/\s+/g, "-");
    if (f) list = list.filter((i) => i.title.toLowerCase().includes(f) || i.tags.some((t) => t.includes(query)));
    if (sort === "default") return list;
    const copy = [...list];
    // Stable sort preserves the original queue or recent order for ties.
    if (sort === "votes") copy.sort((a, b) => b.votes.length - a.votes.length);
    else if (sort === "rating") copy.sort((a, b) => (b.avg ?? -999) - (a.avg ?? -999) || a.title.localeCompare(b.title));
    else if (sort === "year") copy.sort((a, b) => (b.year ?? -1) - (a.year ?? -1) || a.title.localeCompare(b.title));
    else if (sort === "az") copy.sort((a, b) => a.title.localeCompare(b.title));
    return copy;
  }, [items, kind, mood, f, sort]);

  useFlip(gridRef, shown.map((i) => i.id).join(","));

  const pickRandom = () => {
    if (picking || shown.length < 2) return;
    for (const t of pickTimers.current) clearTimeout(t);
    pickTimers.current = [];
    const winner = shown[Math.floor(Math.random() * shown.length)];
    if (reduceMotion()) {
      sfx.success();
      openModal({ type: "item", id: winner.id });
      toast(`Random pick: ${winner.title}`, { kind: "ok" });
      return;
    }
    setPicking(true);
    const steps = 6;
    for (let s = 0; s < steps; s++) {
      const t = setTimeout(() => {
        const candidate = s === steps - 1 ? winner : shown[Math.floor(Math.random() * shown.length)];
        setSpotId(candidate.id);
        sfx.tick(s * 2 - 2);
      }, s * 75);
      pickTimers.current.push(t);
    }
    const end = setTimeout(() => {
      setPicking(false);
      setSpotId(null);
      const state = app.get();
      if (state.modal || state.active !== tag || state.channel !== channelFor(shelf, status)) return;
      const current = getRoom(tag)?.byId.get(winner.id);
      if (!current || shelfOf(current) !== shelf || current.status.st !== status) return;
      sfx.success();
      openModal({ type: "item", id: winner.id });
      toast(`Random pick: ${current.title}`, { kind: "ok" });
    }, steps * 75 + 140);
    pickTimers.current.push(end);
  };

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
      <Empty title={info.label + " is empty"} text={info.empty} face={status === "done" ? "sleepy" : "woah"}>
        <button class="btn btn--primary" onClick={() => openModal({ type: "add" })}>
          <Plus size={18} /> Add something
        </button>
      </Empty>
    );
  }

  const canDrag = status === "next" && !f && !mood && kind === "all" && sort === "default";
  const canPick = (status === "next" || status === "backlog") && shown.length >= 2;
  const showTools = items.length >= 2;

  const commitDrop = () => {
    if (dragId && dropAt !== undefined && dropAt !== dragId) {
      reorderNext(tag, dragId, dropAt);
      sfx.pop();
    }
    setDragId(null);
    setDropAt(undefined);
  };

  return (
    <>
      {showTools && (
        <div class="board-tools">
          {kinds.length >= 2 && (
            <div class="chips board-kinds" role="group" aria-label="Filter by type">
              <button
                class={cx("chip", kind === "all" && "is-on")}
                onClick={() => {
                  sfx.tap();
                  setKind("all");
                }}
              >
                All
              </button>
              {kinds.map((k) => (
                <button
                  key={k}
                  class={cx("chip", kind === k && "is-on")}
                  onClick={() => {
                    sfx.tap();
                    setKind(kind === k ? "all" : k);
                  }}
                >
                  <KindIcon kind={k} size={13} />
                  {CAT_LABEL[k]}
                </button>
              ))}
            </div>
          )}
          <div class="board-right">
            {canPick && (
              <button class="chip chip--pick" disabled={picking} onClick={pickRandom} {...tip(`Pick a random title to ${shelf}`)}>
                <Dices size={14} class={cx(picking && "spin")} />
                Pick one
              </button>
            )}
            <label class="sort-wrap" {...tip("Sort order")}>
              <ArrowUpDown size={13} />
              <select
                class="sort-select"
                aria-label="Sort order"
                value={sort}
                onChange={(e) => {
                  sfx.tap();
                  setSort((e.target as HTMLSelectElement).value as SortKey);
                }}
              >
                <option value="default">{status === "next" ? "Queue order" : "Recent"}</option>
                {(status === "next" || status === "backlog") && <option value="votes">Most voted</option>}
                <option value="rating">Highest rated</option>
                <option value="year">Newest year</option>
                <option value="az">A–Z</option>
              </select>
              <ChevronDown size={13} class="sort-chev" />
            </label>
          </div>
        </div>
      )}
      {tags.length > 0 && (
        <div class="chips board-tags" role="group" aria-label="Filter by tag">
          {tags.map((t) => (
            <button key={t} class={cx("chip", mood === t && "is-on")} aria-pressed={mood === t}
              onClick={() => { sfx.tap(); setMood(mood === t ? "" : t); }}>{t}</button>
          ))}
        </div>
      )}
      {!shown.length ? (
        <Empty
          title="No matches"
          text={f ? `Nothing here matches “${filter}”.` : "Try another type or tag."}
        >
          {(kind !== "all" || mood) && (
            <button class="btn btn--ghost btn--sm" onClick={() => { setKind("all"); setMood(""); }}>
              Clear type and tag
            </button>
          )}
        </Empty>
      ) : (
        <div
          class="grid"
          ref={gridRef}
          key={status}
          onDragOver={(e) => canDrag && e.preventDefault()}
          onDrop={(e) => {
            if (!canDrag) return;
            e.preventDefault();
            commitDrop();
          }}
        >
          {shown.map((item, i) => (
            <Card
              key={item.id}
              tag={tag}
              item={item}
              index={i}
              view={view}
              rank={canDrag ? i + 1 : undefined}
              draggable={canDrag}
              dragging={dragId === item.id}
              spotlight={spotId === item.id}
              dropBefore={canDrag && dragId !== null && dropAt === item.id && dragId !== item.id}
              dropAfter={canDrag && dragId !== null && dropAt === null && i === shown.length - 1 && dragId !== item.id}
              onDragStart={() => setDragId(item.id)}
              onDragOver={(before) => setDropAt(before ? item.id : shown[i + 1]?.id ?? null)}
              onDrop={commitDrop}
              onDragEnd={() => {
                setDragId(null);
                setDropAt(undefined);
              }}
            />
          ))}
        </div>
      )}
    </>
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
  spotlight: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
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
  const moving = useRef(false);

  return (
    <div
      ref={ref}
      data-flip={item.id}
      class={cx("card", count > 0 && "card--rated", props.dragging && "is-dragging", props.dropBefore && "is-drop", props.dropAfter && "is-drop-after", props.spotlight && "is-spot")}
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
        if (!props.draggable) return;
        e.preventDefault();
        e.stopPropagation();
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
          <Poster src={item.poster} title={item.title} kind={catOf(item)} />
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
        {item.tags.length > 0 && (
          <div class="card-tags">
            {[...item.tags].sort((a, b) => a.length - b.length).slice(0, 2).map((t) => <span key={t}>{t}</span>)}
            {item.tags.length > 2 && <b>+{item.tags.length - 2}</b>}
          </div>
        )}
      </button>
      <div class="card-details">
        <div class="card-meta">
          <KindIcon kind={catOf(item)} size={12} />
          <span>{[item.year, CAT_LABEL[catOf(item)]].filter(Boolean).join(" · ")}</span>
        </div>
        <VoteButton tag={tag} item={item} view={view} me={me} />
      </div>
      {(item.progress?.at || item.status.st === "watching") && (
        <div class="card-prog">
          {item.progress?.at && (
            <button
              type="button"
              class="card-prog-pill"
              title={item.progress.note ? `${item.progress.at} — ${item.progress.note}` : item.progress.at}
              onClick={() => {
                sfx.open();
                openModal({ type: "item", id: item.id });
              }}
            >
              {item.progress.at}
            </button>
          )}
          {item.status.st === "watching" && (
            <button
              type="button"
              class="card-prog-bump"
              {...tip(item.progress?.at ? `Bump to ${bumpProgress(item.progress.at, catOf(item))}` : `Start at ${bumpProgress(undefined, catOf(item))}`)}
              onClick={(e) => {
                e.stopPropagation();
                sfx.tap();
                const nextAt = bumpProgress(item.progress?.at, catOf(item));
                setProgress(tag, item.id, { at: nextAt, ...(item.progress?.note ? { note: item.progress.note } : {}) });
              }}
            >
              +1
            </button>
          )}
        </div>
      )}
      <div class="card-actions">
        {(["next", "watching", "backlog", "done"] as Status[])
          .filter((st) => st !== item.status.st)
          .map((st) => {
            const shelf = shelfOf(item);
            const I = st === "watching" && shelf === "read" ? BookOpen : MOVE_ICON[st];
            return (
              <button
                key={st}
                class={cx("card-act", st === "done" && "card-act--done")}
                {...tip("Move to " + SHELF_STATUS_INFO[shelf][st].label)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (moving.current) return;
                  moving.current = true;
                  const el = ref.current;
                  if (el && el.animate && !reduceMotion()) {
                    const exit = el.animate([{ transform: "none", opacity: 1 }, { transform: "scale(.88)", opacity: 0 }], { duration: 180, easing: "ease-in", fill: "forwards" });
                    // Switching tabs during the animation must not cancel the move.
                    setTimeout(() => {
                      const current = getRoom(tag)?.byId.get(item.id);
                      if (current?.status.st === item.status.st && current.status.at === item.status.at) moveItem(tag, current, st);
                      else {
                        exit.cancel();
                        moving.current = false;
                      }
                    }, 150);
                    if (st === "done") {
                      const c = centerOf(el);
                      confetti(c.x, c.y, 14);
                    }
                  } else moveItem(tag, item, st, el);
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
