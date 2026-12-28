import { useMemo, useRef, useState } from "preact/hooks";
import { ChevronDown, Hand, Pencil, Plus, RotateCcw, UserMinus, UserPlus } from "lucide-preact";
import { app, isOnline, openModal, toast, useApp } from "../core/store";
import { go, restoreItem, saveSite } from "../core/engine";
import { watch } from "../core/stream";
import { sendBoop } from "../core/boop";
import { SHELF_STATUS_INFO, colorOf, ratingLabel } from "../core/model";
import type { Act, Item, RoomView, MemberView } from "../core/crdt";
import { ACTIVITY_FILTERS, filterActivity, type ActivityFilter } from "../core/board";
import { prettyHost } from "../core/match";
import { sfx } from "../core/sfx";
import { Avatar, Empty, RatingChip, cx, favicon, navigateChoices, timeAgo, tip, useActiveRect, useFlip, reduceMotion } from "./common";
import { LivePill } from "./Lives";
import { StatsPanel, TierList } from "./lazy";

// ---------------- Sites ----------------
const PRESETS = [
  { name: "YouTube", url: "https://www.youtube.com" },
  { name: "Netflix", url: "https://www.netflix.com" },
  { name: "Prime Video", url: "https://www.primevideo.com" },
  { name: "Disney+", url: "https://www.disneyplus.com" },
  { name: "Crunchyroll", url: "https://www.crunchyroll.com" },
  { name: "Max", url: "https://www.max.com" },
  { name: "Webtoon", url: "https://www.webtoons.com" },
  { name: "MangaDex", url: "https://mangadex.org" },
];

