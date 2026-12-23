import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren, RefObject } from "preact";
import { BookImage, BookOpen, BookText, Film, Flag, Gamepad2, Mountain, Plane, Shapes, Target, Tv, Users, Utensils, Video, Sparkles, X } from "lucide-preact";
import { colorOf, fmtRating, ratingColor, type BucketCat, type Cat } from "../core/model";
import { closeModal, toast } from "../core/store";
import { sfx } from "../core/sfx";

export const reduceMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const previous = document.activeElement;
    const field = document.createElement("textarea");
    try {
      field.value = value;
      field.readOnly = true;
      field.style.position = "fixed";
      field.style.opacity = "0";
      document.body.appendChild(field);
      field.select();
      if (document.execCommand("copy")) return true;
    } catch {
      // The browser can block both clipboard methods.
    } finally {
      field.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
    toast("Couldn't copy. Check your browser's clipboard permission.", { kind: "error" });
    return false;
  }
}

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  const a = [...parts[0]][0] ?? "";
  const b = parts.length > 1 ? [...parts[1]][0] ?? "" : "";
  return (a + b).toUpperCase() || "?";
}

export function Avatar(props: { name: string; color?: number; size?: number; online?: boolean; ring?: string }) {
  const size = props.size ?? 32;
  return (
    <span class="avatar" style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.42)}px`, background: colorOf(props.color), boxShadow: props.ring ? `0 0 0 2px ${props.ring}` : undefined }}>
      {initials(props.name)}
      {props.online !== undefined && <span class={cx("presence", props.online && "is-on")} />}
    </span>
  );
}

const KIND_ICON: Record<Cat, typeof Film> = {
  movie: Film,
  show: Tv,
  anime: Sparkles,
  video: Video,
  book: BookOpen,
  game: Gamepad2,
  other: Shapes,
  manga: BookImage,
  manhwa: BookImage,
  manhua: BookImage,
  comic: BookImage,
  novel: BookText,
  lnovel: BookText,
  wnovel: BookText,
};

/** Icon for a type. Pass catOf(item) so manga, novels etc. get their own icon. */
export function KindIcon({ kind, size = 14 }: { kind: Cat; size?: number }) {
  const I = KIND_ICON[kind] ?? Shapes;
  return <I size={size} strokeWidth={2} />;
}

const BUCKET_ICON: Record<BucketCat, typeof Flag> = {
  travel: Plane,
  adventure: Mountain,
  food: Utensils,
  hangout: Users,
  skill: Target,
  milestone: Flag,
};

export function BucketIcon({ cat, size = 14 }: { cat?: BucketCat; size?: number }) {
  const I = (cat && BUCKET_ICON[cat]) || Sparkles;
  return <I size={size} strokeWidth={2} />;
}

export function Poster(props: { src?: string; title: string; kind: Cat; class?: string }) {
  const [state, setState] = useState<"loading" | "ok" | "error">(props.src ? "loading" : "error");
  const shownSrc = useRef(props.src);
  // Only reset when the picture really changes (a cached image can finish loading before effects run).
  useEffect(() => {
    if (shownSrc.current === props.src) return;
    shownSrc.current = props.src;
    setState(props.src ? "loading" : "error");
  }, [props.src]);
  return (
    <div class={cx("poster", props.class, state === "ok" && "is-loaded")}>
      {state !== "error" && props.src && (
        <img
          ref={(el) => {
            if (el && el.complete && el.naturalWidth > 0 && state === "loading") setState("ok");
          }}
          src={props.src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerpolicy="no-referrer"
          onLoad={() => setState("ok")}
          onError={() => setState("error")}
        />
      )}
      {state !== "ok" && (
        <div class="poster-fallback" style={{ "--ph": `${hue(props.title)}` }}>
          <b class="poster-letter">{[...props.title.trim()][0]?.toUpperCase() ?? "?"}</b>
          <KindIcon kind={props.kind} size={22} />
          <span>{props.title}</span>
        </div>
      )}
    </div>
  );
}

/** A stable warm tint per title, so placeholder posters don't all look the same. */
function hue(title: string) {
  let h = 0;
  for (const c of title) h = (h * 31 + c.charCodeAt(0)) % 360;
  return 20 + (h % 40);
}

export function RatingChip({ value, count, size = "md" }: { value: number | null; count?: number; size?: "sm" | "md" | "lg" }) {
  if (value === null) return null;
  const v = Math.round(value * 10) / 10;
  return (
    <span class={cx("rchip", `rchip--${size}`, v >= 10.95 && "is-woah")} style={{ "--rc": ratingColor(Math.round(v)) }}>
      {fmtRating(v)}
      {count !== undefined && count > 1 && <small>×{count}</small>}
    </span>
  );
}

export function timeAgo(ms: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: d > 300 ? "numeric" : undefined });
}

// ---------- tooltips ----------
interface TipState {
  text: string;
  x: number;
  y: number;
  side: "right" | "top" | "bottom";
}
let setTipGlobal: ((t: TipState | null) => void) | null = null;

export function tip(text: string, side: TipState["side"] = "top") {
  const show = (e: Event) => {
    if (matchMedia("(hover: none)").matches) return;
    if (e.type === "focus" && !(e.currentTarget as HTMLElement).matches(":focus-visible")) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (side === "right") setTipGlobal?.({ text, side, x: r.right + 12, y: r.top + r.height / 2 });
    else if (side === "bottom") setTipGlobal?.({ text, side, x: r.left + r.width / 2, y: r.bottom + 8 });
    else setTipGlobal?.({ text, side, x: r.left + r.width / 2, y: r.top - 8 });
  };
  const hide = () => setTipGlobal?.(null);
  return { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide, onPointerDown: hide, "aria-label": text };
}

export function clearTip() {
  setTipGlobal?.(null);
}

export function TooltipHost() {
  const [t, setT] = useState<TipState | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTipGlobal = setT;
    const hide = () => setT(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("pointerdown", hide, true);
    window.addEventListener("keydown", hide, true);
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      setTipGlobal = null;
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("keydown", hide, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, []);

  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!t || !el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const left = t.side === "right" ? t.x : t.x - w / 2;
    const top = t.side === "bottom" ? t.y : t.y - (t.side === "right" ? h / 2 : h);
    el.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(top, innerHeight - h - 8))}px`;
  }, [t]);

  if (!t) return null;
  return (
    <div
      ref={tipRef}
      class="tooltip"
      key={t.text + t.x + t.y}
    >
      {t.text}
    </div>
  );
}

