// Reset invite link, voice chat, boops and viewer quality through the real UI and real public relays.
// The microphone and the screen are fake ones made by the browser.
// Usage: npm run build && npm run preview (another shell), then: node scripts/social-test.mjs [baseUrl]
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
const step = (s) => console.log("•", s);
const until = async (fn, ms = 30000, what = "condition") => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Timed out waiting for " + what);
};
async function newUser(name, url, viewport = { width: 1360, height: 860 }) {
  const p = await (await browser.newContext({ viewport })).newPage();
  p.on("console", (m) => {
    const t = m.text();
    if ((m.type() === "error" || t.includes("[woahlist]")) && !/WebSocket|wss:\/\/|ERR_NAME|ERR_CONNECTION|net::|favicons|Failed to load resource/i.test(t)) errors.push(`[${name}] ${t}`);
  });
  p.on("pageerror", (e) => errors.push(`[${name}] PAGEERROR ${e.message}`));
  await p.goto(url);
  await p.getByPlaceholder("Your name").fill(name);
  return p;
}
const hash = (p) => p.evaluate(() => location.hash.split("/")[2]);
const live = (p) => p.locator(".chan", { hasText: "Live" }).click();
const state = (p) => p.evaluate(() => [...globalThis.__woahvoice.peers.values()].map((x) => x.pc.connectionState));
const audioIn = (p) =>
  p.evaluate(async () => {
    let bytes = 0;
    for (const x of globalThis.__woahvoice.peers.values()) (await x.pc.getStats()).forEach((s) => s.type === "inbound-rtp" && s.kind === "audio" && (bytes += s.bytesReceived));
    return bytes;
  });

