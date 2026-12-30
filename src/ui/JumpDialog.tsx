import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ArrowRight, BarChart3, Clapperboard, Keyboard, KeyRound, Layers, Mic, MicOff, Moon, Phone, PhoneOff, Plus, ScreenShare, Search, ShieldCheck, Sparkles, Sun, UserPlus, X } from "lucide-preact";
import { app, channelFor, closeModal, openModal, tierChannelFor, TOGETHER, useApp, type Channel } from "../core/store";
import { go, updateSettings } from "../core/engine";
import { canTalk, joinVoice, leaveVoice, toggleMute } from "../core/voice";
import { quickSearchItems } from "../core/board";
import { BUCKET_CAT_LABEL, CAT_LABEL, SHELF_LABEL, SHELF_STATUS_INFO, SHELVES, STATUSES, catOf, shelfOf } from "../core/model";
import { computeRecap } from "../core/recap";
import { resolveTheme } from "../core/theme";
import { sfx } from "../core/sfx";
import { BucketIcon, Poster, RatingChip, cx, tip } from "./common";
import { CHANNEL_ICON, channelLabel } from "./Sidebar";

interface JumpRow {
  key: string;
  section: "Items" | "Lists" | "Tabs" | "Actions";
  title: string;
  sub: string;
  item?: ReturnType<typeof quickSearchItems>[number];
  icon?: typeof Search;
  emoji?: string;
  badge?: string;
  run: () => void;
}

