// Checks the auto-update and offline paths against `npm run preview`.
// 1) open the app (service worker installs), 2) rebuild = "a new deploy", 3) the open app shows the update
// banner, 4) a fresh launch loads the new build, 5) offline launch still opens from cache.
import { chromium } from "playwright-core";
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = "http://127.0.0.1:5181/WoahList/";
const scriptSrc = (page) => page.evaluate(() => document.querySelector('script[type="module"]')?.getAttribute("src"));
const step = (s) => console.log("•", s);

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "wl-upd-")), { channel: "msedge", headless: true });
try {
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.getByPlaceholder("Your name").fill("Updater");
  await page.getByRole("button", { name: /Let's go/ }).click();
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, { timeout: 15000 });
  const v1 = await scriptSrc(page);
  step("v1 loaded with service worker: " + v1);
  await page.waitForTimeout(8500); // past the "fresh launch" window

  step("shipping a new build");
  execSync("npx vite build", { stdio: "ignore" });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.getByText("A new version of WoahList is ready").waitFor({ timeout: 15000 });
  step("open app shows the update banner");
  await page.getByText("A new version of WoahList is ready").click();
  await page.waitForLoadState("load");
  await page.waitForTimeout(1500);
  const v2 = await scriptSrc(page);
  if (v2 === v1) throw new Error("still on the old build after update");
  step("updated in place: " + v2);
  if ((await page.locator(".empty h3", { hasText: "Welcome" }).count()) !== 1) throw new Error("app state lost after update");

  step("new launch after another deploy picks it up by itself");
  execSync("npx vite build", { stdio: "ignore" });
  const p2 = await ctx.newPage();
  await p2.goto(BASE);
  await p2.waitForTimeout(1500);
  const v3 = await scriptSrc(p2);
  if (v3 === v2) throw new Error("fresh launch served the old build");
  step("fresh launch got " + v3);

  step("offline launch");
  await p2.waitForTimeout(2000);
  const cached = await p2.evaluate(async () => {
    const out = {};
    for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname);
    return out;
  });
  await ctx.setOffline(true);
  const p3 = await ctx.newPage();
  p3.on("console", (m) => console.log("  [offline console]", m.type(), m.text().slice(0, 160)));
  p3.on("requestfailed", (r) => console.log("  [failed]", r.url()));
  await p3.goto(BASE).catch((e) => console.log("  goto:", e.message.slice(0, 120)));
  try {
    await p3.locator(".empty h3").waitFor({ timeout: 10000 });
  } catch (e) {
    console.log("  caches:", JSON.stringify(cached));
    console.log("  script:", await scriptSrc(p3), "app html:", (await p3.locator("#app").innerHTML()).slice(0, 200));
    throw e;
  }
  step("opens offline from cache");
  console.log("UPDATE TEST PASSED");
} catch (e) {
  console.error("UPDATE TEST FAILED:", e.message);
  process.exitCode = 1;
} finally {
  await ctx.close();
}
