import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { ArrowUp, ArrowUpDown, BookOpen, Check, CheckSquare, ChevronDown, CircleCheck, CircleDashed, CirclePlay, Clock, Compass, Dices, ExternalLink, LayoutGrid, List, ListOrdered, LoaderCircle, MapPin, Plus, RotateCw, Sparkles, Trash, X } from "lucide-preact";
import { app, channelFor, openModal, toast, useApp, type Channel } from "../core/store";
import { batchRemoveItems, batchRestoreItems, batchSetStatus, getRoom, go, moveInNext, reorderNext, setProgress, setStatus, toggleVote, updateSettings } from "../core/engine";
import { BUCKET_CATS, BUCKET_CAT_LABEL, CATS, CAT_LABEL, SHELF_LABEL, SHELF_STATUS_INFO, STATUSES, isMovieItem, shelfOf, type BucketCat, type Shelf, bumpProgress, catOf, colorOf, type Cat, type Status } from "../core/model";
import { boardMatches, pickIndex } from "../core/board";
import { clearRuntimeFailures, computeWatchlistRuntime, formatDecimalHours, formatHours, hydrateMovieRuntimes, type RuntimeBucket } from "../core/runtime";
import { shelfItems, type Item, type RoomView } from "../core/crdt";
import { sfx } from "../core/sfx";
import { cheer } from "../core/mascot";
import { startSpin } from "../core/spin";
import { hasArt, flyFrom } from "./Art";
import { Billboard } from "./Billboard";
import { RecapButton } from "./RecapButton";
import { BucketIcon, Empty, KindIcon, Poster, RatingChip, centerOf, confetti, cx, floatUp, pure, reduceMotion, tip, useFlip, useTilt, useWindow } from "./common";

const MOVE_ICON: Record<Status, typeof ListOrdered> = {
  next: ListOrdered,
  watching: CirclePlay,
  backlog: CircleDashed,
  done: CircleCheck,
};

/** Cards drawn at a time. Fills a big screen. */
const STEP = 24;

type SortKey = "default" | "votes" | "rating" | "year" | "az";

export function VoteButton({ tag, item, members, me, showNames }: {
  tag: string;
  item: Item;
  members: RoomView["memberMap"];
  me: string;
  showNames?: boolean;
}) {
  const isBucket = !!item.bucket;
  const canVote = item.status.st === "next" || item.status.st === "backlog" || (isBucket && item.status.st === "watching");
  if (!canVote) return null;
  const voted = item.votes.includes(me);
  const names = item.votes.map((pub) => pub === me ? "You" : members.get(pub)?.name ?? "Someone");
  const vote = isBucket ? "Count me in" : `Vote to ${shelfOf(item)} this next`;
  const label = `${voted ? (isBucket ? "Leave" : "Remove vote for") : vote + " ·"} ${item.title} · ${names.length ? names.length + (isBucket ? " down: " : " voted: ") + names.join(", ") : isBucket ? "Nobody yet" : "No votes yet"}`;
  const button = (
    <button type="button" class={cx("chip upvote", voted && "is-on")} aria-pressed={voted} {...tip(label)}
      onClick={(e) => {
        e.stopPropagation();
        if (!voted) floatUp(e.currentTarget, isBucket ? "I'm in" : "+1");
        toggleVote(tag, item.id);
      }}>
      <ArrowUp size={15} />
      {isBucket ? (names.length ? `${names.length} down` : "I'm down") : names.length}
    </button>
  );
  return showNames ? (
    <div class="sheet-voters">
      {button}
      <span>{names.length ? `${names.join(", ")}${isBucket ? " down" : ""}` : isBucket ? "Say you're in for this" : vote}</span>
    </div>
  ) : button;
}

export function moveItem(tag: string, item: Item, st: Status, from?: Element | null) {
  if (item.status.st === st) return;
  setStatus(tag, item.id, st);
  if (st === "done") {
    sfx.finish();
    cheer("joy", item.bucket ? "goal" : "done");
    if (from) {
      const c = centerOf(from);
      confetti(c.x, c.y, 14);
    }
  } else sfx.pop();
}

