// The WoahList face. One drawing, many moods: every mouth has the same curve structure, so moods melt into
// each other, and the round eyes stretch instead of being swapped.
import { useEffect, useRef, useState } from "preact/hooks";
import { boop as poke, getFeeling, onFeeling, type Feeling, type Mood } from "../core/mascot";
import { useApp } from "../core/store";
import { activeParty } from "../core/party";
import { cx, reduceMotion } from "./common";

const INK = "#0b0b0d";

/** Half width, corner height, top and bottom of the mouth. */
function mouth(w: number, y: number, top: number, bottom: number) {
  const x = 256;
  const k = w * 0.55;
  const up = y + (top - y) * 0.55;
  const down = y + (bottom - y) * 0.55;
  return `M${x - w} ${y}C${x - w} ${up} ${x - k} ${top} ${x} ${top}C${x + k} ${top} ${x + w} ${up} ${x + w} ${y}C${x + w} ${down} ${x + k} ${bottom} ${x} ${bottom}C${x - k} ${bottom} ${x - w} ${down} ${x - w} ${y}Z`;
}

type Eye = [rx: number, ry: number] | "arc" | "sleep" | "x" | "heart" | "star";
const FACE: Record<Mood, { l: Eye; r?: Eye; m: string; blush?: boolean }> = {
  idle: { l: [40, 60], m: mouth(20, 366, 341, 391) },
  happy: { l: [40, 60], m: mouth(58, 338, 350, 394), blush: true },
  joy: { l: "arc", m: mouth(64, 330, 336, 412), blush: true },
  star: { l: "star", m: mouth(52, 352, 318, 424) },
  love: { l: "heart", m: mouth(56, 338, 348, 396), blush: true },
  curious: { l: [44, 66], r: [36, 50], m: mouth(15, 368, 350, 386) },
  meh: { l: [40, 34], m: mouth(44, 366, 362, 370) },
  sad: { l: [36, 48], m: mouth(44, 392, 352, 364) },
  shock: { l: [50, 72], m: mouth(36, 372, 322, 426) },
  dizzy: { l: "x", m: mouth(40, 372, 356, 386) },
  cool: { l: [40, 60], m: mouth(50, 350, 358, 380) },
  wink: { l: [40, 60], r: "arc", m: mouth(56, 338, 348, 394), blush: true },
  sleepy: { l: "sleep", m: mouth(15, 372, 360, 384) },
};

const MOVES: Partial<Record<Mood, Keyframe[]>> = {
  happy: [{ transform: "none" }, { transform: "translateY(-9%) scale(.97,1.05)" }, { transform: "scale(1.06,.93)" }, { transform: "none" }],
  joy: [{ transform: "none" }, { transform: "scale(1.1,.86)" }, { transform: "translateY(-20%) scale(.93,1.1) rotate(-7deg)" }, { transform: "scale(1.1,.88)" }, { transform: "translateY(-8%) rotate(5deg)" }, { transform: "none" }],
  star: [{ transform: "none" }, { transform: "scale(.86)" }, { transform: "scale(1.2) rotate(9deg)" }, { transform: "scale(1.1) rotate(-7deg)" }, { transform: "none" }],
  love: [{ transform: "none" }, { transform: "scale(1.1)" }, { transform: "scale(1)" }, { transform: "scale(1.12)" }, { transform: "none" }],
  curious: [{ transform: "none" }, { transform: "rotate(-9deg) translateY(-3%)" }, { transform: "rotate(-9deg) translateY(-3%)" }, { transform: "none" }],
  sad: [{ transform: "none" }, { transform: "translateY(5%) scale(1.05,.92)" }, { transform: "translateY(4%) scale(1.03,.95)" }, { transform: "none" }],
  shock: [{ transform: "none" }, { transform: "translateY(-10%) scale(.94,1.1)" }, { transform: "translateX(-3%)" }, { transform: "translateX(3%)" }, { transform: "none" }],
  dizzy: [{ transform: "none" }, { transform: "rotate(-11deg)" }, { transform: "rotate(10deg)" }, { transform: "rotate(-7deg)" }, { transform: "rotate(5deg)" }, { transform: "none" }],
  wink: [{ transform: "none" }, { transform: "rotate(8deg) scale(1.05)" }, { transform: "none" }],
  cool: [{ transform: "none" }, { transform: "translateY(4%) scale(1.06,.93)" }, { transform: "rotate(-4deg)" }, { transform: "none" }],
};

