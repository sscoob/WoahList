// The mascot's feelings. Anything in the app can call react(); every face on screen follows along.
import { sfx } from "./sfx";
import { RATING_MAX, RATING_MIN } from "./model";

export type Mood =
  | "idle" // the logo: two round eyes and a small "o"
  | "happy"
  | "joy"
  | "star"
  | "love"
  | "curious"
  | "meh"
  | "sad"
  | "shock"
  | "dizzy"
  | "cool"
  | "wink"
  | "sleepy";

export interface Feeling {
  mood: Mood;
  /** Counts up on every reaction, so the same mood twice still moves. */
  n: number;
  say?: string;
}

let feeling: Feeling = { mood: "idle", n: 0 };
let timer: ReturnType<typeof setTimeout> | undefined;
let asleep = false;
let lastSay = 0;
const listeners = new Set<(f: Feeling) => void>();

export const getFeeling = () => feeling;
export function onFeeling(l: (f: Feeling) => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

function set(mood: Mood, say?: string) {
  feeling = { mood, n: feeling.n + 1, ...(say ? { say } : {}) };
  for (const l of [...listeners]) l(feeling);
}

/** Feel something for a moment. `say` also makes the mascot pop up with a speech bubble. */
export function react(mood: Mood, say?: string, ms = say ? 2600 : 1500) {
  const now = Date.now();
  // Never interrupt a sentence with a plain face change, and don't chatter.
  if (!say && now - lastSay < 2600) return;
  if (say) lastSay = now;
  asleep = false;
  clearTimeout(timer);
  set(mood, say);
  timer = setTimeout(() => set("idle"), ms);
}

const pickOne = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];

export const LINES = {
  done: ["Another one down!", "Finished! Now rate it.", "Look at you go.", "Done and dusted."],
  goal: ["You actually did it!", "Memory made.", "Checked off!"],
  woah: ["WOAH.", "An ELEVEN?!", "Instant classic."],
  crime: ["That bad?", "My eyes...", "We don't speak of it."],
  pick: ["Eeny, meeny...", "Let me choose!", "Drumroll..."],
} as const;
export const cheer = (mood: Mood, line: keyof typeof LINES) => react(mood, pickOne(LINES[line]));

/** The face for each rating, so it changes while you drag the slider. */
export function moodForRating(v: number | null): Mood {
  if (v === null) return "curious";
  if (v >= RATING_MAX) return "star";
  if (v >= 9) return "love";
  if (v >= 7) return "joy";
  if (v >= 4) return "happy";
  if (v >= -2) return "meh";
  if (v >= -6) return "sad";
  if (v > RATING_MIN) return "dizzy";
  return "shock";
}

const BOOP_MOODS: Mood[] = ["joy", "wink", "love", "happy", "shock", "curious"];
let boops = 0;
let boopTimer: ReturnType<typeof setTimeout> | undefined;

/** Poke it. Keep poking and it gets dizzy, then puts on sunglasses. */
export function boop(): Mood {
  boops++;
  clearTimeout(boopTimer);
  boopTimer = setTimeout(() => (boops = 0), 1800);
  const mood = boops >= 12 ? "cool" : boops >= 7 ? "dizzy" : BOOP_MOODS[(boops - 1) % BOOP_MOODS.length];
  sfx.boop(boops);
  lastSay = 0;
  if (boops === 12) react("cool", "Deal with it.", 4000);
  else react(mood);
  return mood;
}

const SLEEP_AFTER = 90_000;

/** Every sound already marks a feeling, so the face follows the sounds (also when they're muted). */
export function initMascot() {
  const faces: Partial<Record<keyof typeof sfx, Mood>> = {
    success: "happy", finish: "joy", woah: "star", boo: "shock", remove: "sad", error: "dizzy", notify: "curious", live: "star", unlive: "sleepy", copy: "wink",
  };
  for (const [name, mood] of Object.entries(faces) as [keyof typeof sfx, Mood][]) {
    const play = sfx[name] as () => void;
    (sfx as Record<string, unknown>)[name] = () => {
      play();
      react(mood);
    };
  }
  let sleepTimer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  const awake = () => {
    const now = Date.now();
    if (asleep) react("shock");
    else if (now - last < 1000) return;
    last = now;
    clearTimeout(sleepTimer);
    sleepTimer = setTimeout(() => {
      asleep = true;
      clearTimeout(timer);
      set("sleepy");
    }, SLEEP_AFTER);
  };
  for (const ev of ["pointermove", "pointerdown", "keydown"]) window.addEventListener(ev, awake, { passive: true });
  awake();
}
