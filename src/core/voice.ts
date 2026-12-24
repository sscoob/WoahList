// Voice chat, free: everyone in the call talks straight to everyone else (WebRTC, audio only, no server).
// It belongs to a list, not to a stream, so it works before, during and after somebody goes live.
//
// Messages over the list's sealed relay channel (older apps ignore them):
//   vhi     { vid, to? }          "I'm in the call" (to = answer to one person)
//   voffer  { vid, to, n, sdp }   the side with the higher vid always offers, so two offers never cross
//   vanswer { vid, to, n, sdp }   n = which attempt this belongs to
//   vice    { vid, to, c }        late network candidates
//   vfull   { vid, to }           no room
//   vbye    { vid }               hung up
// vid = one person's session in the call. Who is in the call is also in presence (vc, vm = muted).
import { app, isOnline, toast } from "./store";
import { onSignal, sendPresenceNow, sendSignal, SID_RE } from "./engine";
import { hex, randomBytes } from "./crypto";
import { sfx } from "./sfx";
import { addIce, cleanCands, closeLink, flushQueued, gathered, isSdp, newLink, type Link } from "./rtc";

export const MAX_VOICE = 8;
const LOUD = 0.018;
const MAX_TRIES = 6;

export const canTalk = () =>
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof RTCPeerConnection !== "undefined";

interface Peer extends Link {
  vid: string;
  pub: string;
  n: string;
  offer?: string;
  answer?: string;
  connected: boolean;
  dropTimer?: ReturnType<typeof setTimeout>;
  audio?: HTMLAudioElement;
  /** Cancels the "play once they tap" retry. */
  unblock?: AbortController;
  meter?: Meter;
}

interface Meter {
  loud(): boolean;
  stop(): void;
}

const peers = new Map<string, Peer>();
const tries = new Map<string, number>();
let mic: MediaStream | null = null;
let myMeter: Meter | null = null;
let ctx: AudioContext | null = null;
let reachTimer: ReturnType<typeof setInterval> | undefined;
let meterTimer: ReturnType<typeof setInterval> | undefined;
let request = 0;
const lastLoud = new Map<string, number>();
/** Candidates that overtook their offer on the way here. */
const early = new Map<string, { pub: string; c: RTCIceCandidateInit[] }>();

const rid = () => hex(randomBytes(8));
const me = () => app.get().me?.pub ?? "";

// ---------- who's talking ----------
function meter(stream: MediaStream): Meter | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    return {
      loud() {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const x of buf) sum += x * x;
        return Math.sqrt(sum / buf.length) > LOUD;
      },
      stop: () => src.disconnect(),
    };
  } catch {
    return null; // The call still works without the talking rings.
  }
}

function sampleTalking() {
  const v = app.get().voice;
  if (!v) return;
  const now = Date.now();
  if (!v.muted && myMeter?.loud()) lastLoud.set(me(), now);
  for (const p of peers.values()) if (p.meter?.loud()) lastLoud.set(p.pub, now);
  // Hold for a moment so the ring doesn't flicker between words.
  const talking = [...lastLoud].filter(([, t]) => now - t < 380).map(([pub]) => pub).sort();
  if (talking.join() !== v.talking.join()) app.set({ voice: { ...v, talking } });
}

