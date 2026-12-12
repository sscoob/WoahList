// Real-screen quality check (headed Edge, captures the real desktop; saves NO screenshots).
// Measures what a viewer actually receives at each preset.
// Usage: npm run preview (another shell), then: node scripts/stream-perf.mjs [baseUrl]
import { chromium } from "playwright-core";

const BASE = process.argv[2] || "http://127.0.0.1:5181/WoahList/";
const CODEC = process.argv[3] || ""; // "", "video/h264", "video/vp9", "video/av1"
const PRESETS = (process.argv[4] || "1080p:60 fps,1440p:60 fps").split(",").map((x) => x.split(":"));

// A second window full of motion, so the screen really changes 60 times a second (like a movie or game).
const motion = await chromium.launch({ channel: "msedge", headless: false, args: ["--window-position=0,0", "--window-size=2560,1440", "--disable-backgrounding-occluded-windows"] });
const mp = await (await motion.newContext({ viewport: null })).newPage();
await mp.setContent(`<body style="margin:0;background:#000;overflow:hidden"><canvas id=c></canvas><script>
const c=document.getElementById('c'),x=c.getContext('2d');c.width=innerWidth;c.height=innerHeight;let t=0;
(function f(){t++;const g=x.createLinearGradient(0,0,c.width,c.height);g.addColorStop(0,'hsl('+(t*3%360)+',80%,50%)');g.addColorStop(1,'hsl('+((t*3+180)%360)+',80%,40%)');
x.fillStyle=g;x.fillRect(0,0,c.width,c.height);for(let i=0;i<60;i++){x.fillStyle='hsl('+(i*6+t)%360+',90%,60%)';const a=t/30+i;x.beginPath();x.arc(c.width/2+Math.cos(a*1.3)*c.width*0.4,c.height/2+Math.sin(a)*c.height*0.4,40+i,0,7);x.fill();}
x.fillStyle='#fff';x.font='bold 64px sans-serif';x.fillText('frame '+t,60,120);requestAnimationFrame(f)})();
</script></body>`);
const browser = await chromium.launch({
  channel: "msedge",
  headless: false,
  args: [
    "--auto-select-desktop-capture-source=Entire screen",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--window-size=900,700",
  ],
});
const until = async (fn, ms = 30000, what = "condition") => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return Date.now() - t0;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Timed out waiting for " + what);
};
const fmt = (s) => (s ? `${s.w}x${s.h} @ ${Math.round(s.fps ?? 0)} fps, ${(s.mbps ?? 0).toFixed(1)} Mbps, ${s.codec} [${s.impl}]${s.hw ? " (hw)" : ""}${s.limit ? " limit=" + s.limit : ""}` : "none");
try {
  const a = await (await browser.newContext({ viewport: null })).newPage();
  a.on("console", (m) => m.text().includes("[woahlist]") && console.log("  A console:", m.text()));
  await a.goto(BASE);
  if (CODEC) {
    await a.evaluate((c) => localStorage.setItem("wl:codec", c), CODEC);
    await a.reload();
  }
  console.log("hardware codec pick:", await a.evaluate(() => globalThis.__woahstream.hardwareCodec()));
  console.log("encodingInfo:", JSON.stringify(await a.evaluate(async () => {
    const out = {};
    for (const type of ["webrtc", "record"])
      for (const ct of ["video/H264", "video/VP8", "video/VP9", "video/AV1", 'video/mp4; codecs="avc1.42E01F"', 'video/webm; codecs="vp09.00.10.08"']) {
        try {
          const r = await navigator.mediaCapabilities.encodingInfo({ type, video: { contentType: ct, width: 1920, height: 1080, bitrate: 8e6, framerate: 60 } });
          out[type + " " + ct] = `${r.supported ? "S" : "-"}${r.smooth ? "s" : "-"}${r.powerEfficient ? "P" : "-"}`;
        } catch (e) { out[type + " " + ct] = "err " + e.name; }
      }
    return out;
  })));
  await a.getByPlaceholder("Your name").fill("Alice");
  await a.getByRole("button", { name: /Let's go/ }).click();
  await a.getByRole("button", { name: /Start a list/ }).click();
  await a.getByPlaceholder("Movie night").fill("Perf");
  await a.getByRole("button", { name: "Create list" }).click();
  const invite = await a.getByLabel("Invite link").inputValue();
  await a.keyboard.press("Escape");
  const b = await (await browser.newContext({ viewport: null })).newPage();
  await b.goto(invite);
  await b.getByPlaceholder("Your name").fill("Bob");
  await b.getByRole("button", { name: /Join the list/ }).click();
  await until(async () => (await b.locator(".side-name").textContent()) === "Perf", 45000, "B joined");

  await a.locator(".chan", { hasText: "Live" }).click();
  await a.getByRole("button", { name: "Go Live" }).first().click();
  await a.locator(".golive .qopt", { hasText: "1080p" }).click();
  await a.locator(".golive .qopt", { hasText: "60 fps" }).click();
  await a.locator(".golive .btn--live").click();
  await until(async () => (await a.locator(".mystream").count()) === 1, 15000, "A live");
  const cap = () => a.evaluate(() => { const s = document.querySelector(".mystream video")?.srcObject?.getVideoTracks()[0]?.getSettings(); return s && `${s.width}x${s.height}@${s.frameRate} ${s.resizeMode}`; });
  console.log("capture:", await cap());
  await b.locator(".chan", { hasText: "Live" }).click();
  await until(async () => (await b.locator(".live-tile").count()) === 1, 30000, "tile");
  await b.locator(".live-tile").click();
  await until(() => b.evaluate(() => (document.querySelector(".player video")?.videoWidth ?? 0) > 0), 30000, "playing");

  await mp.bringToFront();
  for (const [res, fps] of PRESETS) {
    await a.locator(".mystream .qopt", { hasText: res }).click();
    await a.locator(".mystream .qopt", { hasText: fps }).click();
    await a.waitForTimeout(500);
    console.log(`-- ${res} ${fps}: capture ${await cap()}`);
    const capFps = await a.evaluate(() => new Promise((r) => { const v = document.querySelector(".mystream video"); let n = 0; const f = () => { n++; v.requestVideoFrameCallback(f); }; v.requestVideoFrameCallback(f); setTimeout(() => r(n / 2), 2000); }));
    const drawFps = await mp.evaluate(() => new Promise((r) => { let n = 0; const f = () => { n++; requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => r(n / 2), 2000); }));
    console.log(`   capture preview fps ${capFps}, motion window fps ${drawFps}`);
    await b.mouse.move(300, 300);
    console.log(`   streamer: "${await a.locator(".mystream-side .muted").textContent()}", viewer label: "${await b.locator(".player-who small").textContent()}"`);
    for (let i = 0; i < 4; i++) {
      await b.waitForTimeout(3000);
      const rx = await b.evaluate(() => globalThis.__woahstream.viewerStats());
      const tx = await a.evaluate(() => globalThis.__woahstream.streamerStats());
      console.log(`${res} ${fps} t+${(i + 1) * 3}s  viewer: ${fmt(rx)} | sender: ${fmt(tx)}`);
    }
  }
} catch (e) {
  console.error("FAIL:", e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
  await motion.close();
}
