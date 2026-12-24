import { useEffect, useRef, useState } from "preact/hooks";
import { Minus, Plus } from "lucide-preact";
import { RATING_MAX, RATING_MIN, ratingColor, ratingLabel } from "../core/model";
import { sfx } from "../core/sfx";
import { cheer, moodForRating } from "../core/mascot";
import { Logo } from "./Logo";
import { centerOf, confetti, cx } from "./common";

const SPAN = RATING_MAX - RATING_MIN;

/** -10 .. 11. Drag, click or use arrow keys. Commits on release. */
export function RatingSlider({ value, onCommit }: { value: number | null; onCommit: (v: number | null) => void }) {
  const [live, setLive] = useState<number | null>(value);
  const [dragging, setDragging] = useState(false);
  const [bump, setBump] = useState(0);
  const trackRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const numRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef(live);
  liveRef.current = live;

  useEffect(() => {
    if (!dragging) setLive(value);
  }, [value]);

  const fromX = (x: number) => {
    const r = trackRef.current!.getBoundingClientRect();
    const k = Math.min(1, Math.max(0, (x - r.left) / r.width));
    return Math.round(RATING_MIN + k * SPAN);
  };

  const set = (v: number) => {
    if (v === liveRef.current) return;
    liveRef.current = v;
    setLive(v);
    setBump((b) => b + 1);
    sfx.tick(v);
  };

  const commit = (v: number | null) => {
    if (v === value) return;
    onCommit(v);
    if (v === RATING_MAX) {
      sfx.woah();
      cheer("star", "woah");
      const c = centerOf(numRef.current);
      confetti(c.x, c.y, 26);
    } else if (v === RATING_MIN) {
      sfx.boo();
      cheer("shock", "crime");
    }
    else if (v !== null) sfx.success();
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || pointer.current !== null) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    pointer.current = e.pointerId;
    setDragging(true);
    set(fromX(e.clientX));
  };
  const onMove = (e: PointerEvent) => {
    if (pointer.current === e.pointerId) set(fromX(e.clientX));
  };
  const onUp = (e: PointerEvent) => {
    if (pointer.current !== e.pointerId) return;
    pointer.current = null;
    setDragging(false);
    set(fromX(e.clientX));
    commit(liveRef.current);
  };
  const cancel = (e: PointerEvent) => {
    if (pointer.current !== e.pointerId) return;
    pointer.current = null;
    setDragging(false);
    setLive(value);
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.key === "Backspace" || e.key === "Delete") && value !== null) {
      e.preventDefault();
      setLive(null);
      onCommit(null);
      sfx.unpop();
      return;
    }
    const cur = live ?? 0;
    let v: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") v = Math.min(RATING_MAX, cur + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") v = Math.max(RATING_MIN, cur - 1);
    else if (e.key === "Home") v = RATING_MIN;
    else if (e.key === "End") v = RATING_MAX;
    if (v === null) return;
    e.preventDefault();
    set(v);
    commit(v);
  };

  const jump = (v: number) => {
    set(v);
    commit(v);
  };
  const step = (delta: -1 | 1) => {
    const base = live === null ? (delta > 0 ? 5 : 4) : live + delta;
    jump(Math.max(RATING_MIN, Math.min(RATING_MAX, base)));
  };

  const pct = live === null ? null : ((live - RATING_MIN) / SPAN) * 100;
  const negFivePct = ((-5 - RATING_MIN) / SPAN) * 100;
  const zeroPct = (-RATING_MIN / SPAN) * 100;
  const fivePct = ((5 - RATING_MIN) / SPAN) * 100;
  const tenPct = ((10 - RATING_MIN) / SPAN) * 100;
  const color = live === null ? "var(--faint)" : ratingColor(live);

  return (
    <div class={cx("rate", live === RATING_MAX && "is-woah", live === RATING_MIN && "is-crime", live === null && "is-empty")}>
      <div class="rate-head">
        <Logo size={46} mood={moodForRating(live)} class="rate-face" />
        <div class="rate-num" ref={numRef} style={{ "--rc": color }}>
          <span key={bump} class="rate-val">
            {live === null ? "?" : live}
          </span>
          <small>/10</small>
        </div>
        <div class="rate-label" style={{ "--rc": color }} key={live === null ? "none" : ratingLabel(live)}>
          {live === null ? "Drag or tap to rate" : ratingLabel(live)}
        </div>
        <div class="rate-controls">
          <button
            type="button"
            class="rate-step"
            aria-label="Decrease rating"
            disabled={live !== null && live <= RATING_MIN}
            onClick={() => step(-1)}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            class="rate-step"
            aria-label="Increase rating"
            disabled={live !== null && live >= RATING_MAX}
            onClick={() => step(1)}
          >
            <Plus size={14} />
          </button>
          {value !== null && (
            <button
              type="button"
              class="link-btn rate-clear"
              onClick={() => {
                setLive(null);
                onCommit(null);
                sfx.unpop();
              }}
            >
              Clear
            </button>
          )}
        </div>
      </div>
      <div
        class={cx("rate-track", dragging && "is-dragging")}
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Your rating"
        aria-valuemin={RATING_MIN}
        aria-valuemax={RATING_MAX}
        aria-valuenow={live ?? 0}
        aria-valuetext={live === null ? "Not rated" : `${live} out of 10, ${ratingLabel(live)}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onKeyDown={onKey}
      >
        <div class="rate-rail">
          <span class="rate-mid" style={{ left: `${negFivePct}%` }} />
          <span class="rate-zero" style={{ left: `${zeroPct}%` }} />
          <span class="rate-mid" style={{ left: `${fivePct}%` }} />
          <span class="rate-ten" style={{ left: `${tenPct}%` }} />
          {pct !== null && (
            <span
              class="rate-fill"
              style={{
                left: `${Math.min(pct, zeroPct)}%`,
                width: `${Math.abs(pct - zeroPct)}%`,
                background: color,
              }}
            />
          )}
        </div>
        {pct !== null && <span class="rate-thumb" style={{ left: `${pct}%`, "--tc": color }} />}
      </div>
      <div class="rate-scale">
        <button type="button" onClick={() => jump(RATING_MIN)}>-10</button>
        <button type="button" class="rate-mid-label" style={{ left: `${negFivePct}%` }} onClick={() => jump(-5)}>-5</button>
        <button type="button" style={{ left: `${zeroPct}%` }} onClick={() => jump(0)}>0</button>
        <button type="button" class="rate-mid-label" style={{ left: `${fivePct}%` }} onClick={() => jump(5)}>5</button>
        <button type="button" class="rate-ten-label" style={{ left: `${tenPct}%` }} onClick={() => jump(10)}>10</button>
        <button type="button" class="rate-eleven" onClick={() => jump(RATING_MAX)}>11</button>
      </div>
    </div>
  );
}
