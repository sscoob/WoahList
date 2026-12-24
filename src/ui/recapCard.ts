// Draws the recap as one tall picture to save or share. Everything happens on this device.
import type { Recap } from "../core/recap";
import type { Item, RoomView } from "../core/crdt";
import { artOf } from "../core/art";
import { fmtRating } from "../core/model";

const W = 1080;
const H = 1620;
const PAD = 72;
const FONT = '"Inter Variable", "Segoe UI", system-ui, sans-serif';
const AMBER = "#ffc53d";

async function picture(url: string | undefined): Promise<ImageBitmap | null> {
  if (!url) return null;
  try {
    // "reload" skips a copy that was saved without permission to draw it.
    const res = await fetch(url, { mode: "cors", cache: "reload", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8000) });
    return res.ok ? await createImageBitmap(await res.blob()) : null;
  } catch {
    return null;
  }
}

function cover(ctx: CanvasRenderingContext2D, img: ImageBitmap, x: number, y: number, w: number, h: number) {
  const k = Math.max(w / img.width, h / img.height);
  const sw = w / k;
  const sh = h / k;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

/** Cuts text with "…" so long titles never run off the picture. */
export function fit(measure: (s: string) => number, text: string, max: number): string {
  if (measure(text) <= max) return text;
  const chars = [...text];
  while (chars.length > 1 && measure(chars.join("").trimEnd() + "…") > max) chars.pop();
  return chars.join("").trimEnd() + "…";
}

export async function drawRecap(recap: Recap, view: RoomView, name: string): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  const text = (s: string, x: number, y: number, size: number, weight: number, color: string, max = W - x - PAD, align: CanvasTextAlign = "left") => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(fit((t) => ctx.measureText(t).width, s, max), x, y);
  };
  const box = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  };

  const top = recap.items.filter((i): i is Item & { avg: number } => i.avg !== null).sort((a, b) => b.avg - a.avg);
  const shown = [...top, ...recap.items.filter((i) => i.avg === null)].filter((i) => !i.bucket).slice(0, 4);
  await document.fonts?.ready;
  // Wide pictures may be drawn; the poster host doesn't always allow it, so posters are the backup.
  const wide = async (i: Item | undefined, big: boolean) => {
    if (!i) return null;
    const art = artOf(i);
    return (big ? await picture(art.wide) : null) ?? (await picture(art.wideSmall)) ?? (await picture(art.poster));
  };
  const [hero, icon, ...rest] = await Promise.all([
    wide(shown[0], true),
    picture(`${import.meta.env.BASE_URL}icons/icon-192.png`),
    ...shown.slice(1).map((i) => wide(i, false)),
  ]);

  ctx.fillStyle = "#0b0b0d";
  ctx.fillRect(0, 0, W, H);
  const HERO = 640;
  if (hero) {
    cover(ctx, hero, 0, 0, W, HERO);
    for (const [from, to, y0, y1] of [["rgba(11,11,13,.72)", "rgba(11,11,13,0)", 0, 260], ["rgba(11,11,13,0)", "#0b0b0d", 220, HERO]] as const) {
      const fade = ctx.createLinearGradient(0, y0, 0, y1);
      fade.addColorStop(0, from);
      fade.addColorStop(1, to);
      ctx.fillStyle = fade;
      ctx.fillRect(0, y0, W, y1 - y0 + 1);
    }
  }
  text(name, PAD, 132, 56, 800, "#ffffff");
  text(String(recap.year), PAD - 12, HERO - 20, 330, 900, AMBER, W);

  const gap = 18;
  const pw = (W - PAD * 2 - gap * 2) / 3;
  const ph = (pw * 9) / 16;
  const row = HERO + 36;
  rest.forEach((pic, i) => {
    const x = PAD + i * (pw + gap);
    ctx.save();
    box(x, row, pw, ph, 18);
    ctx.clip();
    ctx.fillStyle = "#1c1c20";
    ctx.fillRect(x, row, pw, ph);
    if (pic) cover(ctx, pic, x, row, pw, ph);
    else text(shown[i + 1].title, x + 20, row + ph / 2 + 10, 28, 750, "#ffffff", pw - 40);
    ctx.restore();
  });

  let y = row + (rest.length ? ph + 130 : 100);
  text(String(recap.items.length), PAD, y, 130, 900, "#ffffff", 400);
  const nw = ctx.measureText(String(recap.items.length)).width;
  text("things finished", PAD + nw + 28, y - 48, 40, 700, "#ffffff");
  text("together", PAD + nw + 28, y, 40, 700, "#a1a1aa");

  y += 60;
  const line = (label: string, value: string, score?: number) => {
    ctx.fillStyle = "rgba(255,255,255,.12)";
    ctx.fillRect(PAD, y, W - PAD * 2, 2);
    text(label, PAD, y + 62, 34, 550, "#a1a1aa", 260);
    const s = score === undefined ? "" : fmtRating(Math.round(score * 10) / 10);
    text(value, PAD + 270, y + 62, 38, 750, "#ffffff", W - PAD * 2 - 270 - (s ? 130 : 0));
    if (s) text(s, W - PAD, y + 62, 42, 850, score! < 0 ? "#ff98a4" : AMBER, 130, "right");
    y += 98;
  };
  for (const s of recap.scenes) {
    if (s.kind === "best") line("Favorite", s.item.title, s.item.avg!);
    if (s.kind === "worst") line("Flop", s.item.title, s.item.avg!);
    if (s.kind === "fight") line("Big fight", s.item.title);
    if (s.kind === "match") line("Best match", `${s.match.a.name} & ${s.match.b.name}, ${s.match.pct}%`);
  }

  if (icon) ctx.drawImage(icon, PAD, H - PAD - 64, 64, 64);
  text("WoahList", PAD + (icon ? 84 : 0), H - PAD - 18, 38, 800, "#ffffff");
  const people = view.members.filter((m) => !m.left).length;
  text(`${people} ${people === 1 ? "person" : "friends"}`, W - PAD, H - PAD - 18, 32, 600, "#a1a1aa", 400, "right");

  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("no picture"))), "image/png"));
}
