// Two list dialogs: "Reset invite link" and the optional connection helper.
import { useState } from "preact/hooks";
import { Check, Info, KeyRound, ShieldCheck } from "lucide-preact";
import { closeModal, openModal, toast, useApp } from "../core/store";
import { codeOf, peopleOf, resetInvite, setHelper } from "../core/engine";
import { cleanHelper } from "../core/crdt";
import { inviteLink } from "../core/invite";
import { sfx } from "../core/sfx";
import { Avatar, DlgHead, centerOf, confetti, cx } from "./common";
import { CopyField } from "./Dialogs";
import { Logo } from "./Logo";

// The result lives in the modal state: moving to the new list redraws every dialog from scratch.
export function ResetDialog({ pub, done }: { pub?: string; done?: { tag: string; removed: number } }) {
  const tag = useApp((s) => s.active);
  const me = useApp((s) => s.me);
  const helper = useApp((s) => (s.active ? s.views[s.active]?.turn : null));
  const [people] = useState(() => Object.entries(tag ? peopleOf(tag) : {}).filter(([p]) => p !== me?.pub).sort((a, b) => a[1].name.localeCompare(b[1].name)));
  const [out, setOut] = useState<Set<string>>(() => new Set(pub ? [pub] : []));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!tag) return null;

  if (done)
    return (
      <div class="dlg">
        <DlgHead title="New link ready" sub={done.removed ? "The people you removed can't see this list anymore." : "The old link doesn't work anymore."} />
        <div class="dlg-body">
          <div class="reset-done">
            <Logo size={84} mood="joy" pokeable />
          </div>
          <CopyField value={inviteLink(codeOf(done.tag))} label="New invite link" />
          <p class="note">
            <Info size={14} /> Friends you kept don't need this link. They move over by themselves the next time they open WoahList, and their ratings come with them.
          </p>
          <div class="row-end">
            <button class="btn btn--primary" onClick={closeModal}>
              Done
            </button>
          </div>
        </div>
      </div>
    );

  const run = async (e: MouseEvent) => {
    if (busy) return;
    const spot = centerOf(e.currentTarget as Element);
    setBusy(true);
    setErr("");
    const r = await resetInvite(tag, [...out]).catch(() => ({ ok: false as const, error: "Something went wrong, so nothing changed. Try again." }));
    setBusy(false);
    if (!r.ok) {
      sfx.error();
      setErr(r.error);
      return;
    }
    sfx.finish();
    confetti(spot.x, spot.y, 18);
    openModal({ type: "reset", done: { tag: r.tag, removed: out.size } });
  };

  return (
    <div class="dlg">
      <DlgHead title="Reset invite link" sub="Makes a new link and turns off the old one." />
      <div class="dlg-body">
        {people.length > 0 ? (
          <>
            <p class="muted small">Tap anyone you want to remove. Everyone else stays.</p>
            <div class="keep-list">
              {people.map(([p, g], i) => {
                const gone = out.has(p);
                return (
                  <button
                    key={p}
                    type="button"
                    role="switch"
                    aria-checked={!gone}
                    aria-label={`Keep ${g.name}`}
                    disabled={busy}
                    class={cx("keep", gone && "is-out")}
                    style={{ "--i": i }}
                    onClick={() => {
                      const next = new Set(out);
                      if (gone) next.delete(p);
                      else next.add(p);
                      setOut(next);
                      if (gone) sfx.pop();
                      else sfx.unpop();
                    }}
                  >
                    <Avatar name={g.name} color={g.color} size={34} />
                    <span class="keep-name">
                      <b>{g.name}</b>
                      {g.waiting && <small>Hasn't opened the app since the last reset</small>}
                    </span>
                    <span class="keep-state">{gone ? "Remove" : <><Check size={14} /> Stays</>}</span>
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <p class="muted">Only you are in this list. Anyone holding the old link will need the new one.</p>
        )}
        <p class="note">
          <KeyRound size={14} />
          <span>
            {out.size > 0 && <>Removed people lose access to everything new, and their ratings go with them. What they already saw stays on their device. </>}
            Friends' ratings show up again as each friend opens the app.
            {helper && out.size > 0 && <> They also know this list's connection helper password, so change that too.</>}
          </span>
        </p>
        {err && <p class="form-err" role="alert">{err}</p>}
        <div class="row-end">
          <button class="btn btn--ghost" disabled={busy} onClick={closeModal}>
            Cancel
          </button>
          <button class={cx("btn", out.size ? "btn--danger" : "btn--primary")} disabled={busy} onClick={(e) => void run(e)}>
            <ShieldCheck size={16} /> {busy ? "Moving the list…" : out.size ? `Remove ${out.size} and reset` : "Reset link"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function HelperDialog() {
  const tag = useApp((s) => s.active);
  const cur = useApp((s) => (s.active ? s.views[s.active]?.turn ?? null : null));
  const [url, setUrl] = useState(cur?.url ?? "");
  const [user, setUser] = useState(cur?.user ?? "");
  const [pass, setPass] = useState(cur?.pass ?? "");
  const [err, setErr] = useState("");
  if (!tag) return null;
  const field = (label: string, value: string, set: (v: string) => void, placeholder = "") => (
    <label class="field">
      <span>{label}</span>
      <input type="text" value={value} placeholder={placeholder} autoComplete="off" autocapitalize="off" spellcheck={false}
        onInput={(e) => { set((e.target as HTMLInputElement).value); setErr(""); }} />
    </label>
  );
  const save = (e: Event) => {
    e.preventDefault();
    const address = url.trim();
    const helper = cleanHelper({ url: /^turns?:/i.test(address) ? address : "turn:" + address, user, pass });
    if (!helper) {
      sfx.error();
      return setErr("Fill in all three boxes. The address looks like turn:example.com:3478");
    }
    setHelper(tag, helper);
    sfx.success();
    closeModal();
    toast("Connection helper saved for everyone in this list", { kind: "ok" });
  };
  return (
    <div class="dlg">
      <DlgHead title="Connection helper" sub="Optional. Only needed if a stream or call can't connect." />
      <form class="dlg-body" onSubmit={save}>
        <p class="muted small">
          Some networks block direct connections. A helper (called a TURN server) passes the video along instead. One friend makes a free account with a TURN provider, such as{" "}
          <a class="text-link" href="https://www.metered.ca/stun-turn" target="_blank" rel="noopener noreferrer">Metered</a> or{" "}
          <a class="text-link" href="https://www.expressturn.com/" target="_blank" rel="noopener noreferrer">ExpressTURN</a>, and pastes the details here. Free plans have a monthly limit.
        </p>
        {field("Server address", url, setUrl, "turn:example.com:3478")}
        {field("Username", user, setUser)}
        {field("Password", pass, setPass)}
        <p class="note">
          <KeyRound size={14} /> Everyone in this list can use these details. Don't use a password you use anywhere else.
        </p>
        {err && <p class="form-err" role="alert">{err}</p>}
        <div class="row-end">
          {cur && (
            <button type="button" class="btn btn--danger-ghost" onClick={() => {
              setHelper(tag, null);
              sfx.remove();
              closeModal();
            }}>
              Remove
            </button>
          )}
          <button type="button" class="btn btn--ghost" onClick={() => openModal({ type: "list-settings" })}>
            Back
          </button>
          <button class="btn btn--primary">Save</button>
        </div>
      </form>
    </div>
  );
}
