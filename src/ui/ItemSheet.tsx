import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ArrowDown, ArrowUp, ArrowUpToLine, Check, ChevronLeft, ChevronRight, Clock, Copy, ExternalLink, Eye, EyeOff, FolderInput, MapPin, Pencil, Play, Trash, X } from "lucide-preact";
import { channelFor, closeModal, openModal, toast, useApp } from "../core/store";
import { copyItemToRoom, editItem, go, moveInNext, moveToTop, rate, removeItem, restoreItem, setProgress, setTags, setTake, setWatching, startParty, updateSettings } from "../core/engine";
import { BUCKET_CATS, BUCKET_CAT_LABEL, CATS, CAT_LABEL, MAX_TAGS, STATUSES, SHELF_LABEL, SHELF_STATUS_INFO, isEpisodicItem, isMovieItem, shelfOf, bumpProgress, catOf, colorOf, isReading, normalizeTags, ratingLabel, splitCat, type BucketCat, type Cat, type Fmt, type Kind, type ProgressVal, type Status } from "../core/model";
import { neighborIds } from "../core/board";
import { safeUrl, shelfItems } from "../core/crdt";
import { fetchRuntimeForItem, formatHours, movieMinutes } from "../core/runtime";
import { prettyHost, siteSearchUrl } from "../core/search";
import { sfx } from "../core/sfx";
import { Avatar, BucketIcon, copyText, favicon, Poster, RatingChip, KindIcon, cx, navigateChoices, timeAgo, tip, useActiveRect } from "./common";
import { RatingSlider } from "./RatingSlider";
import { EpisodesSection } from "./Episodes";
import { moveItem, VoteButton } from "./Board";
import { artOf, imdbOf } from "../core/art";
import { Backdrop, TitleArt, useFlight } from "./Art";

const MOODS = ["cozy", "hype", "cry", "late-night", "rewatch", "spooky", "short", "peak"];
const BUCKET_MOODS = ["weekend", "dream", "budget", "road-trip", "summer", "group", "solo-ok", "wild"];

function TagEditor({ tags, save, presets = MOODS }: { tags: string[]; save: (tags: string[]) => void; presets?: string[] }) {
  const [draft, setDraft] = useState("");
  const full = tags.length >= MAX_TAGS;
  const add = (text: string) => {
    const next = normalizeTags([...tags, ...text.split(",")]);
    if (next.length > tags.length) {
      save(next);
      sfx.tap();
    }
    setDraft("");
  };
  return (
    <section class="sheet-sec">
      <div class="sheet-sec-head">
        <h4>Tags</h4>
        <small class="muted">{full ? "Remove a tag to add another" : `${tags.length} of ${MAX_TAGS}`}</small>
      </div>
      <div class="chips tag-editor">
        {[...new Set([...presets, ...tags])].map((t) => {
          const active = tags.includes(t);
          return (
            <button key={t} type="button" class={cx("chip", active && "is-on")} aria-pressed={active}
              disabled={full && !active} onClick={() => {
                save(active ? tags.filter((v) => v !== t) : [...tags, t]);
                sfx.tap();
              }}>
              <span>{t}</span>{active && <X size={12} />}
            </button>
          );
        })}
        <input class="take-input" value={draft} disabled={full} placeholder="Add a tag" aria-label="Add a tag" enterKeyHint="done"
          onInput={(e) => {
            const text = e.currentTarget.value;
            if (text.includes(",")) add(text);
            else setDraft(text);
          }}
          onKeyDown={(e) => {
            if (!e.isComposing && (e.key === "Enter" || e.key === ",")) {
              e.preventDefault();
              add(e.currentTarget.value);
            }
          }} />
        {draft.trim() && <button type="button" class="chip" disabled={full} onClick={() => add(draft)}>Add</button>}
      </div>
    </section>
  );
}