export function Board({ tag, view, shelf, status, filter, clearFilter, onJump }: {
  tag: string; view: RoomView; shelf: Shelf; status: Status; filter: string;
  clearFilter: () => void; onJump: (channel: Channel) => void;
}) {
  const me = useApp((s) => s.me?.pub ?? "");
  const blind = useApp((s) => !!s.settings.blind);
  const Entry = shelf === "bucket" ? BucketCard : Card;
  const isBucket = shelf === "bucket";
  const compact = useApp((s) => !isBucket && s.settings.layout === "list");
  const items = shelfItems(view, shelf)[status];
  const unrated = useMemo(() => status === "done" && items.length >= 2
    ? items.reduce((n, item) => item.ratings[me] === undefined ? n + 1 : n, 0) : 0, [items, status, me]);
  const [onlyUnrated, setOnlyUnrated] = useState(false);
  const needsRating = onlyUnrated && unrated > 0;
  useEffect(() => {
    if (!unrated) setOnlyUnrated(false);
  }, [unrated]);
  const info = SHELF_STATUS_INFO[shelf][status];
  const tags = useMemo(() => [...new Set(items.flatMap((i) => i.tags))].sort(), [items]);
  const [mood, setMood] = useState("");
  useEffect(() => {
    if (mood && !tags.includes(mood)) setMood("");
  }, [tags, mood]);
  const [kind, setKind] = useState<Cat | "all">("all");
  const [bcat, setBcat] = useState<BucketCat | "all">("all");
  const [sort, setSort] = useState<SortKey>("default");
  const acts = useRef<CardActs>(null!);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<string | null | undefined>(undefined);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const synced = useApp((s) => !view.items.length && s.synced[tag]);

  const bucketStats = useMemo(() => {
    if (!isBucket) return null;
    const total = STATUSES.reduce((n, st) => n + view.bucketByStatus[st].length, 0);
    const done = view.bucketByStatus.done.length;
    return { total, done, pct: total ? Math.round((done / total) * 100) : 0 };
  }, [isBucket, view]);

  const kinds = useMemo(() => {
    if (isBucket) return [];
    const present = new Set<Cat>();
    for (const it of items) present.add(catOf(it));
    return CATS.filter((c) => present.has(c));
  }, [items, isBucket]);

  const bcats = useMemo(() => {
    if (!isBucket) return [];
    const present = new Set<BucketCat>();
    for (const it of items) if (it.bcat) present.add(it.bcat);
    return BUCKET_CATS.filter((c) => present.has(c));
  }, [items, isBucket]);

  // Reset kind/category filter if it disappears from this channel.
  useEffect(() => {
    if (kind !== "all" && !kinds.includes(kind)) setKind("all");
  }, [kinds, kind]);
  useEffect(() => {
    if (bcat !== "all" && !bcats.includes(bcat)) setBcat("all");
  }, [bcats, bcat]);

  const f = filter.trim().toLowerCase();
  const matches = useMemo(() => boardMatches(view, shelf, status, f), [view, shelf, status, f]);
  const shown = useMemo(() => {
    const list = needsRating || mood || kind !== "all" || bcat !== "all"
      ? matches.items.filter((i) =>
          (!needsRating || i.ratings[me] === undefined) &&
          (!mood || i.tags.includes(mood)) &&
          (kind === "all" || catOf(i) === kind) &&
          (bcat === "all" || i.bcat === bcat))
      : matches.items;
    if (sort === "default") return list;
    const copy = [...list];
    // Stable sort preserves the original queue or recent order for ties.
    if (sort === "votes") copy.sort((a, b) => b.votes.length - a.votes.length);
    else if (sort === "rating") copy.sort((a, b) => (b.avg ?? -999) - (a.avg ?? -999) || a.title.localeCompare(b.title));
    else if (sort === "year") copy.sort((a, b) => (b.year ?? -1) - (a.year ?? -1) || a.title.localeCompare(b.title));
    else if (sort === "az") copy.sort((a, b) => a.title.localeCompare(b.title));
    return copy;
  }, [matches, needsRating, me, kind, bcat, mood, sort]);

  const order = useMemo(() => shown.map((i) => i.id).join(","), [shown]);
  const shownIds = useMemo(() => shown.map((i) => i.id), [shown]);
  const prevFilter = useRef(f);
  const { list: gridRef, shown: drawn, spacer } = useWindow(shown.length, STEP);
  useFlip(gridRef, compact ? "list:" + order : order, f === prevFilter.current);
  useLayoutEffect(() => {
    prevFilter.current = f;
  }, [f]);
  useTilt(gridRef, `${shelf}${status}${compact}${!shown.length}`);
  // Keep multi-select clean when items disappear or the user hits Escape.
  useEffect(() => {
    if (!selecting) return;
    if (shown.length < 2) {
      setSelecting(false);
      setSelected(new Set());
      return;
    }
    const valid = new Set(shownIds);
    setSelected((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [selecting, order]);
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !app.get().modal) {
        e.preventDefault();
        setSelecting(false);
        setSelected(new Set());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selecting]);

  const toggleSelect = (id: string) => {
    sfx.tap();
    setSelecting(true);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const exitSelect = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  const runBatchMove = (st: Status, from?: Element | null) => {
    const pickedIds = shownIds.filter((id) => selected.has(id));
    if (!pickedIds.length) return;
    const moved = batchSetStatus(tag, pickedIds, st);
    exitSelect();
    if (!moved) return;
    if (st === "done") {
      sfx.finish();
      cheer("joy", isBucket ? "goal" : "done");
      if (from) {
        const c = centerOf(from);
        confetti(c.x, c.y, 18);
      }
    } else sfx.pop();
    toast(`Moved ${moved} ${moved === 1 ? (isBucket ? "goal" : "title") : (isBucket ? "goals" : "titles")} to ${SHELF_STATUS_INFO[shelf][st].label}`, { kind: "ok" });
  };
  const runBatchRemove = () => {
    const pickedIds = shownIds.filter((id) => selected.has(id));
    if (!pickedIds.length) return;
    const removed = batchRemoveItems(tag, pickedIds);
    exitSelect();
    if (!removed.length) return;
    sfx.remove();
    toast(`Removed ${removed.length} ${removed.length === 1 ? (isBucket ? "goal" : "title") : (isBucket ? "goals" : "titles")}`, {
      action: {
        label: "Undo",
        run: () => {
          batchRestoreItems(tag, removed);
          sfx.pop();
        },
      },
      ms: 6500,
    });
  };
  const lastPick = useRef<string | null>(null);
  const pickRandom = () => {
    if (shown.length < 2) return;
    const winner = shownIds[pickIndex(shown.length, shownIds.indexOf(lastPick.current ?? ""), Math.random())];
    lastPick.current = winner;
    cheer("curious", "pick");
    startSpin(tag, shelf, shownIds, winner);
  };

  if (!items.length && !f) {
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
      <>
        {bucketStats && bucketStats.total > 0 && <BucketMeter stats={bucketStats} />}
        {shelf === "watch" && <WatchTimeBar tag={tag} view={view} status={status} />}
        <Empty title={info.label + " is empty"} text={info.empty} face={status === "done" ? "sleepy" : "curious"}>
          <button class="btn btn--primary" onClick={() => openModal({ type: "add" })}>
            <Plus size={18} /> {isBucket ? "Add a goal" : "Add something"}
          </button>
        </Empty>
      </>
    );
  }

  const filtered = !!f || !!mood || needsRating || kind !== "all" || bcat !== "all";
  // The big picture on top follows the real queue, so it steps aside for filters, sorting and the compact view.
  const featured = !isBucket && !compact && !filtered && sort === "default" && !selecting && (status === "next" || status === "watching") ? items.filter(hasArt) : [];
  const tagsInline = tags.length > 0 && !isBucket && kinds.length >= 2 && kinds.length + tags.length <= 8;
  const canDrag = status === "next" && !filtered && sort === "default" && !selecting;
  const canPick = (status === "next" || status === "backlog") && shown.length >= 2 && !selecting;
  const showTools = items.length >= 2 || (!isBucket && items.length > 0);

  const tagChips = tags.map((t) => (
    <button key={"#" + t} class={cx("chip", mood === t && "is-on")} aria-pressed={mood === t} aria-label={`Tag ${t}`}
      onClick={() => { sfx.tap(); setMood(mood === t ? "" : t); }}>{t}</button>
  ));

  const commitDrop = () => {
    if (dragId && dropAt !== undefined && dropAt !== dragId) {
      reorderNext(tag, dragId, dropAt);
      sfx.pop();
    }
    setDragId(null);
    setDropAt(undefined);
  };

  acts.current = {
    ids: shownIds,
    select: toggleSelect,
    dragStart: setDragId,
    dragOver: (id, before) => setDropAt(before ? id : shownIds[shownIds.indexOf(id) + 1] ?? null),
    drop: commitDrop,
    dragEnd: () => {
      setDragId(null);
      setDropAt(undefined);
    },
  };

  return (
    <>
      {bucketStats && bucketStats.total > 0 && <BucketMeter stats={bucketStats} />}
      {featured.length > 0 && <Billboard tag={tag} view={view} shelf={shelf} status={status} items={featured} />}
      {shelf === "watch" && !selecting && <WatchTimeBar tag={tag} view={view} status={status} />}
      {status === "done" && shelf !== "read" && !filtered && !selecting && (
        <RecapButton view={view} onOpen={() => { sfx.open(); openModal({ type: "recap" }); }} />
      )}
      {matches.others.length > 0 && (
        <div class="chips board-also" role="group" aria-label="Matches in other tabs">
          <span>Also in:</span>
          {matches.others.map((match) => {
            const target = channelFor(match.shelf, match.status);
            return (
              <button key={target} class="chip" onClick={() => { sfx.tap(); onJump(target); }}>
                {SHELF_LABEL[match.shelf]} · {SHELF_STATUS_INFO[match.shelf][match.status].label} ({match.count})
              </button>
            );
          })}
        </div>
      )}
      {showTools && (
        <div class="board-tools">
          {!isBucket && kinds.length >= 2 && (
            <div class="chips board-kinds" role="group" aria-label="Filter by type">
              <button
                aria-pressed={kind === "all"}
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
                  aria-pressed={kind === k}
                  onClick={() => {
                    sfx.tap();
                    setKind(kind === k ? "all" : k);
                  }}
                >
                  <KindIcon kind={k} size={13} />
                  {CAT_LABEL[k]}
                </button>
              ))}
              {tagsInline && <i class="chip-gap" aria-hidden="true" />}
              {tagsInline && tagChips}
            </div>
          )}
          {isBucket && bcats.length >= 2 && (
            <div class="chips board-kinds" role="group" aria-label="Filter by category">
              <button
                class={cx("chip", bcat === "all" && "is-on")}
                aria-pressed={bcat === "all"}
                onClick={() => {
                  sfx.tap();
                  setBcat("all");
                }}
              >
                All
              </button>
              {bcats.map((c) => (
                <button
                  key={c}
                  class={cx("chip", bcat === c && "is-on")}
                  aria-pressed={bcat === c}
                  onClick={() => {
                    sfx.tap();
                    setBcat(bcat === c ? "all" : c);
                  }}
                >
                  <BucketIcon cat={c} size={13} />
                  {BUCKET_CAT_LABEL[c]}
                </button>
              ))}
            </div>
          )}
          <div class="board-right">
            {unrated > 0 && (
              <button class={cx("chip", needsRating && "is-on")} aria-pressed={needsRating}
                onClick={() => { sfx.tap(); setOnlyUnrated(!needsRating); }}>
                Unrated ({unrated})
              </button>
            )}
            {canPick && (
              <button class="chip chip--pick" onClick={pickRandom} {...tip(isBucket ? "Pick a random goal to do" : `Pick a random title to ${shelf}`)}>
                <Dices size={14} />
                Pick one
              </button>
            )}
            {shown.length >= 2 && (
              <button
                class={cx("chip", selecting && "is-on")}
                aria-pressed={selecting}
                {...tip(selecting ? "Done selecting" : "Select multiple items")}
                onClick={() => {
                  sfx.tap();
                  if (selecting) exitSelect();
                  else setSelecting(true);
                }}
              >
                <CheckSquare size={14} />
                {selecting ? "Done" : "Select"}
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
                {(status === "next" || status === "backlog" || (isBucket && status === "watching")) && <option value="votes">Most voted</option>}
                <option value="rating">Highest rated</option>
                {!isBucket && <option value="year">Newest year</option>}
                <option value="az">A–Z</option>
              </select>
              <ChevronDown size={13} class="sort-chev" />
            </label>
            {!isBucket && (
              <button class="chip board-layout" {...tip(compact ? "Switch to grid view" : "Switch to list view")}
                onClick={() => { sfx.tap(); updateSettings({ layout: compact ? "grid" : "list" }); }}>
                {compact ? <LayoutGrid size={16} /> : <List size={17} />}
              </button>
            )}
          </div>
        </div>
      )}
      {tags.length > 0 && !tagsInline && (
        <div class="chips board-tags" role="group" aria-label="Filter by tag">
          {tagChips}
        </div>
      )}
      {(filtered || sort !== "default") && (
        <div class="board-summary">
          <span role="status">{filtered ? `${shown.length} of ${items.length} shown` : `${items.length} shown`}</span>
          <button class="link-btn" onClick={() => {
            sfx.tap();
            setKind("all");
            setBcat("all");
            setMood("");
            setOnlyUnrated(false);
            setSort("default");
            clearFilter();
          }}>Reset all</button>
        </div>
      )}
      {!shown.length ? (
        <Empty
          title="No matches"
          text={
            f && matches.others.length > 0
              ? `Nothing in this tab matches “${filter}”. Jump to a tab above to see matches.`
              : f
                ? `Nothing here matches “${filter}”.`
                : isBucket
                  ? "Try another category or tag."
                  : "Try another type or tag."
          }
        />
      ) : (
        <div
          class={cx(isBucket ? "bucket-list" : compact ? "compact-list" : "grid", selecting && "is-selecting", !!f && "is-filtering")}
          onKeyDown={(e) => {
            if (!canDrag || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            const card = (e.target as HTMLElement).closest<HTMLElement>("[data-flip]");
            const id = card?.dataset.flip;
            if (!card || !id) return;
            e.preventDefault();
            moveInNext(tag, id, e.key === "ArrowUp" ? -1 : 1);
            requestAnimationFrame(() => {
              if (!card.isConnected) return;
              (e.target as HTMLElement).focus({ preventScroll: true });
              card.scrollIntoView({ block: "nearest" });
            });
          }}
          ref={gridRef}
          key={status}
          onDragOver={(e) => canDrag && e.preventDefault()}
          onDrop={(e) => {
            if (!canDrag) return;
            e.preventDefault();
            commitDrop();
          }}
        >
          {(drawn < shown.length ? shown.slice(0, drawn) : shown).map((item, i) => (
            <Entry
              me={me}
              blind={blind}
              key={item.id}
              tag={tag}
              item={item}
              wave={i < STEP ? Math.min(i, 14) : 0}
              members={view.memberMap}
              rank={canDrag ? i + 1 : undefined}
              draggable={canDrag}
              dragging={dragId === item.id}
              compact={compact}
              selecting={selecting}
              selected={selected.has(item.id)}
              dropBefore={canDrag && dragId !== null && dropAt === item.id && dragId !== item.id}
              dropAfter={canDrag && dragId !== null && dropAt === null && i === shown.length - 1 && dragId !== item.id}
              acts={acts}
            />
          ))}
        </div>
      )}
      {shown.length > 0 && spacer}
      {selecting && (
        <div class="batch-bar" role="region" aria-label="Batch actions">
          <div class="batch-head">
            <div class="batch-info">
              <b>{selected.size}</b>
              <span>selected</span>
              <button
                type="button"
                class="link-btn"
                onClick={() => {
                  sfx.tap();
                  setSelected(selected.size === shownIds.length ? new Set() : new Set(shownIds));
                }}
              >
                {selected.size === shownIds.length ? "Clear" : "Select all"}
              </button>
            </div>
            <button
              type="button"
              class="icon-btn icon-btn--xs batch-close"
              aria-label="Exit selection"
              onClick={() => {
                sfx.tap();
                exitSelect();
              }}
            >
              <X size={16} />
            </button>
          </div>
          <div class="batch-acts">
            {(["next", "watching", "backlog", "done"] as Status[])
              .filter((st) => st !== status)
              .map((st) => {
                const I = st === "watching" && shelf === "read" ? BookOpen : st === "watching" && isBucket ? Compass : st === "backlog" && isBucket ? Sparkles : MOVE_ICON[st];
                return (
                  <button
                    key={st}
                    type="button"
                    class={cx("btn btn--sm", st === "done" ? "btn--primary" : "btn--ghost")}
                    disabled={!selected.size}
                    onClick={(e) => runBatchMove(st, e.currentTarget)}
                  >
                    <I size={14} />
                    <span>{SHELF_STATUS_INFO[shelf][st].short}</span>
                  </button>
                );
              })}
            <button
              type="button"
              class="btn btn--danger-ghost btn--sm batch-rm"
              disabled={!selected.size}
              onClick={runBatchRemove}
              {...tip("Remove selected")}
            >
              <Trash size={14} />
              <span class="batch-rm-lbl">Remove</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function BucketMeter({ stats }: { stats: { total: number; done: number; pct: number } }) {
  return (
    <div class={cx("bucket-meter", stats.pct === 100 && "is-complete")} role="progressbar" aria-valuenow={stats.pct} aria-label={`Bucketlist progress: ${stats.done} of ${stats.total} checked off`}>
      <div class="bucket-meter-top">
        <span class="bucket-meter-lbl">
          <Sparkles size={14} />
          <b>{stats.done}</b> of <b>{stats.total}</b> checked off
        </span>
        <span class="bucket-meter-pct">{stats.pct}%</span>
      </div>
      <div class="bucket-meter-track">
        <div class="bucket-meter-fill" style={{ width: `${stats.pct}%` }} />
      </div>
    </div>
  );
}

function runtimeCountText(b: RuntimeBucket) {
  if (b.total === 0) return "0 movies";
  if (b.missing === 0) return `${b.total} ${b.total === 1 ? "movie" : "movies"}`;
  return `${b.counted} of ${b.total} movies`;
}

function WatchTimeBar({ tag, view, status }: { tag: string; view: RoomView; status: Status }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rev, setRev] = useState(0);
  const [retryKey, setRetryKey] = useState(0);

  const watchMovies = useMemo(
    () => [
      ...view.watchByStatus[status],
      ...STATUSES.filter((st) => st !== status).flatMap((st) => view.watchByStatus[st]),
    ].filter(isMovieItem),
    [view.watchByStatus.next, view.watchByStatus.watching, view.watchByStatus.backlog, view.watchByStatus.done, status],
  );

  useEffect(() => {
    if (!watchMovies.length) return;
    return hydrateMovieRuntimes(watchMovies, (busy) => {
      setLoading(busy);
      setRev((n) => n + 1);
    });
  }, [watchMovies, retryKey]);

  const rt = useMemo(() => computeWatchlistRuntime(view), [view.watchByStatus, rev]);
  if (rt.all.total === 0) return null;

  const cur = rt.byStatus[status];
  const curLabel = SHELF_STATUS_INFO.watch[status].label;
  const pillVal = (b: RuntimeBucket) =>
    b.counted > 0 ? `${formatHours(b.mins)}${b.missing > 0 ? "+" : ""}` : loading && b.total > 0 ? "…" : "0m";
  const pillTip = (b: RuntimeBucket, desc: string) =>
    `${b.mins ? `${formatDecimalHours(b.mins)} (${b.mins.toLocaleString()} min)` : "0m"} · ${runtimeCountText(b)} ${desc}${b.missing > 0 ? " — tap bar for details" : ""}`;
  const cells: { key: string; label: string; bucket: RuntimeBucket; st?: Status; tone?: "accent" | "total" }[] = [
    { key: "next", label: "Next Up", bucket: rt.byStatus.next, st: "next" },
    { key: "watching", label: "Watching", bucket: rt.byStatus.watching, st: "watching" },
    { key: "backlog", label: "Not Watched", bucket: rt.byStatus.backlog, st: "backlog" },
    { key: "done", label: "Finished", bucket: rt.byStatus.done, st: "done" },
    { key: "unfin", label: "Not finished", bucket: rt.notFinished, tone: "accent" },
    { key: "all", label: "All Watchlist", bucket: rt.all, tone: "total" },
  ];

  return (
    <section class={cx("watch-time", open && "is-open")} aria-label="Movie watch time">
      <button
        type="button"
        class="watch-time-bar"
        aria-expanded={open}
        onClick={() => {
          sfx.tap();
          setOpen((v) => !v);
        }}
      >
        <span class="watch-time-main">
          {loading ? <LoaderCircle size={14} class="spin watch-time-ico" /> : <Clock size={14} class="watch-time-ico" />}
          <span class="watch-time-cur">
            {curLabel}:{" "}
            <b title={cur.mins ? `${formatDecimalHours(cur.mins)} (${cur.mins.toLocaleString()} min)` : undefined}>
              {cur.counted > 0 ? formatHours(cur.mins) : loading && cur.total > 0 ? "Checking…" : "0m"}
            </b>
            <small> · {runtimeCountText(cur)}</small>
          </span>
        </span>
        <span class="watch-time-pills">
          <span class="watch-time-pill" title={pillTip(rt.notFinished, "not finished")}>
            Not finished <b>{pillVal(rt.notFinished)}</b>
          </span>
          <span class="watch-time-pill" title={pillTip(rt.byStatus.done, "finished")}>
            Finished <b>{pillVal(rt.byStatus.done)}</b>
          </span>
          <span class="watch-time-pill watch-time-pill--total" title={pillTip(rt.all, "total")}>
            Total <b>{pillVal(rt.all)}</b>
          </span>
          <ChevronDown size={14} class="watch-time-chev" />
        </span>
      </button>
      {open && (
        <div class="watch-time-grid">
          {cells.map((c) => {
            const inner = (
              <>
                <span class="watch-time-lbl">{c.label}</span>
                <b class="watch-time-val">{c.bucket.counted > 0 ? formatHours(c.bucket.mins) : "0m"}</b>
                <small class="watch-time-sub">
                  {runtimeCountText(c.bucket)}
                  {c.bucket.mins > 0 ? ` · ${formatDecimalHours(c.bucket.mins)}` : ""}
                </small>
              </>
            );
            return c.st ? (
              <button
                key={c.key}
                type="button"
                class={cx("watch-time-cell is-link", c.st === status && "is-now")}
                onClick={() => {
                  if (c.st !== status) {
                    sfx.tap();
                    go(tag, c.st!);
                  }
                }}
              >
                {inner}
              </button>
            ) : (
              <div key={c.key} class={cx("watch-time-cell", c.tone === "accent" && "is-accent", c.tone === "total" && "is-total")}>
                {inner}
              </div>
            );
          })}
          {(rt.all.missing > 0 || rt.nonMovies > 0) && (
            <div class="watch-time-foot">
              {rt.all.missing > 0 && !loading && (
                <>
                  <div class="watch-time-note-row">
                    <p class="watch-time-note">
                      Only verified runtimes are counted. {rt.all.missing} {rt.all.missing === 1 ? "movie doesn't" : "movies don't"} have a runtime yet — tap one to enter minutes.
                    </p>
                    <button
                      type="button"
                      class="link-btn watch-time-recheck"
                      onClick={() => {
                        sfx.tap();
                        clearRuntimeFailures(rt.missingItems);
                        setRetryKey((k) => k + 1);
                      }}
                    >
                      <RotateCw size={12} /> Recheck
                    </button>
                  </div>
                  <div class="watch-time-missing">
                    {rt.missingItems.slice(0, 6).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        class="chip"
                        onClick={() => {
                          sfx.open();
                          openModal({ type: "item", id: m.id, ids: rt.missingItems.map((x) => x.id) });
                        }}
                      >
                        {m.title}
                      </button>
                    ))}
                    {rt.missingItems.length > 6 && <span class="muted small">+{rt.missingItems.length - 6} more</span>}
                  </div>
                </>
              )}
              {rt.nonMovies > 0 && (
                <p class="watch-time-note watch-time-note--quiet">
                  Movies only · {rt.nonMovies} {rt.nonMovies === 1 ? "show or series" : "shows & series"} on this Watchlist not included.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

interface CardProps {
  me: string;
  blind: boolean;
  tag: string;
  item: Item;
  /** Place in the entrance wave. */
  wave: number;
  members: RoomView["memberMap"];
  rank?: number;
  draggable: boolean;
  dragging: boolean;
  compact: boolean;
  selecting: boolean;
  selected: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  acts: { current: CardActs };
}

/** What cards ask the board to do. Behind one steady ref, so a card only redraws when its own title changed. */
interface CardActs {
  ids: string[];
  select: (id: string) => void;
  dragStart: (id: string) => void;
  dragOver: (id: string, before: boolean) => void;
  drop: () => void;
  dragEnd: () => void;
}

const BucketCard = pure(function BucketCard(props: CardProps) {
  const { item, tag, members, me } = props;
  const isDone = item.status.st === "done";
  const count = Object.keys(item.ratings).length;
  const hideScore = props.blind && item.ratings[me] === undefined && count > 0;
  const ref = useRef<HTMLDivElement>(null);

  const toggleCheck = (e: Event) => {
    e.stopPropagation();
    const nextSt: Status = isDone ? "backlog" : "done";
    moveItem(tag, item, nextSt, e.currentTarget as Element);
  };

  return (
    <div
      ref={ref}
      data-flip={item.id}
      class={cx("bcard", isDone && "is-done", props.selected && "is-selected", props.dragging && "is-dragging", props.dropBefore && "is-drop", props.dropAfter && "is-drop-after")}
      style={{ "--i": props.wave }}
      draggable={props.draggable}
      onDragStart={(e) => {
        e.dataTransfer?.setData("text/plain", item.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        props.acts.current.dragStart(item.id);
      }}
      onDragOver={(e) => {
        if (!props.draggable) return;
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        props.acts.current.dragOver(item.id, e.clientY < r.top + r.height / 2);
      }}
      onDrop={(e) => {
        if (!props.draggable) return;
        e.preventDefault();
        e.stopPropagation();
        props.acts.current.drop();
      }}
      onDragEnd={() => props.acts.current.dragEnd()}
    >
      {props.selecting ? (
        <button
          type="button"
          class={cx("select-mark", props.selected && "is-on")}
          role="checkbox"
          aria-checked={props.selected}
          aria-label={`Select ${item.title}`}
          onClick={(e) => {
            e.stopPropagation();
            props.acts.current.select(item.id);
          }}
        >
          {props.selected && <Check size={14} strokeWidth={3} />}
        </button>
      ) : (
        <button
          type="button"
          class={cx("bcheck", isDone && "is-on")}
          role="checkbox"
          aria-checked={isDone}
          {...tip(isDone ? `Uncheck ${item.title}` : `Check off ${item.title}`)}
          onClick={toggleCheck}
        >
          {isDone && <Check size={14} strokeWidth={3} />}
        </button>
      )}

      <button
        type="button"
        class="bcard-main"
        onClick={(e) => {
          if (props.selecting || e.shiftKey) {
            e.preventDefault();
            props.acts.current.select(item.id);
            return;
          }
          sfx.open();
          openModal({ type: "item", id: item.id, ids: props.acts.current.ids });
        }}
      >
        <div class="bcard-head">
          {props.rank !== undefined && <span class="bcard-rank">#{props.rank}</span>}
          <span class="bcard-title">{item.title}</span>
          {hideScore ? (
            <span class="rchip rchip--sm rchip--blind" title="Rate to reveal">?</span>
          ) : (
            item.avg !== null && <RatingChip value={item.avg} count={count} size="sm" />
          )}
        </div>
        {(item.sub || item.bcat || item.progress?.at || item.tags.length > 0) && (
          <div class="bcard-meta">
            {item.bcat && (
              <span class="bcard-cat">
                <BucketIcon cat={item.bcat} size={12} />
                {BUCKET_CAT_LABEL[item.bcat]}
              </span>
            )}
            {item.sub && (
              <span class="bcard-sub">
                <MapPin size={12} />
                {item.sub}
              </span>
            )}
            {item.progress?.at && <span class="bcard-prog">{item.progress.at}</span>}
            {item.tags.slice(0, 3).map((t) => (
              <span key={t} class="bcard-tag">{t}</span>
            ))}
            {item.tags.length > 3 && <span class="bcard-tag">+{item.tags.length - 3}</span>}
          </div>
        )}
      </button>

      <div class="bcard-side">
        {item.url && (
          <a
            class="icon-btn icon-btn--xs"
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            {...tip("Open link")}
            onClick={(e) => {
              e.stopPropagation();
              sfx.tap();
            }}
          >
            <ExternalLink size={14} />
          </a>
        )}
        {item.status.st === "watching" && (
          <button
            type="button"
            class="card-prog-bump"
            {...tip(item.progress?.at ? `Bump to ${bumpProgress(item.progress.at, catOf(item), true)}` : `Start at ${bumpProgress(undefined, catOf(item), true)}`)}
            onClick={(e) => {
              e.stopPropagation();
              sfx.tap();
              floatUp(e.currentTarget, "+1");
              const nextAt = bumpProgress(item.progress?.at, catOf(item), true);
              setProgress(tag, item.id, { at: nextAt, ...(item.progress?.note ? { note: item.progress.note } : {}) });
            }}
          >
            +1
          </button>
        )}
        <VoteButton tag={tag} item={item} members={members} me={me} />
        <div class="bcard-acts">
          {(["next", "watching", "backlog", "done"] as Status[])
            .filter((st) => st !== item.status.st)
            .map((st) => {
              const I = st === "watching" ? Compass : st === "backlog" ? Sparkles : MOVE_ICON[st];
              return (
                <button
                  key={st}
                  type="button"
                  class={cx("bcard-act", st === "done" && "is-done")}
                  {...tip("Move to " + SHELF_STATUS_INFO.bucket[st].label)}
                  onClick={(e) => {
                    e.stopPropagation();
                    moveItem(tag, item, st, e.currentTarget);
                  }}
                >
                  <I size={14} />
                </button>
              );
            })}
        </div>
      </div>
    </div>
  );
});

const Card = pure(function Card(props: CardProps) {
  const { item, tag, members, me, compact } = props;
  const mine = item.ratings[me];
  const raters = Object.keys(item.ratings);
  const count = raters.length;
  const hideScore = props.blind && mine === undefined && count > 0;
  const gold = !compact && !hideScore && item.avg !== null && item.avg >= 10;
  const ref = useRef<HTMLDivElement>(null);
  const moving = useRef(false);
  const cat = catOf(item);
  const meta = (
    <div class="card-meta">
      <KindIcon kind={cat} size={12} />
      <span>{[item.year, CAT_LABEL[cat]].filter(Boolean).join(" · ")}</span>
    </div>
  );
  const score = hideScore ? (
    <span class="rchip rchip--sm rchip--blind" title="Rate to reveal">?</span>
  ) : (
    item.avg !== null && <RatingChip value={item.avg} count={count} size="sm" />
  );

  return (
    <div
      ref={ref}
      data-flip={item.id}
      class={cx("card", count > 0 && "card--rated", gold && "card--gold", props.selected && "is-selected", props.dragging && "is-dragging", props.dropBefore && "is-drop", props.dropAfter && "is-drop-after")}
      style={{ "--i": props.wave }}
      draggable={props.draggable}
      onDragStart={(e) => {
        e.dataTransfer?.setData("text/plain", item.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        props.acts.current.dragStart(item.id);
      }}
      onDragOver={(e) => {
        if (!props.draggable) return;
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        props.acts.current.dragOver(item.id, props.compact ? e.clientY < r.top + r.height / 2 : e.clientX < r.left + r.width / 2);
      }}
      onDrop={(e) => {
        if (!props.draggable) return;
        e.preventDefault();
        e.stopPropagation();
        props.acts.current.drop();
      }}
      onDragEnd={() => props.acts.current.dragEnd()}
    >
      <button
        class="card-hit"
        aria-pressed={props.selecting ? props.selected : undefined}
        onClick={(e) => {
          if (props.selecting || e.shiftKey) {
            e.preventDefault();
            props.acts.current.select(item.id);
            return;
          }
          flyFrom(e.currentTarget.querySelector(".card-poster"), item.id);
          sfx.open();
          openModal({ type: "item", id: item.id, ids: props.acts.current.ids });
        }}
        aria-label={props.selecting ? `${props.selected ? "Deselect" : "Select"} ${item.title}` : `Open ${item.title}`}
      >
        <div class="card-poster">
          <Poster src={item.poster} title={item.title} kind={catOf(item)} />
          {props.selecting && (
            <span class={cx("card-select", props.selected && "is-on")} aria-hidden="true">
              {props.selected && <Check size={14} strokeWidth={3} />}
            </span>
          )}
          {!props.selecting && props.rank !== undefined && <span class="card-rank">{props.rank}</span>}
          {gold && <span class="foil" aria-hidden="true" />}
          {!compact && score && <span class="card-score">{score}</span>}
          {!compact && count > 0 && (
            <span class="card-raters">
              {raters.slice(0, 4).map((p) => {
                const m = members.get(p);
                return <i key={p} style={{ background: colorOf(m?.color) }} />;
              })}
            </span>
          )}
          {!compact && mine !== undefined && <span class="card-mine" title="Your rating">You {mine}</span>}
        </div>
        <div class="card-title">{item.title}</div>
        {compact && meta}
        {item.tags.length > 0 && (
          <div class="card-tags">
            {[...item.tags].sort((a, b) => a.length - b.length).slice(0, 2).map((t) => <span key={t}>{t}</span>)}
            {item.tags.length > 2 && <b>+{item.tags.length - 2}</b>}
          </div>
        )}
      </button>
      <div class="card-details">
        {compact ? score : meta}
        <VoteButton tag={tag} item={item} members={members} me={me} />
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
                openModal({ type: "item", id: item.id, ids: props.acts.current.ids });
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
                floatUp(e.currentTarget, "+1");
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
});
