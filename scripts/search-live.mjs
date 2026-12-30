// Live search check: runs the real search() inside Edge against the real free APIs.
// Usage: npm run dev (port 5180) in one shell, then: node scripts/search-live.mjs [baseUrl]
// Prints the top results per query, how long each took, and which sources failed.
// Fails if a must-find title is missing, a source is blocked, or a top-10 list has duplicates.
import { chromium } from "playwright-core";

const base = process.argv[2] ?? "http://127.0.0.1:5180/WoahList/";
const CASES = [
  // [query, must-find title (normalized contains), tab]
  ["inception", "inception", "movie"],
  ["the batman", "the batman", "movie"],
  ["oppenheimer", "oppenheimer", "movie"],
  ["parasite", "parasite", "movie"],
  ["spirited away", "spirited away", "anime"],
  ["everything everywhere all at once", "everything everywhere all at once", "movie"],
  ["severance", "severance", "show"],
  ["breaking bad", "breaking bad", "show"],
  ["frieren", "frieren", "anime"],
  ["solo leveling", "solo leveling", "manhwa"],
  ["tower of god", "tower of god", "manhwa"],
  ["omniscient reader", "omniscient reader", "manhwa"],
  ["tales of demons and gods", "tales of demons and gods", "manhua"],
  ["berserk", "berserk", "manga"],
  ["one piece", "one piece", "manga"],
  ["mushoku tensei", "mushoku tensei", "novel"],
  ["project hail mary", "project hail mary", "novel"],
  ["dune", "dune", "movie"],
  ["the lord of the rings", "lord of the rings", "movie"],
  ["minecraft", "minecraft", "game"],
  // User-friendly spelling, spacing, apostrophes, typos, year hints & shorthands (v1.7.0)
  ["spiderman", "spider man", "movie"],
  ["spider man", "spider man", "movie"],
  ["spiderman no way home", "spider man no way home", "movie"],
  ["ironman", "iron man", "movie"],
  ["interstelar", "interstellar", "movie"],
  ["schindlers list", "schindler", "movie"],
  ["dune 2021", "dune", "movie"],
  ["lotr", "lord of the rings", "movie"],
];

const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.goto(base);
await page.waitForTimeout(1500);
let bad = 0;
for (const [q, must, tab] of CASES) {
  const res = await page.evaluate(
    async ([q]) => {
      const s = await import("/WoahList/src/core/search.ts");
      const t0 = performance.now();
      let early = 0;
      const out = await s.search(q, new AbortController().signal, () => (early = Math.round(performance.now() - t0)));
      return {
        ms: Math.round(performance.now() - t0),
        early,
        failed: out.failed,
        rows: out.results.map((r) => ({ title: r.title, year: r.year, tab: s.tabOf(r), src: r.source, score: Math.round(r.score), poster: !!r.poster })),
      };
    },
    [q],
  );
  const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const found = res.rows.findIndex((r) => norm(r.title).includes(must) && r.tab === tab);
  const top = res.rows.slice(0, 10);
  const keys = top.map((r) => `${norm(r.title)}|${r.year}|${r.tab}`);
  const dups = keys.filter((k, i) => keys.indexOf(k) !== i);
  const ok = found >= 0 && found < 8 && !res.failed.length && !dups.length;
  if (!ok) bad++;
  // Real people pause between searches; AniList allows only a few a minute.
  await page.waitForTimeout(2500);
  console.log(`\n${ok ? "OK " : "BAD"} "${q}" ${res.early ? `first ${res.early}ms, ` : ""}all ${res.ms}ms, ${res.rows.length} results, "${must}" (${tab}) at #${found + 1}${res.failed.length ? " FAILED: " + res.failed.join(",") : ""}${dups.length ? " DUPS: " + dups.join(";") : ""}`);
  for (const r of top.slice(0, 8)) console.log(`   ${r.score.toString().padStart(4)} ${r.tab.padEnd(7)} ${r.title} ${r.year ?? ""} [${r.src}]${r.poster ? "" : " (no poster)"}`);
}
console.log(`\n${bad ? `${bad} BAD` : "ALL OK"}; console errors: ${errors.length}`);
for (const e of errors.slice(0, 10)) console.log("  " + e);
await browser.close();
process.exit(bad ? 1 : 0);