// ---------- confetti ----------
export function confetti(x: number, y: number, count = 18) {
  if (reduceMotion()) return;
  const ink = document.documentElement?.dataset?.theme === "light" ? "#111113" : "#ffffff";
  const colors = ["#ffc53d", ink, "#ffd97a", "#ff9f43"];
  for (let i = 0; i < count; i++) {
    const p = document.createElement("i");
    p.className = "confetti";
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
    const dist = 50 + Math.random() * 70;
    p.style.left = x + "px";
    p.style.top = y + "px";
    p.style.background = colors[i % colors.length];
    p.style.setProperty("--dx", Math.cos(angle) * dist + "px");
    p.style.setProperty("--dy", Math.sin(angle) * dist - 30 + "px");
    p.style.setProperty("--r", Math.random() * 540 - 270 + "deg");
    document.body.appendChild(p);
    setTimeout(() => p.remove(), 900);
  }
}

export function centerOf(el: Element | null | undefined) {
  const r = el?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 };
}

// ---------- FLIP: smooth re-layout of keyed children ----------
export function useFlip(ref: RefObject<HTMLElement | null>, dep?: string) {
  const prev = useRef(new Map<string, { x: number; y: number }>());
  const lastDep = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (dep !== undefined && dep === lastDep.current) return;
    lastDep.current = dep;
    const el = ref.current;
    if (!el || reduceMotion()) {
      prev.current.clear();
      return;
    }
    const next = new Map<string, { x: number; y: number }>();
    const children = Array.from(el.children) as HTMLElement[];
    for (const child of children) {
      const id = child.dataset.flip;
      if (!id) continue;
      const pos = { x: child.offsetLeft, y: child.offsetTop };
      next.set(id, pos);
    }
    // Finish every layout read before the first animation writes styles.
    if (prev.current.size) for (const child of children) {
      const id = child.dataset.flip;
      if (!id) continue;
      const pos = next.get(id)!;
      const p = prev.current.get(id);
      if (p) {
        const dx = p.x - pos.x;
        const dy = p.y - pos.y;
        if (dx || dy)
          child.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
            duration: 360,
            easing: "cubic-bezier(.2,.8,.2,1)",
          });
      } else {
        child.animate([{ opacity: 0, transform: "scale(.9) translateY(8px)" }, { opacity: 1, transform: "none" }], {
          duration: 320,
          easing: "cubic-bezier(.34,1.4,.64,1)",
        });
      }
    }
    prev.current = next;
  });
}

