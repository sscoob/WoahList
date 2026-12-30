import { Component, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { ArrowUp, Menu, PanelRight, Plus, ScreenShare, ScreenShareOff, Search, Trophy, UserPlus, Sparkles, WifiOff, X } from "lucide-preact";
import { app, channelFor, isBoardChannel, isTierChannel, shelfOfChannel, statusOfChannel, tierChannelFor, TOGETHER, dismissToast, openModal, toast, useApp, type Channel, type Toast } from "../core/store";
import { cancelParty, go, togglePartyReady } from "../core/engine";
import { toggleMute } from "../core/voice";
import { activeParty } from "../core/party";
import { applyUpdate } from "../core/update";
import { isLink } from "../core/match";
import { RATING_MAX, SHELVES, SHELF_STATUS_INFO, STATUSES } from "../core/model";
import { sfx } from "../core/sfx";
import { Rail } from "./Rail";
import { Sidebar, CHANNEL_ANIM, CHANNEL_ICON, channelLabel } from "./Sidebar";
import { Board } from "./Board";
import { ActivityFeed, People, Sites } from "./Views";
import { ModalHost } from "./ModalHost";
import { MiniPlayer, StreamStage, TierList } from "./lazy";
import { useLives } from "./Lives";
import { canStream, stopStream } from "../core/stream";
import { Onboarding } from "./Onboarding";
import { Logo, MascotPeek } from "./Logo";
import { VoiceBar } from "./Voice";
import { WoahMoment, woahMoment } from "./Woah";
import { Avatar, Empty, TooltipHost, clearTip, cx, spiceIcon, tip, useNow } from "./common";

export function App() {
  const boot = useApp((s) => s.boot);
  const active = useApp((s) => s.active);
  return (
    <Guard>
      {boot === "loading" ? <div class="splash"><Logo size={84} mood="curious" track={false} /></div> : boot === "onboard" ? <Onboarding /> : <Shell />}
      <ModalHost key={active ?? "home"} />
      <Toasts />
      <MascotPeek />
      <WoahMoment />
      <TooltipHost />
    </Guard>
  );
}

/** If something ever breaks while drawing, show a friendly way out instead of a blank screen. */
class Guard extends Component<{ children: ComponentChildren }, { err: string | null }> {
  state = { err: null as string | null };
  componentDidCatch(e: unknown) {
    console.error("[woahlist]", e);
    this.setState({ err: e instanceof Error ? e.message : String(e) });
  }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div class="splash">
        <Empty title="Woah, something broke" text="Your lists are safe. Reload to keep going." face="dizzy">
          <button class="btn btn--primary" onClick={() => location.reload()}>
            Reload
          </button>
        </Empty>
      </div>
    );
  }
}

const CHANNEL_HINT: Record<string, string> = {
  tiers: "Your Watchlist ranked from WOAH (11) to F.",
  "read-tiers": "Your Readlist ranked from WOAH (11) to F.",
  live: "Share your screen in up to 4K at 60 fps. Free.",
  sites: "Where we watch and read.",
  activity: "Everything that happened in this list.",
  people: "Who's in this list, and who's around right now.",
};

const CHANNEL_ORDER: Channel[] = [
  ...STATUSES.map((st) => channelFor("watch", st)),
  "tiers",
  ...STATUSES.map((st) => channelFor("read", st)),
  "read-tiers",
  ...STATUSES.map((st) => channelFor("bucket", st)),
  ...TOGETHER,
];

