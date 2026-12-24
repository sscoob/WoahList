// Confetti on one shared canvas. The canvas only exists while something is flying.
interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  spin: number;
  a: number;
  flip: number;
  color: string;
  life: number;
  round: boolean;
}

const MAX_BITS = 260;
let bits: Bit[] = [];
let canvas: HTMLCanvasElement | null = null;
let raf = 0;
let last = 0;

function frame(now: number) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return stop();
  const dt = Math.min(0.04, (now - last) / 1000 || 0.016);
  last = now;
  const dpr = canvas.width / innerWidth;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  const drag = Math.pow(0.16, dt);
  bits = bits.filter((b) => (b.life -= dt) > 0 && b.y < innerHeight + 30);
  for (const b of bits) {
    b.vx = b.vx * drag + Math.sin(b.a * 1.7) * 14 * dt;
    b.vy = b.vy * drag + 620 * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.a += b.spin * dt;
    b.flip += b.spin * 1.4 * dt;
    ctx.save();
    ctx.globalAlpha = Math.min(1, b.life * 2.4);
    ctx.translate(b.x, b.y);
    ctx.rotate(b.a);
    ctx.scale(1, b.round ? 1 : Math.cos(b.flip));
    ctx.fillStyle = b.color;
    if (b.round) {
      ctx.beginPath();
      ctx.arc(0, 0, b.w / 2, 0, 7);
      ctx.fill();
    } else ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
    ctx.restore();
  }
  if (bits.length) raf = requestAnimationFrame(frame);
  else stop();
}

function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
  bits = [];
  canvas?.remove();
  canvas = null;
}

function start() {
  if (raf) return;
  canvas = document.createElement("canvas");
  canvas.className = "fx-canvas";
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  canvas.setAttribute("aria-hidden", "true");
  document.body.appendChild(canvas);
  last = performance.now();
  raf = requestAnimationFrame(frame);
}

export interface Burst {
  /** Pixels per second at the start. */
  power?: number;
  /** Middle direction in degrees (-90 is up) and how wide it sprays. */
  angle?: number;
  spread?: number;
}

export function burst(x: number, y: number, count: number, { power = 520, angle = -90, spread = 360 }: Burst = {}) {
  const ink = document.documentElement?.dataset?.theme === "light" ? "#111113" : "#ffffff";
  const colors = ["#ffc53d", "#ffc53d", ink, "#ffd97a"];
  for (let i = 0; i < count && bits.length < MAX_BITS; i++) {
    const dir = ((angle + (Math.random() - 0.5) * spread) * Math.PI) / 180;
    const v = power * (0.35 + Math.random() * 0.9);
    const size = 5 + Math.random() * 6;
    bits.push({
      x, y,
      vx: Math.cos(dir) * v,
      vy: Math.sin(dir) * v - 60,
      w: size,
      h: size * (0.5 + Math.random() * 0.9),
      spin: (Math.random() - 0.5) * 16,
      a: Math.random() * 6,
      flip: Math.random() * 6,
      color: colors[i % colors.length],
      life: 1.1 + Math.random() * 1.1,
      round: Math.random() < 0.22,
    });
  }
  start();
}
