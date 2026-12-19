import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamMsg, StreamOpts } from "../src/core/store";

type Handler = (tag: string, pub: string, message: Record<string, unknown>) => void;
const signals = vi.hoisted(() => ({ handle: (() => {}) as Handler, send: vi.fn() }));

vi.mock("../src/core/engine", () => ({
  onSignal: (h: Handler) => {
    signals.handle = h;
  },
  sendSignal: signals.send,
  SID_RE: /^[a-z0-9]{8,24}$/,
  sendPresenceNow: vi.fn(),
  updateSettings: vi.fn(),
  go: vi.fn(),
}));

import { parseChatPacket, STREAM_EMOJIS, trimStreamMsgs } from "../src/core/stream";

function msg(i: number): StreamMsg {
  return { id: `id-${i}`, by: "pub1", name: "Alice", color: 1, text: `msg ${i}`, t: i };
}

describe("parseChatPacket", () => {
  it("parses a valid chat packet and trims whitespace", () => {
    const pkt = parseChatPacket(JSON.stringify({ k: "chat", id: "m1", by: "pub1", name: "Alice", color: 3, text: "  hi crew!  ", t: 1234 }));
    expect(pkt).toEqual({ k: "chat", id: "m1", by: "pub1", name: "Alice", color: 3, text: "hi crew!", t: 1234 });
  });

  it("parses valid react packets for every allowed emoji and clamps x", () => {
    for (const emoji of STREAM_EMOJIS) {
      expect(parseChatPacket(JSON.stringify({ k: "react", emoji, x: 50 }))).toEqual({ k: "react", emoji, x: 50 });
    }
    expect(parseChatPacket(JSON.stringify({ k: "react", emoji: "🔥", x: 1 }))).toEqual({ k: "react", emoji: "🔥", x: 8 });
    expect(parseChatPacket(JSON.stringify({ k: "react", emoji: "💀", x: 99 }))).toEqual({ k: "react", emoji: "💀", x: 92 });
  });

  it("rejects invalid or disallowed emojis", () => {
    expect(parseChatPacket(JSON.stringify({ k: "react", emoji: "🥳" }))).toBeNull();
    expect(parseChatPacket(JSON.stringify({ k: "react", emoji: "" }))).toBeNull();
    expect(parseChatPacket(JSON.stringify({ k: "react", emoji: 123 }))).toBeNull();
  });

  it("truncates oversized chat text to 200 chars without splitting surrogate pairs", () => {
    const pkt = parseChatPacket(JSON.stringify({ k: "chat", text: "a".repeat(250) }));
    expect(pkt).toEqual({ k: "chat", text: "a".repeat(200) });

    const withEmojiAtBoundary = "a".repeat(199) + "🔥";
    const safePkt = parseChatPacket(JSON.stringify({ k: "chat", text: withEmojiAtBoundary }));
    expect(safePkt).toEqual({ k: "chat", text: "a".repeat(199) });
  });

  it("rejects empty or whitespace-only chat text", () => {
    expect(parseChatPacket(JSON.stringify({ k: "chat", text: "" }))).toBeNull();
    expect(parseChatPacket(JSON.stringify({ k: "chat", text: "   \n\t  " }))).toBeNull();
    expect(parseChatPacket(JSON.stringify({ k: "chat", text: 42 }))).toBeNull();
  });

  it("rejects malformed JSON and invalid packet shapes", () => {
    expect(parseChatPacket("")).toBeNull();
    expect(parseChatPacket("{bad json")).toBeNull();
    expect(parseChatPacket("null")).toBeNull();
    expect(parseChatPacket("[]")).toBeNull();
    expect(parseChatPacket(JSON.stringify({ k: "other", text: "yo" }))).toBeNull();
  });
});

describe("trimStreamMsgs", () => {
  it("keeps messages within max and trims oldest beyond max", () => {
    const small = [msg(1), msg(2), msg(3)];
    expect(trimStreamMsgs(small, 60)).toEqual(small);

    const seventy = Array.from({ length: 70 }, (_, i) => msg(i));
    const trimmed = trimStreamMsgs(seventy);
    expect(trimmed).toHaveLength(60);
    expect(trimmed[0].id).toBe("id-10");
    expect(trimmed[59].id).toBe("id-69");

    expect(trimStreamMsgs(seventy, 5).map((m) => m.id)).toEqual(["id-65", "id-66", "id-67", "id-68", "id-69"]);
    expect(trimStreamMsgs(small, 0)).toEqual([]);
  });
});

