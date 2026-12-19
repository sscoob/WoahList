// Screen sharing ("Go Live"), free: video goes straight from the streamer's browser to each viewer
// (WebRTC peer-to-peer, no media server). The handshake travels over the list's sealed relay channel.
//
// Streamer: getDisplayMedia -> one RTCPeerConnection per viewer (sendonly).
// Viewer:   sends "join" -> gets "offer" -> sends "answer" -> video flows directly.
// Messages: { k: "join" | "offer" | "answer" | "ice" | "bye" | "full", sid, vid, sdp?, c? }
//   sid = the stream's session id, vid = the viewer's session id. Only the matching session acts.
import { app, isOnline, toast, type StreamBurst, type StreamMsg, type StreamOpts, type StreamState, type ViewState } from "./store";
import { go, onSignal, sendPresenceNow, sendSignal, SID_RE, updateSettings } from "./engine";
import { hex, randomBytes } from "./crypto";
import { sfx } from "./sfx";
import { FRAME_RATES, RESOLUTIONS, resLabel, startKbpsFor, targetBitrate, tuneAnswer } from "./quality";

export { FRAME_RATES, RESOLUTIONS, resLabel, targetBitrate };
export type { StreamBurst, StreamMsg };

export const DEFAULT_OPTS: StreamOpts = { res: "1080", fps: 60, audio: true, mode: "motion" };
export const MAX_VIEWERS = 8;
export const STREAM_EMOJIS = ["🔥", "😂", "😮", "👏", "❤️", "💀"] as const;
export type StreamEmoji = (typeof STREAM_EMOJIS)[number];
const EMOJI_SET = new Set<string>(STREAM_EMOJIS);
const MAX_CHAT_TEXT = 200;
const BURST_TTL = 2400;

export type ChatPacket =
  | { k: "chat"; text: string; id?: string; by?: string; name?: string; color?: number; t?: number }
  | { k: "react"; emoji: StreamEmoji; id?: string; by?: string; x?: number; t?: number };

function cleanChatText(raw: string): string {
  const trimmed = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!trimmed) return "";
  let out = trimmed.slice(0, MAX_CHAT_TEXT);
  // Avoid splitting a trailing UTF-16 surrogate pair.
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out.trimEnd();
}

export function trimStreamMsgs<T extends StreamMsg>(list: T[], max = 60): T[] {
  if (max <= 0) return [];
  return list.slice(-max);
}

export function parseChatPacket(raw: string): ChatPacket | null {
  if (typeof raw !== "string" || !raw || raw.length > 8192) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  const id = typeof o.id === "string" && o.id.length > 0 && o.id.length <= 64 ? o.id : undefined;
  const by = typeof o.by === "string" && o.by.length > 0 && o.by.length <= 128 ? o.by : undefined;
  const t = typeof o.t === "number" && Number.isFinite(o.t) ? o.t : undefined;
  if (o.k === "chat") {
    if (typeof o.text !== "string") return null;
    const text = cleanChatText(o.text);
    if (!text) return null;
    const name = typeof o.name === "string" ? o.name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 48) || undefined : undefined;
    const color = typeof o.color === "number" && Number.isFinite(o.color) ? o.color : undefined;
    return {
      k: "chat",
      text,
      ...(id ? { id } : {}),
      ...(by ? { by } : {}),
      ...(name ? { name } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }
  if (o.k === "react") {
    if (typeof o.emoji !== "string" || !EMOJI_SET.has(o.emoji)) return null;
    const x = typeof o.x === "number" && Number.isFinite(o.x) ? Math.max(8, Math.min(92, Math.round(o.x))) : undefined;
    return {
      k: "react",
      emoji: o.emoji as StreamEmoji,
      ...(id ? { id } : {}),
      ...(by ? { by } : {}),
      ...(x !== undefined ? { x } : {}),
      ...(t !== undefined ? { t } : {}),
    };
  }
  return null;
}

const ICE: RTCIceServer[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];

export const canStream = () =>
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia && typeof RTCPeerConnection !== "undefined";
export const canWatch = () => typeof RTCPeerConnection !== "undefined";

const rid = () => hex(randomBytes(8));

/** The shared surface's real size, before any downscaling. */
const nativeSizes = new WeakMap<MediaStreamTrack, { w: number; h: number }>();

/** Sizes the capture to the chosen preset while keeping the shared screen/window's own shape. */
async function fitCapture(video: MediaStreamTrack, o: StreamOpts): Promise<string> {
  let native = nativeSizes.get(video);
  if (!native || o.res === "src") {
    // Browsers start screen captures pre-shrunk (often 1280x720): ask for the real size first.
    await video.applyConstraints({ frameRate: { ideal: o.fps, max: o.fps }, resizeMode: "none" } as MediaTrackConstraints).catch(() => {});
    // Right after the picker the size can be unknown until the first frame arrives.
    for (let i = 0; i < 40 && !video.getSettings().height; i++) await new Promise((r) => setTimeout(r, 50));
    const set = video.getSettings();
    if (set.width && set.height) {
      native = { w: set.width, h: set.height };
      nativeSizes.set(video, native);
    }
  }
  const cap = RESOLUTIONS.find((r) => r.id === o.res)?.h ?? 0;
  const c: MediaTrackConstraints & { resizeMode?: string } = { frameRate: { ideal: o.fps, max: o.fps } };
  if (native && cap && native.h > cap) {
    const even = (x: number) => Math.max(2, Math.round(x / 2) * 2);
    c.width = { max: even((native.w * cap) / native.h) };
    c.height = { max: cap };
    c.resizeMode = "crop-and-scale";
  } else c.resizeMode = "none";
  await video.applyConstraints(c).catch((e) => console.warn("[woahlist] applyConstraints", e?.name, e?.constraint ?? "", e?.message));
  // What viewers really get: a 4K preset on a 1440p screen is 1440p.
  const h = video.getSettings().height;
  return !h ? o.res : h >= 2000 ? "4K" : `${h}p`;
}

function gathered(pc: RTCPeerConnection, ms = 2500): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", on);
      resolve();
    };
    const on = () => pc.iceGatheringState === "complete" && done();
    const timer = setTimeout(done, ms);
    pc.addEventListener("icegatheringstatechange", on);
  });
}

