// Soft synthesized UI sounds (WebAudio, no files). Quiet by design; respects the Sounds setting.
import { app } from "./store";

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function audio(): AudioContext | null {
  const s = app.get().settings;
  if (!s.sound || s.volume <= 0) return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") void ctx.resume();
    master!.gain.value = 0.22 * s.volume;
    return ctx;
  } catch {
    return null;
  }
}

interface Tone {
  f: number;
  to?: number;
  type?: OscillatorType;
  at?: number;
  dur?: number;
  vol?: number;
  attack?: number;
}

function play(tones: Tone[]) {
  const c = audio();
  if (!c || !master) return;
  const t0 = c.currentTime + 0.005;
  for (const t of tones) {
    const o = c.createOscillator();
    const g = c.createGain();
    const start = t0 + (t.at ?? 0);
    const dur = t.dur ?? 0.12;
    o.type = t.type ?? "sine";
    o.frequency.setValueAtTime(t.f, start);
    if (t.to) o.frequency.exponentialRampToValueAtTime(t.to, start + dur);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(t.vol ?? 0.5, start + (t.attack ?? 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g);
    g.connect(master);
    o.start(start);
    o.stop(start + dur + 0.02);
  }
}

let lastTick = 0;

export const sfx = {
  /** Generic soft click for buttons and nav. */
  tap: () => play([{ f: 520, to: 380, dur: 0.06, vol: 0.28, type: "triangle" }]),
  /** Selecting something (checkbox, chip). */
  pop: () => play([{ f: 660, to: 990, dur: 0.08, vol: 0.32, type: "sine" }]),
  /** Deselecting. */
  unpop: () => play([{ f: 760, to: 480, dur: 0.07, vol: 0.25, type: "sine" }]),
  /** Panel / dialog opens. */
  open: () => play([{ f: 300, to: 520, dur: 0.12, vol: 0.18, type: "sine", attack: 0.02 }]),
  close: () => play([{ f: 480, to: 280, dur: 0.1, vol: 0.14, type: "sine", attack: 0.015 }]),
  /** Two-note "done" chime. */
  success: () =>
    play([
      { f: 784, dur: 0.14, vol: 0.32, type: "triangle" },
      { f: 1175, at: 0.075, dur: 0.22, vol: 0.3, type: "triangle" },
    ]),
  /** Finished watching: a tiny rising arpeggio. */
  finish: () =>
    play([
      { f: 523, dur: 0.12, vol: 0.28, type: "triangle" },
      { f: 659, at: 0.06, dur: 0.12, vol: 0.28, type: "triangle" },
      { f: 784, at: 0.12, dur: 0.12, vol: 0.28, type: "triangle" },
      { f: 1047, at: 0.18, dur: 0.3, vol: 0.3, type: "triangle" },
    ]),
  /** Rating slider step; pitch follows the value. Rate-limited so dragging fast stays pleasant. */
  tick: (v: number) => {
    const now = performance.now();
    if (now - lastTick < 28) return;
    lastTick = now;
    play([{ f: 440 * Math.pow(2, (v + 2) / 14), dur: 0.035, vol: 0.2, type: "triangle", attack: 0.002 }]);
  },
  /** The picker stops: a low thump, then a bright chord. */
  reveal: () =>
    play([
      { f: 130, to: 65, dur: 0.22, vol: 0.4, type: "sine" },
      { f: 523, at: 0.05, dur: 0.5, vol: 0.18, type: "triangle", attack: 0.012 },
      { f: 659, at: 0.09, dur: 0.5, vol: 0.18, type: "triangle", attack: 0.012 },
      { f: 784, at: 0.13, dur: 0.55, vol: 0.18, type: "triangle", attack: 0.012 },
      { f: 1175, at: 0.19, dur: 0.6, vol: 0.12, type: "sine", attack: 0.012 },
    ]),
  /** The next scene of the recap. */
  scene: (n = 0) =>
    play([
      { f: 196 * Math.pow(2, [0, 3, 5, 7, 10, 12][n % 6] / 12), dur: 0.7, vol: 0.2, type: "sine", attack: 0.05 },
      { f: 392 * Math.pow(2, [0, 3, 5, 7, 10, 12][n % 6] / 12), at: 0.06, dur: 0.6, vol: 0.12, type: "triangle", attack: 0.04 },
    ]),
  /** 11/10. */
  woah: () =>
    play([
      { f: 880, dur: 0.1, vol: 0.26, type: "sine" },
      { f: 1109, at: 0.05, dur: 0.1, vol: 0.26, type: "sine" },
      { f: 1319, at: 0.1, dur: 0.1, vol: 0.26, type: "sine" },
      { f: 1760, at: 0.15, dur: 0.4, vol: 0.28, type: "sine" },
      { f: 2637, at: 0.2, dur: 0.35, vol: 0.1, type: "sine" },
    ]),
  /** -10/10. */
  boo: () =>
    play([
      { f: 220, to: 110, dur: 0.32, vol: 0.32, type: "triangle" },
      { f: 165, to: 82, at: 0.05, dur: 0.35, vol: 0.2, type: "sine" },
    ]),
  remove: () => play([{ f: 400, to: 160, dur: 0.16, vol: 0.24, type: "triangle" }]),
  error: () =>
    play([
      { f: 300, dur: 0.09, vol: 0.24, type: "square" },
      { f: 220, at: 0.1, dur: 0.14, vol: 0.2, type: "square" },
    ]),
  /** Poking the mascot: a squeak that climbs while you keep going. */
  boop: (n = 1) => {
    const f = 420 * Math.pow(2, Math.min(n, 12) / 12);
    play([
      { f, to: f * 1.7, dur: 0.07, vol: 0.26, type: "sine", attack: 0.004 },
      { f: f * 1.7, to: f * 1.2, at: 0.06, dur: 0.08, vol: 0.18, type: "sine" },
    ]);
  },
  /** Someone else changed something. */
  notify: () =>
    play([
      { f: 988, dur: 0.09, vol: 0.18, type: "sine" },
      { f: 1319, at: 0.08, dur: 0.16, vol: 0.16, type: "sine" },
    ]),
  /** Going live: bright rising sweep + chime. */
  live: () =>
    play([
      { f: 392, to: 784, dur: 0.18, vol: 0.2, type: "sine", attack: 0.02 },
      { f: 988, at: 0.14, dur: 0.14, vol: 0.26, type: "triangle" },
      { f: 1319, at: 0.22, dur: 0.3, vol: 0.26, type: "triangle" },
    ]),
  /** A stream ended. */
  unlive: () =>
    play([
      { f: 988, dur: 0.12, vol: 0.2, type: "triangle" },
      { f: 659, at: 0.09, dur: 0.14, vol: 0.2, type: "triangle" },
      { f: 784, to: 392, at: 0.18, dur: 0.22, vol: 0.14, type: "sine" },
    ]),
  copy: () =>
    play([
      { f: 1046, dur: 0.06, vol: 0.22, type: "sine" },
      { f: 1568, at: 0.05, dur: 0.1, vol: 0.2, type: "sine" },
    ]),
};
