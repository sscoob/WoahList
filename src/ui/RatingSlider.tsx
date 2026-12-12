import { useEffect, useRef, useState } from "preact/hooks";
import { RATING_MAX, RATING_MIN, ratingColor, ratingLabel } from "../core/model";
import { sfx } from "../core/sfx";
import { centerOf, confetti, cx } from "./common";

const SPAN = RATING_MAX - RATING_MIN;

/** -10 .. 11. Drag, click or use arrow keys. Commits on release. */
export function RatingSlider({ value, onCommit }: { value: number | null; onCommit: (v: number | null) => void }) {
  const [live, setLive] = useState<number | null>(value);
  const [dragging, setDragging] = useState(false);
  const [bump, setBump] = useState(0);
  const trackRef = useRef<HTMLDivElement>(null);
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
    setLive(v);
    setBump((b) => b + 1);
    sfx.tick(v);
  };

  const commit = (v: number | null) => {
    if (v === value) return;
    onCommit(v);
    if (v === RATING_MAX) {
      sfx.woah();
      const c = centerOf(numRef.current);
      confetti(c.x, c.y, 26);
    } else if (v === RATING_MIN) sfx.boo();
    else if (v !== null) sfx.success();
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragging(true);
    set(fromX(e.clientX));
  };
  const onMove = (e: PointerEvent) => {
    if (dragging) set(fromX(e.clientX));
  };
  const onUp = () => {
    if (!dragging) return;
    setDragging(false);
    commit(liveRef.current);
  };
  const onKey = (e: KeyboardEvent) => {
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

  const pct = live === null ? null : ((live - RATING_MIN) / SPAN) * 100;
  const zeroPct = (-RATING_MIN / SPAN) * 100;
  const tenPct = ((10 - RATING_MIN) / SPAN) * 100;
  const color = live === null ? "var(--faint)" : ratingColor(live);

  return (
    <div class={cx("rate", live === RATING_MAX && "is-woah", live === RATING_MIN && "is-crime", live === null && "is-empty")}>
      <div class="rate-head">
        <div class="rate-num" ref={numRef} style={{ color }}>
          <span key={bump} class="rate-val">
            {live === null ? "?" : live}
          </span>
          <small>/10</small>
        </div>
        <div class="rate-label" style={{ color }} key={live === null ? "none" : ratingLabel(live)}>
          {live === null ? "Drag or tap to rate" : ratingLabel(live)}
        </div>
        {value !== null && (
          <button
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
      <div
        class={cx("rate-track", dragging && "is-dragging")}
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Your rating"
        aria-valuemin={RATING_MIN}
        aria-valuemax={RATING_MAX}
        aria-valuenow={live ?? undefined}
        aria-valuetext={live === null ? "Not rated" : `${live} out of 10, ${ratingLabel(live)}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
      >
        <div class="rate-rail">
          <span class="rate-zero" style={{ left: `${zeroPct}%` }} />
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
        <span>-10</span>
        <span style={{ left: `${zeroPct}%` }}>0</span>
        <span style={{ left: `${tenPct}%` }}>10</span>
        <span class="rate-eleven">11</span>
      </div>
    </div>
  );
}