// ---------- one peer connection + its late ICE candidates ----------
interface Link {
  pc: RTCPeerConnection;
  sdpSent: boolean;
  late: RTCIceCandidateInit[];
  lateTimer?: ReturnType<typeof setTimeout>;
  queued: RTCIceCandidateInit[];
  settingRemote?: boolean;
}

function newLink(sendIce: (c: RTCIceCandidateInit[]) => void): Link {
  const link: Link = { pc: new RTCPeerConnection({ iceServers: ICE }), sdpSent: false, late: [], queued: [] };
  link.pc.addEventListener("icecandidate", (e) => {
    // Candidates found before the offer/answer went out are already inside it.
    if (!e.candidate || !link.sdpSent) return;
    link.late.push(e.candidate.toJSON());
    clearTimeout(link.lateTimer);
    link.lateTimer = setTimeout(() => {
      const c = link.late.splice(0);
      if (c.length) sendIce(c);
    }, 500);
  });
  return link;
}

function addIce(link: Link, cands: RTCIceCandidateInit[]) {
  if (!link.pc.remoteDescription) return void link.queued.push(...cands);
  for (const c of cands) link.pc.addIceCandidate(c).catch(() => {});
}

function flushQueued(link: Link) {
  const q = link.queued.splice(0);
  for (const c of q) link.pc.addIceCandidate(c).catch(() => {});
}

function closeLink(link: Link) {
  clearTimeout(link.lateTimer);
  try {
    (link as Peer).dc?.close();
  } catch {
    /* already closed */
  }
  try {
    link.pc.close();
  } catch {
    /* already closed */
  }
}

// ---------- codec choice ----------
let pickedCodec: Promise<string | null> | null = null;

/** Prefer a codec this computer can encode in hardware (smooth 1440p/4K at 60 fps without eating the CPU). */
function hardwareCodec(): Promise<string | null> {
  pickedCodec ??= (async () => {
    // Manual override for testing / odd hardware: localStorage["wl:codec"] = "video/h264" | "video/vp9" | "video/av1".
    let forced: string | null = null;
    try { forced = localStorage.getItem("wl:codec"); } catch { /* Storage is optional. */ }
    if (forced && /^video\/(h264|vp8|vp9|av1)$/.test(forced)) return forced;
    const mc = navigator.mediaCapabilities;
    if (!mc?.encodingInfo) return null;
    for (const contentType of ["video/H264", "video/VP9"]) {
      try {
        const info = await mc.encodingInfo({
          type: "webrtc",
          video: { contentType, width: 1920, height: 1080, bitrate: 8_000_000, framerate: 60 },
        } as MediaEncodingConfiguration);
        if (info.supported && info.powerEfficient) return contentType.toLowerCase();
      } catch {
        /* not supported here */
      }
    }
    return null;
  })();
  return pickedCodec;
}

async function preferCodec(tr: RTCRtpTransceiver) {
  const mime = await hardwareCodec();
  const caps = typeof RTCRtpReceiver !== "undefined" ? RTCRtpReceiver.getCapabilities?.("video") : null;
  if (!mime || !caps || !tr.setCodecPreferences) return;
  const rank = (c: RTCRtpCodec) => {
    if (c.mimeType.toLowerCase() !== mime) return 2;
    return mime === "video/h264" && !c.sdpFmtpLine?.includes("packetization-mode=1") ? 1 : 0;
  };
  try {
    tr.setCodecPreferences([...caps.codecs].sort((a, b) => rank(a) - rank(b)));
  } catch {
    /* keep browser default */
  }
}

