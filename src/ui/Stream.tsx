import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  ArrowLeft,
  ArrowUp,
  Expand,
  Eye,
  Info,
  Maximize,
  MessageSquare,
  Minimize,
  PictureInPicture2,
  RotateCw,
  ScreenShare,
  ScreenShareOff,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-preact";
import { app, closeModal, isOnline, openModal, useApp, type StreamOpts } from "../core/store";
import type { RoomView } from "../core/crdt";
import { go, updateSettings } from "../core/engine";
import { colorOf } from "../core/model";
import { sfx } from "../core/sfx";
import {
  FRAME_RATES,
  MAX_VIEWERS,
  RESOLUTIONS,
  STREAM_EMOJIS,
  canStream,
  changeQuality,
  leaveWatch,
  localMedia,
  remoteMedia,
  resLabel,
  retryWatch,
  sendStreamChat,
  sendStreamReact,
  setViewQuality,
  startStream,
  stopStream,
  streamOpts,
  streamerStats,
  targetBitrate,
  viewerStats,
  watch,
  type Stats,
  type StreamMsg,
} from "../core/stream";
import { VIEW_SIZES, viewLabel } from "../core/quality";
import { VoiceCard } from "./Voice";
import { Avatar, DlgHead, Empty, cx, tip, useNow } from "./common";

// ---------- helpers ----------
export interface LiveEntry {
  pub: string;
  name: string;
  color: number;
  sid: string;
  res: string;
  fps: number;
  since: number;
  viewers: string[];
}

/** Navigation only needs hosts. The stage also shows who's watching. */
export function useLives(tag: string | null, includeViewers = false): LiveEntry[] {
  const presence = useApp((s) => (tag ? s.presence[tag] : undefined));
  const view = useApp((s) => (tag ? s.views[tag] : undefined));
  const me = useApp((s) => s.me?.pub);
  const watching = useApp((s) => includeViewers && s.viewing && s.viewing.phase !== "ended" && s.viewing.phase !== "failed" && s.viewing.tag === tag ? s.viewing.sid : null);
  const tick = useApp((s) => presence ? s.tick : 0);
  return useMemo(() => {
    if (!presence || !view) return [];
    const now = Math.max(tick, Date.now());
    const viewersByStream = new Map<string, string[]>();
    const entries = Object.entries(presence);
    if (includeViewers) for (const [pub, p] of entries) {
      if (!p.v || !isOnline(p, now)) continue;
      const viewers = viewersByStream.get(p.v) ?? [];
      viewers.push(pub);
      viewersByStream.set(p.v, viewers);
    }
    const out: LiveEntry[] = [];
    for (const [pub, p] of entries) {
      if (!p.live || pub === me || !isOnline(p, now)) continue;
      const m = view.memberMap.get(pub);
      const viewers = (viewersByStream.get(p.live.sid) ?? []).filter((v) => v !== pub && v !== me);
      if (me && watching === p.live.sid) viewers.push(me);
      out.push({ pub, name: m?.name ?? "Someone", color: m?.color ?? 0, sid: p.live.sid, res: p.live.res, fps: p.live.fps, since: p.live.since, viewers });
    }
    return out.sort((a, b) => a.since - b.since);
  }, [presence, view, me, watching, tick, includeViewers]);
}

function elapsed(since: number, now: number) {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

function Elapsed({ since }: { since: number }) {
  return <>{elapsed(since, useNow(1000))}</>;
}

function useStats(get: () => Promise<Stats | null>, on: boolean) {
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    if (!on) return setStats(null);
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tickStats = async () => {
      const sample = await get().catch(() => null);
      if (!alive) return;
      setStats(sample);
      timer = setTimeout(tickStats, 1000);
    };
    void tickStats();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [get, on]);
  return stats;
}

function statLine(s: Stats | null, dir: "in" | "out") {
  if (!s) return [];
  const parts: string[] = [];
  if (s.w && s.h) parts.push(`${s.w}×${s.h}`);
  if (s.fps !== undefined) parts.push(`${Math.round(s.fps)} fps`);
  if (s.mbps !== undefined) parts.push(`${s.mbps.toFixed(1)} Mbps`);
  if (s.codec) parts.push(`${s.codec}${s.hw === true ? (dir === "out" ? " · hardware" : " · GPU decode") : ""}`);
  if (s.route) parts.push(s.route === "direct" ? "Direct connection" : "Relayed");
  return parts;
}

