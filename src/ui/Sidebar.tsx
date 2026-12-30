import { useEffect, useRef, useState } from "preact/hooks";
import {
  Activity,
  BookOpen,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CirclePlay,
  Compass,
  Download,
  Link,
  ListOrdered,
  LogOut,
  Mic,
  MonitorPlay,
  Pencil,
  RotateCcwKey,
  ScreenShare,
  ScreenShareOff,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Trophy,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
} from "lucide-preact";
import { channelFor, isBoardChannel, isTierChannel, shelfOfChannel, statusOfChannel, tierChannelFor, isOnline, openModal, useApp, type Channel } from "../core/store";
import { go, setWatching, unreadCount, updateSettings } from "../core/engine";
import { SHELVES, SHELF_LABEL, SHELF_STATUS_INFO, STATUSES, metaColorOf } from "../core/model";
import { shelfItems } from "../core/crdt";
import { sfx } from "../core/sfx";
import { Avatar, cx, spiceIcon, tip, useActiveRect } from "./common";
import { promptInstall } from "./install";
import { LivePill, useLives } from "./Lives";
import { stopStream, watch } from "../core/stream";
import { useCallers } from "./Voice";

export const CHANNEL_ICON: Record<Channel, typeof Activity> = {
  next: ListOrdered,
  watching: CirclePlay,
  backlog: CircleDashed,
  done: CircleCheck,
  tiers: Trophy,
  "read-next": ListOrdered,
  "read-watching": BookOpen,
  "read-backlog": CircleDashed,
  "read-done": CircleCheck,
  "read-tiers": Trophy,
  "bucket-next": ListOrdered,
  "bucket-watching": Compass,
  "bucket-backlog": Sparkles,
  "bucket-done": CircleCheck,
  live: MonitorPlay,
  sites: Link,
  activity: Activity,
  people: Users,
};

export const CHANNEL_ANIM: Record<Channel, string> = {
  next: "queue",
  watching: "play",
  backlog: "dashed",
  done: "check",
  tiers: "trophy",
  "read-next": "queue",
  "read-watching": "book",
  "read-backlog": "dashed",
  "read-done": "check",
  "read-tiers": "trophy",
  "bucket-next": "queue",
  "bucket-watching": "compass",
  "bucket-backlog": "sparkles",
  "bucket-done": "check",
  live: "live",
  sites: "link",
  activity: "pulse",
  people: "users",
};

export function channelLabel(ch: Channel) {
  if (ch === "sites") return "Sites";
  if (ch === "activity") return "Activity";
  if (ch === "people") return "People";
  if (ch === "live") return "Live";
  if (isTierChannel(ch)) return "Tier List";
  return SHELF_STATUS_INFO[shelfOfChannel(ch)][statusOfChannel(ch)].label;
}