// ======================================================================
// Streaming (my screen)
// ======================================================================
let media: MediaStream | null = null;
let captureRequest = 0;
let qualityChange = Promise.resolve();

interface Peer extends Link {
  vid: string;
  pub: string;
  offer?: string;
  connected: boolean;
  dropTimer?: ReturnType<typeof setTimeout>;
  dc?: RTCDataChannel;
}
const peers = new Map<string, Peer>();
let burstTimer: ReturnType<typeof setTimeout> | undefined;

const randomBurstX = () => 12 + Math.round(Math.random() * 76);

// Hosting and watching can overlap, even in different lists. Keep the two chats separate.
function clearStreamLive(viewer: boolean) {
  app.set((s) => ({
    streamChat: s.streamChat.filter((m) => m.viewer !== viewer),
    streamBursts: s.streamBursts.filter((b) => b.viewer !== viewer),
  }));
  scheduleBurstSweep();
}

function scheduleBurstSweep() {
  clearTimeout(burstTimer);
  burstTimer = undefined;
  const list = app.get().streamBursts;
  if (!list.length) return;
  const now = Date.now();
  const oldest = list.reduce((min, b) => Math.min(min, b.t), list[0].t);
  const wait = Math.max(50, oldest + BURST_TTL - now);
  burstTimer = setTimeout(() => {
    burstTimer = undefined;
    const cutoff = Date.now() - BURST_TTL;
    const next = app.get().streamBursts.filter((b) => b.t > cutoff);
    app.set({ streamBursts: next });
    if (next.length) scheduleBurstSweep();
  }, wait);
}

function pushChatMsg(msg: StreamMsg, sound: boolean, viewer = false) {
  app.set((s) => ({ streamChat: trimStreamMsgs([...s.streamChat, { ...msg, viewer }]) }));
  const s = app.get();
  const streamMuted = viewer && !!s.viewing && (!!s.settings.smute || s.settings.svol === 0);
  if (sound && msg.by !== s.me?.pub && !streamMuted) sfx.tap();
}

function pushBurst(burst: StreamBurst, viewer = false) {
  const cutoff = Date.now() - BURST_TTL;
  app.set((s) => ({ streamBursts: [...s.streamBursts.filter((b) => b.t > cutoff), { ...burst, viewer }].slice(-24) }));
  scheduleBurstSweep();
}

function fanOut(payload: string, except?: Peer) {
  for (const peer of peers.values()) {
    if (peer === except || peer.dc?.readyState !== "open") continue;
    try {
      peer.dc.send(payload);
    } catch {
      /* channel closing */
    }
  }
}

export const localMedia = () => media;

export function streamOpts(): StreamOpts {
  return { ...DEFAULT_OPTS, ...(app.get().settings.stream ?? {}) };
}

/** Opens the browser's screen picker and goes live in this list. Returns false if cancelled. */
export async function startStream(tag: string, opts: StreamOpts, signal?: AbortSignal): Promise<boolean> {
  if (!canStream()) {
    toast("Screen sharing needs a computer browser like Chrome, Edge or Brave.", { kind: "error" });
    return false;
  }
  updateSettings({ stream: opts });
  const request = ++captureRequest;
  const cancelled = () => request !== captureRequest || signal?.aborted || !app.get().order.includes(tag);
  let m: MediaStream;
  try {
    m = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: opts.fps, max: opts.fps }, displaySurface: "monitor" } as MediaTrackConstraints,
      audio: opts.audio
        ? ({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } as MediaTrackConstraints)
        : false,
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
      systemAudio: opts.audio ? "include" : "exclude",
      monitorTypeSurfaces: "include",
    } as DisplayMediaStreamOptions);
  } catch (e) {
    const name = (e as Error)?.name;
    if (name !== "NotAllowedError" && name !== "AbortError") {
      sfx.error();
      toast("Couldn't start screen sharing. Check that your browser is allowed to record the screen.", { kind: "error", ms: 7000 });
    }
    return false;
  }
  const video = m.getVideoTracks()[0];
  let label: string = opts.res;
  if (video && !cancelled()) {
    video.contentHint = opts.mode === "text" ? "detail" : "motion";
    label = await fitCapture(video, opts);
  }
  // They hit the browser's "Stop sharing" or started another stream while we were still setting up.
  if (cancelled() || !video || video.readyState === "ended") {
    m.getTracks().forEach((t) => t.stop());
    return false;
  }
  if (app.get().stream) stopStream(true);
  media = m;
  for (const a of m.getAudioTracks()) a.contentHint = "music";
  // The browser's own "Stop sharing" button ends the track.
  video?.addEventListener("ended", () => {
    if (media === m) stopStream();
  });
  const st: StreamState = { tag, sid: rid(), opts, label, since: Date.now(), hasAudio: m.getAudioTracks().length > 0, viewers: [] };
  app.set({ stream: st });
  sfx.live();
  sendPresenceNow();
  return true;
}