// ---------- join / leave ----------
export async function joinVoice(tag: string): Promise<boolean> {
  const cur = app.get().voice;
  if (cur?.tag === tag) return true;
  if (!canTalk()) {
    toast("Voice chat doesn't work in this browser. Try Chrome, Edge, Brave or Safari.", { kind: "error" });
    return false;
  }
  if (inCall(tag).length >= MAX_VOICE) {
    toast(`This call is full (${MAX_VOICE} people max).`, { kind: "error" });
    return false;
  }
  if (cur) leaveVoice(true);
  const mineRequest = ++request;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    const name = (e as Error)?.name;
    toast(
      name === "NotFoundError"
        ? "No microphone found. Plug one in and try again."
        : name === "NotAllowedError"
          ? "Your browser blocked the microphone. Allow it for this page, then join again."
          : "Couldn't start your microphone. Is another app using it?",
      { kind: "error", ms: 7000 },
    );
    sfx.error();
    return false;
  }
  if (mineRequest !== request || !app.get().order.includes(tag)) {
    stream.getTracks().forEach((t) => t.stop());
    return false;
  }
  mic = stream;
  myMeter = meter(stream);
  stream.getAudioTracks()[0]?.addEventListener("ended", () => {
    if (mic !== stream) return;
    leaveVoice();
    toast("Your microphone was unplugged, so you left the call.", { kind: "error" });
  });
  const vid = rid();
  app.set({ voice: { tag, vid, muted: false, talking: [], linked: [] } });
  sfx.live();
  sendPresenceNow();
  void sendSignal(tag, { k: "vhi", vid });
  reachTimer = setInterval(reachEveryone, 4000);
  meterTimer = setInterval(sampleTalking, 120);
  return true;
}

export function leaveVoice(silent = false) {
  request++;
  const v = app.get().voice;
  if (!v) return;
  void sendSignal(v.tag, { k: "vbye", vid: v.vid });
  clearInterval(reachTimer);
  clearInterval(meterTimer);
  for (const p of [...peers.values()]) drop(p, true);
  tries.clear();
  lastLoud.clear();
  myMeter?.stop();
  myMeter = null;
  mic?.getTracks().forEach((t) => t.stop());
  mic = null;
  early.clear();
  void ctx?.close().catch(() => {});
  ctx = null;
  app.set({ voice: null });
  if (!silent) sfx.unlive();
  sendPresenceNow();
}

export function toggleMute() {
  const v = app.get().voice;
  if (!v) return;
  const muted = !v.muted;
  for (const t of mic?.getAudioTracks() ?? []) t.enabled = !muted;
  app.set({ voice: { ...v, muted } });
  if (muted) sfx.unpop();
  else sfx.pop();
  sendPresenceNow();
}

export interface Caller {
  pub: string;
  vid: string;
  muted: boolean;
}

/** Everyone in this list's call right now, me included. */
export function inCall(tag: string, s = app.get()): Caller[] {
  const now = Math.max(s.tick, Date.now());
  const out: Caller[] = [];
  if (s.voice?.tag === tag && s.me) out.push({ pub: s.me.pub, vid: s.voice.vid, muted: s.voice.muted });
  for (const [pub, p] of Object.entries(s.presence[tag] ?? {}))
    if (p.vc && pub !== s.me?.pub && isOnline(p, now)) out.push({ pub, vid: p.vc, muted: !!p.vm });
  return out;
}

// ---------- connecting ----------
function setLinked() {
  const v = app.get().voice;
  if (!v) return;
  const linked = [...new Set([...peers.values()].filter((p) => p.connected).map((p) => p.pub))].sort();
  if (linked.join() !== v.linked.join()) app.set({ voice: { ...v, linked } });
}

function drop(p: Peer, silent = false) {
  if (peers.get(p.vid) !== p) return;
  peers.delete(p.vid);
  clearTimeout(p.dropTimer);
  p.unblock?.abort();
  p.meter?.stop();
  if (p.audio) {
    p.audio.pause();
    p.audio.srcObject = null;
  }
  closeLink(p);
  if (p.connected && !silent) sfx.unpop();
  setLinked();
}

/** Relay messages can get lost, so keep trying the people presence says are here. */
function reachEveryone() {
  const v = app.get().voice;
  if (!v) return;
  const here = inCall(v.tag);
  for (const c of here) {
    if (c.vid === v.vid || peers.get(c.vid)?.connected) continue;
    const n = (tries.get(c.vid) ?? 0) + 1;
    tries.set(c.vid, n);
    if (n <= MAX_TRIES) reach(c.pub, c.vid);
    else if (n === MAX_TRIES + 1) {
      const name = app.get().views[v.tag]?.memberMap.get(c.pub)?.name ?? "someone";
      toast(`Couldn't connect your voice to ${name}. Your networks block direct calls.`, { kind: "error", ms: 7000 });
    }
  }
}

