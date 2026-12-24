// "Pick one": a wheel of posters that slows down and stops on the winner. Friends can watch the same spin.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Dices, Info, Play, X } from "lucide-preact";
import { closeModal, openModal, toast, useApp } from "../core/store";
import { getRoom } from "../core/engine";
import { pickIndex } from "../core/board";
import { catOf, CAT_LABEL, SHELF_STATUS_INFO } from "../core/model";
import { REEL_STOP, reelStrip, startSpin, type Spin } from "../core/spin";
import type { Item } from "../core/crdt";
import { react } from "../core/mascot";
import { sfx } from "../core/sfx";
import { artOf } from "../core/art";
import { Backdrop, TitleArt } from "./Art";
import { moveItem } from "./Board";
import { Logo } from "./Logo";
import { burst } from "./fx";
import { BucketIcon, Poster, buzz, cx, reduceMotion, tip } from "./common";

const SPIN_MS = 4300;
/** Fast at first, then a long, slow end where the last posters creep by. */
const ease = (k: number) => 1 - Math.pow(1 - k, 3.6);

export function Reel({ spin }: { spin: Spin }) {
  const tag = useApp((s) => s.active)!;
  const view = useApp((s) => s.views[tag]);
  const [done, setDone] = useState(() => reduceMotion());
  const strip = useMemo(() => reelStrip(spin.ids, spin.win, spin.seed).map((id) => view?.byId.get(id)), [spin.seed]);
  const wheel = useRef<HTMLDivElement>(null);
  const skip = useRef<() => void>(() => {});
  const main = useRef<HTMLButtonElement>(null);
  const winner = view?.byId.get(spin.win);

  useEffect(() => {
    if (done) return;
    const el = wheel.current;
    if (!el) return;
    const tiles = [...el.children] as HTMLElement[];
    // The seed also decides how far off-centre it stops, so it never lands like a machine.
    const slack = ((spin.seed % 1000) / 1000 - 0.5) * 0.56;
    const target = REEL_STOP + slack;
    let raf = 0;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let shown = -1;
    const t0 = performance.now();
    const place = (pos: number) => {
      const step = tiles[0].offsetWidth * 1.04;
      for (let i = 0; i < tiles.length; i++) {
        const d = i - pos;
        const near = Math.abs(d);
        const tile = tiles[i];
        if (near > 5.5) {
          if (tile.style.visibility !== "hidden") tile.style.visibility = "hidden";
          continue;
        }
        tile.style.visibility = "visible";
        tile.style.transform = `translate3d(${(d * step * (1 - near * 0.03)).toFixed(1)}px, 0, ${(-near * near * 24).toFixed(1)}px) rotateY(${(-d * 12).toFixed(2)}deg)`;
        tile.style.setProperty("--shade", Math.min(1, near * 0.2).toFixed(3));
        tile.style.zIndex = String(20 - Math.round(near * 2));
      }
      const now = Math.round(pos);
      if (now !== shown) {
        shown = now;
        sfx.tick(-4 + (pos / target) * 12);
      }
    };
    const finish = () => {
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      skip.current = () => {};
      setDone(true);
    };
    const frame = (t: number) => {
      const k = Math.min(1, (t - t0) / SPIN_MS);
      place(ease(k) * target);
      if (k < 1) raf = requestAnimationFrame(frame);
      else settle = setTimeout(finish, 260);
    };
    react("curious", undefined, SPIN_MS);
    place(0);
    raf = requestAnimationFrame(frame);
    skip.current = finish;
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(settle);
    };
  }, []);

  useEffect(() => {
    if (!done || !winner) return;
    sfx.reveal();
    react("star");
    buzz([20, 30, 60]);
    if (!reduceMotion()) burst(innerWidth / 2, innerHeight * 0.4, 60, { power: 820 });
    main.current?.focus({ preventScroll: true });
  }, [done]);

  if (!view || !winner) {
    return (
      <div class="reel reel--gone">
        <p>That title isn't in the list anymore.</p>
        <button class="btn" onClick={closeModal}>Close</button>
      </div>
    );
  }

  const again = () => {
    const pool = (spin.all ?? spin.ids).filter((id) => {
      const i = getRoom(tag)?.byId.get(id);
      return i && i.status.st === winner.status.st;
    });
    if (pool.length < 2) return toast("Only one title left to pick from.");
    startSpin(tag, spin.shelf, pool, pool[pickIndex(pool.length, pool.indexOf(spin.win), Math.random())]);
  };
  const info = SHELF_STATUS_INFO[spin.shelf];
  const begun = winner.status.st === "watching" || winner.status.st === "done";

  return (
    <div class={cx("reel", done && "is-done")} onClick={() => skip.current()}>
      {done && <Backdrop item={winner} class="reel-bg" />}
      <button class="icon-btn full-close" onClick={() => { sfx.close(); closeModal(); }} {...tip("Close", "bottom")}>
        <X size={22} />
      </button>
      <h2 class="reel-head">{done ? (spin.shelf === "watch" ? "Tonight's pick" : spin.shelf === "read" ? "Your next read" : "Your next adventure") : spin.by ? `${spin.by} is spinning…` : "Spinning…"}</h2>
      {!done ? (
        <div class="reel-stage">
          <div class="reel-face"><Logo size={76} mood="curious" track={false} /></div>
          <div class="reel-wheel" ref={wheel}>
            {strip.map((item, i) => <Tile key={i} item={item} />)}
          </div>
          <i class="reel-frame" />
        </div>
      ) : (
        <div class="reel-win">
          <div class="reel-poster">
            {spin.shelf === "bucket"
              ? <div class="reel-goal"><BucketIcon cat={winner.bcat} size={64} /></div>
              : <Poster src={winner.poster} sharp={artOf(winner).poster} title={winner.title} kind={catOf(winner)} />}
            <div class="reel-face"><Logo size={76} mood="star" track={false} /></div>
          </div>
          <TitleArt item={winner} class="reel-title" as="div" />
          <p class="reel-meta">{[spin.shelf === "bucket" ? winner.sub : CAT_LABEL[catOf(winner)], winner.year].filter(Boolean).join(" · ")}</p>
          <div class="reel-acts">
            {!begun && (
              <button class="btn btn--primary btn--lg" ref={main} onClick={(e) => {
                e.stopPropagation();
                moveItem(tag, winner, "watching", e.currentTarget);
                sfx.success();
                toast(`${winner.title} is in ${info.watching.label}`, { kind: "ok" });
                closeModal();
              }}>
                <Play size={18} /> {spin.shelf === "bucket" ? "Let's do it" : spin.shelf === "read" ? "Let's read it" : "Let's watch it"}
              </button>
            )}
            <button class="btn btn--lg" onClick={(e) => { e.stopPropagation(); again(); }}>
              <Dices size={18} /> Spin again
            </button>
            <button class="btn btn--lg" onClick={(e) => {
              e.stopPropagation();
              sfx.open();
              openModal({ type: "item", id: winner.id, ids: spin.all ?? spin.ids });
            }}>
              <Info size={18} /> Details
            </button>
          </div>
          <span class="sr-only" role="status">Picked {winner.title}</span>
        </div>
      )}
      {!done && <p class="reel-hint">Tap to skip</p>}
    </div>
  );
}

function Tile({ item }: { item: Item | undefined }) {
  return (
    <div class="reel-tile">
      {item && (item.bucket
        ? <div class="reel-goal"><BucketIcon cat={item.bcat} size={34} /><span>{item.title}</span></div>
        : <Poster src={item.poster} title={item.title} kind={catOf(item)} />)}
    </div>
  );
}
