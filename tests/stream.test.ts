import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StreamOpts } from "../src/core/store";

type Handler = (tag: string, pub: string, message: Record<string, unknown>) => void;
const signals = vi.hoisted(() => ({ handle: (() => {}) as Handler, send: vi.fn() }));
vi.mock("../src/core/engine", () => ({
  onSignal: (h: Handler) => { signals.handle = h; },
  sendSignal: signals.send,
  SID_RE: /^[a-z0-9]{8,24}$/,
  sendPresenceNow: vi.fn(), updateSettings: vi.fn(), go: vi.fn(),
}));
let stream: typeof import("../src/core/stream");
let app: typeof import("../src/core/store").app;
let pc: Peer;
class Peer extends EventTarget {
  constructor() { super(); pc = this; }
  iceGatheringState = "complete";
  connectionState = "new";
  remoteDescription: unknown;
  localDescription = { sdp: "v=0" };
  setRemoteDescription = vi.fn(async (s: unknown) => { this.remoteDescription = s; });
  setLocalDescription = vi.fn(async () => {});
  createAnswer = vi.fn(async () => this.localDescription);
  close = vi.fn();
}
const sid = "stream001";
const opts: StreamOpts = { fps: 60, res: "1080", mode: "motion", audio: true };
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  signals.send.mockReset();
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("MediaStream", class { getTracks() { return []; } });
  stream = await import("../src/core/stream");
  app = (await import("../src/core/store")).app;
  app.set({ order: ["room"], presence: { room: { friend: { at: Date.now(), live: { sid, since: Date.now(), fps: 30, res: "1080" } } } } });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("serializes duplicate offers and retries the handshake after a lost answer", async () => {
  stream.watch("room", "friend");
  const offer = { k: "offer", sid, vid: app.get().viewing!.vid, sdp: "v=0" };
  signals.handle("room", "friend", offer);
  signals.handle("room", "friend", offer);
  await vi.advanceTimersByTimeAsync(3100);
  expect(pc.setRemoteDescription).toHaveBeenCalledTimes(1);
  expect(signals.send.mock.calls.filter(([, m]) => m.k === "join")).toHaveLength(2);
  signals.handle("room", "friend", offer);
  expect(signals.send.mock.calls.filter(([, m]) => m.k === "answer")).toHaveLength(2);
  signals.handle("room", "friend", { ...offer, k: "bye" });
  expect(app.get().viewing?.phase).toBe("ended");
  expect(stream.remoteMedia()).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("ignores an SDP error from a connection the viewer already replaced", async () => {
  stream.watch("room", "friend");
  let reject!: (err: Error) => void;
  pc.setRemoteDescription.mockImplementationOnce(() => new Promise<void>((_, r) => { reject = r; }));
  signals.handle("room", "friend", { k: "offer", sid, vid: app.get().viewing!.vid, sdp: "v=0" });
  stream.watch("room", "friend");
  reject(new Error("Previous connection closed"));
  await vi.advanceTimersByTimeAsync(0);
  expect(app.get().viewing?.phase).toBe("connecting");
});

it("stops a late capture from a cancelled picker without replacing the active stream", async () => {
  const video = { stop: vi.fn(), applyConstraints: vi.fn(async () => {}), getSettings: () => ({ height: 1080, width: 1920 }), addEventListener: vi.fn() };
  const capture = { getTracks: () => [video], getVideoTracks: () => [video], getAudioTracks: () => [] };
  const lateVideo = { ...video, stop: vi.fn() };
  const late = { ...capture, getTracks: () => [lateVideo] };
  const picker = vi.fn().mockResolvedValueOnce(capture).mockResolvedValueOnce(late);
  vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: picker } });
  expect(await stream.startStream("room", opts)).toBe(true);
  const ctrl = new AbortController();
  const pending = stream.startStream("room", opts, ctrl.signal);
  ctrl.abort();
  expect(await pending).toBe(false);
  expect(lateVideo.stop).toHaveBeenCalledTimes(1);
  expect(video.stop).not.toHaveBeenCalled();
  expect(stream.localMedia()).toBe(capture);
  // Rapid quality picks may finish asynchronously. Only the latest one should reach the encoder.
  await Promise.all([stream.changeQuality({ fps: 30 }), stream.changeQuality({ fps: 15 })]);
  expect(video.applyConstraints).toHaveBeenLastCalledWith(expect.objectContaining({ frameRate: { ideal: 15, max: 15 } }));
  stream.stopStream();
  expect(video.stop).toHaveBeenCalledTimes(1);
});
