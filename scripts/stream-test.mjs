// Screen-share end-to-end test through the real UI and real public relays.
// Alice goes live (fake screen), Bob and Cara watch. Measures real resolution / fps / bitrate.
// Usage: npm run build && npm run preview (another shell), then: node scripts/stream-test.mjs [baseUrl]
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] || "http://127.0.0.1:5181/WoahList/";
const OUT = new URL("../.e2e/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const shot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name + ".png", OUT)) });

const browser = await chromium.launch({
  channel: "msedge",
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const errors = [];
function watchConsole(page, who) {
  page.on("console", (m) => {
    if (m.type() !== "error" && m.type() !== "warning") return;
    const t = m.text();
    if (/WebSocket|wss:\/\/|ERR_NAME|ERR_CONNECTION|net::|favicons|Failed to load resource|images\.metahub\.space/i.test(t)) return;
    if (m.type() === "warning" && !t.includes("[woahlist]")) return;
    errors.push(`[${who}] ${t}`);
  });
  page.on("pageerror", (e) => errors.push(`[${who}] PAGEERROR ${e.message}`));
}
const step = (s) => console.log("•", s);
const until = async (fn, ms = 30000, what = "condition") => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Timed out waiting for " + what);
};
const vstats = (p) => p.evaluate(() => globalThis.__woahstream.viewerStats());
const sstats = (p) => p.evaluate(() => globalThis.__woahstream.streamerStats());
async function sample(p, fn, n = 6) {
  let last = null;
  for (let i = 0; i < n; i++) {
    await p.waitForTimeout(1000);
    last = await fn(p);
  }
  return last;
}
async function newUser(name, url, size = { width: 1360, height: 860 }) {
  const ctx = await browser.newContext({ viewport: size });
  const p = await ctx.newPage();
  watchConsole(p, name);
  await p.goto(url);
  await p.getByPlaceholder("Your name").fill(name);
  return p;
}

try {
  const a = await newUser("Alice", BASE);
  await a.getByRole("button", { name: /Let's go/ }).click();
  await a.getByRole("button", { name: /Start a list/ }).click();
  await a.getByPlaceholder("Movie night").fill("Movie Night");
  await a.getByRole("button", { name: "Create list" }).click();
  const invite = await a.getByLabel("Invite link").inputValue();
  await a.keyboard.press("Escape");

  const b = await newUser("Bob", invite);
  await b.getByRole("button", { name: /Join the list/ }).click();
  await until(async () => (await b.locator(".side-name").textContent()) === "Movie Night", 45000, "B joined");
  step("A and B in the list");

  // ---------- Go Live ----------
  await a.locator(".chan", { hasText: "Live" }).click();
  await a.waitForTimeout(400);
  await shot(a, "s01-live-empty");
  await a.getByRole("button", { name: "Go Live" }).first().click();
  await a.locator(".qopt", { hasText: "1080p" }).click();
  await a.locator(".qopt", { hasText: "60 fps" }).click();
  await a.waitForTimeout(400);
  await shot(a, "s02-golive-dialog");
  await a.locator(".golive .btn--live").click();
  await until(async () => (await a.locator(".mystream").count()) === 1, 10000, "A live");
  step("A is live");

  // ---------- B watches ----------
  const tSee = await until(async () => (await b.locator(".rail-live").count()) === 1, 30000, "B sees live dot");
  step(`B saw the live dot after ${tSee} ms`);
  await until(async () => (await b.locator(".toast", { hasText: "is live" }).count()) >= 1, 5000, "B live toast");
  await b.locator(".chan", { hasText: "Live" }).click();
  await until(async () => (await b.locator(".live-tile").count()) === 1, 5000, "B tile");
  await b.waitForTimeout(500);
  await shot(b, "s03-stage-tile");
  const t0 = Date.now();
  await b.locator(".live-tile").click();
  await until(
    () => b.evaluate(() => { const v = document.querySelector(".player video"); return !!v && v.videoWidth > 0 && !document.querySelector(".player-state"); }),
    30000,
    "B video playing",
  );
  step(`B is watching after ${Date.now() - t0} ms`);
  const sB = await sample(b, vstats, 7);
  console.log("  B receives:", JSON.stringify(sB));
  const sA = await sstats(a);
  console.log("  A sends:", JSON.stringify(sA));
  if (!sB || !sB.w || !sB.fps) throw new Error("no inbound video stats");
  await until(async () => (await a.locator(".mystream-viewers .avatar").count()) === 1, 10000, "A sees 1 viewer");
  await b.mouse.move(600, 400);
  await b.getByRole("button", { name: "Stream info" }).click().catch(() => b.locator(".pbtn").nth(2).click());
  await b.waitForTimeout(1500);
  await shot(b, "s04-player");
  await shot(a, "s05-mystream");

  // ---------- Cara joins as second viewer (phone size) ----------
  const c = await newUser("Cara", invite, { width: 390, height: 844 });
  await c.getByRole("button", { name: /Join the list/ }).click();
  await until(async () => (await c.locator(".toast", { hasText: "is live" }).count()) >= 1, 45000, "C live toast");
  await c.locator(".toast", { hasText: "is live" }).getByRole("button", { name: "Watch" }).click();
  await until(
    () => c.evaluate(() => { const v = document.querySelector(".player video"); return !!v && v.videoWidth > 0 && !document.querySelector(".player-state"); }),
    30000,
    "C video playing",
  );
  await until(async () => (await a.locator(".mystream-viewers .avatar").count()) === 2, 10000, "A sees 2 viewers");
  step("C (phone) watching too; A sees 2 viewers");
  await c.waitForTimeout(1500);
  await shot(c, "s06-phone-player");

  // ---------- quality change while live ----------
  await a.locator(".mystream .qopt", { hasText: "720p" }).click();
  await a.locator(".mystream .qopt", { hasText: "30 fps" }).click();
  await a.waitForTimeout(1500);
  console.log("  A after change:", JSON.stringify(await a.evaluate(() => {
    const out = [];
    for (const p of globalThis.__woahstream.peers.values())
      for (const s of p.pc.getSenders()) if (s.track?.kind === "video") out.push({ set: s.track.getSettings(), enc: s.getParameters().encodings });
    return { opts: document.querySelectorAll(".mystream .qopt.is-on").length, out };
  })));
  await until(async () => { const s = await vstats(b); return s && s.h && s.h <= 720; }, 15000, "B gets 720p");
  const s720 = await sample(b, vstats, 4);
  console.log("  after 720p/30:", JSON.stringify(s720));
  await until(async () => ((await b.locator(".player-who small").textContent()) ?? "").includes("720p"), 10000, "B label 720p");

  // ---------- mini player ----------
  await b.locator(".chan", { hasText: "Next Up" }).click();
  await until(async () => (await b.locator(".mini video").count()) === 1, 5000, "mini player");
  await b.waitForTimeout(600);
  await shot(b, "s07-mini");
  await b.locator(".mini-video").click();
  await until(async () => (await b.locator(".player video").count()) === 1, 5000, "back to player");
  step("mini player works");

  // ---------- C leaves, A stops ----------
  await c.locator(".player").hover();
  await c.locator(".pbtn--leave").click();
  await until(async () => (await a.locator(".mystream-viewers .avatar").count()) === 1, 15000, "A back to 1 viewer");
  step("C left; A sees 1 viewer");
  await a.locator(".mystream .btn--danger").click();
  await until(async () => (await b.locator(".player-state", { hasText: "Stream ended" }).count()) === 1, 15000, "B sees ended");
  await shot(b, "s08-ended");
  step("A stopped; B sees Stream ended");
  await b.getByRole("button", { name: "Back", exact: true }).click();
  await until(async () => (await b.locator(".live-tile").count()) === 0 && (await b.locator(".rail-live").count()) === 0, 10000, "B cleared");

  // ---------- go live again via user panel, B watches, A closes tab ----------
  await a.locator(".user-panel .icon-btn").first().click();
  await a.locator(".golive .btn--live").click();
  await until(async () => (await a.locator(".mystream").count()) === 1, 10000, "A live again");
  await until(async () => (await b.locator(".live-tile").count()) === 1, 30000, "B sees second stream");
  await b.locator(".live-tile").click();
  await until(() => b.evaluate(() => (document.querySelector(".player video")?.videoWidth ?? 0) > 0), 30000, "B watching again");
  await a.close();
  await until(async () => (await b.locator(".player-state", { hasText: "Stream ended" }).count()) === 1, 20000, "B sees ended after tab close");
  step("A closed the tab; B sees Stream ended");

  if (errors.length) {
    console.log("CONSOLE ERRORS:\n" + errors.join("\n"));
    process.exitCode = 1;
  } else console.log("PASS: screen share works, zero console errors");
} catch (e) {
  console.error("FAIL:", e.message);
  if (errors.length) console.log("CONSOLE ERRORS:\n" + errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
