import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { h, type Component, type ComponentChildren, type FunctionComponent, type RefObject } from "preact";
import { BookImage, BookOpen, BookText, Film, Flag, Gamepad2, Mountain, Plane, Shapes, Target, Tv, Users, Utensils, Video, Sparkles, X } from "lucide-preact";
import { COLORS, colorOf, fmtRating, ratingColor, type BucketCat, type Cat } from "../core/model";
import { prettyHost } from "../core/match";
import { app, closeModal, toast, useApp } from "../core/store";
import type { Mood } from "../core/mascot";
import { sfx } from "../core/sfx";
import { Logo } from "./Logo";
import { burst, type Burst } from "./fx";

export const reduceMotion = () => !!app.get().settings.calm || typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Triggers a crisp one-shot icon animation on click/tap (respects Less motion). */
export function spiceIcon(el: Element | null) {
  if (!el || reduceMotion()) return;
  el.classList.remove("is-spiced");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("is-spiced");
  const clear = () => el.classList.remove("is-spiced");
  el.addEventListener("animationend", clear, { once: true });
}

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

/** Skips drawing a component when none of its props changed. */
export function pure<P extends object>(C: (props: P) => ComponentChildren) {
  function Pure(this: Component<P>, props: P) {
    this.shouldComponentUpdate = (next) => {
      const now = this.props as Record<string, unknown>;
      const then = next as Record<string, unknown>;
      for (const k in now) if (!(k in then)) return true;
      for (const k in then) if (now[k] !== then[k]) return true;
      return false;
    };
    return h(C as FunctionComponent<P>, props);
  }
  return Pure as unknown as FunctionComponent<P>;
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

export function Poster(props: { src?: string; title: string; kind: Cat; class?: string; sharp?: string }) {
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
      {state === "ok" && props.sharp && props.sharp !== props.src && (
        <img class="poster-sharp" key={props.sharp} src={props.sharp} alt="" decoding="async" referrerpolicy="no-referrer"
          onLoad={(e) => e.currentTarget.classList.add("is-in")} onError={(e) => e.currentTarget.remove()} />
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

const SHORT_DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const LONG_DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
export function timeAgo(ms: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return (d > 300 ? LONG_DATE : SHORT_DATE).format(ms);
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
    // A dialog that opens under a resting mouse isn't somebody pointing at a button.
    if (e.type === "mouseenter" && !(e as MouseEvent).movementX && !(e as MouseEvent).movementY) return;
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
export function confetti(x: number, y: number, count = 18, how?: Burst) {
  if (!reduceMotion()) burst(x, y, Math.round(count * 1.8), how);
}

/** A short buzz on phones that can (not iPhones). Follows the Sounds setting. */
export function buzz(pattern: number | number[]) {
  const s = app.get().settings;
  if (!s.sound || reduceMotion()) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Some browsers block it before the first tap.
  }
}

/** Counts up to a number when it first shows, and glides when it changes. */
export function CountUp({ to, digits = 0, ms = 900, delay = 0 }: { to: number; digits?: number; ms?: number; delay?: number }) {
  const [n, setN] = useState(() => (reduceMotion() ? to : 0));
  const now = useRef(n);
  useEffect(() => {
    const from = now.current;
    if (from === to) return;
    if (reduceMotion()) {
      now.current = to;
      setN(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now() + delay;
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      now.current = k === 1 ? to : from + (to - from) * (1 - Math.pow(1 - k, 4));
      setN(now.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  const end = to.toFixed(digits);
  return (
    <>
      <span aria-hidden="true">{n === to ? end : n.toFixed(digits)}</span>
      <span class="sr-only">{end}</span>
    </>
  );
}

/** A little label that floats up from a button, like "+1". */
export function floatUp(from: Element | null | undefined, text: string) {
  if (!from || reduceMotion()) return;
  const { x, y } = centerOf(from);
  const el = document.createElement("i");
  el.className = "float-up";
  el.textContent = text;
  el.style.left = x + "px";
  el.style.top = y + "px";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 800);
}

let reveals = 0;
/** Runs a change behind a circle that opens from (x, y). Browsers without view transitions just change. */
export function revealFrom(x: number, y: number, change: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> } };
  if (!doc.startViewTransition || reduceMotion()) return change();
  const root = document.documentElement;
  const id = ++reveals;
  root.classList.add("is-revealing");
  const t = doc.startViewTransition(change);
  t.ready
    .then(() => {
      const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] }, { duration: 520, easing: "cubic-bezier(.4,0,.2,1)", pseudoElement: "::view-transition-new(root)" });
    })
    .catch(() => {});
  t.finished.catch(() => {}).then(() => id === reveals && root.classList.remove("is-revealing"));
}

/** Posters lean toward the pointer. One listener on the grid, no re-renders. */
export function useTilt(ref: RefObject<HTMLElement | null>, dep: unknown) {
  const calm = useApp((s) => !!s.settings.calm);
  useEffect(() => {
    const el = ref.current;
    if (!el || reduceMotion() || !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let current: HTMLElement | null = null;
    let raf = 0;
    const clear = () => {
      cancelAnimationFrame(raf);
      current?.classList.remove("is-tilting");
      current = null;
    };
    const move = (e: PointerEvent) => {
      const next = (e.target as HTMLElement).closest<HTMLElement>(".card-poster");
      if (next !== current) {
        clear();
        current = next;
        current?.classList.add("is-tilting");
      }
      if (!current) return;
      const target = current;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = target.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const x = (e.clientX - r.left) / r.width - 0.5;
        const y = (e.clientY - r.top) / r.height - 0.5;
        target.style.setProperty("--ry", `${(x * 11).toFixed(2)}deg`);
        target.style.setProperty("--rx", `${(-y * 9).toFixed(2)}deg`);
        target.style.setProperty("--gx", `${((x + 0.5) * 100).toFixed(0)}%`);
        target.style.setProperty("--gy", `${((y + 0.5) * 100).toFixed(0)}%`);
      });
    };
    el.addEventListener("pointermove", move, { passive: true });
    el.addEventListener("pointerleave", clear);
    return () => {
      clear();
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", clear);
    };
  }, [dep, calm]);
}

export function centerOf(el: Element | null | undefined) {
  const r = el?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 };
}

// ---------- FLIP: smooth re-layout of keyed children ----------
function spots(el: HTMLElement) {
  const out = new Map<string, { x: number; y: number }>();
  for (const child of el.children as unknown as Iterable<HTMLElement>) {
    const id = child.dataset.flip;
    if (id) out.set(id, { x: child.offsetLeft, y: child.offsetTop });
  }
  return out;
}

/** `dep` names the current order. Nothing is measured until it changes. */
export function useFlip(ref: RefObject<HTMLElement | null>, dep: string, animate = true) {
  const last = useRef(dep);
  const before = useRef<ReturnType<typeof spots> | null>(null);
  // While drawing, the page still shows the old order, so this is the moment to look at it.
  if (dep !== last.current && !before.current && animate && ref.current && !reduceMotion()) before.current = spots(ref.current);
  useLayoutEffect(() => {
    if (dep === last.current) return;
    last.current = dep;
    const old = before.current;
    before.current = null;
    const el = ref.current;
    if (!animate || !el || !old?.size) return;
    // Finish every layout read before the first animation writes styles.
    const now = spots(el);
    const first = el.firstElementChild as HTMLElement | null;
    const shift = first ? first.getBoundingClientRect().top - first.offsetTop : 0;
    const near = (y: number) => y + shift > -400 && y + shift < innerHeight + 100;
    for (const child of [...el.children] as HTMLElement[]) {
      const pos = now.get(child.dataset.flip ?? "");
      if (!pos) continue;
      const p = old.get(child.dataset.flip!);
      // Nobody sees cards move far below the screen.
      if (!near(pos.y) && !(p && near(p.y))) continue;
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
  });
}

/** Long lists are drawn in pieces: enough for the screen first, the rest as you scroll near it. */
export function useWindow(total: number, step: number) {
  const list = useRef<HTMLDivElement>(null);
  const rest = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(step);
  const per = useRef(0);
  const shown = Math.min(total, limit);
  useEffect(() => {
    if (shown >= total || !rest.current) return;
    const root = rest.current.closest(".content");
    const io = new IntersectionObserver(([e]) => {
      const height = list.current?.offsetHeight ?? 0;
      if (!height || !rest.current) return;
      per.current = height / shown;
      rest.current.style.height = `${Math.round((total - shown) * per.current)}px`;
      if (!e.isIntersecting) return;
      // Dragging the scrollbar can land far below what is drawn, so catch up in one go.
      const missing = (root?.getBoundingClientRect().bottom ?? innerHeight) + AHEAD - e.boundingClientRect.top;
      setLimit(shown + Math.max(step, Math.ceil(missing / per.current)));
    }, { root, rootMargin: `0px 0px ${AHEAD}px 0px` });
    io.observe(rest.current);
    return () => io.disconnect();
  }, [shown, total]);
  const spacer = shown < total && <div ref={rest} class="list-rest" aria-hidden="true" style={{ height: `${Math.round((total - shown) * per.current)}px` }} />;
  return { list, shown, spacer };
}
const AHEAD = 900;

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

export function favicon(url: string) {
  return `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(prettyHost(url))}`;
}

export function ColorRow({ value, onChange }: { value: number; onChange: (c: number) => void }) {
  return (
    <div class="colors" role="radiogroup" aria-label="Color">
      {COLORS.map((c, i) => (
        <button
          type="button"
          key={c}
          role="radio"
          aria-checked={value === i}
          aria-label={`Color ${i + 1}`}
          class={cx("swatch", value === i && "is-on")}
          style={{ background: c }}
          onClick={() => {
            onChange(i);
            sfx.tap();
          }}
        />
      ))}
    </div>
  );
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

export function Empty(props: { title: string; text?: string; children?: ComponentChildren; face?: Mood }) {
  return (
    <div class="empty">
      <Logo size={84} mood={props.face ?? "curious"} pokeable class="facemark" />
      <h3>{props.title}</h3>
      {props.text && <p>{props.text}</p>}
      {props.children && <div class="empty-actions">{props.children}</div>}
    </div>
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
