// Tiny reactive store + a selector hook for Preact.
import { useEffect, useReducer, useRef } from "preact/hooks";
import type { RoomView } from "./crdt";
import { STATUSES, type Shelf, type Status } from "./model";
import type { ThemePref } from "./theme";
import type { PartyPing } from "./party";

type BoardChannel = Status | `read-${Status}` | `bucket-${Status}`;
export type TierChannel = "tiers" | "read-tiers";
export const TOGETHER = ["live", "sites", "activity", "people"] as const;
export type Channel = BoardChannel | TierChannel | typeof TOGETHER[number];

export const channelFor = (shelf: Shelf, st: Status): BoardChannel =>
  shelf === "read" ? `read-${st}` : shelf === "bucket" ? `bucket-${st}` : st;
export const tierChannelFor = (shelf: "watch" | "read"): TierChannel => (shelf === "read" ? "read-tiers" : "tiers");
export const isBoardChannel = (ch: string): ch is BoardChannel =>
  STATUSES.some((st) => ch === st || ch === channelFor("read", st) || ch === channelFor("bucket", st));
export const isTierChannel = (ch: string): ch is TierChannel => ch === "tiers" || ch === "read-tiers";
export const shelfOfChannel = (ch: Channel): Shelf =>
  ch.startsWith("bucket-") ? "bucket" : ch.startsWith("read-") ? "read" : "watch";
export const statusOfChannel = (ch: Channel): Status =>
  STATUSES.find((st) => channelFor(shelfOfChannel(ch), st) === ch) ?? "next";

export interface Me {
  sk: string;
  pub: string;
  name: string;
  color: number;
}

export interface StreamOpts {
  res: "720" | "1080" | "1440" | "2160" | "src";
  fps: 15 | 30 | 60;
  audio: boolean;
  mode: "motion" | "text";
}

export interface Settings {
  sound: boolean;
  volume: number;
  theme?: ThemePref;
  layout?: "grid" | "list";
  folded?: Shelf[];
  stream?: StreamOpts;
  /** stream player volume 0..1 and mute */
  svol?: number;
  smute?: boolean;
  /** Picture size I ask streamers for (0 = full quality). */
  vq?: number;
  /** Less motion everywhere in the app. */
  calm?: boolean;
  /** The mascot pops up on big moments (default on). */
  peek?: boolean;
  /** Hide friends' ratings until I rate a title. */
  blind?: boolean;
}

/** What a streamer tells the list about their stream (inside presence). */
export interface LiveInfo {
  sid: string;
  res: string;
  fps: number;
  since: number;
  a?: boolean;
  /** Their app lets each viewer pick a picture size (1.2+). */
  q?: boolean;
}

/** My own outgoing stream. */
export interface StreamState {
  tag: string;
  sid: string;
  opts: StreamOpts;
  /** real resolution viewers get, e.g. "1440p" */
  label: string;
  since: number;
  hasAudio: boolean;
  viewers: string[];
}

/** The stream I'm watching. */
export interface ViewState {
  tag: string;
  pub: string;
  sid: string;
  vid: string;
  phase: "connecting" | "live" | "reconnecting" | "ended" | "failed";
  why?: string;
  rev: number;
  chatReady?: boolean;
}

/** The voice call I'm in. */
export interface VoiceState {
  tag: string;
  vid: string;
  muted: boolean;
  /** pubs making sound right now, me included */
  talking: string[];
  /** pubs my voice is connected to */
  linked: string[];
}

/** Ephemeral chat message sent over a live stream's DataChannel. */
export interface StreamMsg {
  id: string;
  by: string;
  name: string;
  color: number;
  text: string;
  t: number;
}

/** Ephemeral floating emoji reaction on a live stream. */
export interface StreamBurst {
  id: string;
  by: string;
  emoji: string;
  x: number;
  t: number;
}

export interface Presence {
  at: number;
  /** event created_at (seconds), to ignore late duplicates */
  ca?: number;
  /** sender monotonic ms timestamp, to break same-second ties */
  ts?: number;
  w?: string;
  off?: boolean;
  live?: LiveInfo;
  /** sid of the stream they're watching */
  v?: string;
  party?: PartyPing;
  ready?: string;
  /** their session in the voice call, and whether they're muted */
  vc?: string;
  vm?: boolean;
}