function EyeShape({ cx: x, eye, blink }: { cx: number; eye: Eye; blink: boolean }) {
  const round = Array.isArray(eye);
  const [rx, ry] = round ? eye : [40, 6];
  return (
    <g>
      <g class="m-round" style={{ opacity: round ? 1 : 0 }}>
        <ellipse cx={x} cy="226" rx={rx} ry={blink ? 6 : ry} style={{ rx: `${rx}px`, ry: `${blink ? 6 : ry}px` }} fill={INK} />
      </g>
      {!round && (
        <g key={eye} class="m-eye" fill="none" stroke={INK} stroke-width="28" stroke-linecap="round" stroke-linejoin="round">
          {eye === "arc" && <path d={`M${x - 42} 242Q${x} 176 ${x + 42} 242`} />}
          {eye === "sleep" && <path d={`M${x - 42} 226Q${x} 262 ${x + 42} 226`} />}
          {eye === "x" && <path d={`M${x - 32} 194L${x + 32} 258M${x + 32} 194L${x - 32} 258`} />}
          {eye === "heart" && <path d={`M${x} 270C${x - 74} 216 ${x - 40} 168 ${x} 204C${x + 40} 168 ${x + 74} 216 ${x} 270Z`} fill={INK} stroke-width="10" />}
          {eye === "star" && <path d={`M${x} 166L${x + 17} 209L${x + 62} 212L${x + 27} 241L${x + 39} 286L${x} 261L${x - 39} 286L${x - 27} 241L${x - 62} 212L${x - 17} 209Z`} fill={INK} stroke-width="10" />}
        </g>
      )}
    </g>
  );
}

export interface MascotProps {
  size?: number;
  /** A fixed mood. Leave it out and the face follows what happens in the app. */
  mood?: Mood;
  /** Eyes follow the pointer. */
  track?: boolean;
  /** Can be poked. */
  pokeable?: boolean;
  /** Headphones in a call, party hat during a watch party. */
  dressed?: boolean;
  class?: string;
}

export function Logo({ size = 48, mood, track = true, pokeable = false, dressed = false, class: cls }: MascotProps) {
  const svg = useRef<SVGSVGElement>(null);
  const body = useRef<SVGGElement>(null);
  const eyes = useRef<SVGGElement>(null);
  const [feeling, setFeeling] = useState<Feeling>(getFeeling);
  const [own, setOwn] = useState<{ mood: Mood; n: number } | null>(null);
  const [blink, setBlink] = useState(false);
  const calm = useApp((s) => !!s.settings.calm);
  const follows = mood === undefined;
  const shown: Mood = own?.mood ?? (follows ? feeling.mood : mood);
  const beat = (follows ? feeling.n : 0) + (own?.n ?? 0) * 1000;

  useEffect(() => (follows ? onFeeling(setFeeling) : undefined), [follows]);

  // Each new feeling gets its own little move.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const move = MOVES[shown];
    if (!move || reduceMotion()) return;
    body.current?.animate?.(move, { duration: 620, easing: "cubic-bezier(.3,1.3,.5,1)" });
  }, [beat, shown]);

  // Look at the pointer. Styles are written directly, so moving the mouse never re-renders anything.
  useEffect(() => {
    if (!track || reduceMotion()) return;
    let raf = 0;
    const look = (e: PointerEvent | DragEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = svg.current?.getBoundingClientRect();
        if (!r?.width) return;
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        const d = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, d / 320);
        eyes.current?.style.setProperty("--lx", `${((dx / d) * 20 * k).toFixed(1)}px`);
        eyes.current?.style.setProperty("--ly", `${((dy / d) * 18 * k).toFixed(1)}px`);
      });
    };
    window.addEventListener("pointermove", look, { passive: true });
    window.addEventListener("dragover", look, { passive: true });
    return () => {
      window.removeEventListener("pointermove", look);
      window.removeEventListener("dragover", look);
      cancelAnimationFrame(raf);
      eyes.current?.removeAttribute("style");
    };
  }, [track, calm]);

  useEffect(() => {
    if (reduceMotion()) return;
    let t: ReturnType<typeof setTimeout>;
    const loop = (wait: number) => {
      t = setTimeout(() => {
        if (document.hidden || !svg.current?.checkVisibility?.({ visibilityProperty: true })) return loop(4000);
        setBlink(true);
        t = setTimeout(() => {
          setBlink(false);
          loop(Math.random() < 0.2 ? 160 : 2500 + Math.random() * 4500); // sometimes a double blink
        }, 130);
      }, wait);
    };
    loop(1500 + Math.random() * 3000);
    return () => {
      clearTimeout(t);
      setBlink(false);
    };
  }, [calm]);

  const ownTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(ownTimer.current), []);
  const onPoke = () => {
    const next = poke();
    if (!follows) {
      setOwn((o) => ({ mood: next, n: (o?.n ?? 0) + 1 }));
      clearTimeout(ownTimer.current);
      ownTimer.current = setTimeout(() => setOwn(null), 1500);
    }
  };

  const face = FACE[shown];
  const drawing = (
    <svg ref={svg} class={cx("logo", `is-${shown}`, cls)} viewBox="0 0 512 512" width={size} height={size} aria-hidden="true">
      <g ref={body} class="m-body">
        <rect width="512" height="512" rx="150" fill="var(--accent)" />
        <g class="m-blush" style={{ opacity: face.blush ? 1 : 0 }}>
          <ellipse cx="112" cy="312" rx="36" ry="21" />
          <ellipse cx="400" cy="312" rx="36" ry="21" />
        </g>
        <g ref={eyes} class="m-look">
          <EyeShape cx={190} eye={face.l} blink={blink} />
          <EyeShape cx={322} eye={face.r ?? face.l} blink={blink} />
          <g class="m-shine" fill="#fff">
            <circle cx="204" cy="202" r="14" style={{ opacity: Array.isArray(face.l) && !blink ? 1 : 0 }} />
            <circle cx="336" cy="202" r="14" style={{ opacity: Array.isArray(face.r ?? face.l) && !blink ? 1 : 0 }} />
          </g>
        </g>
        <path class="m-mouth" d={face.m} style={{ d: `path("${face.m}")` }} fill={INK} stroke={INK} stroke-width="14" stroke-linejoin="round" />
        {shown === "sad" && <path class="m-tear" d="M352 296c-18 26-22 36-22 46a22 22 0 0 0 44 0c0-10-4-20-22-46z" fill="#fff" />}
        {shown === "cool" && (
          <g class="m-shades">
            <path d="M92 178H420V214Q420 282 352 282Q290 282 276 214H236Q222 282 160 282Q92 282 92 214Z" fill={INK} />
            <path d="M126 204l44 0-30 46z" fill="#fff" opacity=".28" />
          </g>
        )}
        {dressed && <Outfit />}
      </g>
      {shown === "sleepy" && (
        <g class="m-zzz" fill="var(--accent-text)" font-weight="900" font-family="var(--font)">
          <text x="404" y="96" font-size="96">z</text>
          <text x="456" y="28" font-size="70">z</text>
        </g>
      )}
    </svg>
  );
  if (!pokeable) return drawing;
  return (
    <button type="button" class="poke" aria-label="Boop the mascot" onClick={onPoke}>
      {drawing}
    </button>
  );
}