export const LivePill = ({ small }: { small?: boolean }) => <span class={cx("live-pill", small && "live-pill--sm")}>Live</span>;

/** Plays a MediaStream; falls back to muted autoplay if the browser blocks sound. */
function StreamVideo(props: { src: MediaStream | null; rev?: number; muted?: boolean; volume?: number; onBlocked?: () => void; videoRef?: { current: HTMLVideoElement | null } }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (props.videoRef) props.videoRef.current = el;
    if (el.srcObject !== props.src) el.srcObject = props.src;
    if (!props.src) return;
    let current = true;
    el.play().catch(() => {
      if (!current || el.muted) return;
      el.muted = true;
      props.onBlocked?.();
      el.play().catch(() => {});
    });
    return () => {
      current = false;
      if (props.videoRef?.current === el) props.videoRef.current = null;
      el.srcObject = null;
    };
  }, [props.src, props.rev]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.muted = !!props.muted;
    el.volume = props.volume ?? 1;
  }, [props.muted, props.volume]);
  return <video ref={ref} autoPlay playsInline muted={props.muted} />;
}

// ---------- chat & reactions ----------
function StreamBursts({ viewer = false }: { viewer?: boolean }) {
  const bursts = useApp((s) => s.streamBursts).filter((b) => b.viewer === viewer);
  if (!bursts.length) return null;
  return (
    <div class="stream-bursts" aria-hidden="true">
      {bursts.map((b) => (
        <span key={b.id} class="stream-burst" style={{ left: `${b.x}%` }}>
          {b.emoji}
        </span>
      ))}
    </div>
  );
}