export function ItemSheet({ id, ids }: { id: string; ids?: string[] }) {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const order = useApp((s) => s.order);
  const views = useApp((s) => s.views);
  const me = useApp((s) => s.me);
  const blind = useApp((s) => !!s.settings.blind);
  const item = view?.byId.get(id);
  const [editing, setEditing] = useState(false);
  const [partyOpen, setPartyOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [overallOpen, setOverallOpen] = useState(false);
  const [rtRev, setRtRev] = useState(0);
  const [copiedTitle, setCopiedTitle] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const segRef = useRef<HTMLDivElement>(null);
  const posterRef = useRef<HTMLDivElement>(null);
  useFlight(posterRef, id);
  const seg = useActiveRect(segRef, ".seg-btn.is-active", [item?.status.st, editing]);
  const nav = useMemo(
    () => (view ? neighborIds(ids, id, (itemId) => view.byId.has(itemId)) : { list: [], index: -1, prev: null, next: null }),
    [ids, id, view],
  );
  const otherRooms = useMemo(
    () => order.filter((t) => t !== tag).map((t) => ({ tag: t, name: views[t]?.meta?.name ?? "Shared list", icon: views[t]?.meta?.icon ?? "" })),
    [order, views, tag],
  );

  useEffect(() => () => clearTimeout(copyTimer.current), []);
  useEffect(() => {
    setOverallOpen(false);
    setRevealed(false);
  }, [id]);

  useEffect(() => {
    if (!item || !isMovieItem(item) || item.mins !== undefined) return;
    let alive = true;
    void fetchRuntimeForItem(item).then((m) => {
      if (alive && m) setRtRev((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [item?.id, item?.mins, item?.src, item?.url, item?.title, item?.year]);

  // ArrowLeft / ArrowRight steps to prev/next title when not editing, typing, or using a slider/radiogroup.
  useEffect(() => {
    if (!nav.list.length || editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const el = e.target as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || el.closest('[role="slider"], [role="radiogroup"]'))) return;
      const targetId = e.key === "ArrowLeft" ? nav.prev : nav.next;
      if (!targetId) return;
      e.preventDefault();
      sfx.tap();
      openModal({ type: "item", id: targetId, ids: nav.list });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav.prev, nav.next, nav.list, editing]);

  if (!tag || !view || !item || !me) {
    return (
      <div class="sheet sheet--gone">
        <p>This title was removed from the list.</p>
        <button class="btn" onClick={closeModal}>
          Close
        </button>
      </div>
    );
  }

  const myRating = item.ratings[me.pub] ?? null;
  const episodic = isEpisodicItem(item) || !!item.epRatings;
  const myEpCount = useMemo(() => {
    if (!item.epRatings) return 0;
    let n = 0;
    for (const byWho of Object.values(item.epRatings)) if (byWho[me.pub] !== undefined) n++;
    return n;
  }, [item.epRatings, me.pub]);
  const myDirectRating = item.directRatings ? item.directRatings[me.pub] ?? null : myEpCount > 0 ? null : myRating;
  const epCountOf = (pub: string) => {
    if (!item.epRatings) return 0;
    let n = 0;
    for (const byWho of Object.values(item.epRatings)) if (byWho[pub] !== undefined) n++;
    return n;
  };
  const others = view.members
    .filter((m) => m.pub !== me.pub && (!m.left || item.ratings[m.pub] !== undefined))
    .sort((a, b) => (item.ratings[b.pub] ?? -99) - (item.ratings[a.pub] ?? -99));
  const ratedOthers = others.filter((m) => item.ratings[m.pub] !== undefined);
  const hideRatings = blind && myRating === null && !revealed && ratedOthers.length > 0;
  const adder = view.memberMap.get(item.by);
  const mover = view.memberMap.get(item.statusBy);
  const progBy = item.progressBy ? view.memberMap.get(item.progressBy) : undefined;
  const sites = view.sites;
  const shelf = shelfOf(item);
  const mins = useMemo(() => movieMinutes(item), [item, rtRev]);
  const cinema = shelf !== "bucket" && !!item.poster;
  const reading = shelf === "read";
  const isBucket = shelf === "bucket";
  const info = SHELF_STATUS_INFO[shelf];
  const nextList = shelfItems(view, shelf).next;
  const nextIdx = item.status.st === "next" ? nextList.findIndex((x) => x.id === item.id) : -1;

  const open = (url: string) => {
    if (shelf === "watch") setWatching(item.title);
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const copyTitle = async () => {
    if (!await copyText(item.title)) return;
    sfx.copy();
    setCopiedTitle(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedTitle(false), 1500);
  };

  return (
    <div class="sheet">
      <div class={cx("sheet-hero", isBucket && "sheet-hero--bucket", cinema && "sheet-hero--art", cinema && !!imdbOf(item) && "is-wide")}>
        {cinema && <Backdrop item={item} class="sheet-bd" />}
        <div class="sheet-top-acts">
          {nav.list.length >= 2 && (
            <div class="sheet-nav" role="group" aria-label="Browse titles">
              <button
                type="button"
                class="icon-btn icon-btn--xs"
                disabled={!nav.prev}
                {...tip("Previous (←)", "bottom")}
                onClick={() => {
                  if (!nav.prev) return;
                  sfx.tap();
                  openModal({ type: "item", id: nav.prev, ids: nav.list });
                }}
              >
                <ChevronLeft size={16} />
              </button>
              <span class="sheet-nav-pos" aria-live="polite">{nav.index + 1} / {nav.list.length}</span>
              <button
                type="button"
                class="icon-btn icon-btn--xs"
                disabled={!nav.next}
                {...tip("Next (→)", "bottom")}
                onClick={() => {
                  if (!nav.next) return;
                  sfx.tap();
                  openModal({ type: "item", id: nav.next, ids: nav.list });
                }}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
          <button
            class="icon-btn sheet-close"
            onClick={() => {
              sfx.close();
              closeModal();
            }}
            {...tip("Close", "bottom")}
          >
            <X size={20} />
          </button>
        </div>
        {isBucket ? (
          <button
            type="button"
            class={cx("sheet-bcheck", item.status.st === "done" && "is-on")}
            role="checkbox"
            aria-checked={item.status.st === "done"}
            aria-label={item.status.st === "done" ? `Uncheck ${item.title}` : `Check off ${item.title}`}
            onClick={(e) => moveItem(tag, item, item.status.st === "done" ? "backlog" : "done", e.currentTarget)}
          >
            {item.status.st === "done" ? <Check size={24} strokeWidth={3} /> : <BucketIcon cat={item.bcat} size={22} />}
          </button>
        ) : (
          <div class={cx("sheet-poster", !hideRatings && item.avg !== null && item.avg >= 10 && "is-gold")} ref={posterRef}>
            <Poster src={item.poster} sharp={artOf(item).poster} title={item.title} kind={catOf(item)} />
            {!hideRatings && item.avg !== null && item.avg >= 10 && <span class="foil" aria-hidden="true" />}
          </div>
        )}
        <div class="sheet-info">
          {editing ? (
            isBucket ? (
              <BucketEditForm
                initial={item}
                onDone={(patch) => {
                  setEditing(false);
                  if (patch) {
                    editItem(tag, item, patch);
                    sfx.success();
                  }
                }}
              />
            ) : (
              <EditForm
                initial={item}
                onDone={(patch) => {
                  setEditing(false);
                  if (patch) {
                    editItem(tag, item, patch);
                    const destination = shelfOf(patch);
                    if (shelf !== destination) {
                      setPartyOpen(false);
                      toast(`Moved ${patch.title} to ${SHELF_LABEL[destination]} · ${SHELF_STATUS_INFO[destination][item.status.st].label}`, { kind: "ok" });
                    }
                    sfx.success();
                  }
                }}
              />
            )
          ) : (
            <>
              <div class="sheet-kind">
                {isBucket ? (
                  <>
                    <BucketIcon cat={item.bcat} size={13} />
                    {item.bcat ? BUCKET_CAT_LABEL[item.bcat] : "Bucketlist"}
                  </>
                ) : (
                  <>
                    <KindIcon kind={catOf(item)} size={13} />
                    {[CAT_LABEL[catOf(item)], item.year, mins ? formatHours(mins) : undefined].filter(Boolean).join(" · ")}
                  </>
                )}
              </div>
              {cinema ? <TitleArt item={item} class="sheet-title" /> : <h2 class="sheet-title">{item.title}</h2>}
              {item.sub && (
                <p class="sheet-sub">
                  {isBucket && <MapPin size={13} style={{ display: "inline", verticalAlign: "-2px", marginRight: "4px" }} />}
                  {item.sub}
                </p>
              )}
              <div class="sheet-links">
                {isBucket && (
                  <button
                    class={cx("btn btn--sm", item.status.st === "done" ? "btn--ghost" : "btn--primary")}
                    onClick={(e) => moveItem(tag, item, item.status.st === "done" ? "backlog" : "done", e.currentTarget)}
                  >
                    <Check size={15} /> {item.status.st === "done" ? "Checked off" : "Check off"}
                  </button>
                )}
                {item.url && (
                  <button class={cx("btn btn--sm", isBucket ? "btn--ghost" : "btn--primary")} onClick={() => open(item.url!)}>
                    {isBucket ? <ExternalLink size={14} /> : <Play size={15} />} Open
                    <small>{prettyHost(item.url)}</small>
                  </button>
                )}
                <button class="btn btn--ghost btn--sm" onClick={() => setEditing(true)}>
                  <Pencil size={14} /> Edit
                </button>
                {shelf === "watch" && <button
                  class={cx("btn btn--sm", partyOpen ? "btn--primary" : "btn--ghost")}
                  onClick={() => {
                    sfx.tap();
                    setPartyOpen((v) => !v);
                    setCopyOpen(false);
                  }}
                >
                  <Clock size={14} /> Watch party
                </button>}
                {otherRooms.length > 0 && (
                  <button
                    class={cx("btn btn--sm", copyOpen ? "btn--primary" : "btn--ghost")}
                    onClick={() => {
                      sfx.tap();
                      setCopyOpen((v) => !v);
                      setPartyOpen(false);
                    }}
                  >
                    <FolderInput size={14} /> Copy to list
                  </button>
                )}
                <button class="icon-btn sheet-copy" onClick={() => void copyTitle()} {...tip(copiedTitle ? "Copied!" : "Copy title")}>
                  {copiedTitle ? <Check size={15} /> : <Copy size={15} />}
                </button>
              </div>
              {otherRooms.length > 0 && copyOpen && (
                <div class="party-pick" role="group" aria-label="Copy to another list">
                  <span class="party-pick-label">Copy to:</span>
                  {otherRooms.map((r) => (
                    <button
                      key={r.tag}
                      type="button"
                      class="chip chip--pick"
                      onClick={() => {
                        const res = copyItemToRoom(tag, r.tag, item.id);
                        setCopyOpen(false);
                        if (!res.ok) {
                          if (res.reason === "exists") toast(`Already in ${r.name}`);
                          return;
                        }
                        sfx.success();
                        const targetCh = channelFor(shelf, res.status);
                        toast(`Copied ${item.title} to ${r.name}`, {
                          kind: "ok",
                          ms: 6000,
                          action: { label: "View", run: () => go(r.tag, targetCh) },
                        });
                      }}
                    >
                      {r.icon && <span>{r.icon}</span>}
                      {r.name}
                    </button>
                  ))}
                </div>
              )}
              {shelf === "watch" && partyOpen && (
                <div class="party-pick" role="group" aria-label="Start a watch party">
                  <span class="party-pick-label">Start:</span>
                  {[
                    { label: "Now", mins: 0 },
                    { label: "5m", mins: 5 },
                    { label: "15m", mins: 15 },
                    { label: "30m", mins: 30 },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      class="chip chip--pick"
                      onClick={() => {
                        startParty(tag, item.title, opt.mins, item.id);
                        sfx.live();
                        setPartyOpen(false);
                        toast(
                          opt.mins === 0
                            ? `Pinged the crew: starting ${item.title} now`
                            : `Pinged the crew: starting ${item.title} in ${opt.mins}m`,
                          { kind: "ok" },
                        );
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div class="sheet-body">
        <div class="seg" ref={segRef} role="radiogroup" aria-label="Status" onKeyDown={navigateChoices}>
          {seg && <span class="seg-glider" style={{ transform: `translateX(${seg.left}px)`, width: `${seg.width}px` }} />}
          {STATUSES.map((st: Status) => (
            <button
              key={st}
              role="radio"
              tabIndex={item.status.st === st ? 0 : -1}
              aria-checked={item.status.st === st}
              class={cx("seg-btn", item.status.st === st && "is-active", st === "done" && "seg-btn--done")}
              onClick={(e) => moveItem(tag, item, st, e.currentTarget)}
            >
              {info[st].label}
            </button>
          ))}
        </div>
        <div class="sheet-moved">
          <VoteButton tag={tag} item={item} members={view.memberMap} me={me.pub} showNames />
          <span>
            {info[item.status.st].label}
            {nextIdx >= 0 ? ` #${nextIdx + 1} of ${nextList.length}` : ""} · moved by {mover?.name ?? "someone"} {timeAgo(item.status.at)}
          </span>
          {nextIdx >= 0 && nextList.length > 1 && (
            <span class="sheet-queue-acts">
              {nextIdx > 0 && (
                <button
                  class="link-btn"
                  onClick={() => {
                    moveToTop(tag, item.id);
                    sfx.pop();
                  }}
                >
                  <ArrowUpToLine size={13} /> {isBucket ? "Do" : reading ? "Read" : "Watch"} this first
                </button>
              )}
              <button
                class="icon-btn icon-btn--xs"
                disabled={nextIdx <= 0}
                {...tip("Move earlier in Next Up")}
                onClick={() => {
                  moveInNext(tag, item.id, -1);
                  sfx.tap();
                }}
              >
                <ArrowUp size={13} />
              </button>
              <button
                class="icon-btn icon-btn--xs"
                disabled={nextIdx >= nextList.length - 1}
                {...tip("Move later in Next Up")}
                onClick={() => {
                  moveInNext(tag, item.id, 1);
                  sfx.tap();
                }}
              >
                <ArrowDown size={13} />
              </button>
            </span>
          )}
        </div>

        <section class="sheet-sec">
          <ProgressBox
            key={item.id}
            cat={catOf(item)}
            bucket={isBucket}
            initial={item.progress}
            byName={progBy?.name}
            atTime={item.progressAt}
            onSave={(p) => setProgress(tag, item.id, p)}
          />
        </section>

        <TagEditor tags={item.tags} presets={isBucket ? BUCKET_MOODS : MOODS} save={(tags) => setTags(tag, item.id, tags)} />

        {episodic && <EpisodesSection tag={tag} item={item} view={view} me={me} blind={blind} />}

        <section class="sheet-sec">
          {episodic && myEpCount > 0 ? (
            <>
              <div class="sheet-sec-head">
                <h4>Your show score</h4>
                {myDirectRating !== null && (
                  <button
                    type="button"
                    class="link-btn"
                    onClick={() => {
                      rate(tag, item.id, null);
                      sfx.unpop();
                    }}
                  >
                    Clear old overall ({myDirectRating})
                  </button>
                )}
              </div>
              <div class="ep-show-score">
                {myRating !== null && <RatingChip value={myRating} size="md" />}
                <div>
                  <b>{myRating !== null ? ratingLabel(myRating) : ""}</b>
                  <small>Calculated automatically from your {myEpCount} rated {myEpCount === 1 ? "episode" : "episodes"}.</small>
                </div>
              </div>
              <TakeInput
                key={item.id}
                initial={item.takes[me.pub]?.text ?? ""}
                placeholder="Overall show hot take (optional)"
                onSave={(t) => {
                  setTake(tag, item.id, t);
                  sfx.pop();
                }}
              />
            </>
          ) : episodic && myDirectRating === null && !overallOpen ? (
            <div class="ep-overall-opt">
              <span>Want to give one overall score instead of rating episodes?</span>
              <button
                type="button"
                class="btn btn--ghost btn--sm"
                onClick={() => {
                  sfx.tap();
                  setOverallOpen(true);
                }}
              >
                Overall rating
              </button>
            </div>
          ) : (
            <>
              <div class="sheet-sec-head">
                <h4>{isBucket ? "Rate the experience" : episodic ? "Overall rating" : "Your rating"}</h4>
                {episodic && myDirectRating === null && (
                  <button type="button" class="link-btn" onClick={() => setOverallOpen(false)}>
                    Hide
                  </button>
                )}
              </div>
              <RatingSlider
                value={myDirectRating}
                onCommit={(v) => {
                  rate(tag, item.id, v);
                }}
              />
              <TakeInput
                key={item.id}
                initial={item.takes[me.pub]?.text ?? ""}
                placeholder={isBucket ? "How was it? (optional)" : "Your hot take (optional)"}
                onSave={(t) => {
                  setTake(tag, item.id, t);
                  sfx.pop();
                }}
              />
            </>
          )}
          {myRating !== null && item.status.st !== "done" && (
            <button class="hint-btn" onClick={(e) => moveItem(tag, item, "done", e.currentTarget)}>
              {isBucket ? "Did it? Mark as Checked Off" : `${reading ? "Read" : "Rated"} it? Mark as Finished`}
            </button>
          )}
        </section>

        <section class="sheet-sec">
          <div class="sheet-sec-head">
            <div class="sheet-sec-title">
              <h4>Everyone</h4>
              <button
                type="button"
                class={cx("icon-btn icon-btn--xs blind-toggle", blind && "is-on")}
                aria-pressed={blind}
                {...tip(blind ? "Spoiler-free is on (tap to show ratings right away)" : "Hide friends' ratings until you rate")}
                onClick={() => {
                  sfx.tap();
                  updateSettings({ blind: !blind });
                }}
              >
                {blind ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            {!hideRatings && item.avg !== null && (
              <span class="sheet-avg">
                Group <RatingChip value={item.avg} size="md" /> <small>{ratingLabel(Math.round(item.avg))}</small>
              </span>
            )}
          </div>
          <div class="votes">
            {others.length === 0 && <p class="muted">Nobody else is in this list yet. Invite friends to compare ratings.</p>}
            {hideRatings ? (
              <div class="blind-box">
                <EyeOff size={18} />
                <div class="blind-box-text">
                  <b>{ratedOthers.length === 1 ? "1 friend has rated this" : `${ratedOthers.length} friends have rated this`}</b>
                  <small>Rate it above to reveal their scores and hot takes.</small>
                </div>
                <button
                  type="button"
                  class="btn btn--ghost btn--sm"
                  onClick={() => {
                    sfx.tap();
                    setRevealed(true);
                  }}
                >
                  Reveal anyway
                </button>
              </div>
            ) : (
              others.map((m) => {
                const v = item.ratings[m.pub];
                const take = item.takes[m.pub]?.text;
                const epsN = epCountOf(m.pub);
                return (
                  <div class={cx("vote", v === undefined && "is-none")} key={m.pub}>
                    <Avatar name={m.name} color={m.color} size={30} />
                    <div class="vote-text">
                      <b style={{ "--mc": colorOf(m.color) }}>{m.name}</b>
                      {take ? (
                        <span class="vote-take">“{take}”{epsN > 0 ? ` · ${epsN} ${epsN === 1 ? "ep" : "eps"}` : ""}</span>
                      ) : (
                        <span class="muted">
                          {v === undefined ? "Hasn't rated" : epsN > 0 ? `${ratingLabel(v)} · from ${epsN} ${epsN === 1 ? "ep" : "eps"}` : ratingLabel(v)}
                        </span>
                      )}
                    </div>
                    {v !== undefined ? <RatingChip value={v} size="md" /> : <span class="rchip rchip--none">–</span>}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {!isBucket && sites.length > 0 && (
          <section class="sheet-sec">
            <h4>{reading ? "Read on" : "Watch on"}</h4>
            <div class="site-chips">
              {sites.map((s) => {
                const target = siteSearchUrl(s.url, item.title, reading);
                return (
                  <button
                    key={s.id}
                    class="site-chip"
                    onClick={() => open(target.url)}
                    {...(target.direct ? tip(`Search "${item.title}" on ${s.name}`) : {})}
                  >
                    <img src={favicon(s.url)} alt="" width={16} height={16} referrerpolicy="no-referrer" />
                    {s.name}
                    <ExternalLink size={12} />
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <div class="sheet-foot">
          <span>
            Added by <b>{adder?.name ?? "someone"}</b> {timeAgo(item.at)}
          </span>
          <button
            class="btn btn--danger-ghost btn--sm"
            onClick={() => {
              removeItem(tag, item.id);
              sfx.remove();
              closeModal();
              toast(`Removed ${item.title}`, {
                action: {
                  label: "Undo",
                  run: () => {
                    restoreItem(tag, item.id);
                    sfx.pop();
                  },
                },
                ms: 6000,
              });
            }}
          >
            <Trash size={14} /> Remove
          </button>
        </div>
      </div>
    </div>
  );
}

function progressHint(cat: Cat, bucket?: boolean): string {
  if (bucket) return "e.g. Step 2, or Flights booked";
  if (cat === "show" || cat === "anime") return "e.g. S2 E5";
  if (isReading(cat)) return "e.g. Ch. 42";
  if (cat === "game") return "e.g. Part 3";
  return "e.g. 00:42:15";
}

function ProgressBox({
  cat,
  bucket,
  initial,
  byName,
  atTime,
  onSave,
}: {
  cat: Cat;
  bucket?: boolean;
  initial?: ProgressVal;
  byName?: string;
  atTime?: number;
  onSave: (p: ProgressVal | null) => void;
}) {
  const initAt = initial?.at ?? "";
  const initNote = initial?.note ?? "";
  const [at, setAt] = useState(initAt);
  const [note, setNote] = useState(initNote);
  const rootRef = useRef<HTMLDivElement>(null);
  const saved = useRef({ at: initAt, note: initNote });
  const atRef = useRef(at);
  const noteRef = useRef(note);
  const onSaveRef = useRef(onSave);
  atRef.current = at;
  noteRef.current = note;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (rootRef.current?.contains(document.activeElement)) return;
    setAt(initAt);
    setNote(initNote);
    saved.current = { at: initAt, note: initNote };
  }, [initAt, initNote]);

  const flush = () => {
    const a = atRef.current.trim();
    const n = noteRef.current.trim();
    if (a === saved.current.at && n === saved.current.note) return;
    saved.current = { at: a, note: n };
    onSaveRef.current(a || n ? { at: a, ...(n ? { note: n } : {}) } : null);
  };

  // Never lose edits if the user hits Escape or closes the sheet without blurring first.
  useEffect(() => () => flush(), []);

  const nextBump = bumpProgress(at, cat, bucket);

  const bump = () => {
    const next = bumpProgress(atRef.current, cat, bucket);
    const n = noteRef.current.trim();
    atRef.current = next;
    setAt(next);
    saved.current = { at: next, note: n };
    onSaveRef.current(n ? { at: next, note: n } : { at: next });
    sfx.pop();
  };

  const clear = () => {
    atRef.current = "";
    noteRef.current = "";
    setAt("");
    setNote("");
    saved.current = { at: "", note: "" };
    onSaveRef.current(null);
    sfx.unpop();
  };

  return (
    <div class="prog-box" ref={rootRef}>
      <div class="sheet-sec-head">
        <h4>{bucket ? "Plan & progress" : "Progress"}</h4>
        {initial && atTime && (
          <span class="prog-meta">
            {byName ?? "someone"} · {timeAgo(atTime)}
          </span>
        )}
      </div>
      <div class="prog-row">
        <input
          class="take-input prog-at"
          value={at}
          maxLength={40}
          placeholder={progressHint(cat, bucket)}
          aria-label="Progress position"
          onInput={(e) => {
            atRef.current = (e.target as HTMLInputElement).value;
            setAt(atRef.current);
          }}
          onBlur={flush}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
        <button
          type="button"
          class="btn btn--sm prog-bump"
          onMouseDown={(e) => e.preventDefault()}
          onClick={bump}
          {...tip(at.trim() ? `Bump to ${nextBump}` : `Start at ${nextBump}`)}
        >
          +1
        </button>
        {(at.trim() || note.trim() || initial) && (
          <button
            type="button"
            class="btn btn--ghost btn--sm prog-clear"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clear}
            {...tip("Clear progress")}
          >
            Clear
          </button>
        )}
      </div>
      <input
        class="take-input prog-note"
        value={note}
        maxLength={140}
        placeholder={bucket ? "Notes, budget, or ideas (optional)" : "Where we left off (optional)"}
        aria-label={bucket ? "Plan notes" : "Where we left off"}
        onInput={(e) => {
          noteRef.current = (e.target as HTMLInputElement).value;
          setNote(noteRef.current);
        }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}

function TakeInput({ initial, placeholder = "Your hot take (optional)", onSave }: { initial: string; placeholder?: string; onSave: (t: string) => void }) {
  const [text, setText] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const saved = useRef(initial);
  const textRef = useRef(text);
  const onSaveRef = useRef(onSave);
  textRef.current = text;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (document.activeElement === input.current) return;
    setText(initial);
    saved.current = initial;
  }, [initial]);

  const flush = () => {
    const t = textRef.current.trim();
    if (t === saved.current) return;
    saved.current = t;
    onSaveRef.current(t);
  };

  // Never lose a hot take if the user hits Escape or closes the sheet without blurring first.
  useEffect(() => () => flush(), []);

  return (
    <div class="take">
      <input
        ref={input}
        aria-label={placeholder}
        class="take-input"
        value={text}
        maxLength={280}
        placeholder={placeholder}
        onInput={(e) => { textRef.current = (e.target as HTMLInputElement).value; setText(textRef.current); }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}

type BucketEditPatch = { title: string; sub?: string; url?: string; bcat?: BucketCat };

function BucketEditForm({
  initial,
  onDone,
}: {
  initial: { title: string; sub?: string; url?: string; bcat?: BucketCat };
  onDone: (p: BucketEditPatch | null) => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [sub, setSub] = useState(initial.sub ?? "");
  const [url, setUrl] = useState(initial.url ?? "");
  const [bcat, setBcat] = useState<BucketCat | undefined>(initial.bcat);
  const [err, setErr] = useState("");
  const submit = (e: Event) => {
    e.preventDefault();
    if (!title.trim()) return setErr("Give it a title.");
    const u = url.trim();
    const fixed = u ? safeUrl(/^https?:\/\//i.test(u) ? u : "https://" + u) : undefined;
    if (u && !fixed) return setErr("That link doesn't look right.");
    onDone({ title: title.trim(), sub: sub.trim() || undefined, url: fixed, bcat });
  };
  return (
    <form class="edit-form" onSubmit={submit}>
      <label class="field">
        <span>Goal</span>
        <input value={title} maxLength={200} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} autoFocus />
      </label>
      <label class="field">
        <span>Where or note (optional)</span>
        <input value={sub} maxLength={160} placeholder="e.g. Kyoto, Japan" onInput={(e) => setSub((e.target as HTMLInputElement).value)} />
      </label>
      <label class="field">
        <span>Link (optional)</span>
        <input value={url} placeholder="https://…" onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
      </label>
      <div class="chips" role="group" aria-label="Category">
        {BUCKET_CATS.map((c) => (
          <button type="button" aria-pressed={bcat === c} key={c} class={cx("chip", bcat === c && "is-on")} onClick={() => setBcat(bcat === c ? undefined : c)}>
            <BucketIcon cat={c} size={13} />
            {BUCKET_CAT_LABEL[c]}
          </button>
        ))}
      </div>
      {err && <p class="form-err">{err}</p>}
      <div class="row-end">
        <button type="button" class="btn btn--ghost btn--sm" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" class="btn btn--primary btn--sm">
          Save
        </button>
      </div>
    </form>
  );
}

type EditPatch = { title: string; url?: string; sub?: string; poster?: string; kind: Kind; fmt?: Fmt; year?: number; mins?: number };

function EditForm({ initial, onDone }: { initial: { title: string; url?: string; sub?: string; poster?: string; kind: Kind; fmt?: Fmt; year?: number; mins?: number }; onDone: (p: EditPatch | null) => void }) {
  const [title, setTitle] = useState(initial.title);
  const [year, setYear] = useState(initial.year ? String(initial.year) : "");
  const [mins, setMins] = useState(initial.mins ? String(initial.mins) : "");
  const [sub, setSub] = useState(initial.sub ?? "");
  const [url, setUrl] = useState(initial.url ?? "");
  const [poster, setPoster] = useState(initial.poster ?? "");
  const [cat, setCat] = useState<Cat>(catOf(initial));
  const [err, setErr] = useState("");
  const showRuntime = cat === "movie" || cat === "anime";
  const submit = (e: Event) => {
    e.preventDefault();
    if (!title.trim()) return setErr("Give it a title.");
    const rawYear = year.trim();
    let parsedYear: number | undefined;
    if (rawYear) {
      const n = Number(rawYear);
      if (!Number.isInteger(n) || n < 1880 || n > 2100) return setErr("Year should be between 1880 and 2100.");
      parsedYear = n;
    }
    const rawMins = showRuntime ? mins.trim() : "";
    let parsedMins: number | undefined;
    if (rawMins) {
      const m = Number(rawMins);
      if (!Number.isInteger(m) || m < 1 || m > 1440) return setErr("Runtime should be between 1 and 1440 minutes.");
      parsedMins = m;
    }
    const u = url.trim();
    const fixed = u ? safeUrl(/^https?:\/\//i.test(u) ? u : "https://" + u) : undefined;
    if (u && !fixed) return setErr("That link doesn't look right.");
    const p = poster.trim();
    const fixedPoster = p ? safeUrl(p, true) : undefined;
    if (p && !fixedPoster) return setErr("Poster image link must start with https://");
    const { kind, fmt } = splitCat(cat);
    onDone({ title: title.trim(), url: fixed, sub: sub.trim() || undefined, poster: fixedPoster, kind, fmt, year: parsedYear, mins: parsedMins });
  };
  return (
    <form class="edit-form" onSubmit={submit}>
      <div class={cx("edit-row-title", showRuntime && "has-runtime")}>
        <label class="field">
          <span>Title</span>
          <input value={title} maxLength={200} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} autoFocus />
        </label>
        <label class="field edit-year">
          <span>Year</span>
          <input
            value={year}
            inputMode="numeric"
            maxLength={4}
            placeholder="2024"
            onInput={(e) => {
              setYear((e.target as HTMLInputElement).value.replace(/[^\d]/g, ""));
              setErr("");
            }}
          />
        </label>
        {showRuntime && (
          <label class="field edit-mins">
            <span>Minutes</span>
            <input
              value={mins}
              inputMode="numeric"
              maxLength={4}
              placeholder="120"
              onInput={(e) => {
                setMins((e.target as HTMLInputElement).value.replace(/[^\d]/g, ""));
                setErr("");
              }}
            />
          </label>
        )}
      </div>
      <label class="field">
        <span>Note or subtitle (optional)</span>
        <input value={sub} maxLength={160} placeholder="e.g. Director's cut, or season note" onInput={(e) => setSub((e.target as HTMLInputElement).value)} />
      </label>
      <div class="edit-row-2">
        <label class="field">
          <span>{isReading(cat) ? "Link (where to read)" : "Link (where to watch)"}</span>
          <input value={url} placeholder="https://…" onInput={(e) => { setUrl((e.target as HTMLInputElement).value); setErr(""); }} />
        </label>
        <label class="field">
          <span>Poster image (optional)</span>
          <input value={poster} placeholder="https://…/poster.jpg" onInput={(e) => { setPoster((e.target as HTMLInputElement).value); setErr(""); }} />
        </label>
      </div>
      <div class="chips" role="radiogroup" aria-label="Type" onKeyDown={navigateChoices}>
        {CATS.map((k) => (
          <button type="button" role="radio" aria-checked={cat === k} tabIndex={cat === k ? 0 : -1} key={k} class={cx("chip", cat === k && "is-on")} onClick={() => setCat(k)}>
            {CAT_LABEL[k]}
          </button>
        ))}
      </div>
      {err && <p class="form-err">{err}</p>}
      <div class="row-end">
        <button type="button" class="btn btn--ghost btn--sm" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" class="btn btn--primary btn--sm">
          Save
        </button>
      </div>
    </form>
  );
}
