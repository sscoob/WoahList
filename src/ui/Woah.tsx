// The big one: somebody gave an 11. The mascot is the "O".
import { useEffect, useState } from "preact/hooks";
import { app } from "../core/store";
import { Logo } from "./Logo";
import { buzz, cx, reduceMotion } from "./common";
import { burst } from "./fx";

interface Moment {
  n: number;
  text?: string;
}
let show: ((m: Moment) => void) | null = null;
let count = 0;
const LASTS = 2100;

/** `text` names the friend and title when it wasn't me. */
export function woahMoment(text?: string) {
  if (reduceMotion() || document.visibilityState !== "visible") return;
  show?.({ n: ++count, ...(text ? { text } : {}) });
}

export function WoahMoment() {
  const [m, setM] = useState<Moment | null>(null);
  useEffect(() => {
    show = setM;
    return () => void (show = null);
  }, []);
  useEffect(() => {
    if (!m) return;
    buzz([30, 40, 90]);
    const wide = innerWidth;
    const y = innerHeight * 0.5;
    const pops = [
      setTimeout(() => burst(wide / 2, y, 70, { power: 1000 }), 330),
      setTimeout(() => {
        burst(0, innerHeight * 0.8, 34, { power: 1300, angle: -58, spread: 46 });
        burst(wide, innerHeight * 0.8, 34, { power: 1300, angle: -122, spread: 46 });
      }, 520),
    ];
    const root = document.getElementById("app");
    const shake = setTimeout(() => root?.animate?.(
      [0, -7, 6, -4, 3, 0].map((x, i) => ({ transform: `translate(${x}px, ${i % 2 ? 3 : 0}px)` })),
      { duration: 320, easing: "ease-out" },
    ), 330);
    const end = setTimeout(() => setM(null), LASTS);
    return () => {
      for (const t of [...pops, shake, end]) clearTimeout(t);
    };
  }, [m]);
  if (!m) return null;
  return (
    <div class={cx("woah", app.get().modal && "woah--over")} key={m.n} aria-hidden="true">
      <div class="woah-dim" />
      {[0, 1, 2].map((i) => <i key={i} class="woah-ring" style={{ "--i": i }} />)}
      <div class="woah-word">
        <b style={{ "--i": 0 }}>W</b>
        <span class="woah-o"><Logo size={200} mood="star" track={false} /></span>
        <b style={{ "--i": 2 }}>A</b>
        <b style={{ "--i": 3 }}>H</b>
      </div>
      {m.text && <p class="woah-text">{m.text}</p>}
    </div>
  );
}
