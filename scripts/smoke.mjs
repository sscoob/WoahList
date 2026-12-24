// One-person feature smoke through the real UI. Run against `npm run preview` (or pass a URL).
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] || "http://127.0.0.1:5181/WoahList/";
const OUT = new URL("../.e2e/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const shot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name + ".png", OUT)) });
const step = (s) => console.log("•", s);
const errors = [];
const until = async (fn, ms = 20000, what = "condition") => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Timed out waiting for " + what);
};
const titles = (page) => page.locator(".grid .card .card-title").allTextContents();

const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/WebSocket|wss:|net::|favicons|Failed to load resource|images\.metahub\.space/.test(m.text()) && errors.push(m.text()));
  await page.goto(BASE);
  await page.getByPlaceholder("Your name").fill("Sam");
  await page.getByRole("button", { name: /Let's go/ }).click();
  await page.getByRole("button", { name: /Start a list/ }).click();
  await page.getByPlaceholder("Movie night").fill("Smoke");
  await page.getByRole("button", { name: "Create list" }).click();
  await page.keyboard.press("Escape");

  step("custom entries + YouTube link");
  for (const name of ["Alpha", "Bravo", "Charlie"]) {
    await page.keyboard.press("Control+k");
    await page.getByLabel("Search").fill(name + " zzqx");
    await until(async () => (await page.locator(".res--custom").count()) === 1, 15000, "custom row");
    await page.locator(".res--custom").click();
    await page.keyboard.press("Control+Enter");
    await until(async () => (await page.locator(".modal-root").count()) === 0, 5000, "dialog closed");
  }
  await page.keyboard.press("Control+k");
  await page.getByLabel("Search").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await until(async () => (await page.locator(".res .res-title", { hasText: /Rick Astley|YouTube video/ }).count()) === 1, 15000, "youtube result");
  await page.locator(".res").first().click();
  await page.getByRole("button", { name: /^Add 1/ }).click();
  await until(async () => (await titles(page)).length === 4, 5000, "4 cards");
  const yt = (await titles(page))[3];
  if (!/Rick Astley/.test(yt)) throw new Error("YouTube title not resolved: " + yt);
  step("order: " + (await titles(page)).join(", "));

  step("drag Charlie... to the front of Next Up");
  await page.locator(".card", { hasText: "Charlie" }).dragTo(page.locator(".card", { hasText: "Alpha" }), { targetPosition: { x: 10, y: 100 } });
  await until(async () => (await titles(page))[0].startsWith("Charlie"), 5000, "Charlie first");

  step("quick action: move Bravo to Watching");
  await page.locator(".card", { hasText: "Bravo" }).hover();
  await page.locator(".card", { hasText: "Bravo" }).getByLabel("Move to Watching").click();
  await until(async () => (await titles(page)).every((t) => !t.startsWith("Bravo")), 5000, "Bravo moved");
  await page.locator(".chan", { hasText: "Watching" }).click();
  await until(async () => (await titles(page)).some((t) => t.startsWith("Bravo")), 5000, "Bravo in Watching");

  step("filter");
  await page.locator(".chan", { hasText: "Next Up" }).click();
  await page.keyboard.press("Control+f");
  await page.getByPlaceholder("Filter").fill("alp");
  await until(async () => (await titles(page)).length === 1, 5000, "filtered");
  await page.getByPlaceholder("Filter").press("Escape");

  step("remove + undo");
  await page.locator(".card .card-hit", { hasText: "Alpha" }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await until(async () => (await titles(page)).every((t) => !t.startsWith("Alpha")), 5000, "removed");
  await page.getByRole("button", { name: "Undo" }).click();
  await until(async () => (await titles(page)).some((t) => t.startsWith("Alpha")), 5000, "restored");

  step("edit list");
  await page.locator(".side-title").click();
  await page.getByRole("menuitem").count();
  await page.locator(".menu-item", { hasText: "Edit list" }).click();
  await page.locator(".emoji", { hasText: "🛸" }).click();
  await page.locator(".modal .field input").fill("Smoke Renamed");
  await page.getByRole("button", { name: "Save" }).click();
  await until(async () => (await page.locator(".side-name").textContent()) === "Smoke Renamed", 5000, "renamed");

  step("second list + switching");
  await page.locator(".rail-btn--add").click();
  await page.getByPlaceholder("Movie night").fill("Second");
  await page.getByRole("button", { name: "Create list" }).click();
  await page.keyboard.press("Escape");
  await until(async () => (await page.locator(".rail-item").count()) === 2, 5000, "2 lists");
  await page.locator(".rail-item").first().locator(".rail-btn").click();
  await until(async () => (await page.locator(".side-name").textContent()) === "Smoke Renamed", 5000, "switched back");
  await shot(page, "20-smoke-board");

  step("transfer to another device");
  await page.locator(".user-panel .icon-btn").last().click();
  await page.getByRole("button", { name: /Transfer/ }).click();
  await page.getByRole("button", { name: "Show my transfer code" }).click();
  const code = await page.getByLabel("Transfer code", { exact: true }).inputValue();
  await page.keyboard.press("Escape");
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p2 = await ctx2.newPage();
  await p2.goto(BASE);
  await p2.getByRole("button", { name: /transfer code/ }).click();
  await p2.getByPlaceholder("WLT1.…").fill(code);
  await p2.getByRole("button", { name: "Continue" }).click();
  await until(async () => (await p2.locator(".rail-item").count()) === 2, 10000, "lists on device 2");
  await until(async () => (await p2.locator(".grid .card").count()) >= 2, 30000, "items on device 2");
  if ((await p2.locator(".user-text b").textContent()) !== "Sam") throw new Error("name not transferred");

  step("leave list");
  await page.locator(".side-title").click();
  await page.locator(".menu-item", { hasText: "Leave list" }).click();
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  await until(async () => (await page.locator(".rail-item").count()) === 1, 5000, "left");
  await shot(page, "21-smoke-after-leave");

  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "No console errors.");
  if (errors.length) process.exitCode = 1;
  console.log("SMOKE PASSED");
} catch (e) {
  console.error("SMOKE FAILED:", e.message);
  console.log(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