function Outfit() {
  const calling = useApp((s) => !!s.voice);
  const party = useApp((s) => {
    const tag = s.active;
    return !!tag && !!s.me && !!activeParty(s.presence[tag], s.party[tag] ?? null, s.partyReady[tag] ?? null, s.me.pub, s.tick);
  });
  return (
    <>
      {party && (
        <g class="m-hat" transform="translate(0 34)">
          <path d="M256 -112L338 34Q256 66 174 34Z" fill="#fff" stroke={INK} stroke-width="14" stroke-linejoin="round" />
          <path d="M222 -52L300 -34M196 -4L322 14" stroke={INK} stroke-width="14" stroke-linecap="round" />
          <circle cx="256" cy="-114" r="24" fill={INK} />
        </g>
      )}
      {calling && (
        <g class="m-phones">
          <path d="M28 262V226C28 30 484 30 484 226V262" fill="none" stroke="var(--text)" stroke-width="34" stroke-linecap="round" />
          <rect x="-18" y="216" width="72" height="136" rx="34" fill="var(--text)" />
          <rect x="458" y="216" width="72" height="136" rx="34" fill="var(--text)" />
        </g>
      )}
    </>
  );
}

/** Pops up from the bottom of the screen with a short line when something big happens. */
export function MascotPeek() {
  const on = useApp((s) => s.settings.peek !== false && s.boot === "ready");
  const [show, setShow] = useState<Feeling | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!on) return setShow(null);
    let hide: ReturnType<typeof setTimeout>;
    const off = onFeeling((f) => {
      clearTimeout(hide);
      if (f.say) {
        setShow(f);
        setLeaving(false);
      } else {
        setLeaving(true);
        hide = setTimeout(() => setShow(null), 320);
      }
    });
    return () => {
      clearTimeout(hide);
      off();
    };
  }, [on]);
  if (!show) return null;
  return (
    <div class={cx("peek", leaving && "is-leaving")} aria-hidden="true">
      <div class="peek-say" key={show.n}>{show.say}</div>
      <div class="peek-face">
        <Logo size={92} mood={show.mood} />
      </div>
    </div>
  );
}