function reach(pub: string, vid: string) {
  const v = app.get().voice;
  if (!v) return;
  if (v.vid > vid) void offer(pub, vid);
  else void sendSignal(v.tag, { k: "vhi", vid: v.vid, to: vid });
}

/** Room for one more? Somebody who reloaded doesn't count twice. */
const isFull = (pub: string) => new Set([...peers.values()].map((p) => p.pub).filter((p) => p !== pub)).size >= MAX_VOICE - 1;

function newPeer(tag: string, mine: string, pub: string, vid: string, n: string): Peer {
  const p: Peer = Object.assign(newLink(tag, (c) => void sendSignal(tag, { k: "vice", vid: mine, to: vid, c })), { vid, pub, n, connected: false });
  peers.set(vid, p);
  for (const t of mic?.getAudioTracks() ?? []) p.pc.addTrack(t, mic!);
  p.pc.addEventListener("track", (e) => {
    if (peers.get(vid) !== p) return;
    const stream = e.streams[0] ?? new MediaStream([e.track]);
    p.audio ??= new Audio();
    p.audio.autoplay = true;
    p.audio.srcObject = stream;
    p.audio.play().catch(() => {
      if (peers.get(vid) !== p) return;
      p.unblock?.abort();
      p.unblock = new AbortController();
      window.addEventListener("pointerdown", () => void p.audio?.play().catch(() => {}), { once: true, signal: p.unblock.signal });
    });
    p.meter?.stop();
    p.meter = meter(stream) ?? undefined;
  });
  p.pc.addEventListener("connectionstatechange", () => {
    if (peers.get(vid) !== p) return;
    const s = p.pc.connectionState;
    if (s === "connected") {
      clearTimeout(p.dropTimer);
      if (!p.connected) {
        p.connected = true;
        tries.delete(vid);
        sfx.pop();
        setLinked();
      }
    } else if (s === "failed" || s === "closed") drop(p);
    else if (s === "disconnected") {
      clearTimeout(p.dropTimer);
      p.dropTimer = setTimeout(() => p.pc.connectionState !== "connected" && drop(p), 12_000);
    }
  });
  p.dropTimer = setTimeout(() => !p.connected && drop(p), 20_000);
  return p;
}

async function offer(pub: string, vid: string) {
  const v = app.get().voice;
  if (!v) return;
  const old = peers.get(vid);
  if (old) {
    // Our offer may have been lost on the way.
    if (old.offer && !old.pc.remoteDescription) void sendSignal(v.tag, { k: "voffer", vid: v.vid, to: vid, n: old.n, sdp: old.offer });
    return;
  }
  if (isFull(pub)) return void sendSignal(v.tag, { k: "vfull", vid: v.vid, to: vid });
  const p = newPeer(v.tag, v.vid, pub, vid, rid());
  try {
    await p.pc.setLocalDescription(await p.pc.createOffer());
    await gathered(p.pc);
    if (peers.get(vid) !== p) return;
    p.offer = p.pc.localDescription!.sdp;
    p.sdpSent = true;
    await sendSignal(v.tag, { k: "voffer", vid: v.vid, to: vid, n: p.n, sdp: p.offer });
  } catch (e) {
    console.warn("[woahlist] voice offer failed", e);
    drop(p);
  }
}

