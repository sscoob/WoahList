// Shared WebRTC plumbing for screen sharing (stream.ts) and voice chat (voice.ts).
import { app } from "./store";

const STUN: RTCIceServer = { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] };

/** Free STUN for everyone, plus the list's own connection helper (TURN) if somebody set one up. */
export function iceServers(tag: string): RTCIceServer[] {
  const helper = app.get().views[tag]?.turn;
  return helper ? [STUN, { urls: helper.url, username: helper.user, credential: helper.pass }] : [STUN];
}

/** One peer connection + its late ICE candidates. */
export interface Link {
  pc: RTCPeerConnection;
  sdpSent: boolean;
  late: RTCIceCandidateInit[];
  lateTimer?: ReturnType<typeof setTimeout>;
  queued: RTCIceCandidateInit[];
  settingRemote?: boolean;
  dc?: RTCDataChannel;
}

export function newLink(tag: string, sendIce: (c: RTCIceCandidateInit[]) => void): Link {
  let pc: RTCPeerConnection;
  try {
    pc = new RTCPeerConnection({ iceServers: iceServers(tag) });
  } catch {
    pc = new RTCPeerConnection({ iceServers: [STUN] }); // The browser didn't like the helper: connect without it.
  }
  const link: Link = { pc, sdpSent: false, late: [], queued: [] };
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

export function gathered(pc: RTCPeerConnection, ms = 2500): Promise<void> {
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

export function addIce(link: Link, cands: RTCIceCandidateInit[]) {
  if (!link.pc.remoteDescription) return void link.queued.push(...cands);
  for (const c of cands) link.pc.addIceCandidate(c).catch(() => {});
}

export function flushQueued(link: Link) {
  const q = link.queued.splice(0);
  for (const c of q) link.pc.addIceCandidate(c).catch(() => {});
}

export function closeLink(link: Link) {
  clearTimeout(link.lateTimer);
  try {
    link.dc?.close();
  } catch {
    /* already closed */
  }
  try {
    link.pc.close();
  } catch {
    /* already closed */
  }
}

export function cleanCands(raw: unknown): RTCIceCandidateInit[] {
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

export const isSdp = (sdp: unknown): sdp is string => typeof sdp === "string" && sdp.length < 60_000 && sdp.startsWith("v=0");