export function Sidebar() {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const channel = useApp((s) => s.channel);
  const presence = useApp((s) => (s.active ? s.presence[s.active] : undefined));
  const lastRead = useApp((s) => (s.active ? s.lastRead[s.active] ?? 0 : 0));
  const me = useApp((s) => s.me);
  const tick = useApp((s) => s.tick);
  const [menu, setMenu] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const lives = useLives(tag);
  const callers = useCallers(tag);
  const myLive = useApp((s) => !!s.stream && s.stream.tag === s.active);
  const foldedList = useApp((s) => s.settings.folded);
  const foldedKey = foldedList?.join(",") ?? "";
  const folded = new Set(foldedList ?? []);
  const current = isBoardChannel(channel) || isTierChannel(channel) ? shelfOfChannel(channel) : null;
  const bar = useActiveRect(listRef, ".channel-row.is-active", [channel, tag, foldedKey, view ? 1 : 0, lives.length, myLive, callers.length > 0]);
  useEffect(() => {
    if (!current || !foldedList?.includes(current)) return;
    updateSettings({ folded: foldedList.filter((s) => s !== current) });
  }, [channel, tag, current, foldedKey]);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const active = list.querySelector<HTMLElement>(".channel-row.is-active");
    const heading = active?.closest('[role="group"]')?.querySelector<HTMLElement>(".side-cat");
    if (heading && heading.offsetTop < list.scrollTop) list.scrollTop = heading.offsetTop;
    active?.scrollIntoView({ block: "nearest" });
  }, [channel, tag, foldedKey]);

  if (!tag) return <aside class="sidebar sidebar--empty" />;

  let memberCount = 0;
  let onlineCount = 0;
  for (const m of view?.members ?? []) {
    if (m.left) continue;
    memberCount++;
    if (m.pub === me?.pub || isOnline(presence?.[m.pub], tick)) onlineCount++;
  }
  const meta = view?.meta;
  const titles = view?.items.length ?? 0;
  const unreadActivity = channel === "activity" ? 0 : unreadCount(view, lastRead, me?.pub ?? "");

  const row = (ch: Channel, count?: number, badge?: number) => {
    const I = CHANNEL_ICON[ch];
    return (
      <button
        key={ch}
        class={cx("channel-row", shelfOfChannel(ch) === "watch" ? "chan" : `${shelfOfChannel(ch)}-chan`, channel === ch && "is-active")}
        data-channel={ch}
        data-ic={CHANNEL_ANIM[ch]}
        aria-current={channel === ch ? "page" : undefined}
        onClick={(e) => {
          spiceIcon(e.currentTarget);
          if (channel !== ch) sfx.tap();
          go(tag, ch);
        }}
      >
        <I size={18} strokeWidth={2} />
        <span class="chan-label">{channelLabel(ch)}</span>
        {ch === "live" && (lives.length > 0 || myLive) ? (
          <LivePill small />
        ) : badge ? <span class="chan-badge" key={badge}>{badge > 99 ? "99+" : badge}</span> : count !== undefined && count > 0 ? <span class="chan-count" key={count}>{count}</span> : null}
      </button>
    );
  };

  return (
    <aside class="sidebar">
      <div class="side-head" data-banner={meta?.banner ?? "none"} style={{ "--lc": metaColorOf(meta) }}>
        <div class="side-head-row">
          <button class={cx("side-title", menu && "is-open")} onClick={() => setMenu(!menu)} aria-expanded={menu}>
            {meta?.icon && (
              <span class="side-ico" data-shape={meta.shape ?? "squircle"} data-fx={meta.fx ?? "none"} style={{ "--lc": metaColorOf(meta) }} aria-hidden="true">
                <span class="list-ico-glyph">{meta.icon}</span>
              </span>
            )}
            <span class="side-name">{meta?.name ?? "Joining…"}</span>
            <ChevronDown size={18} class="side-chev" />
          </button>
          <button
            class="icon-btn side-jump"
            data-ic="search"
            {...tip("Quick jump (Ctrl+P)", "bottom")}
            onClick={(e) => {
              spiceIcon(e.currentTarget);
              sfx.open();
              openModal({ type: "jump" });
            }}
          >
            <Search size={16} />
          </button>
        </div>
        {meta?.desc && <div class="side-desc">{meta.desc}</div>}
        <div class="side-sub">
          {memberCount} {memberCount === 1 ? "person" : "people"} · {titles} {titles === 1 ? "item" : "items"}
        </div>
        {menu && <ListMenu onClose={() => setMenu(false)} />}
      </div>

      <div class="side-scroll" ref={listRef}>
        {bar && <span class="chan-bar" style={{ transform: `translate(${bar.left}px, ${bar.top}px)`, width: `${bar.width}px`, height: `${bar.height}px` }} />}
        {SHELVES.map((shelf) => {
          const groups = view && shelfItems(view, shelf);
          const total = groups ? STATUSES.reduce((n, st) => n + groups[st].length, 0) : 0;
          const ratedCount = groups
            ? STATUSES.reduce((n, st) => n + groups[st].reduce((m, it) => m + (it.avg !== null ? 1 : 0), 0), 0)
            : 0;
          const open = !folded.has(shelf);
          return (
            <div key={shelf} role="group" aria-label={SHELF_LABEL[shelf]}>
              <button
                class={cx("side-cat side-cat--row", current === shelf && "is-current")}
                data-ic="chev"
                aria-expanded={open}
                onClick={(e) => {
                  spiceIcon(e.currentTarget);
                  sfx.tap();
                  const next = open ? [...folded, shelf] : [...folded].filter((s) => s !== shelf);
                  updateSettings({ folded: next });
                }}
              >
                <ChevronDown size={14} />
                <span>{SHELF_LABEL[shelf]}</span>
                {total > 0 && <span class="side-cat-prog">{shelf === "bucket" ? `${groups?.done.length}/${total}` : total}</span>}
              </button>
              {open && STATUSES.map((st) => row(channelFor(shelf, st), groups?.[st].length))}
              {open && (shelf === "watch" || shelf === "read") && row(tierChannelFor(shelf), ratedCount)}
            </div>
          );
        })}
        <div class="side-cat">Together</div>
        <div class="together-rows">
          {row("live")}
          {(myLive || lives.length > 0) && (
            <div class="chan-lives">
              {myLive && me && (
                <button class="chan-live" onClick={() => go(tag, "live")}>
                  <Avatar name={me.name} color={me.color} size={22} />
                  <span>{me.name}</span>
                  <LivePill small />
                </button>
              )}
              {lives.map((l) => (
                <button
                  key={l.sid}
                  class="chan-live"
                  onClick={() => {
                    sfx.tap();
                    go(tag, "live");
                    watch(tag, l.pub);
                  }}
                  {...tip(`Watch ${l.name}`, "right")}
                >
                  <Avatar name={l.name} color={l.color} size={22} />
                  <span>{l.name}</span>
                  <LivePill small />
                </button>
              ))}
            </div>
          )}
          {callers.length > 0 && (
            <button class="chan-voice" onClick={() => { sfx.tap(); go(tag, "live"); }} {...tip("Open voice chat", "right")}>
              <Mic size={14} />
              <span class="chan-voice-faces">
                {callers.slice(0, 6).map((c) => <span key={c.vid} class={cx("caller", c.talking && "is-talking")}><Avatar name={c.name} color={c.color} size={20} /></span>)}
              </span>
              <span>{callers.length === 1 ? `${callers[0].name} in voice` : `${callers.length} in voice`}</span>
            </button>
          )}
          {row("sites", view?.sites.length)}
          {row("activity", undefined, unreadActivity)}
          {row("people", onlineCount)}
        </div>
        <button
          class="side-invite"
          data-ic="invite"
          onClick={(e) => {
            spiceIcon(e.currentTarget);
            openModal({ type: "invite" });
          }}
        >
          <UserPlus size={16} />
          Invite friends
        </button>
      </div>

      <InstallCard />
      <UserPanel />
    </aside>
  );
}