async function onOffer(pub: string, vid: string, n: string, sdp: string) {
  const v = app.get().voice;
  if (!v) return;
  const old = peers.get(vid);
  if (old?.pub !== undefined && old.pub !== pub) return;
  if (old?.n === n) {
    if (old.answer) void sendSignal(v.tag, { k: "vanswer", vid: v.vid, to: vid, n, sdp: old.answer });
    return;
  }
  if (old) drop(old, true); // They started over.
  if (isFull(pub)) return void sendSignal(v.tag, { k: "vfull", vid: v.vid, to: vid });
  const p = newPeer(v.tag, v.vid, pub, vid, n);
  try {
    const ahead = early.get(vid);
    early.delete(vid);
    if (ahead?.pub === pub) addIce(p, ahead.c);
    await p.pc.setRemoteDescription({ type: "offer", sdp });
    flushQueued(p);
    await p.pc.setLocalDescription(await p.pc.createAnswer());
    await gathered(p.pc);
    if (peers.get(vid) !== p) return;
    p.answer = p.pc.localDescription!.sdp;
    p.sdpSent = true;
    await sendSignal(v.tag, { k: "vanswer", vid: v.vid, to: vid, n, sdp: p.answer });
  } catch (e) {
    console.warn("[woahlist] voice answer failed", e);
    drop(p);
  }
}

async function onAnswer(p: Peer, sdp: string) {
  if (p.settingRemote || p.pc.signalingState !== "have-local-offer") return;
  p.settingRemote = true;
  try {
    await p.pc.setRemoteDescription({ type: "answer", sdp });
    flushQueued(p);
  } catch (e) {
    console.warn("[woahlist] voice connection failed", e);
    drop(p);
  } finally {
    p.settingRemote = false;
  }
}

onSignal((tag, from, m) => {
  const v = app.get().voice;
  const { k, vid, to } = m;
  if (!v || v.tag !== tag || typeof k !== "string" || typeof vid !== "string" || !SID_RE.test(vid) || vid === v.vid) return;
  if (from === me()) return; // My other tab or phone. Calling myself would only echo.
  if (to !== undefined && to !== v.vid) return;
  if (k === "vhi") {
    // Broadcast hello: whoever has the higher vid makes the offer. A direct hello only ever asks for one.
    if (v.vid > vid) void offer(from, vid);
    else if (to === undefined) void sendSignal(tag, { k: "vhi", vid: v.vid, to: vid });
    return;
  }
  const p = peers.get(vid);
  if (k === "vbye") {
    early.delete(vid);
    if (p?.pub === from) drop(p);
    return;
  }
  if (to === undefined) return;
  const n = typeof m.n === "string" && SID_RE.test(m.n) ? m.n : "";
  if (k === "voffer" && n && isSdp(m.sdp)) void onOffer(from, vid, n, m.sdp);
  else if (k === "vanswer" && p?.pub === from && p.n === n && isSdp(m.sdp)) void onAnswer(p, m.sdp);
  else if (k === "vice" && p?.pub === from) addIce(p, cleanCands(m.c));
  else if (k === "vice" && !p && early.size < 16) {
    const ahead = early.get(vid) ?? { pub: from, c: [] };
    if (ahead.pub === from && ahead.c.length < 80) early.set(vid, { pub: from, c: [...ahead.c, ...cleanCands(m.c)] });
  } else if (k === "vfull" && inCall(tag).some((c) => c.pub === from) && !(p?.pub === from && p.connected)) {
    leaveVoice(true);
    toast(`This call is full (${MAX_VOICE} people max).`, { kind: "error" });
  }
});

// Left the list, or a caller vanished without saying goodbye.
let lastPresence: unknown = null;
app.sub(() => {
  const s = app.get();
  const v = s.voice;
  if (!v) return;
  if (!s.order.includes(v.tag)) return leaveVoice(true);
  if (s.presence === lastPresence) return;
  lastPresence = s.presence;
  for (const p of [...peers.values()]) if (s.presence[v.tag]?.[p.pub]?.off && !p.connected) drop(p); // A live connection knows better.
});

if (typeof window !== "undefined") window.addEventListener("pagehide", () => leaveVoice(true));

/** Debug handle for tests. */
(globalThis as Record<string, unknown>).__woahvoice = { peers };