export function stopStream(silent = false) {
  captureRequest++;
  const st = app.get().stream;
  if (!st) return;
  for (const p of peers.values()) {
    void sendSignal(st.tag, { k: "bye", sid: st.sid, vid: p.vid });
    clearTimeout(p.dropTimer);
    closeLink(p);
  }
  peers.clear();
  media?.getTracks().forEach((t) => t.stop());
  media = null;
  app.set({ stream: null });
  clearStreamLive(false);
  if (!silent) sfx.unlive();
  sendPresenceNow();
}

/** Change quality while live: the capture and every viewer's encoder follow. */
export async function changeQuality(patch: Partial<StreamOpts>) {
  const st = app.get().stream;
  if (!st || !media) return;
  const opts = { ...st.opts, ...patch };
  updateSettings({ stream: opts });
  app.set({ stream: { ...st, opts } });
  const video = media.getVideoTracks()[0];
  const apply = async () => {
    if (!video || app.get().stream?.opts !== opts) return;
    video.contentHint = opts.mode === "text" ? "detail" : "motion";
    const label = await fitCapture(video, opts);
    const now = app.get().stream;
    if (now?.sid !== st.sid || now.opts !== opts) return;
    app.set({ stream: { ...now, label } });
    for (const p of peers.values()) {
      if (app.get().stream?.opts !== opts) return;
      await tune(p.pc, opts);
    }
    sendPresenceNow();
  };
  qualityChange = qualityChange.then(apply, apply);
  await qualityChange;
}

async function tune(pc: RTCPeerConnection, o: StreamOpts) {
  const trackH = media?.getVideoTracks()[0]?.getSettings().height ?? 1080;
  const capH = RESOLUTIONS.find((r) => r.id === o.res)?.h || trackH;
  // If the capture didn't shrink to the chosen size, the encoder does it.
  const scale = trackH > capH ? trackH / capH : 1;
  const h = Math.min(trackH, capH);
  for (const s of pc.getSenders()) {
    if (!s.track) continue;
    const p = s.getParameters();
    if (!p.encodings?.length) continue;
    if (s.track.kind === "video") {
      p.encodings[0].scaleResolutionDownBy = scale;
      p.encodings[0].maxBitrate = targetBitrate(h, o.fps);
      p.encodings[0].maxFramerate = o.fps;
      (p as RTCRtpSendParameters & { degradationPreference?: string }).degradationPreference =
        o.mode === "text" ? "maintain-resolution" : "maintain-framerate";
    } else p.encodings[0].maxBitrate = 192_000;
    await s.setParameters(p).catch((e) => console.warn("[woahlist] setParameters", e));
  }
}

function setViewers() {
  const st = app.get().stream;
  if (!st) return;
  const viewers = [...new Set([...peers.values()].filter((p) => p.connected).map((p) => p.pub))];
  app.set({ stream: { ...st, viewers } });
}

function dropPeer(p: Peer) {
  if (peers.get(p.vid) !== p) return;
  peers.delete(p.vid);
  clearTimeout(p.dropTimer);
  closeLink(p);
  if (p.connected) sfx.unpop();
  setViewers();
}

