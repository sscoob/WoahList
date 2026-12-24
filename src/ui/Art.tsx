// Big pictures: the wide backdrop behind a title, its logo, and the poster that flies between a card and its details.
import { useEffect, useLayoutEffect, useMemo, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { artOf, imdbOf } from "../core/art";
import type { Item } from "../core/crdt";
import { app, useApp } from "../core/store";
import { cx, reduceMotion } from "./common";

/** Pictures that already loaded (or don't exist), so switching back is instant and never asks twice. */
const known = new Map<string, boolean>();

function loadPicture(src: string, done: (ok: boolean) => void) {
  const seen = known.get(src);
  if (seen !== undefined) {
    done(seen);
    return () => {};
  }
  const img = new Image();
  img.referrerPolicy = "no-referrer";
  img.onload = () => {
    known.set(src, true);
    done(true);
  };
  img.onerror = () => {
    if (navigator.onLine) known.set(src, false);
    done(false);
  };
  img.src = src;
  return () => {
    img.onload = img.onerror = null;
  };
}

/** The big file is about 1 MB: only for big screens, and never when the browser asks to save data. */
function wantsBig() {
  const net = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return matchMedia("(min-width: 861px)").matches && !net?.saveData && !/2g|3g/.test(net?.effectiveType ?? "");
}

/** A wide picture that sharpens as it loads. Without one, the poster glows softly instead. */
export function Backdrop({ item, class: cls }: { item: Item; class?: string }) {
  const art = useMemo(() => artOf(item), [item.poster, item.src, item.url, item.bucket]);
  const [ready, setReady] = useState<{ small?: string; big?: string }>({});
  useLayoutEffect(() => {
    const offs: (() => void)[] = [];
    let live = true;
    setReady({});
    if (art.wideSmall) {
      offs.push(loadPicture(art.wideSmall, (ok) => {
        if (!live || !ok) return;
        setReady((r) => ({ ...r, small: art.wideSmall }));
        if (wantsBig()) offs.push(loadPicture(art.wide!, (big) => live && big && setReady((r) => ({ ...r, big: art.wide }))));
      }));
    }
    return () => {
      live = false;
      for (const off of offs) off();
    };
  }, [art]);
  return (
    <div class={cx("bd", cls)} aria-hidden="true">
      {item.poster && !ready.big && <img class="bd-poster" src={item.poster} alt="" referrerpolicy="no-referrer" decoding="async" />}
      {ready.small && !ready.big && <img class="bd-wide bd-wide--soft" src={ready.small} alt="" referrerpolicy="no-referrer" />}
      {ready.big && <img class="bd-wide" src={ready.big} alt="" referrerpolicy="no-referrer" />}
    </div>
  );
}

const logos = new Map<string, boolean>();
/** Some logos are nearly black. On dark art those can't be read, so the plain title stays. */
function readable(img: HTMLImageElement): boolean {
  try {
    const c = document.createElement("canvas");
    c.width = 80;
    c.height = 31;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let light = 0;
    let dark = 0;
    let solid = 0;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] / 255;
      if (a < 0.3) continue;
      solid += a;
      const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      light += a * l;
      if (l < 0.14) dark += a;
    }
    return solid > 20 && light / solid > 0.34 && dark / solid < 0.3;
  } catch {
    return false;
  }
}

/** The title as the studio drew it, when there is one. The words always stay for screen readers and search. */
export function TitleArt({ item, class: cls, as: Tag = "h2" }: { item: Item; class?: string; as?: "h2" | "h3" | "div" }) {
  const src = useMemo(() => artOf(item).logo, [item.poster, item.src, item.url, item.bucket]);
  const [, redraw] = useState(0);
  const ok = !!src && logos.get(src) === true;
  const settle = (good: boolean) => {
    logos.set(src!, good);
    redraw((n) => n + 1);
  };
  // The words stay until the drawing is really there and proven readable.
  return (
    <Tag class={cx("title-art", cls, ok && "has-logo")} title={ok ? item.title : undefined}>
      {src && logos.get(src) !== false && (
        <img key={src} src={src} alt="" crossorigin="anonymous" referrerpolicy="no-referrer" style={ok ? undefined : { display: "none" }}
          onLoad={(e) => !ok && settle(readable(e.currentTarget))} onError={() => navigator.onLine && settle(false)} />
      )}
      <span>{item.title}</span>
    </Tag>
  );
}

