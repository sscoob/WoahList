import { useState } from "preact/hooks";
import { ArrowRight } from "lucide-preact";
import { useApp } from "../core/store";
import { createMe, finishOnboarding, importTransfer } from "../core/engine";
import { colorOf } from "../core/model";
import { sfx } from "../core/sfx";
import { Avatar } from "./common";
import { Logo } from "./Logo";
import { ColorRow } from "./Dialogs";

export function Onboarding() {
  const pending = useApp((s) => s.pendingJoin);
  const [name, setName] = useState("");
  const [color, setColor] = useState(() => Math.floor(Math.random() * 8));
  const [mode, setMode] = useState<"name" | "transfer">("name");
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const go = (e: Event) => {
    e.preventDefault();
    if (!name.trim()) {
      sfx.error();
      setErr("Type a name first. Anything works.");
      return;
    }
    sfx.success();
    createMe(name, color);
    void finishOnboarding();
  };

  return (
    <div class="onboard">
      <div class="onboard-glow" style={{ "--lc": colorOf(color) }} />
      <div class="onboard-drift" aria-hidden="true">
        {["🍿", "🎬", "📚", "⭐", "🎮", "✈️", "🎧", "🍜"].map((e, i) => <span key={e} style={{ "--i": i }}>{e}</span>)}
      </div>
      <div class="onboard-card">
        <div class="onboard-logo">
          <Logo size={104} mood={err ? "dizzy" : mode === "transfer" ? "wink" : name.trim() ? (name.trim().length > 12 ? "star" : "happy") : "curious"} pokeable />
        </div>
        <h1>
          WoahList<span class="dot">.</span>
        </h1>
        <p class="onboard-lead">
          {pending ? "You got invited to a list. Pick a name so your friends know it's you." : "Plan what to watch, read and do with friends. No accounts, no ads, free forever."}
        </p>
        {mode === "name" ? (
          <form key="name" onSubmit={go} class="onboard-form">
            <label class="field">
              <span>What should friends call you?</span>
              <div class="onboard-name">
                <Avatar name={name || "?"} color={color} size={40} />
                <input
                  value={name}
                  maxLength={32}
                  autoFocus
                  placeholder="Your name"
                  onInput={(e) => {
                    setName((e.target as HTMLInputElement).value);
                    setErr("");
                  }}
                />
              </div>
            </label>
            <ColorRow value={color} onChange={setColor} />
            {err && <p class="form-err" role="alert">{err}</p>}
            <button class="btn btn--primary btn--block btn--lg">
              {pending ? "Join the list" : "Let's go"} <ArrowRight size={18} />
            </button>
            <button type="button" class="link-btn onboard-alt" onClick={() => { setErr(""); setMode("transfer"); }}>
              I have a transfer code from another device
            </button>
          </form>
        ) : (
          <form
            key="transfer"
            class="onboard-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              setBusy(true);
              const ok = await importTransfer(code);
              setBusy(false);
              if (ok) {
                sfx.success();
                void finishOnboarding();
              } else {
                sfx.error();
                setErr("That code doesn't look right.");
              }
            }}
          >
            <label class="field">
              <span>Transfer code</span>
              <input
                value={code}
                autoFocus
                placeholder="WLT1.…"
                onInput={(e) => {
                  setCode((e.target as HTMLInputElement).value);
                  setErr("");
                }}
              />
            </label>
            {err && <p class="form-err" role="alert">{err}</p>}
            <button class="btn btn--primary btn--block btn--lg" disabled={busy || !code.trim()}>
              Continue
            </button>
            <button type="button" class="link-btn onboard-alt" disabled={busy} onClick={() => { setErr(""); setMode("name"); }}>
              Back
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
