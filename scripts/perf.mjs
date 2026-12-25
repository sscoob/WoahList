// Speed check with a heavy list (700 titles, 6 people). Never touches the real relays.
//   npm run build && npm run perf              measure dist/
//   npm run perf -- .e2e/base/dist             measure another build (to compare before and after)
import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { createCipheriv, randomBytes } from "node:crypto";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";

const DIR = resolve(process.argv[2] || "dist");
const SLOW = Number(process.env.SLOW || 1);
const ROUNDS = Number(process.env.ROUNDS || 5);
const TITLES = Number(process.env.TITLES || 700);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json" };

const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname.replace(/^\/WoahList\//, "") || "index.html";
  const file = join(DIR, path);
  if (!file.startsWith(DIR) || !existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  const text = /html|javascript|css|json|svg/.test(type);
  const body = readFileSync(file);
  res.writeHead(200, { "content-type": type, "cache-control": "max-age=600", ...(text ? { "content-encoding": "gzip" } : {}) });
  res.end(text ? gzipSync(body) : body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/WoahList/`;
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const picture = readFileSync(new URL("../public/icons/icon-512.png", import.meta.url));

/** Six people's history as sealed, signed events (the same format as src/core/engine.ts). */
async function history({ tag, code, me }, titles) {
  const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let big = 0n;
  for (const c of code) big = big * 58n + BigInt(ALPHA.indexOf(c));
  const secret = Buffer.from(big.toString(16).padStart(36, "0"), "hex").subarray(0, 16);
  const key = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from("woahlist/key/" + secret.toString("base64"))));
  const seal = (value, aad) => {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(Buffer.from(aad));
    return Buffer.concat([iv, c.update(gzipSync(JSON.stringify(value))), c.final(), c.getAuthTag()]).toString("base64");
  };
  const keys = [Uint8Array.from(Buffer.from(me, "hex")), ...Array.from({ length: 5 }, () => generateSecretKey())];
  const people = keys.map(getPublicKey);
  const regs = Object.fromEntries(people.map((p) => [p, {}]));
  let a = 7;
  const rand = () => ((a = (a * 48271) % 2147483647) / 2147483647);
  const day = 86400_000;
  const t0 = Date.now() - 400 * day;
  const names = ["Night", "Garden", "Signal", "River", "Paper", "Moon", "Quiet", "Golden", "Last", "House", "Storm", "Glass"];
  const word = () => names[Math.floor(rand() * names.length)];
  people.forEach((p, i) => (regs[p]["m:" + p] = { v: { name: i ? "Friend " + i : "Perf", color: i, since: t0 }, t: t0 + i }));
  for (let i = 0; i < titles; i++) {
    const id = "x" + i.toString(36).padStart(6, "0");
    const by = people[Math.floor(rand() * 6)];
    const at = t0 + Math.floor(i * ((390 * day) / titles));
    const st = ["next", "backlog", "done", "done", "backlog", "next", "done", "watching", "done", "done"][Math.floor(rand() * 10)];
    const tt = "tt" + (1000000 + i);
    const base = i % 10 === 9
      ? { title: `${word()} ${word()} trip`, kind: "other", bucket: true, by, at }
      : i % 10 >= 7
        ? { title: `The ${word()} ${word()} ${i}`, kind: "book", fmt: "manga", by, at, year: 1990 + (i % 35), poster: `https://covers.openlibrary.org/b/id/${i}-M.jpg` }
        : { title: `The ${word()} ${word()} ${i}`, kind: i % 3 ? "movie" : "show", by, at, year: 1970 + (i % 55), poster: `https://images.metahub.space/poster/small/${tt}/img`, src: "imdb:" + tt };
    regs[by]["i:" + id] = { v: base, t: at };
    regs[by]["s:" + id] = { v: { st, at: at + 5000, q: at }, t: at + 5000 };
    if (i % 3 === 0) regs[by]["t:" + id] = { v: ["cozy", "scary", "classic", "long"].slice(0, 1 + (i % 4)), t: at + 1 };
    for (const p of people) {
      if (st === "done" && rand() < 0.6) {
        regs[p][`r:${id}:${p}`] = { v: Math.floor(rand() * 22) - 10, t: at + 9000 + Math.floor(rand() * 1000) };
        if (rand() < 0.2) regs[p][`n:${id}:${p}`] = { v: "Honestly better than I thought, the ending got me.", t: at + 12000 };
      } else if (st !== "done" && rand() < 0.3) regs[p][`v:${id}:${p}`] = { v: true, t: at + 7000 };
    }
    if (st === "watching") regs[by]["p:" + id] = { v: { at: "S1 E" + (1 + (i % 9)) }, t: at + 8000 };
  }
  const parts = 4;
  return people.flatMap((p, i) => Array.from({ length: parts }, (_, k) => {
    const d = `wl:${tag}:${parts}:${k}`;
    const mine = Object.fromEntries(Object.entries(regs[p]).filter((_, n) => n % parts === k));
    return finalizeEvent({ kind: 30078, created_at: Math.floor(Date.now() / 1000) - 60, tags: [["d", d], ["t", "wl-" + tag]], content: seal({ v: 1, regs: mine }, d) }, keys[i]);
  }));
}

const browser = await chromium.launch({ channel: "msedge", headless: true });
const out = {};
try {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, serviceWorkers: "block" });
  // Pretend relays: all seven send the same stored, really signed list, like the real ones do.
  let stored = [];
  await ctx.routeWebSocket(/^wss:/, (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw));
      if (m[0] === "REQ") {
        for (const ev of stored) ws.send(JSON.stringify(["EVENT", m[1], ev]));
        ws.send(JSON.stringify(["EOSE", m[1]]));
      }
      if (m[0] === "EVENT") ws.send(JSON.stringify(["OK", m[1].id, true, ""]));
    });
  });
  await ctx.route(/^https:/, (r) => (r.request().resourceType() === "image" ? r.fulfill({ body: picture, contentType: "image/png", headers: { "access-control-allow-origin": "*" } }) : r.abort()));
  await ctx.addInitScript(() => {
    const seen = new MutationObserver(() => {
      if (!document.querySelector(".grid .card .card-title")) return;
      seen.disconnect();
      requestAnimationFrame(() => setTimeout(() => (window.__ready = performance.now())));
    });
    seen.observe(document, { childList: true, subtree: true });
  });
  const errors = [];
  const watchErrors = (p) => p.on("pageerror", (e) => errors.push(e.message));

  // ---------- one real profile and list, then a heavy history written straight into storage ----------
  const seed = await ctx.newPage();
  watchErrors(seed);
  await seed.goto(BASE);
  await seed.getByPlaceholder("Your name").fill("Perf");
  await seed.getByRole("button", { name: /Let's go/ }).click();
  await seed.getByRole("button", { name: /Start a list/ }).click();
  await seed.getByPlaceholder("Movie night").fill("Heavy");
  await seed.getByRole("button", { name: "Create list" }).click();
  await seed.waitForTimeout(3500);
  const profile = await seed.evaluate(async () => {
    const tag = location.hash.split("/")[2];
    const rt = globalThis.__woahlist.rooms.get(tag);
    return { tag, code: rt.data.code, me: JSON.parse(localStorage.getItem("wl:me")).sk };
  });
  stored = await history(profile, TITLES);
  await seed.reload();
  await seed.waitForFunction((n) => new RegExp(`\\b${n} items`).test(document.querySelector(".side-sub")?.textContent ?? ""), TITLES, { timeout: 60_000, polling: 100 });
  await seed.waitForTimeout(6000);
  out["saved list, KB"] = await seed.evaluate(() => Math.round(Object.values({ ...localStorage }).join("").length / 1024));
  const hash = await seed.evaluate(() => location.hash.replace(/\/[^/]+$/, "/"));
  await seed.close();

  // Main thread time that the app itself used. Other busy programs on this PC hardly change it.
  const open = async (channel) => {
    const page = await ctx.newPage();
    watchErrors(page);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
    if (SLOW > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: SLOW });
    await page.goto(BASE + hash + channel);
    await page.waitForFunction(() => window.__ready, null, { polling: 100, timeout: 90_000 });
    const metric = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const work = async () => (await metric()).TaskDuration * 1000;
    return { page, metric, work };
  };

  // ---------- start ----------
  const starts = [], total = [];
  for (let i = 0; i < ROUNDS; i++) {
    const { page, work } = await open("next");
    starts.push(await page.evaluate(() => window.__ready));
    await page.waitForTimeout(2500);
    total.push(await work());
    if (!i) {
      const kb = await page.evaluate(() => performance.getEntriesByType("resource").filter((r) => [...document.querySelectorAll("script[src], link[rel=stylesheet]")].some((x) => (x.src || x.href) === r.name)).reduce((n, r) => n + r.encodedBodySize, 0) / 1024);
      out["code needed before the first titles, KB"] = Math.round(kb);
    }
    await page.close();
  }
  out["open the app: first titles on screen, ms (clock)"] = median(starts);
  out["open the app: work"] = median(total);

  // ---------- idle ----------
  const { page, metric, work } = await open("next");
  await page.waitForTimeout(4000);
  const idle = async (label) => {
    const a = await work();
    await page.waitForTimeout(5000);
    out[label] = ((await work()) - a) / 5;
    return out[label];
  };
  await idle("doing nothing on Next Up: work per second");

  // ---------- everyday taps ----------
  const measure = async (label, run, reset, rounds = ROUNDS) => {
    const list = [];
    for (let i = 0; i < rounds; i++) {
      const a = await work();
      await run(i);
      await page.waitForTimeout(900);
      list.push((await work()) - a);
      if (reset) {
        await reset(i);
        await page.waitForTimeout(900);
      }
    }
    out[label] = median(list);
    if (process.env.DEBUG) console.log(label, list.map(Math.round).join(" "));
  };
  const click = (selector) => page.evaluate((selector) => document.querySelector(selector).click(), selector);
  const chan = (name) => click(`[data-channel="${name}"]`);
  await measure("vote: work", () => click(".grid .card .upvote"));
  await measure("open a title: work", () => click(".grid .card .card-hit"), () => page.keyboard.press("Escape"));
  await page.keyboard.press("Control+f");
  await measure("type a letter in the filter: work", (i) => page.evaluate((text) => {
    const input = document.querySelector(".filter input");
    input.value = text;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }, ["ri", "gold", "the", "moon", "s"][i % 5]));
  await page.keyboard.press("Escape");
  await measure("switch to Finished: work", () => chan("done"), () => chan("next"));
  await chan("done");
  await page.waitForTimeout(2500);
  await measure("scroll through Finished: work", () => page.evaluate(() => new Promise((done) => {
    const box = document.querySelector(".content");
    box.scrollTop = 0;
    let n = 0;
    const step = () => {
      box.scrollTop += 120;
      if (++n < 90) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  })), null, 3);
  await idle("doing nothing on Finished: work per second");
  const m = await metric();
  out["page elements on Finished"] = m.Nodes;
  out["memory, MB"] = m.JSHeapUsedSize / 1048576;
  out["page errors"] = errors.length;
  if (errors.length) console.log(errors.slice(0, 5));
} finally {
  await browser.close();
  server.close();
}
console.log(DIR);
for (const [k, v] of Object.entries(out)) console.log("  " + k.padEnd(50), Math.round(v * 10) / 10);
