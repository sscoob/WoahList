// Search UI test through the real app and real search sources (v0.4 library + tidy search).
// Usage: npm run build && npm run preview (in another shell), then: node scripts/search-ui.mjs [baseUrl]
// Screenshots go to .e2e/ (gitignored).
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] || "http://127.0.0.1:5181/WoahList/";
const OUT = new URL("../.e2e/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const shot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name + ".png", OUT)) });
const step = (s) => console.log("•", s);
const until = async (fn, ms = 30000, what = "condition") => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Timed out waiting for " + what);
};

const browser = await chromium.launch({ channel: "msedge", headless: true });
const errors = [];
const watch = (page) => {
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (/WebSocket|wss:\/\/|ERR_NAME|ERR_CONNECTION|net::|favicons|Failed to load resource|images\.metahub\.space/i.test(t)) return;
    errors.push(t);
  });
  page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
};
const resRows = (p) => p.locator(".res:not(.res--custom):not(.res--skeleton)");
// Search waits 400 ms after typing before it starts, so give it time to begin, then wait for the spinner to stop.
const settle = async (p) => {
  await p.waitForTimeout(700);
  await until(async () => (await p.locator(".add-search .spin").count()) === 0 && (await p.locator(".res").count()) > 0, 25000, "search to finish");
};

