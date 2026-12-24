// Two-person end-to-end test through the real UI and real public relays.
// Usage: npm run build && npm run preview (in another shell), then: node scripts/e2e.mjs [baseUrl]
// Screenshots go to .e2e/ (gitignored).
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] || "http://127.0.0.1:5181/WoahList/";
const OUT = new URL("../.e2e/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const shot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name + ".png", OUT)) });

const browser = await chromium.launch({ channel: "msedge", headless: true });
const errors = [];
function watch(page, who) {
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (/WebSocket|wss:\/\/|ERR_NAME|ERR_CONNECTION|net::|favicons|Failed to load resource|images\.metahub\.space/i.test(t)) return;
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

try {
  // ---------- Alice ----------
  const ctxA = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const a = await ctxA.newPage();
  watch(a, "A");
  await a.goto(BASE);
  step("A onboarding");
  await a.getByPlaceholder("Your name").fill("Alice");
  await shot(a, "01-onboarding");
  await a.getByRole("button", { name: /Let's go/ }).click();
  await a.getByRole("button", { name: /Start a list/ }).click();
  await a.getByPlaceholder("Movie night").fill("Movie Night");
  await a.getByRole("button", { name: "Create list" }).click();
  step("A created list, reading invite");
  const invite = await a.getByLabel("Invite link").inputValue();
  if (!/#\/join\/\w{20,}/.test(invite)) throw new Error("bad invite " + invite);
  await shot(a, "02-invite");
  await a.keyboard.press("Escape");

  step("A search + multi-select");
  await a.getByRole("button", { name: "Add", exact: true }).click();
  await a.getByLabel("Search").fill("Project Hail Mary");
  await until(async () => (await a.locator(".res:not(.res--skeleton)").count()) >= 2, 20000, "search results");
  await a.waitForTimeout(400);
  await shot(a, "03-search");
  const rows = a.locator(".res:not(.res--custom):not(.res--skeleton)");
  await rows.nth(0).click();
  await a.getByLabel("Search").fill("Inception");
  await until(async () => (await a.locator(".res .res-title", { hasText: "Inception" }).count()) >= 1, 20000, "inception");
  await a.locator(".res:not(.res--custom)", { hasText: "Inception" }).first().click();
  await a.getByLabel("Search").fill("Frieren");
  await until(async () => (await a.locator(".res .res-title", { hasText: "Frieren" }).count()) >= 1, 20000, "frieren");
  await a.locator(".res:not(.res--custom)", { hasText: "Frieren" }).first().click();
  await a.getByRole("button", { name: /^Add 3/ }).click();
  await until(async () => (await a.locator(".grid .card").count()) === 3, 5000, "3 cards");
  await a.waitForTimeout(900);
  await shot(a, "04-board");

  // ---------- Bob ----------
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const b = await ctxB.newPage();
  watch(b, "B");
  step("B opens invite");
  await b.goto(invite);
  await b.getByPlaceholder("Your name").fill("Bob");
  await b.getByRole("button", { name: /Join the list/ }).click();
  const tJoin = await until(async () => (await b.locator(".grid .card").count()) === 3, 45000, "B sees 3 cards");
  step(`B synced the list in ${tJoin} ms`);
  await until(async () => (await b.locator(".side-name").textContent()) === "Movie Night", 15000, "B sees list name");

  step("B rates the first card 11/10 with a hot take");
  await b.locator(".grid .card .card-hit").first().click();
  await b.locator(".rate-track").focus();
  await b.keyboard.press("End");
  await b.getByPlaceholder("Your hot take (optional)").fill("absolute cinema");
  await b.getByPlaceholder("Your hot take (optional)").press("Enter");
  await b.waitForTimeout(600);
  await shot(b, "05-sheet-woah");
  const title = await b.locator(".sheet-title").textContent();
  await b.keyboard.press("Escape");

  step("A sees Bob's 11 and take");
  const tRate = await until(async () => (await a.locator(".grid .card").first().locator(".rchip").count()) > 0, 30000, "A sees rating");
  step(`rating arrived in ${tRate} ms`);
  await a.locator(".grid .card .card-hit").first().click();
  await until(async () => (await a.locator(".vote-take", { hasText: "absolute cinema" }).count()) > 0, 10000, "A sees take");
  step("A rates -10 and marks Finished");
  await a.locator(".rate-track").focus();
  await a.keyboard.press("Home");
  await a.locator(".seg-btn", { hasText: "Finished" }).click();
  await a.waitForTimeout(700);
  await shot(a, "06-sheet-a");
  await a.keyboard.press("Escape");

  step("B sees it in Finished with average 0.5");
  await b.locator(".chan", { hasText: "Finished" }).click();
  await until(async () => (await b.locator(".grid .card", { hasText: title }).count()) === 1, 30000, "B finished card");
  await until(async () => (await b.locator(".grid .card .rchip", { hasText: "0.5" }).count()) === 1, 20000, "avg 0.5");

  step("A saves a site; B sees it");
  await a.locator(".chan", { hasText: "Sites" }).click();
  await a.locator(".chip--site", { hasText: "YouTube" }).click();
  await b.locator(".chan", { hasText: "Sites" }).click();
  await until(async () => (await b.locator(".site-name", { hasText: "YouTube" }).count()) === 1, 30000, "B sees site");

  step("presence: A sees Bob online");
  await a.locator(".chan", { hasText: "People" }).click();
  await until(async () => (await a.locator(".person:not(.is-off)", { hasText: "Bob" }).count()) === 1, 90000, "Bob online");
  await shot(a, "07-people");
  await a.locator(".chan", { hasText: "Activity" }).click();
  await a.waitForTimeout(600);
  await shot(a, "08-activity");

  step("reload keeps everything (local storage)");
  await b.reload();
  await until(async () => (await b.locator(".site-name", { hasText: "YouTube" }).count()) === 1, 15000, "B after reload");

  // ---------- phone ----------
  step("phone layout");
  const ctxP = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctxP.newPage();
  watch(p, "P");
  await p.goto(invite);
  await p.getByPlaceholder("Your name").fill("Cara");
  await p.getByRole("button", { name: /Join the list/ }).click();
  await until(async () => (await p.locator(".grid .card").count()) >= 2, 45000, "phone cards");
  await p.waitForTimeout(800);
  await shot(p, "09-phone-board");
  await p.locator(".top .icon-btn").first().click();
  await p.waitForTimeout(500);
  await shot(p, "10-phone-drawer");
  await p.locator(".scrim").click({ position: { x: 370, y: 400 } });
  await p.locator(".grid .card .card-hit").first().click();
  await p.waitForTimeout(600);
  await shot(p, "11-phone-sheet");
  const w = await p.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
  if (w[1] > w[0]) throw new Error("phone page scrolls sideways: " + w);

  console.log(errors.length ? "\nCONSOLE ERRORS:\n" + errors.join("\n") : "\nNo console errors.");
  console.log("E2E PASSED");
} catch (e) {
  console.error("E2E FAILED:", e.message);
  console.log(errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