export function Sites({ tag, view }: { tag: string; view: RoomView }) {
  const gridRef = useRef<HTMLDivElement>(null);
  useFlip(gridRef, view.sites.map((s) => s.id).join(","));
  const hosts = new Set(view.sites.map((s) => prettyHost(s.url)));
  const missing = PRESETS.filter((p) => !hosts.has(prettyHost(p.url)));
  return (
    <div class="sites-wrap">
      {view.sites.length === 0 && (
        <Empty title="Your quick-jump sites" text="Save places to watch and read together." face="happy" />
      )}
      <div class="sites" ref={gridRef}>
        {view.sites.map((s, i) => (
          <div class="site" key={s.id} data-flip={s.id} style={{ "--i": Math.min(i, 12) }}>
            <a class="site-hit" href={s.url} target="_blank" rel="noopener noreferrer" onClick={() => sfx.tap()}>
              <span class="site-icon">
                <img src={favicon(s.url)} alt="" width={28} height={28} loading="lazy" referrerpolicy="no-referrer" />
              </span>
              <span class="site-name">{s.name}</span>
              <span class="site-host">{prettyHost(s.url)}</span>
            </a>
            <button class="icon-btn site-edit" {...tip(`Edit ${s.name}`)} onClick={() => openModal({ type: "site", id: s.id })}>
              <Pencil size={14} />
            </button>
          </div>
        ))}
        <button class="site site--add" data-flip="add" onClick={() => openModal({ type: "site" })}>
          <Plus size={22} />
          <span>Add a site</span>
        </button>
      </div>
      {missing.length > 0 && (
        <div class="presets">
          <span class="side-cat">Quick add</span>
          <div class="chips">
            {missing.map((p) => (
              <button
                key={p.name}
                class="chip chip--site"
                onClick={() => {
                  saveSite(tag, undefined, p.name, p.url);
                  sfx.pop();
                }}
              >
                <img src={favicon(p.url)} alt="" width={14} height={14} referrerpolicy="no-referrer" />
                {p.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------- Activity ----------------
function dayLabel(d: Date, now: number) {
  const reference = new Date(now);
  if (d.toDateString() === reference.toDateString()) return "Today";
  reference.setDate(reference.getDate() - 1);
  if (d.toDateString() === reference.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

function actText(a: Act, view: RoomView) {
  switch (a.type) {
    case "added":
      return a.shelf === "bucket" ? <>added {title(a, view)} to Bucketlist</> : <>added {title(a, view)}</>;
    case "moved":
      if (a.shelf === "bucket") {
        if (a.status === "done") return <>checked off {title(a, view)}</>;
        if (a.status === "watching") return <>started working on {title(a, view)}</>;
        return <>moved {title(a, view)} to {SHELF_STATUS_INFO.bucket[a.status!].label}</>;
      }
      return a.status === "done" ? <>finished {title(a, view)}</> : a.status === "watching" && a.shelf === "watch" ? <>started watching {title(a, view)}</> : <>moved {title(a, view)} to {SHELF_STATUS_INFO[a.shelf ?? "watch"][a.status!].label}</>;
    case "rated":
      return <>rated {title(a, view)}</>;
    case "take":
      return <>said something about {title(a, view)}</>;
    case "progress":
      return (
        <>
          updated progress on {title(a, view)}
          {a.progress?.at && (
            <>
              {" "}
              · <span class="act-prog">{a.progress.at}</span>
            </>
          )}
        </>
      );
    case "removed":
      return <>removed {a.title ? <b>{a.title}</b> : "a title"}</>;
    case "site":
      return <>saved the site <b>{a.title}</b></>;
    case "renamed":
      return <>named the list <b>{a.title}</b></>;
    case "joined":
      return <>joined the list</>;
  }
}

function title(a: Act, view: RoomView) {
  return a.itemId && a.type !== "removed" && view.byId.has(a.itemId) ? (
    <button
      class="act-title"
      onClick={() => {
        sfx.open();
        openModal({ type: "item", id: a.itemId! });
      }}
    >
      {a.title}
    </button>
  ) : (
    <b>{a.title}</b>
  );
}

export function ActivityFeed({ tag, view }: { tag: string; view: RoomView }) {
  const now = useApp((s) => s.tick);
  const timestamp = Math.max(now, Date.now());
  const [filter, setFilter] = useState<ActivityFilter>("All");
  const showFilters = view.activity.length >= 5;
  const events = useMemo(() => filterActivity(view.activity, showFilters ? filter : "All"), [view.activity, filter, showFilters]);
  if (!view.activity.length) return <Empty title="Quiet in here" text="When people add, finish or rate things, it shows up here." face="sleepy" />;
  let last = "";
  return (
    <div class="feed">
      {showFilters && (
        <div class="chips feed-filters" role="group" aria-label="Filter activity">
          {ACTIVITY_FILTERS.map((option) => (
            <button key={option} class={cx("chip", filter === option && "is-on")} aria-pressed={filter === option}
              onClick={() => { sfx.tap(); setFilter(option); }}>{option}</button>
          ))}
        </div>
      )}
      {!events.length && <Empty title="Nothing here yet" text="Choose All to see the rest of the activity." face="sleepy" />}
      {events.map((a, i) => {
        const m = view.memberMap.get(a.by);
        const date = new Date(a.t);
        const day = date.toDateString();
        const head = day !== last;
        last = day;
        const canRestore = a.type === "removed" && !!a.itemId && !view.byId.has(a.itemId);
        return (
          <div key={a.key} class="feed-block" style={{ "--i": Math.min(i, 16) }}>
            {head && (
              <div class="feed-day">
                <span>{dayLabel(date, timestamp)}</span>
              </div>
            )}
            <div class="act">
              <Avatar name={m?.name ?? "?"} color={m?.color} size={36} />
              <div class="act-body">
                <div class="act-line">
                  <b style={{ "--mc": colorOf(m?.color) }}>{m?.name ?? "Someone"}</b> {actText(a, view)}
                  <span class="act-time">{timeAgo(a.t, timestamp)}</span>
                  {canRestore && (
                    <button
                      class="link-btn act-restore"
                      onClick={() => {
                        restoreItem(tag, a.itemId!);
                        sfx.pop();
                        toast(`Restored ${a.title ?? "title"}`, { kind: "ok" });
                      }}
                    >
                      <RotateCcw size={12} /> Restore
                    </button>
                  )}
                </div>
                {a.type === "rated" && a.rating !== undefined && a.rating !== null && (
                  <div class="act-rating">
                    <RatingChip value={a.rating} size="md" />
                    <span class="muted">{ratingLabel(a.rating)}</span>
                  </div>
                )}
                {a.text && <div class="act-take">“{a.text}”</div>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------- People ----------------
export function People({ tag, view, compact = false }: { tag: string; view: RoomView; compact?: boolean }) {
  const tab = useApp((s) => s.peopleTab);
  const segRef = useRef<HTMLDivElement>(null);
  const seg = useActiveRect(segRef, ".seg-btn.is-active", [tab, compact]);
  const pickTab = (next: "members" | "stats" | "tiers") => {
    if (tab !== next) {
      sfx.tap();
      app.set({ peopleTab: next });
    }
  };
  return (
    <div class={cx("people", compact && "people--compact")}>
      {!compact && (
        <div class="seg people-seg" ref={segRef} role="tablist" aria-label="People view" onKeyDown={navigateChoices}>
          {seg && <span class="seg-glider" style={{ transform: `translateX(${seg.left}px)`, width: `${seg.width}px` }} />}
          <button
            role="tab"
            aria-selected={tab === "members"}
            tabIndex={tab === "members" ? 0 : -1}
            class={cx("seg-btn", tab === "members" && "is-active")}
            onClick={() => pickTab("members")}
          >
            Members
          </button>
          <button
            role="tab"
            aria-selected={tab === "stats"}
            tabIndex={tab === "stats" ? 0 : -1}
            class={cx("seg-btn", tab === "stats" && "is-active")}
            onClick={() => pickTab("stats")}
          >
            Crew stats
          </button>
          <button
            role="tab"
            aria-selected={tab === "tiers"}
            tabIndex={tab === "tiers" ? 0 : -1}
            class={cx("seg-btn", tab === "tiers" && "is-active")}
            onClick={() => pickTab("tiers")}
          >
            Tier list
          </button>
        </div>
      )}
      {!compact && tab === "stats" ? <StatsPanel tag={tag} view={view} /> : !compact && tab === "tiers" ? <TierList view={view} /> : <Members tag={tag} view={view} compact={compact} />}
    </div>
  );
}

function Members({ tag, view, compact }: { tag: string; view: RoomView; compact: boolean }) {
  const presence = useApp((s) => s.presence[tag]);
  const me = useApp((s) => s.me);
  const now = useApp((s) => s.tick);
  const watching = useApp((s) => (s.watching?.tag === tag && s.watching.until > s.tick ? s.watching.title : undefined));
  const streamSid = useApp((s) => (s.stream?.tag === tag ? s.stream.sid : undefined));
  const viewingSid = useApp((s) => (s.viewing?.tag === tag && s.viewing.phase !== "ended" && s.viewing.phase !== "failed" ? s.viewing.sid : undefined));
  const members = useMemo(() => view.members.filter((m) => !m.left), [view.members]);
  const t = Math.max(now, Date.now() - 1000);
  const on = (m: MemberView) => m.pub === me?.pub || isOnline(presence?.[m.pub], t);
  const online = members.filter(on);
  const offline = members.filter((m) => !on(m));
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAll, setShowAll] = useState<string | null>(null);
  const ratings = useMemo(() => {
    const totals = new Map<string, { n: number; sum: number; items: { item: Item; val: number; take?: string }[] }>();
    if (compact) return totals;
    for (const it of view.items) {
      for (const [pub, value] of Object.entries(it.ratings)) {
        const total = totals.get(pub) ?? { n: 0, sum: 0, items: [] };
        total.n++;
        total.sum += value;
        total.items.push({ item: it, val: value, take: it.takes[pub]?.text });
        totals.set(pub, total);
      }
    }
    for (const entry of totals.values()) {
      entry.items.sort((a, b) => b.val - a.val || b.item.status.at - a.item.status.at || a.item.title.localeCompare(b.item.title));
    }
    return totals;
  }, [view.items, compact]);
  const row = (m: MemberView, isOn: boolean) => {
    const status = m.pub === me?.pub ? watching : presence?.[m.pub]?.w;
    const isLive = isOn && (m.pub === me?.pub ? !!streamSid : !!presence?.[m.pub]?.live);
    const vSid = m.pub === me?.pub ? viewingSid : presence?.[m.pub]?.v;
    const watchingWho = isOn && vSid ? members.find((x) => (x.pub === me?.pub ? streamSid : presence?.[x.pub]?.live?.sid) === vSid) : undefined;
    const st = ratings.get(m.pub);
    const watchable = isLive && m.pub !== me?.pub;
    const canExpand = !compact && !!st && st.n > 0;
    const isOpen = canExpand && expanded === m.pub;
    const inner = (
      <>
        <Avatar name={m.name} color={m.color} size={compact ? 32 : 40} online={isOn} />
        <div class="person-text">
          <b style={{ "--mc": colorOf(m.color) }}>
            {m.name}
            {m.pub === me?.pub && <span class="pill pill--you">you</span>}
            {isLive && <LivePill small />}
          </b>
          <small>{isLive ? (watchable ? "Tap to watch stream" : "Sharing your screen") : watchingWho ? `Watching ${watchingWho.name}'s stream` : isOn && status ? `Watching ${status}` : compact ? (isOn ? "Online" : "Offline") : st ? `${st.n} rated · gives ${(st.sum / st.n).toFixed(1)} on average` : "0 rated"}</small>
        </div>
      </>
    );
    if (watchable) {
      return (
        <button
          key={m.pub}
          class="person person--live"
          onClick={() => {
            sfx.tap();
            go(tag, "live");
            watch(tag, m.pub);
          }}
        >
          {inner}
        </button>
      );
    }
    const list = isOpen && st ? (showAll === m.pub ? st.items : st.items.slice(0, 6)) : [];
    const listIds = st ? st.items.map((x) => x.item.id) : [];
    return (
      <div key={m.pub} class={cx("person-wrap", isOpen && "is-open")}>
        <div class={cx("person", !isOn && "is-off")}>
          {inner}
          {(canExpand || m.pub !== me?.pub) && (
            <span class="person-acts">
              {canExpand && (
                <button
                  type="button"
                  class={cx("icon-btn person-expand", isOpen && "is-open")}
                  aria-expanded={isOpen}
                  {...tip(isOpen ? "Hide ratings" : `See ${m.pub === me?.pub ? "your" : m.name + "'s"} ratings`)}
                  onClick={() => {
                    sfx.tap();
                    setExpanded(isOpen ? null : m.pub);
                  }}
                >
                  <ChevronDown size={16} />
                </button>
              )}
              {m.pub !== me?.pub && isOn && (
                <button class="icon-btn person-boop" {...tip(`Boop ${m.name}`)} onClick={(e) => {
                  if (sendBoop(tag, m.pub, m.name) && !reduceMotion()) e.currentTarget.closest(".person")?.querySelector(".avatar")?.animate?.(
                    [{ transform: "none" }, { transform: "scale(.8) rotate(-12deg)" }, { transform: "scale(1.15) rotate(8deg)" }, { transform: "none" }],
                    { duration: 420, easing: "ease-out" });
                }}>
                  <Hand size={16} />
                </button>
              )}
              {m.pub !== me?.pub && !compact && (
                <button class="icon-btn" {...tip(`Remove ${m.name}`)} onClick={() => { sfx.open(); openModal({ type: "reset", pub: m.pub }); }}>
                  <UserMinus size={16} />
                </button>
              )}
            </span>
          )}
        </div>
        {isOpen && st && (
          <div class="person-ratings" role="region" aria-label={`${m.name}'s ratings`}>
            {list.map((r) => (
              <button
                key={r.item.id}
                type="button"
                class="person-rate-row"
                onClick={() => {
                  sfx.open();
                  openModal({ type: "item", id: r.item.id, ids: listIds });
                }}
              >
                <RatingChip value={r.val} size="sm" />
                <span class="person-rate-main">
                  <b>{r.item.title}</b>
                  {r.take && <small>“{r.take}”</small>}
                </span>
              </button>
            ))}
            {st.items.length > 6 && (
              <button
                type="button"
                class="link-btn person-rate-more"
                onClick={() => {
                  sfx.tap();
                  setShowAll(showAll === m.pub ? null : m.pub);
                }}
              >
                {showAll === m.pub ? "Show less" : `Show all ${st.items.length} ratings`}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };
  return (
    <>
      {!compact && (
        <button class="invite-banner" onClick={() => openModal({ type: "invite" })}>
          <UserPlus size={22} />
          <span>
            <b>Invite friends</b>
            <small>Anyone with the link can join and rate. No accounts.</small>
          </span>
        </button>
      )}
      <div class="side-cat">Online — {online.length}</div>
      {online.map((m) => row(m, true))}
      {offline.length > 0 && <div class="side-cat">Offline — {offline.length}</div>}
      {offline.map((m) => row(m, false))}
    </>
  );
}
