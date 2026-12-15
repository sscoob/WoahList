// "Install app" support. Chrome/Edge/Brave/Android give us a prompt; iPhone needs Share -> Add to Home Screen.
import { app, openModal } from "../core/store";
import { sfx } from "../core/sfx";
import { isStandalone } from "./common";

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: InstallEvent | null = null;

export function initInstall() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallEvent;
    app.set({ install: true });
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    app.set({ install: false });
    sfx.success();
  });
  // iPhone/iPad Safari never fires the prompt: still offer the how-to.
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios && !isStandalone()) app.set({ install: true });
}

export async function promptInstall() {
  if (!deferred) {
    openModal({ type: "install" });
    return;
  }
  sfx.tap();
  const event = deferred;
  deferred = null;
  app.set({ install: false });
  try {
    await event.prompt();
    await event.userChoice;
  } catch {
    openModal({ type: "install" });
  }
}

export const canPromptInstall = () => deferred !== null;