function ListMenu({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sfx.open();
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".side-title")) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        ref.current?.parentElement?.querySelector<HTMLElement>(".side-title")?.focus();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  const item = (label: string, Icon: typeof Pencil, run: () => void, danger = false) => (
    <button
      role="menuitem"
      class={cx("menu-item", danger && "is-danger")}
      onClick={() => {
        onClose();
        run();
      }}
    >
      <span>{label}</span>
      <Icon size={16} />
    </button>
  );
  return (
    <div class="menu side-menu" ref={ref} role="menu">
      {item("Invite friends", UserPlus, () => openModal({ type: "invite" }))}
      {item("Data safety & backups", ShieldCheck, () => openModal({ type: "safety" }))}
      {item("Reset invite link", RotateCcwKey, () => openModal({ type: "reset" }))}
      {item("Edit list", Pencil, () => openModal({ type: "list-settings" }))}
      <div class="menu-sep" />
      {item("Leave list", LogOut, () => openModal({ type: "leave" }), true)}
    </div>
  );
}

function InstallCard() {
  const can = useApp((s) => s.install);
  if (!can) return null;
  return (
    <button class="install-card" onClick={() => void promptInstall()}>
      <Download size={18} />
      <span>
        <b>Install WoahList</b>
        <small>One click. Updates itself.</small>
      </span>
    </button>
  );
}

export function UserPanel() {
  const me = useApp((s) => s.me);
  const sound = useApp((s) => s.settings.sound);
  const watching = useApp((s) => (s.watching?.tag === s.active && s.watching.until > s.tick ? s.watching : null));
  const stream = useApp((s) => s.stream);
  const active = useApp((s) => s.active);
  if (!me) return null;
  return (
    <div class="user-panel">
      <button class="user-me" onClick={() => openModal({ type: "settings" })} {...tip("Your profile")}>
        <Avatar name={me.name} color={me.color} size={34} online />
        <span class="user-text">
          <b>{me.name}</b>
          <small class={cx(stream && "is-live")}>
            {stream ? `Live · ${stream.viewers.length} watching` : watching ? `Watching ${watching.title}` : "Online"}
          </small>
        </span>
      </button>
      {watching && (
        <button class="icon-btn" {...tip("Stop watching status")} onClick={() => setWatching(null)}>
          <CircleCheck size={18} />
        </button>
      )}
      {(stream || active) && (
        <button
          class={cx("icon-btn", stream && "icon-btn--live")}
          data-ic="stream"
          {...tip(stream ? "Stop streaming" : "Go Live: share your screen")}
          onClick={(e) => {
            spiceIcon(e.currentTarget);
            if (stream) stopStream();
            else {
              sfx.open();
              openModal({ type: "golive" });
            }
          }}
        >
          {stream ? <ScreenShareOff size={18} /> : <ScreenShare size={18} />}
        </button>
      )}
      <button
        class="icon-btn"
        data-ic="sound"
        {...tip(sound ? "Mute sounds" : "Turn sounds on")}
        onClick={(e) => {
          spiceIcon(e.currentTarget);
          updateSettings({ sound: !sound });
          if (!sound) setTimeout(() => sfx.pop(), 10);
        }}
      >
        {sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
      </button>
      <button
        class="icon-btn"
        data-ic="gear"
        {...tip("Settings")}
        onClick={(e) => {
          spiceIcon(e.currentTarget);
          sfx.tap();
          openModal({ type: "settings" });
        }}
      >
        <Settings size={18} />
      </button>
    </div>
  );
}

