import { useState } from "preact/hooks";
import { Plus } from "lucide-preact";
import { app, isOnline, openModal, useApp } from "../core/store";
import { go, moveRoom, unreadCount } from "../core/engine";
import { metaColorOf } from "../core/model";
import { sfx } from "../core/sfx";
import { boop } from "../core/mascot";
import { Logo } from "./Logo";
import { cx, initials, tip } from "./common";

export function Rail() {
  const order = useApp((s) => s.order);
  const active = useApp((s) => s.active);
  const relays = useApp((s) => s.relays);
  const online = useApp((s) => s.online);
  const hasUnsynced = useApp((s) => Object.keys(s.unsynced).length > 0);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);

  const status = !online || relays.connected === 0 ? "off" : relays.connected < 2 || hasUnsynced ? "weak" : "on";
  const statusText =
    status === "off"
      ? online
        ? "Connecting to sync servers… · Click for data safety"
        : "Offline. Changes are safe on this device · Click for backups"
      : hasUnsynced
        ? `Saving to ${relays.connected} of ${relays.total} servers… · Click for data safety`
        : `Synced live · ${relays.connected} of ${relays.total} servers · Click for data safety`;

  return (
    <div class="rail">
      <button
        class="rail-home"
        {...tip("Boop!", "right")}
        onClick={() => {
          boop();
          if (order[0] && !active) go(order[0], "next");
        }}
      >
        <Logo size={48} dressed />
      </button>
      <div class="rail-divider" />
      <div
        class="rail-list"
        onDragOver={(e) => drag && e.preventDefault()}
        onDrop={(e) => {
          if (!drag || over === null) return;
          e.preventDefault();
          const from = order.indexOf(drag);
          const to = over > from ? over - 1 : over;
          if (from >= 0 && to !== from) moveRoom(drag, to);
          setDrag(null);
          setOver(null);
        }}
      >
        {order.map((tag, i) => (
          <RailItem
            key={tag}
            tag={tag}
            active={tag === active}
            dragging={drag === tag}
            dropBefore={over === i && drag !== null && drag !== tag && order[i - 1] !== drag}
            dropAfter={over === i + 1 && i === order.length - 1 && drag !== null && drag !== tag}
            onDragStart={() => setDrag(tag)}
            onDragOver={(before) => setOver(before ? i : i + 1)}
            onDrop={() => {
              if (drag && over !== null) {
                const from = order.indexOf(drag);
                const to = over > from ? over - 1 : over;
                if (from >= 0 && to !== from) moveRoom(drag, to);
              }
              setDrag(null);
              setOver(null);
            }}
            onDragEnd={() => {
              setDrag(null);
              setOver(null);
            }}
          />
        ))}
        <button
          class="rail-btn rail-btn--add"
          {...tip("New list or join one", "right")}
          onClick={() => {
            sfx.tap();
            openModal({ type: "create" });
          }}
        >
          <Plus size={24} strokeWidth={2.2} />
        </button>
      </div>
      <div class="rail-footer">
        <button
          type="button"
          class="rail-sync"
          {...tip(statusText, "right")}
          onClick={() => {
            sfx.open();
            openModal({ type: "safety" });
          }}
        >
          <span class={`net-dot net-dot--${status}`} />
        </button>
      </div>
    </div>
  );
}

function RailItem(props: {
  tag: string;
  active: boolean;
  dragging: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  onDragStart: () => void;
  onDragOver: (before: boolean) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}) {
  const { tag, active } = props;
  const view = useApp((s) => s.views[tag]);
  const lastRead = useApp((s) => s.lastRead[tag] ?? 0);
  const me = useApp((s) => s.me?.pub ?? "");
  const unread = active ? 0 : unreadCount(view, lastRead, me);
  const live = useApp((s) => {
    if (s.stream?.tag === tag) return true;
    const now = Math.max(s.tick, Date.now());
    return Object.entries(s.presence[tag] ?? {}).some(([pub, p]) => pub !== me && !!p.live && isOnline(p, now));
  });
  const name = view?.meta?.name ?? "Loading…";
  const color = metaColorOf(view?.meta);
  const shape = view?.meta?.shape ?? "squircle";
  const fx = view?.meta?.fx ?? "none";
  return (
    <div
      class={cx("rail-item", active && "is-active", unread > 0 && "is-unread", props.dragging && "is-dragging", props.dropBefore && "is-drop", props.dropAfter && "is-drop-after")}
      draggable
      onDragStart={(e) => {
        e.dataTransfer?.setData("text/plain", tag);
        props.onDragStart();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        props.onDragOver(e.clientY < r.top + r.height / 2);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        props.onDrop();
      }}
      onDragEnd={props.onDragEnd}
    >
      <span class="rail-pill" />
      <button
        class="rail-btn rail-btn--list"
        data-shape={shape}
        data-fx={fx}
        style={{ "--lc": color }}
        {...tip(name, "right")}
        onClick={() => {
          if (!active) sfx.tap();
          go(tag, active ? app.get().channel : "next");
        }}
      >
        {view?.meta?.icon ? <span class="rail-emoji list-ico-glyph">{view.meta.icon}</span> : <span class="rail-initials list-ico-glyph">{initials(name)}</span>}
      </button>
      {live && <span class="rail-live">LIVE</span>}
      {unread > 0 && <span class="rail-badge">{unread > 99 ? "99+" : unread}</span>}
    </div>
  );
}