export const hasArt = (item: Item) => !item.bucket && (!!item.poster || !!imdbOf(item));

// ---------- the flying poster ----------
const FLY = { duration: 460, easing: "cubic-bezier(.22,1,.36,1)" };
let origin: { id: string; rect: DOMRect; poster: HTMLElement } | null = null;

const inView = (r: DOMRect) => r.width > 20 && r.bottom > 40 && r.top < innerHeight - 40 && r.right > 0 && r.left < innerWidth;

/** Call right before opening a title: remembers where its poster is now. */
export function flyFrom(el: Element | null | undefined, id: string) {
  const rect = el?.getBoundingClientRect();
  const poster = el?.querySelector<HTMLElement>(".poster");
  origin = rect && poster && inView(rect) ? { id, rect, poster } : null;
}

function fly(poster: HTMLElement, from: DOMRect, to: DOMRect, hide: HTMLElement[]) {
  const img = poster.querySelector("img");
  const el = document.createElement("div");
  el.className = "flyer";
  el.style.cssText = `left:${to.left}px;top:${to.top}px;width:${to.width}px;height:${to.height}px`;
  if (img?.src && poster.classList.contains("is-loaded")) {
    const copy = document.createElement("img");
    copy.referrerPolicy = "no-referrer";
    copy.src = img.src;
    copy.alt = "";
    el.append(copy);
  } else {
    const copy = poster.querySelector(".poster-fallback")?.cloneNode(true);
    if (copy) el.append(copy);
  }
  document.body.append(el);
  for (const h of hide) h.style.opacity = "0";
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const lean = Math.max(-7, Math.min(7, -dx / 60));
  const s = from.width / to.width;
  const run = el.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(${s})` },
      { transform: `translate(${dx * 0.35}px, ${dy * 0.35 - 14}px) scale(${s + (1 - s) * 0.7}) rotate(${lean}deg)`, offset: 0.4 },
      { transform: "none" },
    ],
    FLY,
  );
  const end = () => {
    el.remove();
    for (const h of hide) h.style.opacity = "";
  };
  run.onfinish = run.oncancel = end;
}

/** Flies the poster from its card into the open sheet, and back again when the sheet closes. */
export function useFlight(ref: RefObject<HTMLElement | null>, id: string) {
  const open = useApp((s) => s.modal?.type === "item");
  useLayoutEffect(() => {
    const from = origin?.id === id ? origin : null;
    origin = null;
    const box = ref.current;
    const modal = box?.closest<HTMLElement>(".modal");
    if (!from || !box || !modal || !box.animate || reduceMotion()) return;
    // Measure where it will end up, not where the opening dialog is right now.
    modal.style.animation = "none";
    box.style.animation = "none";
    const to = box.getBoundingClientRect();
    modal.style.animation = "";
    if (to.width) fly(from.poster, from.rect, to, [box]);
  }, []);
  useEffect(() => {
    if (open || app.get().modal || reduceMotion()) return;
    const box = ref.current;
    const sheet = box?.closest(".sheet")?.getBoundingClientRect();
    const card = document.querySelector<HTMLElement>(`.content [data-flip="${id}"] .card-poster`);
    if (!box?.animate || !card || !sheet) return;
    const from = box.getBoundingClientRect();
    const to = card.getBoundingClientRect();
    // Scrolled out of the sheet, or the card isn't on screen: just close.
    if (from.bottom > sheet.top + 30 && from.top < sheet.bottom && inView(to)) fly(box.querySelector<HTMLElement>(".poster") ?? box, from, to, [box, card]);
  }, [open]);
}