async function onJoin(tag: string, from: string, sid: string, vid: string) {
  const st = app.get().stream;
  if (!st || st.tag !== tag || st.sid !== sid || !media) return;
  const existing = peers.get(vid);
  if (existing) {
    // Their join retried: our offer may have been lost on the way.
    if (existing.pub === from && existing.offer && !existing.pc.remoteDescription) void sendSignal(tag, { k: "offer", sid, vid, sdp: existing.offer });
    return;
  }
  if (peers.size >= MAX_VIEWERS) return void sendSignal(tag, { k: "full", sid, vid });

  const p: Peer = Object.assign(newLink((c) => void sendSignal(tag, { k: "ice", sid, vid, c })), { vid, pub: from, connected: false });
  peers.set(vid, p);
  const { pc } = p;
  pc.addEventListener("connectionstatechange", () => {
    const s = pc.connectionState;
    if (s === "connected") {
      clearTimeout(p.dropTimer);
      if (!p.connected) {
        p.connected = true;
        sfx.pop();
        setViewers();
        void tune(pc, app.get().stream?.opts ?? st.opts);
      }
    } else if (s === "failed" || s === "closed") dropPeer(p);
    else if (s === "disconnected") {
      clearTimeout(p.dropTimer);
      p.dropTimer = setTimeout(() => pc.connectionState !== "connected" && dropPeer(p), 15_000);
    }
  });
  // Never wait forever for someone who went away mid-handshake.
  p.dropTimer = setTimeout(() => !p.connected && dropPeer(p), 30_000);

  try {
    const dc = pc.createDataChannel?.("chat", { ordered: true });
    if (dc) {
      p.dc = dc;
      dc.addEventListener("message", (e) => {
        if (peers.get(vid) !== p || typeof e.data !== "string") return;
        const pkt = parseChatPacket(e.data);
        if (!pkt) return;
        const cur = app.get().stream;
        if (!cur || cur.tag !== tag || cur.sid !== sid) return;
        const member = app.get().views[cur.tag]?.memberMap.get(p.pub);
        if (pkt.k === "chat") {
          const msg: StreamMsg = {
            id: rid(),
            by: p.pub,
            name: member?.name ?? pkt.name ?? "Someone",
            color: member?.color ?? pkt.color ?? 0,
            text: pkt.text,
            t: Date.now(),
          };
          pushChatMsg(msg, true);
          fanOut(JSON.stringify({ k: "chat", ...msg }), p);
        } else {
          const burst: StreamBurst = {
            id: rid(),
            by: p.pub,
            emoji: pkt.emoji,
            x: pkt.x ?? randomBurstX(),
            t: Date.now(),
          };
          pushBurst(burst);
          fanOut(JSON.stringify({ k: "react", ...burst }), p);
        }
      });
    }
    for (const t of media.getTracks()) {
      const tr = pc.addTransceiver(t, { direction: "sendonly", streams: [media] });
      if (t.kind === "video") await preferCodec(tr);
    }
    await pc.setLocalDescription(await pc.createOffer());
    await tune(pc, app.get().stream?.opts ?? st.opts);
    await gathered(pc);
    if (peers.get(vid) !== p) return;
    p.offer = pc.localDescription!.sdp;
    p.sdpSent = true;
    await sendSignal(tag, { k: "offer", sid, vid, sdp: p.offer });
  } catch (e) {
    console.warn("[woahlist] offer failed", e);
    dropPeer(p);
  }
}

async function onAnswer(tag: string, from: string, sid: string, vid: string, sdp: string) {
  const st = app.get().stream;
  const p = peers.get(vid);
  if (!st || st.tag !== tag || st.sid !== sid || !p || p.pub !== from || p.settingRemote || p.pc.signalingState !== "have-local-offer") return;
  p.settingRemote = true;
  try {
    const h = media?.getVideoTracks()[0]?.getSettings().height ?? 1080;
    await p.pc.setRemoteDescription({ type: "answer", sdp: tuneAnswer(sdp, startKbpsFor(targetBitrate(h, st.opts.fps))) });
    flushQueued(p);
  } catch (e) {
    console.warn("[woahlist] answer failed", e);
    dropPeer(p);
  } finally {
    p.settingRemote = false;
  }
}

// ======================================================================
// Watching (someone else's screen)
// ======================================================================
let watchLink: Link | null = null;
let watchChat: RTCDataChannel | null = null;
let remote: MediaStream | null = null;
let answerSdp: string | null = null;
let joinTimer: ReturnType<typeof setInterval> | undefined;
let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

export const remoteMedia = () => remote;

function setView(patch: Partial<ViewState>) {
  const v = app.get().viewing;
  if (v) app.set({ viewing: { ...v, ...patch } });
}

function stopWatchLink() {
  clearInterval(joinTimer);
  clearTimeout(giveUpTimer);
  clearTimeout(reconnectTimer);
  try {
    watchChat?.close();
  } catch {
    /* already closed */
  }
  watchChat = null;
  if (watchLink) closeLink(watchLink);
  watchLink = null;
  answerSdp = null;
  remote?.getTracks().forEach((t) => t.stop());
  remote = null;
}