/** Tracks an active child's offset rect and re-measures on container resize. */
export function useActiveRect(ref: RefObject<HTMLElement | null>, selector: string, deps: unknown[]) {
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return setRect(null);
    const measure = () => {
      const el = root.querySelector<HTMLElement>(selector);
      if (!el) return setRect(null);
      const left = el.offsetLeft, top = el.offsetTop, width = el.offsetWidth, height = el.offsetHeight;
      setRect((old) => old && left === old.left && top === old.top && width === old.width && height === old.height
        ? old : { left, top, width, height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
  }, deps);
  return rect;
}

/** Arrow keys move and select within a group of tabs or radio buttons. */
export function navigateChoices(e: KeyboardEvent) {
  if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return;
  const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
  if (!keys.includes(e.key)) return;
  const root = e.currentTarget as HTMLElement;
  const choices = [...root.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const i = choices.indexOf(e.target as HTMLButtonElement);
  if (i < 0) return;
  e.preventDefault();
  const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
  const next = e.key === "Home" ? 0 : e.key === "End" ? choices.length - 1 : (i + delta + choices.length) % choices.length;
  choices[next].focus();
  if (next !== i) choices[next].click();
}

export function DlgHead({ title, sub }: { title: string; sub?: ComponentChildren }) {
  return (
    <div class="dlg-head">
      <div>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      <button
        class="icon-btn"
        onClick={() => {
          sfx.close();
          closeModal();
        }}
        {...tip("Close")}
      >
        <X size={20} />
      </button>
    </div>
  );
}

export function Empty(props: { title: string; text?: string; children?: ComponentChildren; face?: "woah" | "sleepy" | "happy" }) {
  return (
    <div class="empty">
      <FaceMark mood={props.face ?? "woah"} />
      <h3>{props.title}</h3>
      {props.text && <p>{props.text}</p>}
      {props.children && <div class="empty-actions">{props.children}</div>}
    </div>
  );
}

/** Small static logo face for empty states. */
export function FaceMark({ mood = "woah", size = 72 }: { mood?: "woah" | "sleepy" | "happy"; size?: number }) {
  return (
    <svg class="facemark" viewBox="0 0 512 512" width={size} height={size} aria-hidden="true">
      <rect width="512" height="512" rx="150" fill="var(--accent)" />
      {mood === "sleepy" ? (
        <g stroke="#0b0b0d" stroke-width="30" stroke-linecap="round" fill="none">
          <path d="M150 236 q40 30 80 0" />
          <path d="M282 236 q40 30 80 0" />
          <path d="M226 360 h60" />
        </g>
      ) : mood === "happy" ? (
        <g fill="#0b0b0d">
          <ellipse cx="190" cy="226" rx="40" ry="60" />
          <ellipse cx="322" cy="226" rx="40" ry="60" />
          <path d="M196 338 q60 70 120 0 z" />
          <circle cx="204" cy="202" r="14" fill="#fff" />
          <circle cx="336" cy="202" r="14" fill="#fff" />
        </g>
      ) : (
        <g fill="#0b0b0d">
          <ellipse cx="190" cy="226" rx="40" ry="60" />
          <ellipse cx="322" cy="226" rx="40" ry="60" />
          <ellipse cx="256" cy="366" rx="27" ry="32" />
          <circle cx="204" cy="202" r="14" fill="#fff" />
          <circle cx="336" cy="202" r="14" fill="#fff" />
        </g>
      )}
    </svg>
  );
}

export function useNow(every = 30_000, active = true) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every, active]);
  return now;
}

export function isStandalone() {
  return matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}