export function JumpDialog() {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const order = useApp((s) => s.order);
  const views = useApp((s) => s.views);
  const voice = useApp((s) => s.voice);
  const theme = useApp((s) => s.settings.theme ?? "dark");
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const query = q.trim().toLowerCase();
  const terms = useMemo(() => query.split(/\s+/).filter(Boolean), [query]);
  const dark = resolveTheme(theme, typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches) === "dark";

  const rows = useMemo<JumpRow[]>(() => {
    const out: JumpRow[] = [];
    if (!tag || !view) return out;

    const items = quickSearchItems(view, query, query ? 14 : 6);
    const ids = items.map((i) => i.id);
    for (const item of items) {
      const shelf = shelfOf(item);
      const stLabel = SHELF_STATUS_INFO[shelf][item.status.st].label;
      const typeLabel = item.bucket ? (item.bcat ? BUCKET_CAT_LABEL[item.bcat] : "Bucketlist") : CAT_LABEL[catOf(item)];
      out.push({
        key: "item:" + item.id,
        section: "Items",
        title: item.title,
        sub: [typeLabel, item.year, item.sub].filter(Boolean).join(" · "),
        item,
        badge: `${SHELF_LABEL[shelf]} · ${stLabel}`,
        run: () => {
          sfx.open();
          openModal({ type: "item", id: item.id, ids });
        },
      });
    }

    if (order.length > 1) {
      for (const otherTag of order) {
        if (otherTag === tag) continue;
        const other = views[otherTag];
        const name = other?.meta?.name ?? "Shared list";
        if (query && !name.toLowerCase().includes(query) && !"switch list".includes(query)) continue;
        out.push({
          key: "list:" + otherTag,
          section: "Lists",
          title: name,
          sub: `${other?.items.length ?? 0} items · Switch list`,
          emoji: other?.meta?.icon,
          run: () => {
            sfx.tap();
            go(otherTag, "next");
          },
        });
      }
    }

    if (query) {
      const channels: { ch: Channel; title: string; sub: string; keys: string }[] = [];
      for (const shelf of SHELVES) {
        for (const st of STATUSES) {
          const ch = channelFor(shelf, st);
          const lbl = SHELF_STATUS_INFO[shelf][st].label;
          channels.push({
            ch,
            title: `${SHELF_LABEL[shelf]} · ${lbl}`,
            sub: SHELF_STATUS_INFO[shelf][st].hint,
            keys: `${SHELF_LABEL[shelf]} ${lbl} ${shelf}`.toLowerCase(),
          });
        }
        if (shelf === "watch" || shelf === "read") {
          const ch = tierChannelFor(shelf);
          channels.push({
            ch,
            title: `${SHELF_LABEL[shelf]} · Tier List`,
            sub: `Ranked from WOAH to F across your ${SHELF_LABEL[shelf]}`,
            keys: `${SHELF_LABEL[shelf]} tier list rank woah s tier ${shelf}`.toLowerCase(),
          });
        }
      }
      for (const ch of TOGETHER) {
        const lbl = channelLabel(ch);
        channels.push({ ch, title: lbl, sub: "Together", keys: `${lbl} together`.toLowerCase() });
      }
      for (const entry of channels) {
        if (!terms.every((t) => entry.keys.includes(t))) continue;
        out.push({
          key: "ch:" + entry.ch,
          section: "Tabs",
          title: entry.title,
          sub: entry.sub,
          icon: CHANNEL_ICON[entry.ch],
          run: () => {
            sfx.tap();
            go(tag, entry.ch);
          },
        });
      }
    }

    const inHere = voice?.tag === tag;
    const actions: { key: string; title: string; sub: string; keys: string; icon: typeof Plus; run: () => void }[] = [
      ...(canTalk()
        ? inHere
          ? [
              {
                key: "act:vmute",
                title: voice.muted ? "Unmute microphone" : "Mute microphone",
                sub: "Voice chat · Shortcut M",
                keys: "voice call mic mute unmute audio talk",
                icon: voice.muted ? Mic : MicOff,
                run: () => {
                  toggleMute();
                  closeModal();
                },
              },
              {
                key: "act:vleave",
                title: "Leave voice chat",
                sub: "Disconnect from the current call",
                keys: "leave voice call hang up disconnect",
                icon: PhoneOff,
                run: () => {
                  leaveVoice();
                  closeModal();
                },
              },
            ]
          : [
              {
                key: "act:voice",
                title: "Join voice chat",
                sub: "Talk with friends in this list",
                keys: "voice chat call mic talk audio join start",
                icon: Phone,
                run: () => {
                  closeModal();
                  void joinVoice(tag);
                },
              },
            ]
        : []),
      ...(view && computeRecap(view, app.get().me?.pub ?? "")
        ? [
            {
              key: "act:recap",
              title: "Play the year recap",
              sub: "What we finished, loved and fought about",
              keys: "recap year review wrapped stats story replay",
              icon: Clapperboard,
              run: () => {
                sfx.open();
                openModal({ type: "recap" });
              },
            },
          ]
        : []),
      {
        key: "act:tiers",
        title: "Watchlist Tier List",
        sub: "See Watchlist ratings ranked from WOAH to F",
        keys: "tier list rank s tier woah ratings watchlist movies shows anime image export",
        icon: Layers,
        run: () => {
          sfx.tap();
          go(tag, "tiers");
        },
      },
      {
        key: "act:read-tiers",
        title: "Readlist Tier List",
        sub: "See Readlist ratings ranked from WOAH to F",
        keys: "tier list rank s tier woah ratings readlist manga manhwa books novels image export",
        icon: Layers,
        run: () => {
          sfx.tap();
          go(tag, "read-tiers");
        },
      },
      {
        key: "act:stats",
        title: "Open Crew stats",
        sub: "Awards, taste match, rating spread and shelf progress",
        keys: "crew stats awards taste match podium analytics",
        icon: BarChart3,
        run: () => {
          sfx.tap();
          app.set({ peopleTab: "stats" });
          go(tag, "people");
        },
      },
      {
        key: "act:safety",
        title: "Data safety & backups",
        sub: "Check server sync, device vault, and restore removed items",
        keys: "data safety security backup vault restore deleted sync export import",
        icon: ShieldCheck,
        run: () => {
          sfx.open();
          openModal({ type: "safety" });
        },
      },
      {
        key: "act:reset",
        title: "Reset invite link",
        sub: "Turn off the old link or remove someone",
        keys: "reset invite link remove kick person friend",
        icon: KeyRound,
        run: () => {
          sfx.open();
          openModal({ type: "reset" });
        },
      },
      {
        key: "act:add",
        title: "Add a title or link",
        sub: "Search movies, shows, anime, manga, or books",
        keys: "add search movie show anime manga book link",
        icon: Plus,
        run: () => {
          sfx.open();
          openModal({ type: "add" });
        },
      },
      {
        key: "act:bucket",
        title: "Open Bucketlist",
        sub: "Trips, food spots, adventures, and milestones",
        keys: "bucketlist bucket goal dream",
        icon: Sparkles,
        run: () => {
          sfx.tap();
          go(tag, "bucket-backlog");
        },
      },
      {
        key: "act:live",
        title: "Go Live",
        sub: "Share your screen with the list",
        keys: "go live stream share screen watch together",
        icon: ScreenShare,
        run: () => {
          sfx.open();
          openModal({ type: "golive" });
        },
      },
      {
        key: "act:invite",
        title: "Invite friends",
        sub: "Copy your list's invite link",
        keys: "invite share link friends join",
        icon: UserPlus,
        run: () => {
          sfx.open();
          openModal({ type: "invite" });
        },
      },
      {
        key: "act:theme",
        title: dark ? "Switch to Light mode" : "Switch to Dark mode",
        sub: "Change appearance on this device",
        keys: "theme light dark mode appearance color",
        icon: dark ? Sun : Moon,
        run: () => {
          sfx.tap();
          updateSettings({ theme: dark ? "light" : "dark" });
          closeModal();
        },
      },
      {
        key: "act:keys",
        title: "Keyboard shortcuts",
        sub: "View all quick keys",
        keys: "keyboard shortcuts hotkeys help",
        icon: Keyboard,
        run: () => {
          sfx.open();
          openModal({ type: "shortcuts" });
        },
      },
    ];

    for (const act of actions) {
      const hay = `${act.title.toLowerCase()} ${act.keys}`;
      if (terms.length && !terms.every((t) => hay.includes(t))) continue;
      out.push({ key: act.key, section: "Actions", title: act.title, sub: act.sub, icon: act.icon, run: act.run });
    }

    return out;
  }, [tag, view, order, views, query, terms, dark, voice?.tag, voice?.muted]);

  useEffect(() => {
    setCursor(0);
  }, [query, rows.length]);

  useEffect(() => {
    listRef.current?.querySelector(".jump-row.is-cursor")?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (rows.length) setCursor((c) => (c + 1) % rows.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length) setCursor((c) => (c - 1 + rows.length) % rows.length);
    } else if (e.key === "Enter" && rows[cursor]) {
      e.preventDefault();
      rows[cursor].run();
    }
  };

  let lastSec = "";

  return (
    <div class="jump">
      <div class="add-head">
        <div class="add-search">
          <Search size={19} />
          <input
            ref={inputRef}
            value={q}
            autoFocus
            placeholder="Jump to any title, goal, tab, or action…"
            aria-label="Quick jump"
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            onKeyDown={onKey}
          />
          {q && (
            <button
              type="button"
              class="icon-btn"
              {...tip("Clear")}
              onClick={() => {
                setQ("");
                inputRef.current?.focus();
              }}
            >
              <X size={18} />
            </button>
          )}
        </div>
        <button
          type="button"
          class="icon-btn only-mobile add-close"
          aria-label="Close"
          onClick={() => {
            sfx.close();
            closeModal();
          }}
        >
          <X size={20} />
        </button>
      </div>

      <div class="jump-list" ref={listRef} role="listbox" aria-label="Jump results">
        {rows.length === 0 ? (
          <div class="jump-empty">
            <p>Nothing in this list matches “{q.trim()}”.</p>
            <button
              type="button"
              class="btn btn--primary btn--sm"
              onClick={() => {
                sfx.open();
                openModal({ type: "add", query: q.trim() });
              }}
            >
              <Plus size={15} /> Search to add “{q.trim()}”
            </button>
          </div>
        ) : (
          rows.map((row, i) => {
            const head = row.section !== lastSec;
            lastSec = row.section;
            const Icon = row.icon;
            return (
              <div key={row.key}>
                {head && <div class="jump-sec">{row.section}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === cursor}
                  class={cx("jump-row", i === cursor && "is-cursor")}
                  onMouseMove={() => i !== cursor && setCursor(i)}
                  onClick={row.run}
                >
                  {row.item ? (
                    row.item.bucket ? (
                      <span class="jump-ico jump-ico--accent">
                        <BucketIcon cat={row.item.bcat} size={17} />
                      </span>
                    ) : (
                      <Poster src={row.item.poster} title={row.item.title} kind={catOf(row.item)} class="jump-thumb" />
                    )
                  ) : row.emoji ? (
                    <span class="jump-ico jump-ico--emoji">{row.emoji}</span>
                  ) : Icon ? (
                    <span class="jump-ico">
                      <Icon size={17} />
                    </span>
                  ) : null}
                  <span class="jump-text">
                    <b>{row.title}</b>
                    {row.sub && <small>{row.sub}</small>}
                  </span>
                  {row.item && row.item.avg !== null && <RatingChip value={row.item.avg} size="sm" />}
                  {row.badge && <span class="pill jump-pill">{row.badge}</span>}
                  {!row.badge && <ArrowRight size={14} class="jump-arrow" />}
                </button>
              </div>
            );
          })
        )}
      </div>

      <div class="jump-foot only-desktop">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>⏎</kbd> open
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </div>
    </div>
  );
}