describe("DataChannel host fan-out, viewer send, and cleanup", () => {
  class MockChannel extends EventTarget {
    label: string;
    ordered: boolean;
    readyState = "open";
    sent: string[] = [];
    constructor(label: string, opts?: { ordered?: boolean }) {
      super();
      this.label = label;
      this.ordered = !!opts?.ordered;
    }
    send = vi.fn((data: string) => {
      this.sent.push(data);
    });
    close = vi.fn(() => {
      this.readyState = "closed";
    });
    receive(raw: string) {
      this.dispatchEvent(new MessageEvent("message", { data: raw }));
    }
  }

  let pcs: MockPeer[];
  class MockPeer extends EventTarget {
    iceGatheringState = "complete";
    connectionState = "new";
    signalingState = "stable";
    remoteDescription: unknown;
    localDescription = { sdp: "v=0" };
    channels: MockChannel[] = [];
    constructor() {
      super();
      pcs.push(this);
    }
    createDataChannel = vi.fn((label: string, opts?: { ordered?: boolean }) => {
      const ch = new MockChannel(label, opts);
      this.channels.push(ch);
      return ch;
    });
    addTransceiver = vi.fn();
    getSenders = vi.fn(() => []);
    setRemoteDescription = vi.fn(async (s: unknown) => {
      this.remoteDescription = s;
    });
    setLocalDescription = vi.fn(async () => {});
    createOffer = vi.fn(async () => this.localDescription);
    createAnswer = vi.fn(async () => this.localDescription);
    close = vi.fn();
  }

  let streamMod: typeof import("../src/core/stream");
  let app: typeof import("../src/core/store").app;
  const opts: StreamOpts = { fps: 60, res: "1080", mode: "motion", audio: true };

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    pcs = [];
    signals.send.mockReset();
    vi.stubGlobal("RTCPeerConnection", MockPeer);
    vi.stubGlobal("MediaStream", class { getTracks() { return []; } });
    streamMod = await import("../src/core/stream");
    app = (await import("../src/core/store")).app;
    const memberMap = new Map([
      ["hostpub1", { pub: "hostpub1", name: "Alice", color: 1, joinedAt: 1 }],
      ["bobpub01", { pub: "bobpub01", name: "Bob", color: 2, joinedAt: 2 }],
      ["carapub1", { pub: "carapub1", name: "Cara", color: 4, joinedAt: 3 }],
    ]);
    app.set({
      me: { sk: "00", pub: "hostpub1", name: "Alice", color: 1 },
      order: ["room"],
      views: { room: { memberMap } as never },
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("host stamps peer pub on incoming packets, fans out to other viewers, and clears on stopStream", async () => {
    const video = { stop: vi.fn(), applyConstraints: vi.fn(async () => {}), getSettings: () => ({ height: 1080, width: 1920 }), addEventListener: vi.fn() };
    const capture = { getTracks: () => [video], getVideoTracks: () => [video], getAudioTracks: () => [] };
    vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(capture) } });

    expect(await streamMod.startStream("room", opts)).toBe(true);
    const sid = app.get().stream!.sid;

    signals.handle("room", "bobpub01", { k: "join", sid, vid: "viewerbob1" });
    signals.handle("room", "carapub1", { k: "join", sid, vid: "viewercara" });
    await vi.advanceTimersByTimeAsync(0);

    expect(pcs).toHaveLength(2);
    const bobDc = pcs[0].channels[0];
    const caraDc = pcs[1].channels[0];
    expect(bobDc.label).toBe("chat");
    expect(bobDc.ordered).toBe(true);

    // Bob tries to spoof "by" and "name"; host must stamp verified bobpub01 / Bob.
    bobDc.receive(JSON.stringify({ k: "chat", by: "evil", name: "Impostor", text: "nice clutch" }));
    expect(app.get().streamChat).toHaveLength(1);
    expect(app.get().streamChat[0]).toMatchObject({ by: "bobpub01", name: "Bob", color: 2, text: "nice clutch" });
    expect(bobDc.sent).toHaveLength(0);
    expect(caraDc.sent).toHaveLength(1);
    expect(JSON.parse(caraDc.sent[0])).toMatchObject({ k: "chat", by: "bobpub01", name: "Bob", text: "nice clutch" });

    // Reaction bursts auto-expire after 2.4s.
    bobDc.receive(JSON.stringify({ k: "react", emoji: "🔥", x: 42 }));
    expect(app.get().streamBursts).toHaveLength(1);
    expect(caraDc.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2500);
    expect(app.get().streamBursts).toHaveLength(0);

    // Host sends a chat message -> appended locally and sent to both viewers.
    expect(streamMod.sendStreamChat("gg")).toBe(true);
    expect(bobDc.sent).toHaveLength(1);
    expect(caraDc.sent).toHaveLength(3);

    streamMod.stopStream();
    expect(app.get().streamChat).toEqual([]);
    expect(app.get().streamBursts).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the host chat when a simultaneous viewing session ends and ignores stale channels", async () => {
    const video = { stop: vi.fn(), applyConstraints: vi.fn(async () => {}), getSettings: () => ({ height: 1080, width: 1920 }), addEventListener: vi.fn() };
    const capture = { getTracks: () => [video], getVideoTracks: () => [video], getAudioTracks: () => [] };
    vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: async () => capture } });
    await streamMod.startStream("room", opts);
    streamMod.sendStreamChat("host only");
    const sid = "stream002";
    app.set({ active: "room", presence: { room: { bobpub01: { at: Date.now(), live: { sid, since: Date.now(), fps: 60, res: "1080" } } } } });
    streamMod.watch("room", "bobpub01");
    const old = new MockChannel("chat");
    const ch = new MockChannel("chat");
    for (const channel of [old, ch]) pcs[0].dispatchEvent(Object.assign(new Event("datachannel"), { channel }));
    old.receive(JSON.stringify({ k: "chat", text: "stale" }));
    ch.receive(JSON.stringify({ k: "chat", text: "viewer only" }));
    ch.receive(JSON.stringify({ k: "react", emoji: "👏", t: Date.now() + 60000 }));
    expect(app.get().streamChat.map((m) => [m.text, m.viewer])).toEqual([["host only", false], ["viewer only", true]]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(app.get().streamBursts).toHaveLength(0);
    signals.handle("room", "bobpub01", { k: "bye", sid, vid: app.get().viewing!.vid });
    expect(app.get().viewing?.chatReady).toBe(false);
    expect(app.get().streamChat.map((m) => m.text)).toEqual(["host only"]);
    app.set({ order: [] });
    expect(app.get()).toMatchObject({ stream: null, viewing: null, streamChat: [] });
  });

  it("viewer receives datachannel chat/reacts, sends over open channel, and clears on leaveWatch", () => {
    const sid = "stream001";
    app.set({
      me: { sk: "00", pub: "bobpub01", name: "Bob", color: 2 },
      presence: { room: { hostpub1: { at: Date.now(), live: { sid, since: Date.now(), fps: 60, res: "1080" } } } },
    });

    streamMod.watch("room", "hostpub1");
    const viewerPc = pcs[0];
    const ch = new MockChannel("chat", { ordered: true });
    viewerPc.dispatchEvent(Object.assign(new Event("datachannel"), { channel: ch }));
    expect(app.get().viewing?.chatReady).toBe(true);

    ch.receive(JSON.stringify({ k: "chat", id: "c1", by: "hostpub1", name: "Alice", color: 1, text: "welcome!", t: 10 }));
    ch.receive(JSON.stringify({ k: "react", id: "r1", by: "hostpub1", emoji: "👏", x: 64, t: Date.now() }));
    expect(app.get().streamChat).toHaveLength(1);
    expect(app.get().streamBursts).toHaveLength(1);

    expect(streamMod.sendStreamChat("hello")).toBe(true);
    expect(streamMod.sendStreamReact("❤️")).toBe(true);
    expect(ch.sent).toHaveLength(2);
    expect(app.get().streamChat).toHaveLength(2);
    expect(app.get().streamBursts).toHaveLength(2);

    streamMod.leaveWatch();
    expect(app.get().streamChat).toEqual([]);
    expect(app.get().streamBursts).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
