// The frame around every dialog: opening, closing, focus, swipe. The insides come from Dialogs.tsx.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { closeModal, useApp, type Modal } from "../core/store";
import { sfx } from "../core/sfx";
import { extras, extrasFailed, loadExtras } from "./lazy";
import { cx } from "./common";

function modalKey(m: Modal): string {
  switch (m.type) {
    case "item":
      return "item:" + m.id;
    case "reel":
      return "reel:" + m.seed;
    case "add":
      return "add:" + (m.query ?? "");
    case "join":
      return "join:" + (m.code ?? "");
    case "reset":
      return m.done ? "reset:done" : "reset";
    case "site":
      return "site:" + (m.id ?? "new");
    default:
      return m.type;
  }
}

export function ModalHost() {
  const modal = useApp((s) => s.modal);
  const [shown, setShown] = useState<Modal | null>(modal);
  const [closing, setClosing] = useState(false);
  const [dragY, setDragY] = useState(0);
  const modalRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const swipeRef = useRef<{ x: number; y: number; active: boolean } | null>(null);

  useLayoutEffect(() => {
    if (modal && !shown) opener.current = document.activeElement as HTMLElement;
    if (!modal && !shown) {
      const target = opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>(".content");
      target?.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [modal, shown]);

  useLayoutEffect(() => {
    const root = modalRef.current;
    if (!root || !shown || root.contains(document.activeElement)) return;
    (root.querySelector<HTMLElement>("[autofocus]") ?? root).focus({ preventScroll: true });
  }, [shown]);

  useEffect(() => {
    if (modal) {
      const open = () => {
        setShown(modal);
        setClosing(false);
        setDragY(0);
      };
      // Usually there already. Only a dialog in the very first second waits for its code.
      if (extras.now) return open();
      let live = true;
      loadExtras().then(
        () => live && open(),
        () => {
          if (!live) return;
          extrasFailed();
          closeModal();
        },
      );
      return () => void (live = false);
    }
    if (!shown) return;
    setClosing(true);
    const t = setTimeout(() => {
      setShown(null);
      setClosing(false);
      setDragY(0);
    }, 200);
    return () => clearTimeout(t);
  }, [modal]);

  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => {
      const root = modalRef.current;
      if (e.key === "Tab" && root) {
        const stops = [...root.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href], [tabindex]")]
          .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
        const first = stops[0] ?? root;
        const last = stops.at(-1) ?? root;
        const active = document.activeElement;
        if (!root.contains(active) || active === root || active === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        sfx.close();
        closeModal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [!!modal]);

  if (!shown) return null;
  const Body = extras.now?.DialogBody;
  const full = shown.type === "reel" || shown.type === "recap";
  const size = full ? "full" : shown.type === "item" ? "lg" : shown.type === "add" ? "add" : shown.type === "jump" ? "jump" : "md";

  const onTouchStart = (e: TouchEvent) => {
    swipeRef.current = null;
    if (window.innerWidth > 860 || e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(".rate-track, input, textarea, select")) return;
    const scroller = modalRef.current?.querySelector<HTMLElement>(".sheet, .dlg, .add-list");
    if (scroller && scroller.scrollTop > 4) return;
    swipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, active: false };
  };
  const onTouchMove = (e: TouchEvent) => {
    const s = swipeRef.current;
    if (!s || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - s.y;
    if (!s.active && (dy < -10 || Math.abs(e.touches[0].clientX - s.x) > 10)) {
      swipeRef.current = null;
      return;
    }
    if (dy > 10) {
      s.active = true;
      setDragY(Math.min(dy * 0.85, 260));
    } else if (s.active) {
      setDragY(0);
    }
  };
  const onTouchEnd = () => {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s?.active) return;
    if (dragY > 85) {
      sfx.close();
      closeModal();
    } else setDragY(0);
  };

  return (
    <div class={cx("modal-root", closing && "is-closing")}>
      <div
        class="modal-backdrop"
        onClick={() => {
          sfx.close();
          closeModal();
        }}
      />
      <div
        ref={modalRef}
        class={cx(`modal modal--${size}`, dragY > 0 && "is-swiping")}
        style={dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined}
        role="dialog"
        tabIndex={-1}
        aria-label={shown.type === "item" ? "Title details" : shown.type === "add" ? "Add titles" : shown.type === "jump" ? "Quick jump" : shown.type === "reel" ? "Random pick" : shown.type === "recap" ? "Year recap" : "WoahList"}
        aria-modal="true"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => { swipeRef.current = null; setDragY(0); }}
      >
        {!full && <div class="sheet-handle" aria-hidden="true" />}
        <div class="modal-inner" key={modalKey(shown)}>
          {Body && <Body m={shown} />}
        </div>
      </div>
    </div>
  );
}