/** Start watching a friend's stream. */
export function watch(tag: string, pub: string) {
  const live = app.get().presence[tag]?.[pub]?.live;
  if (!live || !canWatch()) return;
  const cur = app.get().viewing;
  if (cur) leaveWatch(true);
  const vid = rid();
  const sid = live.sid;
  const link = newLink((c) => void sendSignal(tag, { k: "ice", sid, vid, c }));
  watchLink = link;
  remote = new MediaStream();
  const stream = remote;
  link.pc.addEventListener("track", (e) => {
    if (watchLink !== link) return;
    stream.addTrack(e.track);
    setView({ rev: (app.get().viewing?.rev ?? 0) + 1 });
  });
  link.pc.addEventListener("datachannel", (e) => {
    if (watchLink !== link || e.channel.label !== "chat") return;
    const ch = e.channel;
    watchChat = ch;
    if (ch.readyState === "open") setView({ chatReady: true });
    ch.addEventListener("open", () => {
      if (watchLink === link && watchChat === ch) setView({ chatReady: true });
    });
    ch.addEventListener("close", () => {
      if (watchChat === ch) setView({ chatReady: false });
    });
    ch.addEventListener("message", (ev) => {
      if (watchLink !== link || watchChat !== ch || typeof ev.data !== "string") return;
      const pkt = parseChatPacket(ev.data);
      if (!pkt) return;
      const v = app.get().viewing;
      if (!v || v.sid !== sid) return;
      const by = pkt.by ?? v.pub;
      const member = app.get().views[v.tag]?.memberMap.get(by);
      if (pkt.k === "chat") {
        const msg: StreamMsg = {
          id: pkt.id ?? rid(),
          by,
          name: member?.name ?? pkt.name ?? "Someone",
          color: member?.color ?? pkt.color ?? 0,
          text: pkt.text,
          t: Date.now(),
        };
        pushChatMsg(msg, true, true);
      } else {
        const burst: StreamBurst = {
          id: pkt.id ?? rid(),
          by,
          emoji: pkt.emoji,
          x: pkt.x ?? randomBurstX(),
          t: Date.now(),
        };
        pushBurst(burst, true);
      }
    });
  });
  link.pc.addEventListener("connectionstatechange", () => {
    if (watchLink !== link) return;
    const s = link.pc.connectionState;
    if (s === "connected") {
      clearTimeout(giveUpTimer);
      clearTimeout(reconnectTimer);
      clearInterval(joinTimer);
      if (app.get().viewing?.phase !== "live") {
        setView({ phase: "live" });
        sfx.success();
      }
    } else if (s === "disconnected") {
      setView({ phase: "reconnecting" });
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => watchLink === link && link.pc.connectionState !== "connected" && fail("Lost the connection."), 15_000);
    } else if (s === "failed") fail("Lost the connection.");
  });
  app.set({ viewing: { tag, pub, sid, vid, phase: "connecting", rev: 0 } });
  sfx.open();
  const join = () => void sendSignal(tag, { k: "join", sid, vid });
  join();
  let tries = 0;
  joinTimer = setInterval(() => {
    if (watchLink !== link) return clearInterval(joinTimer);
    if (++tries > 6) return clearInterval(joinTimer);
    join();
  }, 3000);
  giveUpTimer = setTimeout(() => {
    if (watchLink === link && link.pc.connectionState !== "connected")
      fail(link.pc.remoteDescription ? "Your networks couldn't reach each other directly." : "No answer from their computer.");
  }, 30_000);
  sendPresenceNow();
}

function fail(why: string) {
  const v = app.get().viewing;
  if (!v || v.phase === "ended") return;
  stopWatchLink();
  setView({ phase: "failed", why, chatReady: false });
  clearStreamLive(true);
  sfx.error();
  sendPresenceNow();
}

function ended() {
  const v = app.get().viewing;
  if (!v || v.phase === "ended") return;
  stopWatchLink();
  setView({ phase: "ended", chatReady: false });
  clearStreamLive(true);
  sfx.unlive();
  sendPresenceNow();
}