function ReactBar({ disabled }: { disabled?: boolean }) {
  return (
    <div class="react-bar" role="group" aria-label="Quick reactions">
      {STREAM_EMOJIS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          class="react-btn"
          disabled={disabled}
          aria-label={`React with ${emoji}`}
          onClick={() => {
            if (sendStreamReact(emoji)) sfx.pop();
          }}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

function ChatToggle({ open, unread, onClick, variant = "player" }: { open: boolean; unread: number; onClick: () => void; variant?: "player" | "stage" }) {
  return (
    <button
      type="button"
      class={cx(variant === "player" ? "pbtn chat-btn" : "btn btn--ghost btn--sm chat-btn", open && "is-on")}
      {...tip(open ? "Hide chat" : "Show chat")}
      aria-expanded={open}
      onClick={onClick}
    >
      <MessageSquare size={variant === "player" ? 19 : 16} />
      {variant === "stage" && <span>Chat</span>}
      {!open && unread > 0 && <span class="chat-badge">{unread > 99 ? "99+" : unread}</span>}
    </button>
  );
}

function StreamChat({ msgs, canSend, onClose }: { msgs: StreamMsg[]; canSend: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    const el = listRef.current;
    if (!el || !follow.current) return;
    el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const submit = (e: Event) => {
    e.preventDefault();
    if (!canSend) return;
    if (sendStreamChat(text)) {
      follow.current = true;
      setText("");
    }
  };

  return (
    <aside class="stream-chat" aria-label="Stream chat">
      <div class="stream-chat-head">
        <div>
          <b>Stream chat</b>
          <small>Disappears when stream ends</small>
        </div>
        <button type="button" class="icon-btn" {...tip("Hide chat")} onClick={onClose}>
          <X size={17} />
        </button>
      </div>
      <div class="stream-chat-list" ref={listRef} role="log" aria-label="Chat messages" tabIndex={0}
        onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
        }}>
        {msgs.length === 0 ? (
          <div class="stream-chat-empty">
            <p>No messages yet.</p>
            <small>Say hi or drop a reaction.</small>
          </div>
        ) : (
          msgs.map((m) => (
            <div key={m.id} class="stream-chat-msg">
              <Avatar name={m.name} color={m.color} size={22} />
              <div class="stream-chat-body">
                <b style={{ "--mc": colorOf(m.color) }}>{m.name}</b>
                <span>{m.text}</span>
              </div>
            </div>
          ))
        )}
      </div>
      <form class="stream-chat-form" onSubmit={submit}>
        <input
          type="text"
          value={text}
          maxLength={200}
          disabled={!canSend}
          placeholder={canSend ? "Say something…" : "Connecting chat…"}
          aria-label="Chat message"
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="stream-chat-send" disabled={!canSend || !text.trim()} aria-label="Send message">
          <ArrowUp size={16} />
        </button>
      </form>
    </aside>
  );
}

// ---------- the Live channel ----------
export function StreamStage({ tag, view }: { tag: string; view: RoomView }) {
  const stream = useApp((s) => s.stream);
  const viewing = useApp((s) => s.viewing);
  const messages = useApp((s) => s.streamChat);
  const viewer = viewing?.tag === tag;
  const streamChat = useMemo(() => messages.filter((m) => m.viewer === viewer), [messages, viewer]);
  const me = useApp((s) => s.me?.pub);
  const lives = useLives(viewer ? null : tag, true);
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const lastSeenId = useRef<string | null>(null);

  useEffect(() => {
    if (!streamChat.length) {
      setUnread(0);
      lastSeenId.current = null;
      return;
    }
    const latest = streamChat[streamChat.length - 1];
    if (chatOpen) {
      setUnread(0);
      lastSeenId.current = latest.id;
      return;
    }
    const idx = lastSeenId.current ? streamChat.findIndex((m) => m.id === lastSeenId.current) : -1;
    const added = idx >= 0 ? streamChat.slice(idx + 1) : streamChat;
    const count = added.filter((m) => m.by !== me).length;
    if (count > 0) setUnread((u) => u + count);
    lastSeenId.current = latest.id;
  }, [streamChat, chatOpen, me]);

  const toggleChat = () => {
    sfx.tap();
    setChatOpen((o) => !o);
    setUnread(0);
  };

  if (viewing && viewing.tag === tag) {
    return (
      <div class={cx("stream-stage", chatOpen && "has-chat")}>
        <Player chatOpen={chatOpen} unread={unread} onToggleChat={toggleChat} />
        {chatOpen && <StreamChat key={viewing.vid} msgs={streamChat} canSend={!!viewing.chatReady && viewing.phase === "live"} onClose={() => setChatOpen(false)} />}
      </div>
    );
  }

  const mine = stream?.tag === tag;
  const stageBody = (
    <div class="stage">
      <VoiceCard tag={tag} />
      {mine && <MyStream view={view} chatOpen={chatOpen} unread={unread} onToggleChat={toggleChat} />}
      {lives.length > 0 && (
        <>
          {mine && <div class="side-cat stage-cat">Also live</div>}
          <div class="stage-grid">
            {lives.map((l) => (
              <button
                key={l.sid}
                class="live-tile"
                style={{ "--mc": colorOf(l.color) }}
                onClick={() => watch(tag, l.pub)}
              >
                <span class="live-tile-glow" />
                <span class="live-tile-top">
                  <LivePill />
                  <span class="q-pill">
                    {resLabel(l.res)} · {l.fps} fps
                  </span>
                </span>
                <span class="live-tile-face">
                  <Avatar name={l.name} color={l.color} size={72} />
                </span>
                <span class="live-tile-bottom">
                  <span>
                    <b>{l.name}'s screen</b>
                    <small>
                      <Elapsed since={l.since} />
                      {l.viewers.length > 0 && ` · ${l.viewers.length} watching`}
                    </small>
                  </span>
                  <span class="live-tile-cta">
                    <Eye size={16} /> Watch
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {!mine && lives.length === 0 && (
        <Empty
          title="Nobody's live"
          text={canStream() ? "Share a tab, a window or your whole screen with friends." : "When a friend shares their screen, it shows up here. Going live needs a computer."}
          face="happy"
        >
          {canStream() && <GoLiveButton />}
        </Empty>
      )}
      {!mine && lives.length > 0 && canStream() && (
        <div class="stage-foot">
          <GoLiveButton ghost />
        </div>
      )}
    </div>
  );
  if (!mine) return stageBody;
  return (
    <div class={cx("stage-wrap", chatOpen && "has-chat")}>
      {stageBody}
      {chatOpen && <StreamChat key={stream.sid} msgs={streamChat} canSend onClose={() => setChatOpen(false)} />}
    </div>
  );
}

export function GoLiveButton({ ghost }: { ghost?: boolean }) {
  return (
    <button
      class={cx("btn", ghost ? "btn--ghost" : "btn--live")}
      onClick={() => {
        sfx.open();
        openModal({ type: "golive" });
      }}
    >
      <ScreenShare size={18} /> Go Live
    </button>
  );
}

// ---------- my own stream ----------
function MyStream({ view, chatOpen, unread, onToggleChat }: { view: RoomView; chatOpen: boolean; unread: number; onToggleChat: () => void }) {
  const stream = useApp((s) => s.stream)!;
  const stats = useStats(streamerStats, stream.viewers.length > 0);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const measure = () => {
      const { width: w, height: h } = localMedia()?.getVideoTracks()[0]?.getSettings() ?? {};
      if (w && h) setBox((old) => old?.w === w && old.h === h ? old : { w, h });
    };
    measure();
    const timer = setInterval(measure, 5000);
    return () => clearInterval(timer);
  }, [stream.opts, stream.label]);
  const viewers = stream.viewers.map((p) => view.memberMap.get(p) ?? { pub: p, name: "Someone", color: 0 });
  const o = stream.opts;
  const parts = statLine(stats, "out");
  return (
    <section class="mystream">
      <div class="mystream-media">
        <div class="mystream-video">
          <StreamVideo src={localMedia()} muted />
          <StreamBursts />
          <span class="mystream-tag">
            <LivePill /> <Elapsed since={stream.since} />
          </span>
        </div>
        <div class="mystream-bar">
          <ReactBar />
          <span class="pspacer" />
          <ChatToggle open={chatOpen} unread={unread} onClick={onToggleChat} variant="stage" />
        </div>
      </div>
      <div class="mystream-side">
        <div>
          <h3>You're live</h3>
          <p class="muted">
            {viewers.length === 0 ? "Waiting for someone to tune in…" : `${viewers.length} watching`}
            {box && ` · capturing ${box.w}×${box.h}`}
          </p>
          {viewers.length > 0 && (
            <div class="mystream-viewers">
              {viewers.map((m) => (
                <span key={m!.pub} {...tip(m!.name)}>
                  <Avatar name={m!.name} color={m!.color} size={28} />
                </span>
              ))}
            </div>
          )}
        </div>
        <QualityPicker opts={o} onChange={(p) => void changeQuality(p)} compact />
        {parts.length > 0 && <p class="stream-stats">{parts.join(" · ")}</p>}
        {stats?.limit && (
          <p class="stream-warn">
            {stats.limit === "cpu"
              ? "Your computer can't encode this fast. Try a lower resolution or 30 fps."
              : "Your upload can't keep up. Try a lower resolution or frame rate."}
          </p>
        )}
        {!stream.hasAudio && o.audio && <p class="stream-hint">No sound is being shared. Next time, tick "Share audio" in the browser's picker.</p>}
        <button
          class="btn btn--danger"
          onClick={() => {
            stopStream();
          }}
        >
          <ScreenShareOff size={18} /> Stop streaming
        </button>
      </div>
    </section>
  );
}

function QualityPicker({ opts, onChange, compact }: { opts: StreamOpts; onChange: (p: Partial<StreamOpts>) => void; compact?: boolean }) {
  const pick = (p: Partial<StreamOpts>) => {
    sfx.pop();
    onChange(p);
  };
  return (
    <div class={cx("qpick", compact && "qpick--compact")}>
      <div class="qpick-group">
        <span class="qpick-label">Resolution</span>
        <div class="qpick-opts">
          {RESOLUTIONS.map((r) => (
            <button key={r.id} class={cx("qopt", opts.res === r.id && "is-on")} onClick={() => opts.res !== r.id && pick({ res: r.id })}>
              {r.label}
              {r.id === "1440" && !compact && <small>2K</small>}
            </button>
          ))}
        </div>
      </div>
      <div class="qpick-group">
        <span class="qpick-label">Frame rate</span>
        <div class="qpick-opts">
          {FRAME_RATES.map((f) => (
            <button key={f} class={cx("qopt", opts.fps === f && "is-on")} onClick={() => opts.fps !== f && pick({ fps: f })}>
              {f} fps
            </button>
          ))}
        </div>
      </div>
      <div class="qpick-group">
        <span class="qpick-label">Optimize for</span>
        <div class="qpick-opts">
          <button class={cx("qopt", opts.mode === "motion" && "is-on")} onClick={() => opts.mode !== "motion" && pick({ mode: "motion" })}>
            Smooth motion{!compact && <small>Movies, games</small>}
          </button>
          <button class={cx("qopt", opts.mode === "text" && "is-on")} onClick={() => opts.mode !== "text" && pick({ mode: "text" })}>
            Sharp text{!compact && <small>Docs, code</small>}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Go Live dialog ----------
export function GoLiveDialog() {
  const tag = useApp((s) => s.active);
  const name = useApp((s) => (s.active ? s.views[s.active]?.meta?.name : undefined));
  const current = useApp((s) => s.stream);
  const currentName = useApp((s) => (s.stream ? s.views[s.stream.tag]?.meta?.name : undefined));
  const [opts, setOpts] = useState<StreamOpts>(streamOpts);
  const [busy, setBusy] = useState(false);
  const capture = useRef<AbortController | null>(null);
  const modal = useApp((s) => s.modal);
  useEffect(() => () => capture.current?.abort(), [modal, tag]);
  if (!tag) return null;
  const h = RESOLUTIONS.find((r) => r.id === opts.res)?.h || (typeof screen !== "undefined" ? Math.round(screen.height * (devicePixelRatio || 1)) : 1080);
  const mbps = targetBitrate(h, opts.fps) / 1e6;

  if (!canStream()) {
    return (
      <div class="dlg">
        <DlgHead title="Go Live" />
        <div class="dlg-body">
          <p class="muted">Sharing your screen works from a computer browser: Chrome, Edge, Brave or Firefox. On this device you can still watch friends' streams.</p>
          <div class="row-end">
            <button class="btn btn--primary" onClick={closeModal}>
              Got it
            </button>
          </div>
        </div>
      </div>
    );
  }

  const start = async () => {
    if (busy) return;
    const controller = new AbortController();
    capture.current = controller;
    setBusy(true);
    const ok = await startStream(tag, opts, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (ok) {
      closeModal();
      if (app.get().channel !== "live") goLive(tag);
    }
  };

  return (
    <div class="dlg golive">
      <DlgHead
        title="Go Live"
        sub={
          <>
            Share your screen with <b>{name ?? "this list"}</b>. <span class="free-tag">Free · no Nitro</span>
          </>
        }
      />
      <div class="dlg-body">
        <QualityPicker opts={opts} onChange={(p) => setOpts({ ...opts, ...p })} />
        <div class="set-row">
          <div>
            <b>Share sound</b>
            <small>Your movie or game audio, in stereo</small>
          </div>
          <button
            class={cx("switch", opts.audio && "is-on")}
            role="switch"
            aria-checked={opts.audio}
            onClick={() => {
              sfx.pop();
              setOpts({ ...opts, audio: !opts.audio });
            }}
          >
            <span />
          </button>
        </div>
        <div class="golive-note">
          <Info size={16} />
          <p>
            Next, your browser asks what to share: a <b>tab</b>, a <b>window</b> or your <b>entire screen</b>.
            {opts.audio && <> For sound, tick <b>Share audio</b>. Tabs and entire screen carry sound best.</>} Each viewer uses about <b>{mbps < 10 ? mbps.toFixed(1) : Math.round(mbps)} Mbps</b> of your upload (up to {MAX_VIEWERS} viewers).
          </p>
        </div>
        {current && current.tag !== tag && <p class="stream-hint">You're live in {currentName ?? "another list"}. Going live here ends that stream.</p>}
        <div class="row-end">
          <button class="btn btn--ghost" onClick={closeModal}>
            Cancel
          </button>
          <button class="btn btn--live" disabled={busy} onClick={() => void start()}>
            <ScreenShare size={18} /> {busy ? "Pick what to share…" : "Go Live"}
          </button>
        </div>
      </div>
    </div>
  );
}

function goLive(tag: string) {
  go(tag, "live");
}

// ---------- the player ----------
function useStreamer() {
  const viewing = useApp((s) => s.viewing);
  const m = useApp((s) => (s.viewing ? s.views[s.viewing.tag]?.memberMap.get(s.viewing.pub) : undefined));
  const live = useApp((s) => (s.viewing ? s.presence[s.viewing.tag]?.[s.viewing.pub]?.live : undefined));
  return { viewing, name: m?.name ?? "Someone", color: m?.color ?? 0, live };
}

function useVolume() {
  const vol = useApp((s) => s.settings.svol ?? 1);
  const muted = useApp((s) => !!s.settings.smute);
  return {
    vol,
    muted,
    setVol: (v: number) => updateSettings({ svol: v, smute: v === 0 }),
    toggleMute: () => updateSettings({ smute: !muted, svol: !muted ? vol : vol || 0.6 }),
  };
}

function Player({ chatOpen, unread, onToggleChat }: { chatOpen: boolean; unread: number; onToggleChat: () => void }) {
  const { viewing, name, color, live } = useStreamer();
  const { vol, muted, setVol, toggleMute } = useVolume();
  const vq = useApp((s) => s.settings.vq ?? 0);
  const wrap = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [idle, setIdle] = useState(false);
  const [full, setFull] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const stats = useStats(viewerStats, showStats && viewing?.phase === "live");
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const wake = () => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), 2600);
  };
  useEffect(() => {
    wake();
    const onFs = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      clearTimeout(idleTimer.current);
      document.removeEventListener("fullscreenchange", onFs);
    };
  }, []);

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void wrap.current?.requestFullscreen?.().catch(() => {});
  };
  const pip = () => {
    const v = videoRef.current;
    if (!v) return;
    if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
    else void v.requestPictureInPicture?.().catch(() => {});
  };

  const unmuteDirect = () => {
    setBlocked(false);
    const nextVol = vol || 0.6;
    if (videoRef.current) {
      videoRef.current.muted = false;
      videoRef.current.volume = nextVol;
      void videoRef.current.play().catch(() => {});
    }
    updateSettings({ smute: false, svol: nextVol });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.repeat || e.isComposing || app.get().modal || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "") || target?.isContentEditable) return;
      const k = e.key.toLowerCase();
      if (k === "f") toggleFull();
      else if (k === "m") {
        if (blocked) unmuteDirect();
        else toggleMute();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [muted, vol, blocked]);

  if (!viewing) return null;
  const phase = viewing.phase;
  const VolIcon = blocked || muted || vol === 0 ? VolumeX : vol < 0.5 ? Volume1 : Volume2;
  const parts = statLine(stats, "in");

  return (
    <div
      ref={wrap}
      class={cx("player", idle && phase === "live" && "is-idle", full && "is-full")}
      onPointerMove={(e) => {
        if (e.pointerType !== "touch") wake();
      }}
      onPointerDown={(e) => {
        if (e.pointerType === "touch" && !(e.target as HTMLElement).closest(".player-bar, .player-top, .player-unmute, .player-state")) {
          if (idle) wake();
          else {
            clearTimeout(idleTimer.current);
            setIdle(true);
          }
        } else wake();
      }}
      onDblClick={(e) => (e.target as HTMLElement).closest(".player-bar, .player-top") || toggleFull()}
    >
      <StreamVideo src={remoteMedia()} rev={viewing.rev} muted={muted} volume={vol} videoRef={videoRef} onBlocked={() => setBlocked(true)} />
      <StreamBursts viewer />

      {phase !== "live" && (
        <div class="player-state" role="status">
          {phase === "connecting" || phase === "reconnecting" ? (
            <>
              <span class="player-ring" style={{ "--mc": colorOf(color) }}>
                <Avatar name={name} color={color} size={64} />
              </span>
              <b>{phase === "connecting" ? `Joining ${name}'s stream…` : "Reconnecting…"}</b>
              <small>Connecting straight to their computer</small>
            </>
          ) : phase === "ended" ? (
            <>
              <b>Stream ended</b>
              <small>{name} stopped sharing.</small>
              <button class="btn btn--ghost btn--sm" onClick={() => leaveWatch()}>
                <ArrowLeft size={16} /> Back
              </button>
            </>
          ) : (
            <>
              <b>Couldn't connect</b>
              <small>{viewing.why ?? "Something went wrong."}</small>
              <div class="row-end">
                <button class="btn btn--ghost btn--sm" onClick={() => leaveWatch()}>
                  Back
                </button>
                {viewing.why?.includes("directly") && (
                  <button class="btn btn--ghost btn--sm" onClick={() => openModal({ type: "helper" })}>
                    Set up a helper
                  </button>
                )}
                {live && (
                  <button class="btn btn--primary btn--sm" onClick={retryWatch}>
                    <RotateCw size={16} /> Try again
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {blocked && phase === "live" && (
        <button class="player-unmute" onClick={unmuteDirect}>
          <VolumeX size={18} /> Click for sound
        </button>
      )}

      <div class="player-top">
        <Avatar name={name} color={color} size={30} />
        <span class="player-who">
          <b>{name}</b>
          <small>
            {live ? `${resLabel(live.res)} · ${live.fps} fps` : ""}
            {live && <> · <Elapsed since={live.since} /></>}
          </small>
        </span>
        {phase === "live" && <LivePill />}
      </div>

      {showStats && parts.length > 0 && (
        <div class="player-stats">
          {parts.map((p) => (
            <span key={p}>{p}</span>
          ))}
        </div>
      )}

      <div class="player-bar">
        <button class="pbtn" {...tip("Back to streams")} onClick={() => leaveWatch()}>
          <ArrowLeft size={20} />
        </button>
        <div class="pvol">
          <button
            class="pbtn"
            {...tip(blocked || muted ? "Unmute (M)" : "Mute (M)")}
            onClick={() => (blocked ? unmuteDirect() : toggleMute())}
          >
            <VolIcon size={20} />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={blocked || muted ? 0 : vol}
            aria-label="Volume"
            style={{ "--p": `${(blocked || muted ? 0 : vol) * 100}%` }}
            onInput={(e) => {
              const next = Number((e.target as HTMLInputElement).value);
              if (blocked) {
                setBlocked(false);
                if (videoRef.current) videoRef.current.muted = next === 0;
              }
              setVol(next);
            }}
          />
        </div>
        <ReactBar disabled={phase !== "live" || !viewing.chatReady} />
        <span class="pspacer" />
        {live?.q && (
          <span class="pq">
            <select value={String(vq)} aria-label="Picture quality for me" disabled={phase !== "live" || !viewing.chatReady}
              onChange={(e) => {
                sfx.pop();
                setViewQuality(Number(e.currentTarget.value));
              }}>
              {VIEW_SIZES.map((h) => <option key={h} value={String(h)}>{viewLabel(h)}</option>)}
            </select>
          </span>
        )}
        <button class={cx("pbtn", showStats && "is-on")} aria-pressed={showStats} {...tip("Stream info")} onClick={() => setShowStats(!showStats)}>
          <Info size={20} />
        </button>
        {"pictureInPictureEnabled" in document && document.pictureInPictureEnabled && (
          <button class="pbtn" {...tip("Pop out")} onClick={pip}>
            <PictureInPicture2 size={20} />
          </button>
        )}
        <button class="pbtn" {...tip(full ? "Exit full screen (F)" : "Full screen (F)")} onClick={toggleFull}>
          {full ? <Minimize size={20} /> : <Maximize size={20} />}
        </button>
        <ChatToggle open={chatOpen} unread={unread} onClick={onToggleChat} />
        <button class="pbtn pbtn--leave" onClick={() => leaveWatch()}>
          Leave
        </button>
      </div>
    </div>
  );
}

/** Keeps the stream playing in a corner while you browse the list. */
export function MiniPlayer() {
  const { viewing, name, color } = useStreamer();
  const active = useApp((s) => s.active);
  const channel = useApp((s) => s.channel);
  const { vol, muted, toggleMute } = useVolume();
  if (!viewing || (active === viewing.tag && channel === "live")) return null;
  const open = () => {
    sfx.tap();
    go(viewing.tag, "live");
  };
  return (
    <div class="mini" style={{ "--mc": colorOf(color) }}>
      <div class="mini-video" onClick={open}>
        <StreamVideo src={remoteMedia()} rev={viewing.rev} muted={muted} volume={vol} />
        {viewing.phase !== "live" && <span class="mini-state">{viewing.phase === "ended" ? "Stream ended" : viewing.phase === "failed" ? "Disconnected" : "Connecting…"}</span>}
      </div>
      <div class="mini-bar">
        <Avatar name={name} color={color} size={22} />
        <b>{name}</b>
        {viewing.phase === "live" && <LivePill small />}
        <span class="pspacer" />
        <button class="pbtn pbtn--sm" {...tip(muted ? "Unmute" : "Mute")} onClick={toggleMute}>
          {muted || vol === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
        <button class="pbtn pbtn--sm" {...tip("Open")} onClick={open}>
          <Expand size={16} />
        </button>
        <button class="pbtn pbtn--sm" {...tip("Leave stream")} onClick={() => leaveWatch()}>
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