export type Modal =
  | { type: "add"; query?: string }
  | { type: "item"; id: string; ids?: string[] }
  | { type: "jump" }
  | { type: "invite" }
  | { type: "create" }
  | { type: "join"; code?: string }
  | { type: "settings" }
  | { type: "list-settings" }
  | { type: "site"; id?: string }
  | { type: "leave" }
  | { type: "install" }
  | { type: "transfer" }
  | { type: "golive" }
  | { type: "shortcuts" }
  | { type: "reset"; pub?: string; done?: { tag: string; removed: number } }
  | { type: "helper" }
  | { type: "safety" }
  /** The picker: a strip of posters that stops on `win`. The same seed gives friends the same spin. */
  | { type: "reel"; ids: string[]; win: string; seed: number; shelf: Shelf; all?: string[]; by?: string }
  | { type: "recap" };

export interface Toast {
  id: number;
  text: string;
  kind?: "ok" | "error" | "info";
  action?: { label: string; run: () => void };
  ms?: number;
}

export interface AppState {
  boot: "loading" | "onboard" | "ready";
  me: Me | null;
  order: string[];
  views: Record<string, RoomView>;
  synced: Record<string, boolean>;
  unsynced: Record<string, boolean>;
  active: string | null;
  channel: Channel;
  peopleTab: "members" | "stats" | "tiers";
  presence: Record<string, Record<string, Presence>>;
  relays: { connected: number; total: number };
  online: boolean;
  settings: Settings;
  lastRead: Record<string, number>;
  modal: Modal | null;
  toasts: Toast[];
  update: string | null;
  drawer: boolean;
  install: boolean;
  watching: { tag: string; title: string; until: number } | null;
  pendingJoin: string | null;
  members: boolean;
  tick: number;
  stream: StreamState | null;
  viewing: ViewState | null;
  streamChat: (StreamMsg & { viewer: boolean })[];
  streamBursts: (StreamBurst & { viewer: boolean })[];
  party: Record<string, PartyPing>;
  partyReady: Record<string, string>;
  voice: VoiceState | null;
  /** Lists that got a new invite link without me: tag -> who reset it. */
  moved: Record<string, string>;
}

const initial: AppState = {
  boot: "loading",
  me: null,
  order: [],
  views: {},
  synced: {},
  unsynced: {},
  active: null,
  channel: "next",
  peopleTab: "members",
  presence: {},
  relays: { connected: 0, total: 0 },
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  settings: { sound: true, volume: 0.6, theme: "dark" },
  lastRead: {},
  modal: null,
  toasts: [],
  update: null,
  drawer: false,
  install: false,
  watching: null,
  pendingJoin: null,
  members: true,
  tick: Date.now(),
  stream: null,
  viewing: null,
  streamChat: [],
  streamBursts: [],
  party: {},
  partyReady: {},
  voice: null,
  moved: {},
};

let state = initial;
const listeners = new Set<() => void>();

export const app = {
  get: () => state,
  set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
    const p = typeof patch === "function" ? patch(state) : patch;
    let changed = false;
    for (const k in p) {
      if (!Object.is(state[k as keyof AppState], p[k as keyof AppState])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    state = { ...state, ...p };
    for (const l of [...listeners]) l();
  },
  sub(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

export function useApp<T>(sel: (s: AppState) => T): T {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const selRef = useRef(sel);
  selRef.current = sel;
  const val = sel(state);
  const valRef = useRef(val);
  valRef.current = val;
  useEffect(() => {
    const check = () => {
      const next = selRef.current(state);
      if (!Object.is(next, valRef.current)) force(0);
    };
    const off = app.sub(check);
    check();
    return off;
  }, []);
  return val;
}

let toastId = 0;
export function toast(text: string, opts: Omit<Toast, "id" | "text"> = {}) {
  const id = ++toastId;
  app.set((s) => ({ toasts: [...s.toasts.slice(-1), { id, text, ...opts }] }));
  return id;
}
export function dismissToast(id: number) {
  if (!state.toasts.some((t) => t.id === id)) return;
  app.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export const openModal = (modal: Modal) => app.set({ modal, drawer: false });
export const closeModal = () => app.set({ modal: null });

export function isOnline(p: Presence | undefined, now: number) {
  return !!p && !p.off && now - p.at < 150_000;
}
