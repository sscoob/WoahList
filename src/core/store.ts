// Tiny reactive store + a selector hook for Preact.
import { useEffect, useReducer, useRef } from "preact/hooks";
import type { RoomView } from "./crdt";
import type { Status } from "./model";

export type Channel = Status | "sites" | "activity" | "people";

export interface Me {
  sk: string;
  pub: string;
  name: string;
  color: number;
}

export interface Settings {
  sound: boolean;
  volume: number;
}

export interface Presence {
  at: number;
  w?: string;
  off?: boolean;
}

export type Modal =
  | { type: "add"; query?: string }
  | { type: "item"; id: string }
  | { type: "invite" }
  | { type: "create" }
  | { type: "join"; code?: string }
  | { type: "settings" }
  | { type: "list-settings" }
  | { type: "site"; id?: string }
  | { type: "leave" }
  | { type: "install" }
  | { type: "transfer" };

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
  active: string | null;
  channel: Channel;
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
  watching: { title: string; until: number } | null;
  pendingJoin: string | null;
  members: boolean;
  tick: number;
}

const initial: AppState = {
  boot: "loading",
  me: null,
  order: [],
  views: {},
  synced: {},
  active: null,
  channel: "next",
  presence: {},
  relays: { connected: 0, total: 0 },
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  settings: { sound: true, volume: 0.6 },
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
};

let state = initial;
const listeners = new Set<() => void>();

export const app = {
  get: () => state,
  set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
    const p = typeof patch === "function" ? patch(state) : patch;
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
  useEffect(
    () =>
      app.sub(() => {
        const next = selRef.current(state);
        if (!Object.is(next, valRef.current)) force(0);
      }),
    [],
  );
  return val;
}

let toastId = 0;
export function toast(text: string, opts: Omit<Toast, "id" | "text"> = {}) {
  const id = ++toastId;
  app.set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, ...opts }] }));
  return id;
}
export function dismissToast(id: number) {
  app.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export const openModal = (modal: Modal) => app.set({ modal, drawer: false });
export const closeModal = () => app.set({ modal: null });

export function isOnline(p: Presence | undefined, now: number) {
  return !!p && !p.off && now - p.at < 150_000;
}