try {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const a = await ctx.newPage();
  watch(a);
  await a.goto(BASE);
  step("onboarding");
  await a.getByPlaceholder("Your name").fill("Reader");
  await a.getByRole("button", { name: /Let's go/ }).click();
  await a.getByRole("button", { name: /Start a list/ }).click();
  await a.getByPlaceholder("Movie night").fill("Library");
  await a.getByRole("button", { name: "Create list" }).click();
  await a.getByLabel("Invite link").waitFor();
  await a.keyboard.press("Escape");

  step("type word picks the tab: 'solo leveling manhwa'");
  await a.getByRole("button", { name: "Add", exact: true }).click();
  await a.getByLabel("Search").fill("solo leveling manhwa");
  await until(async () => (await resRows(a).count()) >= 1, 25000, "results");
  await settle(a);
  const tabOn = (await a.locator(".add-tabs .chip.is-on").innerText()).replace(/\s+/g, " ");
  if (!/Manhwa/.test(tabOn)) throw new Error("Manhwa tab not selected: " + tabOn);
  const subs = await a.locator(".res:not(.res--custom) .res-sub").allInnerTexts();
  if (!subs.length || subs.some((s) => !s.startsWith("Manhwa"))) throw new Error("non-manhwa rows in Manhwa tab: " + subs.join(" | "));
  await shot(a, "s20-search-manhwa");
  await resRows(a).filter({ hasText: "Solo Leveling" }).first().click();

  step("All tab shows every type with counts");
  await a.locator(".add-tabs .chip", { hasText: /^All/ }).click();
  const tabs = (await a.locator(".add-tabs .chip").allInnerTexts()).map((t) => t.replace(/\s+/g, " "));
  console.log("  tabs:", tabs.join(" / "));
  if (await a.locator(".add-tabs .chip", { hasText: "Books" }).count()) {
    await a.locator(".add-tabs .chip", { hasText: "Books" }).click();
    console.log("  books:", (await resRows(a).allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).join(" | "));
    await a.locator(".add-tabs .chip", { hasText: /^All/ }).click();
  }
  if (!tabs.some((t) => t.startsWith("Anime")) || !tabs.some((t) => t.startsWith("Manhwa"))) throw new Error("missing tabs");
  await shot(a, "s21-search-all");

  step("removing the type word resets the tab");
  await a.getByLabel("Search").fill("solo leveling");
  await settle(a);
  if (!/^All/.test(await a.locator(".add-tabs .chip.is-on").innerText())) throw new Error("tab did not reset to All");

  step("a famous movie + a light novel + a book");
  await a.getByLabel("Search").fill("the batman");
  await settle(a);
  // The movie catalog can answer later than the others.
  let first = "";
  for (let i = 0; i < 40 && !/2022/.test(first); i++) {
    if (i) await a.waitForTimeout(250);
    first = await resRows(a).first().innerText();
  }
  if (!/The Batman/.test(first) || !/2022/.test(first)) throw new Error("The Batman 2022 not first: " + first);
  await resRows(a).first().click();
  await a.getByLabel("Search").fill("mushoku tensei novel");
  await settle(a);
  await resRows(a).first().click();
  await a.getByLabel("Search").fill("project hail mary");
  await settle(a);
  await a.locator(".add-tabs .chip", { hasText: "Novels" }).click();
  await resRows(a).first().click();
  await a.getByRole("button", { name: /^Add 4/ }).click();
  step("Watchlist has only the movie, View opens all three reading titles");
  await until(async () => (await a.locator(".grid .card").count()) === 1, 8000, "one Watchlist card");
  if (!/Movie/.test(await a.locator(".card-meta").innerText())) throw new Error("movie missing from Watchlist");
  await a.locator(".toast", { hasText: "Readlist" }).getByRole("button", { name: "View" }).click();
  await until(async () => (await a.locator(".grid .card").count()) === 3, 8000, "three Readlist cards");
  await a.waitForTimeout(700);
  const metas = await a.locator(".card-meta").allInnerTexts();
  console.log("  cards:", metas.join(" / "));
  for (const want of ["Manhwa", "Light novel", "Novel"]) if (!metas.some((m) => m.includes(want))) throw new Error("no card labelled " + want);
  await shot(a, "s22-board-types");

  step("board filter by type");
  await a.locator(".board-kinds .chip", { hasText: "Manhwa" }).click();
  await until(async () => (await a.locator(".grid .card").count()) === 1, 4000, "1 manhwa card");
  await a.locator(".board-kinds .chip", { hasText: "All" }).click();

  step("same title from another source shows In list");
  await a.getByRole("button", { name: "Add", exact: true }).click();
  await a.getByLabel("Search").fill("solo leveling manhwa");
  await settle(a);
  const solo = resRows(a).filter({ hasText: "Solo Leveling" }).first();
  if (!(await solo.locator(".pill", { hasText: "In list" }).count())) throw new Error("Solo Leveling manhwa not marked In list");
  await shot(a, "s23-in-list");
  await a.keyboard.press("Escape");

  step("edit type in the item sheet");
  await a.locator(".card", { hasText: "Solo Leveling" }).locator(".card-hit").click();
  await a.getByRole("button", { name: "Edit" }).click();
  await a.getByRole("radio", { name: "Manga" }).click();
  await a.getByRole("button", { name: "Save" }).click();
  await until(async () => /manga/i.test(await a.locator(".sheet-kind").innerText()), 4000, "sheet says Manga");
  await shot(a, "s24-sheet");
  await a.keyboard.press("Escape");

  step("phone layout");
  await a.setViewportSize({ width: 390, height: 844 });
  await a.waitForTimeout(400);
  await a.locator(".shelf-switch").getByText("Watch").click();
  await a.locator(".card-meta", { hasText: "Movie" }).waitFor();
  await a.locator(".shelf-switch").getByText("Read").click();
  await a.locator(".bnav-btn", { hasText: "Reading" }).waitFor();
  await a.locator(".fab").click().catch(async () => a.getByRole("button", { name: "Add", exact: true }).click());
  await a.getByLabel("Search").fill("tower of god");
  await settle(a);
  await shot(a, "s25-phone-search");

  if (errors.length) throw new Error("console errors:\n" + errors.join("\n"));
  console.log("PASS search-ui");
} catch (e) {
  console.error("FAIL", e.message);
  for (const p of browser.contexts().flatMap((c) => c.pages())) await shot(p, "s-fail").catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