export function leaveWatch(silent = false) {
  const v = app.get().viewing;
  if (!v) return;
  if (typeof document !== "undefined" && document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
  if (watchLink) void sendSignal(v.tag, { k: "bye", sid: v.sid, vid: v.vid });
  stopWatchLink();
  app.set({ viewing: null });
  clearStreamLive(true);
  if (!silent) sfx.close();
  sendPresenceNow();
}

export function retryWatch() {
  const v = app.get().viewing;
  if (!v) return;
  const live = app.get().presence[v.tag]?.[v.pub]?.live;
  if (!live) return ended();
  watch(v.tag, v.pub);
}

async function onOffer(tag: string, from: string, sid: string, vid: string, sdp: string) {
  const v = app.get().viewing;
  const link = watchLink;
  if (!v || !link || v.tag !== tag || v.pub !== from || v.sid !== sid || v.vid !== vid) return;
  if (link.settingRemote) return;
  if (link.pc.remoteDescription) {
    // Duplicate offer: our answer may have been lost.
    if (answerSdp) void sendSignal(tag, { k: "answer", sid, vid, sdp: answerSdp });
    return;
  }
  link.settingRemote = true;
  try {
    await link.pc.setRemoteDescription({ type: "offer", sdp });
    flushQueued(link);
    await link.pc.setLocalDescription(await link.pc.createAnswer());
    await gathered(link.pc);
    if (watchLink !== link) return;
    answerSdp = link.pc.localDescription!.sdp;
    link.sdpSent = true;
    await sendSignal(tag, { k: "answer", sid, vid, sdp: answerSdp });
  } catch (e) {
    if (watchLink !== link) return;
    console.warn("[woahlist] couldn't answer", e);
    fail("Your browser couldn't play this stream.");
  } finally {
    link.settingRemote = false;
  }
}

// ======================================================================
// Signals in
// ======================================================================
function cleanCands(raw: unknown): RTCIceCandidateInit[] {
  if (!Array.isArray(raw)) return [];
  const out: RTCIceCandidateInit[] = [];
  for (const c of raw.slice(0, 40)) {
    if (!c || typeof c !== "object" || typeof c.candidate !== "string" || c.candidate.length > 600) continue;
    out.push({
      candidate: c.candidate,
      sdpMid: typeof c.sdpMid === "string" ? c.sdpMid.slice(0, 32) : null,
      sdpMLineIndex: typeof c.sdpMLineIndex === "number" ? c.sdpMLineIndex : null,
      usernameFragment: typeof c.usernameFragment === "string" ? c.usernameFragment.slice(0, 256) : null,
    });
  }
  return out;
}

onSignal((tag, from, m) => {
  const { k, sid, vid, sdp } = m;
  if (typeof sid !== "string" || !SID_RE.test(sid) || typeof vid !== "string" || !SID_RE.test(vid)) return;
  const okSdp = typeof sdp === "string" && sdp.length < 60_000 && sdp.startsWith("v=0");
  const st = app.get().stream;
  const v = app.get().viewing;
  switch (k) {
    case "join":
      return void onJoin(tag, from, sid, vid);
    case "answer":
      if (okSdp) void onAnswer(tag, from, sid, vid, sdp as string);
      return;
    case "offer":
      if (okSdp) void onOffer(tag, from, sid, vid, sdp as string);
      return;
    case "ice": {
      const c = cleanCands(m.c);
      if (!c.length) return;
      if (st?.tag === tag && st.sid === sid) {
        const p = peers.get(vid);
        if (p && p.pub === from) addIce(p, c);
      } else if (v && watchLink && v.tag === tag && v.pub === from && v.sid === sid && v.vid === vid) addIce(watchLink, c);
      return;
    }
    case "bye":
      if (st?.tag === tag && st.sid === sid) {
        const p = peers.get(vid);
        if (p && p.pub === from) dropPeer(p);
      } else if (v?.tag === tag && v.pub === from && v.sid === sid && v.vid === vid) ended();
      return;
    case "full":
      if (v?.tag === tag && v.pub === from && v.sid === sid && v.vid === vid) fail(`This stream is full (${MAX_VIEWERS} viewers max).`);
      return;
  }
});

// ======================================================================
// Watching the list: end streams that vanished, announce new ones
// ======================================================================
const announced = new Set<string>();
const bootAt = Date.now();
let lastPresence: unknown = null;
let lastTick = 0;

app.sub(() => {
  const s = app.get();
  // Left the list: stop streaming / watching there.
  if (s.stream && !s.order.includes(s.stream.tag)) stopStream(true);
  if (s.viewing && !s.order.includes(s.viewing.tag)) leaveWatch(true);
  if (s.presence === lastPresence && s.tick === lastTick) return;
  const presenceChanged = s.presence !== lastPresence;
  lastPresence = s.presence;
  lastTick = s.tick;
  const now = Date.now();

  const v = s.viewing;
  if (v && v.phase !== "ended" && v.phase !== "failed") {
    const p = s.presence[v.tag]?.[v.pub];
    if (!p || !isOnline(p, now) || p.live?.sid !== v.sid) ended();
  }
  if (!presenceChanged) return;

  for (const [tag, people] of Object.entries(s.presence)) {
    for (const [pub, p] of Object.entries(people)) {
      if (!p.live || announced.has(p.live.sid) || !isOnline(p, now)) continue;
      announced.add(p.live.sid);
      if (now - bootAt < 4000 && now - p.live.since > 60_000) continue; // already going when we opened the app
      if (s.viewing?.sid === p.live.sid) continue;
      const view = s.views[tag];
      const name = view?.memberMap.get(pub)?.name ?? "Someone";
      sfx.notify();
      toast(`${name} is live${s.order.length > 1 && view?.meta?.name ? ` in ${view.meta.name}` : ""}`, {
        action: {
          label: "Watch",
          run: () => {
            go(tag, "live");
            watch(tag, pub);
          },
        },
        ms: 9000,
      });
    }
  }
});

// Tab closing: tell viewers right away instead of letting them time out.
if (typeof window !== "undefined")
  window.addEventListener("pagehide", () => {
    if (app.get().stream) stopStream(true);
    if (app.get().viewing) leaveWatch(true);
  });

// ======================================================================
// Stats for the overlays
// ======================================================================
export interface Stats {
  w?: number;
  h?: number;
  fps?: number;
  mbps?: number;
  codec?: string;
  hw?: boolean;
  route?: "direct" | "relay";
  limit?: "cpu" | "bandwidth";
  impl?: string;
}

const lastBytes = new WeakMap<RTCPeerConnection, { b: number; t: number }>();

async function readStats(pc: RTCPeerConnection, dir: "in" | "out"): Promise<Stats> {
  const report = await pc.getStats();
  const all = new Map<string, Record<string, unknown>>();
  report.forEach((s: Record<string, unknown>) => all.set(s.id as string, s));
  let rtp: Record<string, unknown> | undefined;
  let pairId: string | undefined;
  for (const s of all.values()) {
    if (s.type === (dir === "in" ? "inbound-rtp" : "outbound-rtp") && s.kind === "video") rtp = s;
    if (s.type === "transport" && typeof s.selectedCandidatePairId === "string") pairId = s.selectedCandidatePairId;
  }
  const out: Stats = {};
  if (pairId) {
    const local = all.get(all.get(pairId)?.localCandidateId as string);
    const remoteC = all.get(all.get(pairId)?.remoteCandidateId as string);
    out.route = local?.candidateType === "relay" || remoteC?.candidateType === "relay" ? "relay" : "direct";
  }
  if (!rtp) return out;
  out.w = rtp.frameWidth as number | undefined;
  out.h = rtp.frameHeight as number | undefined;
  out.fps = rtp.framesPerSecond as number | undefined;
  const codec = all.get(rtp.codecId as string)?.mimeType as string | undefined;
  out.codec = codec?.split("/")[1];
  out.hw = (dir === "in" ? rtp.powerEfficientDecoder : rtp.powerEfficientEncoder) as boolean | undefined;
  out.impl = (dir === "in" ? rtp.decoderImplementation : rtp.encoderImplementation) as string | undefined;
  const reason = rtp.qualityLimitationReason;
  if (reason === "cpu" || reason === "bandwidth") out.limit = reason;
  const b = Number(dir === "in" ? rtp.bytesReceived : rtp.bytesSent) || 0;
  const t = performance.now();
  const prev = lastBytes.get(pc);
  lastBytes.set(pc, { b, t });
  if (prev && t > prev.t) out.mbps = ((b - prev.b) * 8) / ((t - prev.t) * 1000);
  return out;
}

export async function viewerStats(): Promise<Stats | null> {
  if (!watchLink) return null;
  return readStats(watchLink.pc, "in").catch(() => null);
}

/** Stats from one viewer's connection, plus the worst limit across all of them. */
export async function streamerStats(): Promise<Stats | null> {
  const live = [...peers.values()].filter((p) => p.connected);
  if (!live.length) return null;
  const all = await Promise.all(live.map((p) => readStats(p.pc, "out").catch(() => ({}) as Stats)));
  const first = { ...all[0] };
  first.limit = all.find((s) => s.limit === "bandwidth")?.limit ?? all.find((s) => s.limit)?.limit;
  return first;
}

/** Sends an ephemeral chat message in the active stream (host or viewer). */
export function sendStreamChat(text: string): boolean {
  const clean = cleanChatText(text);
  if (!clean) return false;
  const s = app.get();
  const me = s.me;
  if (!me) return false;
  const msg: StreamMsg = { id: rid(), by: me.pub, name: me.name, color: me.color, text: clean, t: Date.now() };
  const viewingHere = !!s.viewing && (!s.stream || s.active === s.viewing.tag);
  if (viewingHere && s.viewing) {
    if (watchChat?.readyState !== "open") return false;
    try {
      watchChat.send(JSON.stringify({ k: "chat", text: clean }));
    } catch {
      return false;
    }
    pushChatMsg(msg, false, true);
    return true;
  }
  if (s.stream) {
    pushChatMsg(msg, false);
    fanOut(JSON.stringify({ k: "chat", ...msg }));
    return true;
  }
  return false;
}

/** Sends a floating emoji reaction on the active stream (host or viewer). */
export function sendStreamReact(emoji: string): boolean {
  if (!EMOJI_SET.has(emoji)) return false;
  const s = app.get();
  const me = s.me;
  if (!me) return false;
  const x = randomBurstX();
  const burst: StreamBurst = { id: rid(), by: me.pub, emoji, x, t: Date.now() };
  const viewingHere = !!s.viewing && (!s.stream || s.active === s.viewing.tag);
  if (viewingHere && s.viewing) {
    if (watchChat?.readyState !== "open") return false;
    try {
      watchChat.send(JSON.stringify({ k: "react", emoji, x }));
    } catch {
      return false;
    }
    pushBurst(burst, true);
    return true;
  }
  if (s.stream) {
    pushBurst(burst);
    fanOut(JSON.stringify({ k: "react", ...burst }));
    return true;
  }
  return false;
}

/** Debug handle for tests. */
(globalThis as Record<string, unknown>).__woahstream = { peers, viewerStats, streamerStats, hardwareCodec };
