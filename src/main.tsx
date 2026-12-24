import { render } from "preact";
import "@fontsource-variable/inter/wght.css";
import "./styles/tokens.css";
import "./styles/app.css";
import { App } from "./ui/App";
import { boot } from "./core/engine";
import { app } from "./core/store";
import { startUpdates } from "./core/update";
import { initInstall } from "./ui/install";
import "./core/stream";
import "./core/voice";
import "./core/boop";
import "./styles/motion.css";
import "./styles/cinema.css";
import { initMascot } from "./core/mascot";

initInstall();
initMascot();
render(<App />, document.getElementById("app")!);

void boot().then(() => {
  startUpdates();
  // Android "Share to WoahList": open the add dialog with the shared link or text.
  const params = new URLSearchParams(location.search);
  const raw = [params.get("url"), params.get("text"), params.get("title")].filter(Boolean).join(" ");
  if (raw) {
    history.replaceState(null, "", location.pathname + location.hash);
    const link = raw.match(/https?:\/\/\S+/)?.[0];
    const s = app.get();
    if (s.boot === "ready" && s.active) app.set({ modal: { type: "add", query: (link ?? raw).trim().slice(0, 500) } });
  }
});

window.addEventListener("error", (e) => console.error("[woahlist]", e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => console.error("[woahlist]", e.reason));
