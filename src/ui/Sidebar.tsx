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
  MonitorPlay,
  Pencil,
  ScreenShare,
  ScreenShareOff,
  Settings,
  Sparkles,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
} from "lucide-preact";
import { channelFor, shelfOfChannel, statusOfChannel, isOnline, openModal, useApp, type Channel } from "../core/store";
import { go, setWatching, unreadCount, updateSettings } from "../core/engine";
import { colorOf, SHELVES, SHELF_LABEL, SHELF_STATUS_INFO, STATUSES } from "../core/model";
import { shelfItems } from "../core/crdt";
import { sfx } from "../core/sfx";
import { Avatar, cx, tip, useActiveRect } from "./common";
import { promptInstall } from "./install";
import { LivePill, useLives } from "./Stream";
import { stopStream, watch } from "../core/stream";

export const CHANNEL_ICON: Record<Channel, typeof Activity> = {
  next: ListOrdered,
  watching: CirclePlay,
  backlog: CircleDashed,
  done: CircleCheck,
  "read-next": ListOrdered,
  "read-watching": BookOpen,
  "read-backlog": CircleDashed,
  "read-done": CircleCheck,
  "bucket-next": ListOrdered,
  "bucket-watching": Compass,
  "bucket-backlog": Sparkles,
  "bucket-done": CircleCheck,
  live: MonitorPlay,
  sites: Link,
  activity: Activity,
  people: Users,
};

export function channelLabel(ch: Channel) {
  if (ch === "sites") return "Sites";
  if (ch === "activity") return "Activity";
  if (ch === "people") return "People";
  if (ch === "live") return "Live";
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
  const myLive = useApp((s) => !!s.stream && s.stream.tag === s.active);
  const bar = useActiveRect(listRef, ".channel-row.is-active", [channel, tag, view ? 1 : 0, lives.length, myLive]);
  useEffect(() => {
    listRef.current?.querySelector(".channel-row.is-active")?.scrollIntoView({ block: "nearest" });
  }, [channel, tag]);

  if (!tag) return <aside class="sidebar sidebar--empty" />;

  const members = (view?.members ?? []).filter((m) => !m.left);
  const onlineCount = members.filter((m) => m.pub === me?.pub || isOnline(presence?.[m.pub], tick)).length;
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
        aria-current={channel === ch ? "page" : undefined}
        onClick={() => {
          if (channel !== ch) sfx.tap();
          go(tag, ch);
        }}
      >
        <I size={18} strokeWidth={2} />
        <span class="chan-label">{channelLabel(ch)}</span>
        {ch === "live" && (lives.length > 0 || myLive) ? (
          <LivePill small />
        ) : badge ? <span class="chan-badge">{badge > 99 ? "99+" : badge}</span> : count !== undefined && count > 0 ? <span class="chan-count">{count}</span> : null}
      </button>
    );
  };

  return (
    <aside class="sidebar">
      <div class="side-head" style={{ "--lc": colorOf(meta?.color) }}>
        <button class={cx("side-title", menu && "is-open")} onClick={() => setMenu(!menu)} aria-expanded={menu}>
          <span class="side-name">{meta?.name ?? "Joining…"}</span>
          <ChevronDown size={18} class="side-chev" />
        </button>
        <div class="side-sub">
          {members.length} {members.length === 1 ? "person" : "people"} · {titles} {titles === 1 ? "title" : "titles"}
        </div>
        {menu && <ListMenu onClose={() => setMenu(false)} />}
      </div>

      <div class="side-scroll" ref={listRef}>
        {bar && <span class="chan-bar" style={{ transform: `translateY(${bar.top}px)`, height: `${bar.height}px` }} />}
        {SHELVES.map((shelf) => {
          const groups = view && shelfItems(view, shelf);
          const bucketTotal = shelf === "bucket" && groups ? STATUSES.reduce((n, st) => n + groups[st].length, 0) : 0;
          const bucketDone = shelf === "bucket" && groups ? groups.done.length : 0;
          return (
            <div key={shelf} role="group" aria-label={SHELF_LABEL[shelf]}>
              <div class="side-cat side-cat--row">
                <span>{SHELF_LABEL[shelf]}</span>
                {bucketTotal > 0 && <span class="side-cat-prog">{bucketDone}/{bucketTotal}</span>}
              </div>
              {STATUSES.map((st) => row(channelFor(shelf, st), groups?.[st].length))}
            </div>
          );
        })}
        <div class="side-cat">Together</div>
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
        {row("sites", view?.sites.length)}
        {row("activity", undefined, unreadActivity)}
        {row("people", onlineCount)}
        <button class="side-invite" onClick={() => openModal({ type: "invite" })}>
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
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  const item = (label: string, Icon: typeof Pencil, run: () => void, danger = false) => (
    <button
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
          {...tip(stream ? "Stop streaming" : "Go Live: share your screen")}
          onClick={() => {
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
        {...tip(sound ? "Mute sounds" : "Turn sounds on")}
        onClick={() => {
          updateSettings({ sound: !sound });
          if (!sound) setTimeout(() => sfx.pop(), 10);
        }}
      >
        {sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
      </button>
      <button
        class="icon-btn"
        {...tip("Settings")}
        onClick={() => {
          sfx.tap();
          openModal({ type: "settings" });
        }}
      >
        <Settings size={18} />
      </button>
    </div>
  );
}

