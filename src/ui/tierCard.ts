// Renders the current Tier List as a crisp dark PNG ready to save or drop into Discord.
import type { TierKey, TierListData, TierEntry } from "../core/tiers";
import { artOf } from "../core/art";
import { fmtRating } from "../core/model";
import { fit } from "./recapCard";

const W = 1200;
const PAD = 56;
const BADGE_W = 104;
const ROW_PAD = 14;
const TILE_GAP = 10;
const COLS = 8;
const MAX_PER_TIER = 24;
const FONT = '"Inter Variable", "Segoe UI", system-ui, sans-serif';
const AMBER = "#ffc53d";

const TIER_STYLE: Record<TierKey, { bg: string; fg: string; sub: string; border: string }> = {
  woah: { bg: AMBER, fg: "#111113", sub: "rgba(17,17,19,.68)", border: AMBER },
  s: { bg: "rgba(255,197,61,.16)", fg: AMBER, sub: "rgba(255,197,61,.78)", border: "rgba(255,197,61,.45)" },
  a: { bg: "rgba(255,255,255,.10)", fg: "#ffffff", sub: "rgba(255,255,255,.65)", border: "rgba(255,255,255,.18)" },
  b: { bg: "rgba(255,255,255,.065)", fg: "#e4e4e7", sub: "rgba(255,255,255,.55)", border: "rgba(255,255,255,.12)" },
  c: { bg: "rgba(255,255,255,.04)", fg: "#b4b4be", sub: "rgba(255,255,255,.45)", border: "rgba(255,255,255,.1)" },
  d: { bg: "rgba(255,255,255,.03)", fg: "#8f8f9b", sub: "rgba(255,255,255,.4)", border: "rgba(255,255,255,.09)" },
  f: { bg: "rgba(255,92,110,.15)", fg: "#ff98a4", sub: "rgba(255,152,164,.75)", border: "rgba(255,92,110,.38)" },
};

async function loadBitmap(url: string | undefined): Promise<ImageBitmap | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { mode: "cors", cache: "reload", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(7000) });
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

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width <= maxW) {
      line = test;
    } else {
      if (line) lines.push(line);
      line = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines) {
    const joined = words.join(" ");
    const used = lines.join(" ");
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = fit((t) => ctx.measureText(t).width, used.length < joined.length ? last + "…" : last, maxW);
  }
  return lines;
}

function tileHue(title: string) {
  let h = 0;
  for (const c of title) h = (h * 31 + c.charCodeAt(0)) % 360;
  return 20 + (h % 40);
}

export interface DrawTierOptions {
  listName: string;
  subtitle: string;
}

