// Boop a friend: a tiny hello that makes their mascot jump. Not stored anywhere, only works while they're here.
import { app, toast } from "./store";
import { onSignal, sendSignal } from "./engine";
import { react } from "./mascot";
import { sfx } from "./sfx";

const GAP = 3000;
const sent = new Map<string, number>();
const got = new Map<string, number>();

export function sendBoop(tag: string, pub: string, name: string): boolean {
  const now = Date.now();
  if (now - (sent.get(pub) ?? 0) < GAP) return false;
  sent.set(pub, now);
  void sendSignal(tag, { k: "boop", to: pub });
  sfx.boop(1);
  react("wink", `Booped ${name}!`);
  return true;
}

onSignal((tag, from, m) => {
  const s = app.get();
  if (m.k !== "boop" || m.to !== s.me?.pub) return;
  const member = s.views[tag]?.memberMap.get(from);
  const now = Date.now();
  if (!member || member.left || now - (got.get(from) ?? 0) < GAP - 500) return;
  got.set(from, now);
  sfx.boop(3);
  react("joy", `${member.name} booped you!`, 3400);
  toast(`${member.name} booped you`, { ms: 5000, action: { label: "Boop back", run: () => sendBoop(tag, from, member.name) } });
});
