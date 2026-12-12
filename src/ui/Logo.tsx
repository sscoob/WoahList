import { useEffect, useRef, useState } from "preact/hooks";
import { reduceMotion } from "./common";

/** The WoahList face. Blinks now and then; its eye shine follows the pointer. */
export function Logo({ size = 48, track = true, surprised = false }: { size?: number; track?: boolean; surprised?: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const [look, setLook] = useState({ x: 0, y: 0 });
  const [blink, setBlink] = useState(false);

  useEffect(() => {
    if (!track || reduceMotion()) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        const d = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, d / 400);
        setLook({ x: (dx / d) * 16 * k, y: (dy / d) * 22 * k });
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
    };
  }, [track]);

  useEffect(() => {
    if (reduceMotion()) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    let t2: ReturnType<typeof setTimeout> | undefined;
    const loop = () => {
      t = setTimeout(() => {
        setBlink(true);
        t2 = setTimeout(() => setBlink(false), 140);
        loop();
      }, 2500 + Math.random() * 4500);
    };
    loop();
    return () => {
      clearTimeout(t);
      clearTimeout(t2);
    };
  }, []);

  const eyeRy = surprised ? 66 : 60;
  return (
    <svg ref={ref} class="logo" viewBox="0 0 512 512" width={size} height={size} aria-hidden="true">
      <rect width="512" height="512" rx="150" fill="var(--accent)" />
      <g class="logo-eyes" style={{ transform: blink ? "scaleY(0.1)" : "none" }}>
        <ellipse cx="190" cy="226" rx="40" ry={eyeRy} fill="#0b0b0d" />
        <ellipse cx="322" cy="226" rx="40" ry={eyeRy} fill="#0b0b0d" />
        <g style={{ transform: `translate(${look.x}px, ${look.y}px)`, transition: "transform .18s ease-out" }}>
          <circle cx="204" cy="202" r="14" fill="#fff" />
          <circle cx="336" cy="202" r="14" fill="#fff" />
        </g>
      </g>
      <ellipse class="logo-mouth" cx="256" cy="366" rx={surprised ? 32 : 27} ry={surprised ? 40 : 32} fill="#0b0b0d" />
    </svg>
  );
}