try {
  const a = await newUser("Alice", BASE);
  await shot(a, "m01-onboard");
  await a.getByRole("button", { name: /Let's go/ }).click();
  await a.getByRole("button", { name: /Start a list/ }).click();
  await a.getByPlaceholder("Movie night").fill("Movie Night");
  await a.getByRole("button", { name: "Create list" }).click();
  const invite = await a.getByLabel("Invite link").inputValue();
  await a.keyboard.press("Escape");
  const b = await newUser("Bob", invite);
  const c = await newUser("Cara", invite, { width: 390, height: 844 });
  for (const p of [b, c]) await p.getByRole("button", { name: /Join the list/ }).click();
  await until(async () => (await b.locator(".side-name").textContent()) === "Movie Night", 45000, "B joined");
  await until(async () => (await a.locator(".members .person").count()) === 3, 45000, "A sees everyone");
  step("three people in the list");

  // ---------- boop ----------
  const bob = a.locator(".members .person", { hasText: "Bob" });
  await until(async () => (await bob.locator(".person-boop").count()) === 1, 30000, "Bob online");
  await bob.hover();
  await bob.locator(".person-boop").click();
  await until(async () => (await b.locator(".toast", { hasText: "Boop back" }).count()) === 1, 15000, "B got the boop");
  await shot(b, "m02-boop");
  step("boop arrives");

  // ---------- voice ----------
  await live(a);
  await a.getByRole("button", { name: "Start call" }).click();
  await until(async () => (await b.locator(".chan-voice").count()) === 1, 20000, "B sees the call");
  await live(b);
  await b.getByRole("button", { name: "Join call" }).click();
  let ms = await until(async () => (await state(a)).join() === "connected" && (await state(b)).join() === "connected", 30000, "voice A-B");
  step(`voice connected after ${ms} ms`);
  await c.locator(".bnav-btn").last().click().catch(() => {});
  await c.evaluate(() => { location.hash = location.hash.replace(/[^/]*$/, "live"); });
  await c.getByRole("button", { name: "Join call" }).click();
  for (const p of [a, b, c]) await until(async () => (await state(p)).filter((s) => s === "connected").length === 2, 40000, "three-way call");
  const before = await audioIn(c);
  await c.waitForTimeout(2000);
  if ((await audioIn(c)) <= before) throw new Error("C hears nothing");
  await until(async () => (await a.locator(".caller.is-talking").count()) > 0, 15000, "talking ring");
  step("three-way call, sound flows, talking rings light up");
  await shot(a, "m03-voice");
  await shot(c, "m04-voice-phone");
  await a.getByRole("button", { name: "Mute", exact: true }).click();
  await until(async () => (await b.locator(".caller-mute").count()) > 0, 15000, "B sees A muted");
  if (await a.evaluate(() => [...globalThis.__woahvoice.peers.values()].some((x) => x.pc.getSenders().some((s) => s.track?.enabled)))) throw new Error("mute left a track on");
  await a.locator(".chan", { hasText: "Next Up" }).click();
  await a.locator(".voice-bar").waitFor();
  await shot(a, "m05-voice-bar");
  step("mute works and shows for others");

  // ---------- viewer quality ----------
  await live(a);
  await a.locator(".stage").getByRole("button", { name: "Go Live" }).first().click();
  await a.locator(".golive .btn--live").click();
  await until(async () => (await b.locator(".live-tile").count()) === 1, 30000, "tile");
  await b.locator(".live-tile").click();
  await c.locator(".live-tile").click();
  const height = (p) => p.evaluate(() => document.querySelector(".player video")?.videoHeight ?? 0);
  const full = await (async () => { await until(async () => (await height(b)) > 400 && (await height(c)) > 400, 40000, "video"); await b.waitForTimeout(6000); return height(b); })();
  await c.locator(".player").hover();
  await c.getByRole("combobox", { name: "Picture quality for me" }).selectOption("360");
  await until(async () => { const h = await height(c); return h > 0 && h <= 360; }, 30000, "C gets 360p");
  const still = await height(b);
  if (still <= 360) throw new Error(`B dropped to ${still} because of C`);
  step(`C picked 360p (${await height(c)}), B stays at ${still} (was ${full})`);
  await shot(c, "m06-quality-phone");
  await shot(b, "m07-player-voice");
  await a.locator(".mystream .btn--danger").click();

  // ---------- leave the call ----------
  for (const p of [b, c]) await p.getByRole("button", { name: "Back", exact: true }).click();
  await a.locator(".voice-card").getByRole("button", { name: "Leave" }).click();
  await until(async () => (await state(b)).length === 1, 15000, "B dropped A");
  await b.locator(".voice-card").getByRole("button", { name: "Leave" }).click();
  await c.locator(".voice-card").getByRole("button", { name: "Leave" }).click();
  step("everyone left the call");

  // ---------- reset ----------
  await a.keyboard.press("Escape");
  const oldTag = await hash(a);
  await a.locator(".chan", { hasText: "People" }).click();
  await a.waitForTimeout(500);
  await shot(a, "m08-people");
  const cara = a.locator(".content .person", { hasText: "Cara" });
  await cara.hover();
  await cara.getByRole("button", { name: "Remove Cara" }).click();
  await a.waitForTimeout(500);
  await shot(a, "m09-reset");
  await a.getByRole("button", { name: "Remove 1 and reset" }).click();
  const fresh = await a.getByLabel("New invite link").inputValue({ timeout: 40000 });
  await shot(a, "m10-reset-done");
  if (fresh === invite) throw new Error("link did not change");
  await a.getByRole("button", { name: "Done" }).click();
  const tag = await hash(a);
  if (tag === oldTag) throw new Error("A still on the old list");
  ms = await until(async () => (await hash(b)) === tag, 40000, "B followed");
  step(`B moved by itself after ${ms} ms`);
  await c.locator(".banner--moved").waitFor({ timeout: 40000 });
  await shot(c, "m11-left-out-phone");
  if ((await hash(c)) !== oldTag) throw new Error("C moved too!");
  step("C was left out and is told so");
  await until(async () => (await a.locator(".content .person").count()) === 2, 40000, "A sees B in the new list");
  const d = await newUser("Dan", fresh);
  await d.getByRole("button", { name: /Join the list/ }).click();
  await until(async () => (await d.locator(".side-name").textContent()) === "Movie Night", 45000, "D joined with the new link");
  step("the new link works");

  if (errors.length) throw new Error("console errors:\n" + errors.join("\n"));
  console.log("PASS: reset, voice, boop and viewer quality");
} catch (e) {
  console.error("FAIL:", e.message);
  for (const [i, ctx] of browser.contexts().entries()) await shot(ctx.pages()[0], "fail-" + i).catch(() => {});
  if (errors.length) console.log(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