function Shell() {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const channel = useApp((s) => s.channel);
  const drawer = useApp((s) => s.drawer);
  const membersOpen = useApp((s) => s.members);
  const streamingHere = useApp((s) => !!s.stream && s.stream.tag === s.active);
  const watchingHere = useApp((s) => !!s.viewing && s.viewing.tag === s.active);
  const [filter, setFilter] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [showTop, setShowTop] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  const filterTarget = useRef<Channel | null>(null);
  const topRef = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const edgeSwipe = useRef<{ x: number; y: number; opening: boolean } | null>(null);
  useNotifySound();

  // New screens slide in from the side you're heading to.
  const place = useApp((s) => (s.active ? s.order.indexOf(s.active) * 100 : 0)) + CHANNEL_ORDER.indexOf(channel);
  const prev = useRef({ place, dir: "none" });
  if (prev.current.place !== place) prev.current = { place, dir: place > prev.current.place ? "fwd" : "back" };

  useLayoutEffect(() => {
    if (filterTarget.current === channel) content.current?.focus({ preventScroll: true });
    else {
      setFilter("");
      setFilterOpen(false);
    }
    filterTarget.current = null;
    setShowTop(false);
    topRef.current?.classList.remove("is-scrolled");
    clearTip();
  }, [channel, tag]);

  const onScroll = () => {
    const y = content.current?.scrollTop ?? 0;
    topRef.current?.classList.toggle("is-scrolled", y > 8);
    const shouldShow = y > 520;
    setShowTop((prev) => (prev === shouldShow ? prev : shouldShow));
  };

  useLayoutEffect(() => {
    if (filter && content.current) content.current.scrollTop = 0;
  }, [filter]);

  // These panels subscribe to their own updates. Filter keystrokes only affect the board.
  const nav = useMemo(() => <nav class="nav"><Rail /><Sidebar /></nav>, []);
  const banners = useMemo(() => <Banners />, []);
  const mini = useMemo(() => <MiniPlayer />, []);
  const mobile = useMemo(() => tag && <MobileNav tag={tag} channel={channel} />, [tag, channel]);
  const people = useMemo(() => tag && view && <People tag={tag} view={view} compact />, [tag, view]);

  // Keyboard shortcuts + paste-a-link anywhere.
  useEffect(() => {
    const isTyping = (el: EventTarget | null) => {
      const h = el as HTMLElement | null;
      return !!h && (/^(INPUT|TEXTAREA|SELECT)$/.test(h.tagName) || h.isContentEditable);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const s = app.get();
      if (e.key === "Escape" && !s.modal && s.drawer) {
        e.preventDefault();
        app.set({ drawer: false });
        return;
      }
      if (s.modal || !s.active) return;
      const typing = isTyping(e.target);
      if (e.key === "Escape" && !typing && filterRef.current?.value) {
        e.preventDefault();
        setFilter("");
        setFilterOpen(false);
        return;
      }
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if ((k === "k" && mod && !e.shiftKey && !e.altKey) || (e.key === "/" && !typing && !mod && !e.altKey)) {
        e.preventDefault();
        sfx.open();
        openModal({ type: "add" });
      } else if ((k === "p" && mod && !e.shiftKey && !e.altKey) || (k === "g" && !typing && !mod && !e.altKey && !e.repeat)) {
        e.preventDefault();
        sfx.open();
        openModal({ type: "jump" });
      } else if (k === "f" && mod && !e.shiftKey && !e.altKey && isBoardChannel(s.channel)) {
        e.preventDefault();
        setFilterOpen(true);
        setTimeout(() => filterRef.current?.focus(), 0);
      } else if (!typing && !mod && !e.altKey) {
        if (e.key === "?") {
          e.preventDefault();
          sfx.open();
          openModal({ type: "shortcuts" });
        } else if (k === "w" && !e.repeat) {
          e.preventDefault();
          sfx.tap();
          go(s.active, isTierChannel(s.channel) ? "tiers" : channelFor("watch", statusOfChannel(s.channel)));
        } else if (k === "r" && !e.repeat) {
          e.preventDefault();
          sfx.tap();
          const nextShelf = shelfOfChannel(s.channel) === "read" ? "watch" : "read";
          go(s.active, isTierChannel(s.channel) ? tierChannelFor(nextShelf) : channelFor(nextShelf, statusOfChannel(s.channel)));
        } else if (k === "b" && !e.repeat) {
          e.preventDefault();
          sfx.tap();
          go(s.active, channelFor(shelfOfChannel(s.channel) === "bucket" ? "watch" : "bucket", statusOfChannel(s.channel)));
        } else if (k === "m" && !e.repeat && s.voice && !s.viewing) {
          e.preventDefault();
          toggleMute();
          toast(app.get().voice?.muted ? "Mic muted" : "Mic unmuted", { ms: 1800 });
        } else if (/^[1-8]$/.test(e.key)) {
          const i = Number(e.key) - 1;
          const nextCh = i < 4 ? channelFor(shelfOfChannel(s.channel), STATUSES[i]) : TOGETHER[i - 4];
          if (nextCh && nextCh !== s.channel) {
            e.preventDefault();
            sfx.tap();
            go(s.active, nextCh);
          }
        } else if ((e.key === "[" || e.key === "]") && s.order.length > 1) {
          const i = s.order.indexOf(s.active);
          if (i >= 0) {
            e.preventDefault();
            const nextTag = s.order[(i + (e.key === "]" ? 1 : -1) + s.order.length) % s.order.length];
            sfx.tap();
            go(nextTag, s.channel);
          }
        }
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const s = app.get();
      if (s.modal || !s.active || isTyping(e.target)) return;
      const text = e.clipboardData?.getData("text/plain")?.trim() ?? "";
      if (text && isLink(text)) {
        e.preventDefault();
        sfx.open();
        openModal({ type: "add", query: text.slice(0, 500) });
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, []);

  // Edge swipe to open/close the mobile drawer smoothly.
  const onTouchStart = (e: TouchEvent) => {
    edgeSwipe.current = null;
    if (window.innerWidth > 860 || e.touches.length !== 1 || app.get().modal) return;
    const t = e.touches[0];
    if (!drawer && t.clientX < 28) edgeSwipe.current = { x: t.clientX, y: t.clientY, opening: true };
    else if (drawer) edgeSwipe.current = { x: t.clientX, y: t.clientY, opening: false };
    else edgeSwipe.current = null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const sw = edgeSwipe.current;
    edgeSwipe.current = null;
    if (!sw || !e.changedTouches.length) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - sw.x;
    const dy = Math.abs(t.clientY - sw.y);
    if (Math.abs(dx) < 55 || Math.abs(dx) < dy * 1.4) return;
    if (sw.opening && dx > 55) app.set({ drawer: true });
    else if (!sw.opening && dx < -55) app.set({ drawer: false });
  };

  if (!tag || !view) {
    return (
      <div class={cx("app", drawer && "drawer-open")}>
        <nav class="nav">
          <Rail />
          <aside class="sidebar sidebar--empty">
            <div class="side-empty">
              <Logo size={48} pokeable />
              <p>No lists yet.</p>
            </div>
          </aside>
        </nav>
        <div class="scrim" onClick={() => app.set({ drawer: false })} />
        <main class="main">
          <header class="top">
            <button class="icon-btn only-mobile" onClick={() => app.set({ drawer: true })} aria-label="Menu">
              <Menu size={22} />
            </button>
          </header>
          <Banners />
          <div class="content">
            <Empty title="Welcome to WoahList" text="Start a list for your crew, or join one with an invite link." face="happy">
              <button class="btn btn--primary" onClick={() => openModal({ type: "create" })}>
                <Plus size={18} /> Start a list
              </button>
              <button class="btn btn--ghost" onClick={() => openModal({ type: "join" })}>
                Join with a link
              </button>
            </Empty>
          </div>
        </main>
      </div>
    );
  }

  const I = CHANNEL_ICON[channel];
  const shelf = shelfOfChannel(channel);
  const status = statusOfChannel(channel);
  const hint = isBoardChannel(channel) ? SHELF_STATUS_INFO[shelf][status].hint : CHANNEL_HINT[channel];
  const primary =
    channel === "sites"
      ? { label: "Add site", icon: Plus, run: () => openModal({ type: "site" }) }
      : channel === "people"
        ? { label: "Invite", icon: UserPlus, run: () => openModal({ type: "invite" }) }
        : channel === "live"
          ? streamingHere
            ? { label: "Stop", icon: ScreenShareOff, run: () => stopStream() }
            : { label: "Go Live", icon: ScreenShare, run: () => openModal({ type: "golive" }) }
          : shelf === "bucket"
            ? { label: "Add goal", icon: Plus, run: () => openModal({ type: "add" }) }
            : { label: "Add", icon: Plus, run: () => openModal({ type: "add" }) };
  const P = primary.icon;

  return (
    <div class={cx("app", drawer && "drawer-open", membersOpen && "members-open")} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}
      onTouchCancel={() => { edgeSwipe.current = null; }}>
      {nav}
      <div class="scrim" onClick={() => app.set({ drawer: false })} />
      <main class="main">
        <header class="top" ref={topRef}>
          <button class="icon-btn only-mobile" onClick={() => app.set({ drawer: true })} aria-label="Menu">
            <Menu size={22} />
          </button>
          <div class="top-title" key={channel}>
            <I size={20} />
            <h1>{channelLabel(channel)}</h1>
            <span class="top-hint">{hint}</span>
          </div>
          {(isBoardChannel(channel) || isTierChannel(channel)) && (
            <div class="shelf-switch only-mobile" role="group" aria-label="Choose a list">
              {SHELVES.map((option) => (
                <button key={option} aria-pressed={shelf === option} onClick={() => {
                  if (option === shelf) return;
                  sfx.tap();
                  go(tag, isTierChannel(channel) && option !== "bucket" ? tierChannelFor(option) : channelFor(option, status));
                }}>
                  {option === "watch" ? "Watch" : option === "read" ? "Read" : "Bucket"}
                </button>
              ))}
            </div>
          )}
          <div class="top-actions">
            {isBoardChannel(channel) && shelf !== "bucket" && (
              <button
                class="icon-btn only-mobile"
                data-ic="trophy"
                {...tip(`${shelf === "read" ? "Readlist" : "Watchlist"} Tier List`, "bottom")}
                onClick={(e) => {
                  spiceIcon(e.currentTarget);
                  sfx.tap();
                  go(tag, tierChannelFor(shelf));
                }}
              >
                <Trophy size={18} />
              </button>
            )}
            {isBoardChannel(channel) ? (
              <div class={cx("filter", (filterOpen || filter) && "is-open")}>
                <input
                  ref={filterRef}
                  tabIndex={filterOpen || filter ? 0 : -1}
                  value={filter}
                  placeholder="Filter"
                  aria-label="Filter by title or tag"
                  onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
                  onBlur={() => !filter && setFilterOpen(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setFilter("");
                      setFilterOpen(false);
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                />
                <button
                  class="icon-btn"
                  {...tip(filter ? "Clear filter" : "Filter (Ctrl+F)", "bottom")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (filter) {
                      setFilter("");
                      filterRef.current?.focus();
                    } else if (filterOpen) {
                      setFilterOpen(false);
                      filterRef.current?.blur();
                    } else {
                      setFilterOpen(true);
                      setTimeout(() => filterRef.current?.focus(), 0);
                    }
                  }}
                >
                  {filter ? <X size={18} /> : <Search size={18} />}
                </button>
              </div>
            ) : (
              <button
                class="icon-btn"
                {...tip("Quick jump (Ctrl+P)", "bottom")}
                onClick={() => {
                  sfx.open();
                  openModal({ type: "jump" });
                }}
              >
                <Search size={18} />
              </button>
            )}
            <button
              class={cx("icon-btn only-wide", membersOpen && "is-on")}
              {...tip(membersOpen ? "Hide people" : "Show people", "bottom")}
              onClick={() => {
                sfx.tap();
                app.set({ members: !membersOpen });
              }}
            >
              <PanelRight size={20} />
            </button>
            <button
              class="btn btn--primary btn--sm top-add"
              onClick={() => {
                sfx.open();
                primary.run();
              }}
            >
              <P size={17} />
              <span>{primary.label}</span>
            </button>
          </div>
        </header>
        {banners}
        <div class="content" data-dir={prev.current.dir} key={tag + channel} ref={content} tabIndex={-1} onScroll={onScroll}>
          {isBoardChannel(channel) ? (
            <Board key={tag + channel} tag={tag} view={view} shelf={shelf} status={status} filter={filter}
              clearFilter={() => { setFilter(""); setFilterOpen(false); }}
              onJump={(target) => {
                filterTarget.current = target;
                go(tag, target);
              }} />
          ) : isTierChannel(channel) ? (
            <TierList key={tag + channel} view={view} fixedShelf={channel === "read-tiers" ? "read" : "watch"} />
          ) : channel === "live" ? (
            <StreamStage tag={tag} view={view} />
          ) : channel === "sites" ? (
            <Sites tag={tag} view={view} />
          ) : channel === "activity" ? (
            <ActivityFeed tag={tag} view={view} />
          ) : (
            <People tag={tag} view={view} />
          )}
        </div>
        {mini}
        {showTop && !watchingHere && (
          <button
            class="to-top"
            aria-label="Back to top"
            onClick={() => {
              sfx.tap();
              content.current?.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            <ArrowUp size={16} />
            <span>Top</span>
          </button>
        )}
        <button
          class={cx("fab only-mobile", channel === "live" && (watchingHere || streamingHere || !canStream()) && "is-hidden")}
          aria-label={primary.label}
          onClick={() => {
            sfx.open();
            primary.run();
          }}
        >
          <P size={26} />
        </button>
        {mobile}
      </main>
      {membersOpen && channel !== "people" && !(channel === "live" && watchingHere) && (
        <aside class="members only-wide">
          {people}
        </aside>
      )}
    </div>
  );
}

function Banners() {
  const online = useApp((s) => s.online);
  const update = useApp((s) => s.update);
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const me = useApp((s) => s.me);
  const presence = useApp((s) => (s.active ? s.presence[s.active] : undefined));
  const myParty = useApp((s) => (s.active ? s.party[s.active] ?? null : null));
  const myReady = useApp((s) => (s.active ? s.partyReady[s.active] ?? null : null));
  const hasAnyParty = !!myParty || !!Object.values(presence ?? {}).some((p) => !!p.party);
  const inVoice = useApp((s) => !!s.voice);
  const movedBy = useApp((s) => (s.active ? s.moved[s.active] : undefined));
  const now = useNow(10_000, hasAnyParty);
  const partyInfo = tag && view && me && hasAnyParty ? activeParty(presence, myParty, myReady, me.pub, now) : null;

  if (!update && online && !partyInfo && !inVoice && !movedBy) return null;

  const isHost = !!partyInfo && !!me && partyInfo.by === me.pub;
  const isReady = !!partyInfo && (isHost || myReady === partyInfo.party.id);
  const hostName = partyInfo && me ? (isHost ? me.name : (view?.memberMap.get(partyInfo.by)?.name ?? "Someone")) : "";
  const canOpenItem = !!partyInfo?.party.itemId && !!view?.byId.has(partyInfo.party.itemId);

  return (
    <div class="banners">
      {movedBy && (
        <div class="banner banner--off banner--moved">
          <span>
            <b>This is an old copy.</b> {movedBy} reset the invite link, so friends won't see changes here. Ask for the new link to get back in.
          </span>
          <button class="btn btn--ghost btn--sm" onClick={() => openModal({ type: "join" })}>I have a link</button>
        </div>
      )}
      <VoiceBar />
      {partyInfo && tag && me && (
        <div class="banner banner--party">
          <div class="party-main">
            <span aria-hidden="true">🎬</span>
            <span class="party-text">
              <b>{hostName}</b> ·{" "}
              {canOpenItem ? (
                <button
                  class="party-title"
                  onClick={() => {
                    sfx.open();
                    openModal({ type: "item", id: partyInfo.party.itemId! });
                  }}
                >
                  {partyInfo.party.title}
                </button>
              ) : (
                <b>{partyInfo.party.title}</b>
              )}{" "}
              <span class="party-time">{partyInfo.countdown}</span>
              <span class="party-sep"> · </span>
              <span class="party-count">{partyInfo.readyPubs.length} ready</span>
            </span>
          </div>
          <div class="party-right">
            <div class="party-avatars">
              {partyInfo.readyPubs.slice(0, 6).map((pub) => {
                const m = pub === me.pub ? me : view?.memberMap.get(pub);
                const name = m?.name ?? "Someone";
                return (
                  <span key={pub} class="party-av" {...tip(`${name} is in`)}>
                    <Avatar name={name} color={m?.color} size={22} />
                  </span>
                );
              })}
            </div>
            {isHost ? (
              <button
                class="btn btn--ghost btn--sm"
                onClick={() => {
                  sfx.tap();
                  cancelParty(tag);
                }}
              >
                Cancel
              </button>
            ) : (
              <button
                class={cx("btn btn--sm", isReady ? "btn--ghost party-ready" : "btn--primary")}
                onClick={() => togglePartyReady(tag, partyInfo.party.id)}
              >
                {isReady ? "Ready ✓" : "I'm in!"}
              </button>
            )}
          </div>
        </div>
      )}
      {update && (
        <button class="banner banner--update" onClick={applyUpdate}>
          <Sparkles size={15} /> A new version of WoahList is ready. <b>Update now</b>
        </button>
      )}
      {!online && (
        <div class="banner banner--off">
          <WifiOff size={15} /> You're offline. Changes are saved and will sync when you're back.
        </div>
      )}
    </div>
  );
}

function MobileNav({ tag, channel }: { tag: string; channel: Channel }) {
  const shelf = shelfOfChannel(channel);
  const tabs: { ch: Channel; label: string }[] = STATUSES.map((st) => ({
    ch: channelFor(shelf, st),
    label: st === "backlog" && shelf !== "bucket" ? "Later" : SHELF_STATUS_INFO[shelf][st].short,
  }));
  tabs.push({ ch: "live", label: "Live" });
  const lives = useLives(tag);
  const myLive = useApp((s) => !!s.stream && s.stream.tag === tag);
  const anyLive = myLive || lives.length > 0;
  return (
    <nav class="bnav" aria-label="Quick channels">
      {tabs.map((t) => {
        const I = CHANNEL_ICON[t.ch];
        const on = channel === t.ch;
        return (
          <button
            key={t.ch}
            class={cx("bnav-btn", on && "is-active")}
            data-ic={CHANNEL_ANIM[t.ch]}
            aria-current={on ? "page" : undefined}
            onClick={(e) => {
              spiceIcon(e.currentTarget);
              if (!on) sfx.tap();
              go(tag, t.ch);
            }}
          >
            <span class="bnav-icon">
              <I size={20} strokeWidth={on ? 2.3 : 1.9} />
              {t.ch === "live" && anyLive && <i class="bnav-dot" />}
            </span>
            <span>{t.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

/** A soft ping when someone else changes something in the list you're looking at. */
function useNotifySound() {
  const tag = useApp((s) => s.active);
  const synced = useApp((s) => (s.active ? !!s.synced[s.active] : false));
  const top = useApp((s) => (s.active ? s.views[s.active]?.activity[0] : undefined));
  const me = useApp((s) => s.me?.pub);
  const seen = useRef<{ tag: string | null; t: number }>({ tag: null, t: 0 });
  const lastPing = useRef(0);
  useEffect(() => {
    if (!top) return;
    if (seen.current.tag !== tag || !synced) {
      seen.current = { tag, t: top.t };
      return;
    }
    if (top.t > seen.current.t) {
      seen.current.t = top.t;
      if (top.by !== me && Date.now() - lastPing.current > 4000 && Date.now() - top.t < 60_000) {
        lastPing.current = Date.now();
        // A friend's 11 deserves the whole screen, but never on top of something you're doing.
        const s = app.get();
        if (top.type === "rated" && top.rating === RATING_MAX && !s.modal && !s.viewing) {
          sfx.woah();
          woahMoment(`${s.views[tag!]?.memberMap.get(top.by)?.name ?? "Someone"} gave ${top.title} an 11`);
        } else sfx.notify();
      }
    }
  }, [top, tag, synced]);
}

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div class="toasts" aria-live="polite">
      {toasts.map((t) => (
        <ToastItem key={t.id} t={t} />
      ))}
    </div>
  );
}

function ToastItem({ t }: { t: Toast }) {
  const [leaving, setLeaving] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (hover || focused) return;
    const timer = setTimeout(() => setLeaving(true), t.ms ?? 3500);
    return () => clearTimeout(timer);
  }, [hover, focused]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => dismissToast(t.id), 220);
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <div
      class={cx("toast", `toast--${t.kind ?? "info"}`, leaving && "is-leaving")}
      onFocusIn={() => setFocused(true)}
      onFocusOut={() => setFocused(false)}
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setHover(false)}
    >
      <Logo size={24} track={false} mood={t.kind === "ok" ? "happy" : t.kind === "error" ? "dizzy" : "curious"} />
      <span>{t.text}</span>
      {t.action && (
        <button
          class="toast-act"
          onClick={() => {
            t.action!.run();
            setLeaving(true);
          }}
        >
          {t.action.label}
        </button>
      )}
      <button class="toast-x" onClick={() => setLeaving(true)} aria-label="Dismiss">
        <X size={14} />
      </button>
    </div>
  );
}