export async function drawTierCard(data: TierListData, opts: DrawTierOptions): Promise<Blob> {
  const contentW = W - PAD * 2;
  const gridW = contentW - BADGE_W - ROW_PAD * 3;
  const tileW = Math.floor((gridW - TILE_GAP * (COLS - 1)) / COLS);
  const tileH = Math.round(tileW * 1.46);
  const rowGap = 14;
  const headerH = 148;
  const footerH = 92;

  const rowLayouts = data.rows.map((row) => {
    const overflow = Math.max(0, row.items.length - MAX_PER_TIER);
    const shown = overflow > 0 ? row.items.slice(0, MAX_PER_TIER - 1) : row.items;
    const count = shown.length + (overflow > 0 ? 1 : 0);
    const lines = Math.max(1, Math.ceil(count / COLS));
    const h = ROW_PAD * 2 + lines * tileH + (lines - 1) * TILE_GAP;
    return { row, shown, overflow, h };
  });

  const bodyH = rowLayouts.reduce((n, r) => n + r.h, 0) + Math.max(0, rowLayouts.length - 1) * rowGap;
  const H = headerH + bodyH + footerH;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");

  await document.fonts?.ready;

  // Fetch CORS-safe artwork in parallel (skip metahub poster/small; artOf upgrades it to poster/medium).
  const uniqueEntries: TierEntry[] = rowLayouts.flatMap((r) => r.shown);
  const [icon, ...pics] = await Promise.all([
    loadBitmap(`${import.meta.env.BASE_URL}icons/icon-192.png`),
    ...uniqueEntries.map(async (e) => {
      if (e.item.bucket) return null;
      const art = artOf(e.item);
      const safePoster = art.poster && !art.poster.includes("images.metahub.space/poster/small/") ? art.poster : undefined;
      return (await loadBitmap(safePoster)) ?? (await loadBitmap(art.wideSmall));
    }),
  ]);
  const picMap = new Map<string, ImageBitmap | null>();
  uniqueEntries.forEach((e, i) => picMap.set(e.item.id, pics[i] ?? null));

  const round = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  };

  // Background
  ctx.fillStyle = "#0b0b0d";
  ctx.fillRect(0, 0, W, H);

  // Subtle top amber vignette
  const glow = ctx.createRadialGradient(W * 0.5, 0, 20, W * 0.5, 0, 320);
  glow.addColorStop(0, "rgba(255, 197, 61, 0.12)");
  glow.addColorStop(1, "rgba(255, 197, 61, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 340);

  // Header
  const iconSize = 48;
  if (icon) ctx.drawImage(icon, PAD, 44, iconSize, iconSize);
  const titleX = PAD + (icon ? iconSize + 18 : 0);
  ctx.font = `850 38px ${FONT}`;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.fillText(fit((t) => ctx.measureText(t).width, opts.listName, W - titleX - PAD - 170), titleX, 74);

  ctx.font = `600 20px ${FONT}`;
  ctx.fillStyle = "#a1a1aa";
  ctx.fillText(fit((t) => ctx.measureText(t).width, opts.subtitle, W - titleX - PAD - 170), titleX, 106);

  ctx.font = `850 18px ${FONT}`;
  ctx.fillStyle = AMBER;
  ctx.textAlign = "right";
  ctx.fillText("TIER LIST", W - PAD, 76);

  // Rows
  let y = headerH;
  for (const layout of rowLayouts) {
    const { row, shown, overflow, h } = layout;
    const style = TIER_STYLE[row.tier.key];

    // Row shell
    round(PAD, y, contentW, h, 18);
    ctx.fillStyle = "#141418";
    ctx.fill();
    ctx.strokeStyle = row.tier.key === "woah" ? "rgba(255, 197, 61, 0.35)" : "rgba(255, 255, 255, 0.09)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Tier label badge
    const bx = PAD + ROW_PAD;
    const by = y + ROW_PAD;
    const bh = h - ROW_PAD * 2;
    round(bx, by, BADGE_W, bh, 12);
    ctx.fillStyle = style.bg;
    ctx.fill();
    ctx.strokeStyle = style.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = style.fg;
    ctx.font = `900 ${row.tier.key === "woah" ? 24 : 38}px ${FONT}`;
    ctx.fillText(row.tier.label, bx + BADGE_W / 2, by + bh / 2 + 4);
    ctx.fillStyle = style.sub;
    ctx.font = `650 13px ${FONT}`;
    ctx.fillText(row.tier.range, bx + BADGE_W / 2, by + bh / 2 + 26);

    // Tiles
    const startX = bx + BADGE_W + ROW_PAD;
    shown.forEach((entry, idx) => {
      const col = idx % COLS;
      const rIdx = Math.floor(idx / COLS);
      const tx = startX + col * (tileW + TILE_GAP);
      const ty = by + rIdx * (tileH + TILE_GAP);
      const pic = picMap.get(entry.item.id) ?? null;

      ctx.save();
      round(tx, ty, tileW, tileH, 10);
      ctx.clip();

      if (pic) {
        cover(ctx, pic, tx, ty, tileW, tileH);
        const shade = ctx.createLinearGradient(0, ty + tileH * 0.55, 0, ty + tileH);
        shade.addColorStop(0, "rgba(0,0,0,0)");
        shade.addColorStop(1, "rgba(0,0,0,0.78)");
        ctx.fillStyle = shade;
        ctx.fillRect(tx, ty + tileH * 0.55, tileW, tileH * 0.45);
      } else {
        const bg = ctx.createLinearGradient(tx, ty, tx, ty + tileH);
        if (entry.item.bucket) {
          bg.addColorStop(0, "#24221d");
          bg.addColorStop(1, "#16161a");
        } else {
          const hue = tileHue(entry.item.title);
          bg.addColorStop(0, `hsl(${hue} 24% 20%)`);
          bg.addColorStop(1, "#141418");
        }
        ctx.fillStyle = bg;
        ctx.fillRect(tx, ty, tileW, tileH);

        ctx.font = `700 14px ${FONT}`;
        ctx.fillStyle = "#f4f4f6";
        ctx.textAlign = "left";
        const lines = wrapLines(ctx, entry.item.title, tileW - 18, 4);
        lines.forEach((ln, li) => ctx.fillText(ln, tx + 9, ty + 24 + li * 18));
      }

      // Score pill bottom-right
      const scoreText = fmtRating(Math.round(entry.score * 10) / 10);
      ctx.font = `800 13px ${FONT}`;
      const pillW = Math.max(30, Math.ceil(ctx.measureText(scoreText).width) + 12);
      const pillH = 22;
      const px = tx + tileW - pillW - 6;
      const py = ty + tileH - pillH - 6;
      round(px, py, pillW, pillH, 6);
      ctx.fillStyle = entry.score >= 10.95 ? AMBER : "rgba(11, 11, 13, 0.86)";
      ctx.fill();
      ctx.fillStyle = entry.score >= 10.95 ? "#111113" : entry.score < 0 ? "#ff98a4" : "#f4f4f6";
      ctx.textAlign = "center";
      ctx.fillText(scoreText, px + pillW / 2, py + 15.5);

      ctx.restore();

      // Crisp tile border
      round(tx, ty, tileW, tileH, 10);
      ctx.strokeStyle = entry.score >= 10 ? "rgba(255, 197, 61, 0.72)" : "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = entry.score >= 10 ? 1.8 : 1;
      ctx.stroke();
    });

    if (overflow > 0) {
      const idx = shown.length;
      const col = idx % COLS;
      const rIdx = Math.floor(idx / COLS);
      const tx = startX + col * (tileW + TILE_GAP);
      const ty = by + rIdx * (tileH + TILE_GAP);
      round(tx, ty, tileW, tileH, 10);
      ctx.fillStyle = "#1c1c21";
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.fillStyle = AMBER;
      ctx.font = `800 22px ${FONT}`;
      ctx.fillText(`+${overflow}`, tx + tileW / 2, ty + tileH / 2 + 4);
      ctx.fillStyle = "#a1a1aa";
      ctx.font = `600 13px ${FONT}`;
      ctx.fillText("more", tx + tileW / 2, ty + tileH / 2 + 24);
    }

    y += h + rowGap;
  }

  // Footer
  ctx.textAlign = "left";
  ctx.font = `750 20px ${FONT}`;
  ctx.fillStyle = "#ffffff";
  ctx.fillText("WoahList", PAD, H - 36);
  ctx.textAlign = "right";
  ctx.font = `500 18px ${FONT}`;
  ctx.fillStyle = "#9b9ba5";
  ctx.fillText(`${data.total} rated`, W - PAD, H - 36);

  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("no picture"))), "image/png"));
}
