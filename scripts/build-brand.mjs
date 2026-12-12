// Renders brand/logo.svg into app icons + the link-preview image (og.png) using the system Edge.
// Run: npm run brand
import { chromium } from "playwright-core";
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";

const svg = readFileSync(new URL("../brand/logo.svg", import.meta.url), "utf8");
const face = svg.replace(/<rect[^>]*\/>/, "");
const pub = (p) => new URL("../public/" + p, import.meta.url);

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function shot(html, w, h, file, transparent = false) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<!doctype html><html><head><style>html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:${transparent ? "transparent" : "#0b0b0d"}}</style></head><body>${html}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  writeFileSync(file, await page.screenshot({ type: "png", omitBackground: transparent }));
  console.log("wrote", file.pathname ?? file);
}

const sized = (s, size) => s.replace(/width="512" height="512"/, `width="${size}" height="${size}"`);
// Rounded icons (transparent corners)
await shot(sized(svg, 192), 192, 192, pub("icons/icon-192.png"), true);
await shot(sized(svg, 512), 512, 512, pub("icons/icon-512.png"), true);
// Full-bleed icons (the OS rounds them): face scaled into the safe zone
const bleed = (size, scale) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}"><rect width="512" height="512" fill="#ffc53d"/><g transform="translate(256 270) scale(${scale}) translate(-256 -290)">${face.replace(/<\/?svg[^>]*>/g, "")}</g></svg>`;
await shot(bleed(512, 0.82), 512, 512, pub("icons/maskable-512.png"));
await shot(bleed(180, 0.95), 180, 180, pub("icons/apple-touch-icon.png"));
await shot(sized(svg, 64), 64, 64, pub("icons/favicon-64.png"), true);
writeFileSync(pub("favicon.svg"), svg);

// Link preview (Discord / iMessage embeds)
const inter = new URL("../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", import.meta.url);
const fontB64 = readFileSync(inter).toString("base64");
await shot(
  `<style>@font-face{font-family:Inter;src:url(data:font/woff2;base64,${fontB64}) format("woff2");font-weight:100 900}
  .wrap{width:1200px;height:630px;display:flex;align-items:center;gap:64px;padding:0 110px;box-sizing:border-box;font-family:Inter;color:#f4f4f6;
  background:radial-gradient(900px 500px at 85% 120%,rgba(255,197,61,.18),transparent 60%),#0b0b0d}
  h1{font-size:112px;font-weight:800;letter-spacing:-4px;margin:0;line-height:1}
  p{font-size:38px;color:#a1a1aa;margin:22px 0 0;font-weight:500;letter-spacing:-.5px}
  .dot{color:#ffc53d}</style>
  <div class="wrap">${sized(svg, 260)}<div><h1>WoahList<span class="dot">.</span></h1><p>Your shared watchlist.<br/>Rate anything from −10 to 11.</p></div></div>`,
  1200,
  630,
  pub("og.png"),
);
await browser.close();
copyFileSync(new URL("../brand/logo.svg", import.meta.url), pub("icons/logo.svg"));
