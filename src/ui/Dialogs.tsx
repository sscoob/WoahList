import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Check, Copy, Download, Keyboard, KeyRound, Monitor, Moon, Share, Smartphone, Sun, Upload } from "lucide-preact";
import { app, closeModal, toast, useApp, type Modal } from "../core/store";
import type { ThemePref } from "../core/theme";
import {
  codeOf,
  createRoom,
  exportTransfer,
  importBackup,
  importTransfer,
  joinRoom,
  leaveRoom,
  removeSite,
  renameRoom,
  saveSite,
  updateMe,
  updateSettings,
} from "../core/engine";
import { inviteLink } from "../core/invite";
import { COLORS, ROOM_ICONS, colorOf } from "../core/model";
import { safeUrl } from "../core/crdt";
import { prettyHost } from "../core/search";
import { CHANGELOG } from "../core/changelog";
import { exportRoomJson, exportRoomMarkdown } from "../core/export";
import { planImport, type ImportPlan } from "../core/import";
import { VERSION, applyUpdate } from "../core/update";
import { sfx } from "../core/sfx";
import { Avatar, centerOf, copyText, DlgHead, cx, isStandalone, revealFrom } from "./common";
import { Logo } from "./Logo";
import { ItemSheet } from "./ItemSheet";
import { AddDialog } from "./AddDialog";
import { JumpDialog } from "./JumpDialog";
import { Reel } from "./Reel";
import { RecapStory } from "./Recap";
import { canPromptInstall, promptInstall } from "./install";
import { GoLiveDialog } from "./Stream";
import { HelperDialog, ResetDialog } from "./ListTools";

// ---------------- host ----------------
function modalKey(m: Modal): string {
  switch (m.type) {
    case "item":
      return "item:" + m.id;
    case "reel":
      return "reel:" + m.seed;
    case "add":
      return "add:" + (m.query ?? "");
    case "join":
      return "join:" + (m.code ?? "");
    case "reset":
      return m.done ? "reset:done" : "reset";
    case "site":
      return "site:" + (m.id ?? "new");
    default:
      return m.type;
  }
}

export function ModalHost() {
  const modal = useApp((s) => s.modal);
  const [shown, setShown] = useState<Modal | null>(modal);
  const [closing, setClosing] = useState(false);
  const [dragY, setDragY] = useState(0);
  const modalRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const swipeRef = useRef<{ x: number; y: number; active: boolean } | null>(null);

  useLayoutEffect(() => {
    if (modal && !shown) opener.current = document.activeElement as HTMLElement;
    if (!modal && !shown) {
      const target = opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>(".content");
      target?.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [modal, shown]);

  useLayoutEffect(() => {
    const root = modalRef.current;
    if (!root || !shown || root.contains(document.activeElement)) return;
    (root.querySelector<HTMLElement>("[autofocus]") ?? root).focus({ preventScroll: true });
  }, [shown]);
  useEffect(() => {
    if (modal) {
      setShown(modal);
      setClosing(false);
      setDragY(0);
      return;
    }
    if (!shown) return;
    setClosing(true);
    const t = setTimeout(() => {
      setShown(null);
      setClosing(false);
      setDragY(0);
    }, 200);
    return () => clearTimeout(t);
  }, [modal]);

  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => {
      const root = modalRef.current;
      if (e.key === "Tab" && root) {
        const stops = [...root.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href], [tabindex]")]
          .filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
        const first = stops[0] ?? root;
        const last = stops.at(-1) ?? root;
        const active = document.activeElement;
        if (!root.contains(active) || active === root || active === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        sfx.close();
        closeModal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [!!modal]);

  if (!shown) return null;
  const full = shown.type === "reel" || shown.type === "recap";
  const size = full ? "full" : shown.type === "item" ? "lg" : shown.type === "add" ? "add" : shown.type === "jump" ? "jump" : "md";

  const onTouchStart = (e: TouchEvent) => {
    swipeRef.current = null;
    if (window.innerWidth > 860 || e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(".rate-track, input, textarea, select")) return;
    const scroller = modalRef.current?.querySelector<HTMLElement>(".sheet, .dlg, .add-list");
    if (scroller && scroller.scrollTop > 4) return;
    swipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, active: false };
  };
  const onTouchMove = (e: TouchEvent) => {
    const s = swipeRef.current;
    if (!s || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - s.y;
    if (!s.active && (dy < -10 || Math.abs(e.touches[0].clientX - s.x) > 10)) {
      swipeRef.current = null;
      return;
    }
    if (dy > 10) {
      s.active = true;
      setDragY(Math.min(dy * 0.85, 260));
    } else if (s.active) {
      setDragY(0);
    }
  };
  const onTouchEnd = () => {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s?.active) return;
    if (dragY > 85) {
      sfx.close();
      closeModal();
    } else setDragY(0);
  };

  return (
    <div class={cx("modal-root", closing && "is-closing")}>
      <div
        class="modal-backdrop"
        onClick={() => {
          sfx.close();
          closeModal();
        }}
      />
      <div
        ref={modalRef}
        class={cx(`modal modal--${size}`, dragY > 0 && "is-swiping")}
        style={dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined}
        role="dialog"
        tabIndex={-1}
        aria-label={shown.type === "item" ? "Title details" : shown.type === "add" ? "Add titles" : shown.type === "jump" ? "Quick jump" : shown.type === "reel" ? "Random pick" : shown.type === "recap" ? "Year recap" : "WoahList"}
        aria-modal="true"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => { swipeRef.current = null; setDragY(0); }}
      >
        {!full && <div class="sheet-handle" aria-hidden="true" />}
        <div class="modal-inner" key={modalKey(shown)}>
          {renderModal(shown)}
        </div>
      </div>
    </div>
  );
}

function renderModal(m: Modal) {
  switch (m.type) {
    case "item":
      return <ItemSheet id={m.id} ids={m.ids} />;
    case "add":
      return <AddDialog initialQuery={m.query} />;
    case "jump":
      return <JumpDialog />;
    case "reel":
      return <Reel spin={m} />;
    case "recap":
      return <RecapStory />;
    case "create":
      return <CreateJoin />;
    case "join":
      return <CreateJoin joinCode={m.code ?? ""} />;
    case "invite":
      return <Invite />;
    case "list-settings":
      return <ListSettings />;
    case "leave":
      return <Leave />;
    case "settings":
      return <SettingsDialog />;
    case "site":
      return <SiteDialog id={m.id} />;
    case "install":
      return <InstallHelp />;
    case "transfer":
      return <TransferDialog />;
    case "golive":
      return <GoLiveDialog />;
    case "shortcuts":
      return <ShortcutsDialog />;
    case "reset":
      return <ResetDialog pub={m.pub} done={m.done} />;
    case "helper":
      return <HelperDialog />;
  }
}

// ---------------- create / join ----------------
export function IconPicker(props: { icon: string; color: number; onIcon: (i: string) => void; onColor: (c: number) => void }) {
  return (
    <div class="picker">
      <div class="picker-preview" style={{ "--lc": colorOf(props.color) }}>
        {props.icon}
      </div>
      <div class="picker-grids">
        <div class="emoji-grid">
          {ROOM_ICONS.map((e) => (
            <button
              type="button"
              key={e}
              class={cx("emoji", props.icon === e && "is-on")}
              onClick={() => {
                props.onIcon(e);
                sfx.tap();
              }}
            >
              {e}
            </button>
          ))}
        </div>
        <ColorRow value={props.color} onChange={props.onColor} />
      </div>
    </div>
  );
}

export function ColorRow({ value, onChange }: { value: number; onChange: (c: number) => void }) {
  return (
    <div class="colors" role="radiogroup" aria-label="Color">
      {COLORS.map((c, i) => (
        <button
          type="button"
          key={c}
          role="radio"
          aria-checked={value === i}
          aria-label={`Color ${i + 1}`}
          class={cx("swatch", value === i && "is-on")}
          style={{ background: c }}
          onClick={() => {
            onChange(i);
            sfx.tap();
          }}
        />
      ))}
    </div>
  );
}

function CreateJoin({ joinCode }: { joinCode?: string }) {
  const [tab, setTab] = useState<"create" | "join">(joinCode !== undefined ? "join" : "create");
  const [name, setName] = useState("");
  const [icon, setIcon] = useState(ROOM_ICONS[Math.floor(Math.random() * 6)]);
  const [color, setColor] = useState(0);
  const [code, setCode] = useState(joinCode ?? "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const create = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const tag = await createRoom(name || `${app.get().me?.name ?? "Our"}'s list`, icon, color);
    setBusy(false);
    if (!tag) return;
    sfx.success();
    app.set({ modal: { type: "invite" } });
  };

  const join = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const r = await joinRoom(code);
    setBusy(false);
    if (!r.ok) {
      setErr(r.error);
      sfx.error();
      return;
    }
    sfx.success();
    closeModal();
    toast(r.already ? "You're already in this list." : "Joined! Loading the list…", { kind: "ok" });
  };

  return (
    <div class="dlg">
      <DlgHead title={tab === "create" ? "Start a new list" : "Join a friend's list"} sub={tab === "create" ? "Invite friends and pick what to watch or read together." : "Paste the invite link or code they sent you."} />
      <div class="tabs">
        <button class={cx("tab", tab === "create" && "is-on")} onClick={() => setTab("create")}>
          Create
        </button>
        <button class={cx("tab", tab === "join" && "is-on")} onClick={() => setTab("join")}>
          Join
        </button>
      </div>
      {tab === "create" ? (
        <form class="dlg-body" onSubmit={create} key="c">
          <IconPicker icon={icon} color={color} onIcon={setIcon} onColor={setColor} />
          <label class="field">
            <span>List name</span>
            <input value={name} maxLength={40} placeholder="Movie night" autoFocus onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          </label>
          <button class="btn btn--primary btn--block" disabled={busy}>
            Create list
          </button>
        </form>
      ) : (
        <form class="dlg-body" onSubmit={join} key="j">
          <label class="field">
            <span>Invite link or code</span>
            <input
              value={code}
              autoFocus
              placeholder="https://…#/join/…"
              onInput={(e) => {
                setCode((e.target as HTMLInputElement).value);
                setErr("");
              }}
            />
          </label>
          {err && <p class="form-err">{err}</p>}
          <button class="btn btn--primary btn--block" disabled={busy || !code.trim()}>
            Join list
          </button>
        </form>
      )}
    </div>
  );
}

// ---------------- invite ----------------
export function CopyField({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!await copyText(value)) return;
    setCopied(true);
    sfx.copy();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div class={cx("copy", copied && "is-copied")}>
      <input readOnly value={value} onFocus={(e) => (e.target as HTMLInputElement).select()} aria-label={label} />
      <button class="btn btn--primary btn--sm" onClick={copy}>
        {copied ? <Check size={16} /> : <Copy size={16} />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Invite() {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  if (!tag) return null;
  const link = inviteLink(codeOf(tag));
  const canShare = typeof navigator.share === "function";
  return (
    <div class="dlg">
      <DlgHead title={`Invite friends to ${view?.meta?.name ?? "this list"}`} sub="Send them this link. They open it, pick a name, and they're in." />
      <div class="dlg-body">
        <CopyField value={link} label="Invite link" />
        {canShare && (
          <button
            class="btn btn--ghost btn--block"
            onClick={() => navigator.share({ title: "Join my WoahList", text: `Join "${view?.meta?.name ?? "my list"}" on WoahList`, url: link }).catch(() => {})}
          >
            <Share size={16} /> Share…
          </button>
        )}
        <p class="note">
          <KeyRound size={14} /> The link is the key. Anyone who has it can see and edit this list, so only share it with friends.
        </p>
        <button class="link-btn" onClick={() => app.set({ modal: { type: "reset" } })}>
          Link got out, or want to remove someone? Reset it
        </button>
      </div>
    </div>
  );
}

// ---------------- list settings ----------------
const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function ImportJson({ tag }: { tag: string }) {
  const picker = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [reading, setReading] = useState(false);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [error, setError] = useState("");
  const preview = async (file: File) => {
    if (busy.current) return;
    busy.current = true;
    setReading(true);
    setPlan(null);
    setError("");
    try {
      const text = await file.text();
      const view = app.get().views[tag];
      if (view) setPlan(planImport(text, view));
    } catch (err) {
      setError(err instanceof Error && !(err instanceof DOMException) ? err.message : "Couldn't read that file. Try another backup.");
    } finally {
      busy.current = false;
      setReading(false);
    }
  };
  const confirm = () => {
    if (busy.current || !plan) return;
    busy.current = true;
    try {
      const { titles, sites } = importBackup(tag, plan);
      const added = [titles && counted(titles, "title"), sites && counted(sites, "site")].filter(Boolean);
      toast(added.length ? `Imported ${added.join(" and ")}` : "Everything is already here.", { kind: "ok" });
      sfx.success();
      setPlan(null);
    } catch {
      setError("Couldn't import the backup. Open the list and try again.");
    } finally {
      busy.current = false;
    }
  };
  return (
    <>
      <input ref={picker} hidden type="file" accept=".json,application/json" onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = "";
        if (file) void preview(file);
      }} />
      <button type="button" class="btn btn--ghost btn--sm" disabled={reading} onClick={() => picker.current?.click()}>
        <Upload size={14} /> {reading ? "Reading…" : "Import JSON"}
      </button>
      {error && <small role="alert">{error}</small>}
      {plan && (
        <div class="import-preview" role="status">
          <b>Found {counted(plan.total, "title")} — {plan.items.length} new, {plan.total - plan.items.length} already here</b>
          <small>{plan.sites.length > 0 && `Includes ${counted(plan.sites.length, "new site")}. `}Existing titles and ratings stay as they are.</small>
          {(plan.items.length > 0 || plan.sites.length > 0) && (
            <button type="button" class="btn btn--primary btn--sm" onClick={confirm}>
              Import {plan.items.length ? counted(plan.items.length, "title") : counted(plan.sites.length, "site")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

function ListSettings() {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const meta = view?.meta ?? null;
  const [name, setName] = useState(meta?.name ?? "");
  const [icon, setIcon] = useState(meta?.icon ?? "🍿");
  const [color, setColor] = useState(meta?.color ?? 0);
  const [copiedMd, setCopiedMd] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  if (!tag) return null;
  const save = (e: Event) => {
    e.preventDefault();
    renameRoom(tag, { name: name.trim() || meta?.name || "Watchlist", icon, color });
    sfx.success();
    closeModal();
  };
  const copyMarkdown = async () => {
    if (!view) return;
    const md = exportRoomMarkdown(view);
    if (!await copyText(md)) return;
    sfx.copy();
    setCopiedMd(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedMd(false), 1600);
    toast("Copied Markdown", { kind: "ok" });
  };
  const downloadJson = () => {
    if (!view) return;
    const json = exportRoomJson(view);
    const slug = (view.meta?.name || "watchlist").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "watchlist";
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.woahlist.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    sfx.copy();
    toast("Downloaded JSON", { kind: "ok" });
  };
  return (
    <div class="dlg">
      <DlgHead title="Edit list" sub="Changes show up for everyone." />
      <form class="dlg-body" onSubmit={save}>
        <IconPicker icon={icon} color={color} onIcon={setIcon} onColor={setColor} />
        <label class="field">
          <span>List name</span>
          <input value={name} maxLength={40} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
        {view && (
          <div class="set-row export-row">
            <div>
              <b>Export list or import a backup</b>
              <small>Copy the list or save and restore a JSON backup.</small>
            </div>
            <div class="export-acts">
              <button type="button" class="btn btn--ghost btn--sm" onClick={() => void copyMarkdown()}>
                {copiedMd ? <Check size={14} /> : <Copy size={14} />}
                {copiedMd ? "Copied" : "Copy Markdown"}
              </button>
              <button type="button" class="btn btn--ghost btn--sm" onClick={downloadJson}>
                <Download size={14} />
                Download JSON
              </button>
              <ImportJson key={tag} tag={tag} />
            </div>
          </div>
        )}
        <div class="set-row">
          <div>
            <b>Reset invite link</b>
            <small>Turn off the old link or remove someone</small>
          </div>
          <button type="button" class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "reset" } })}>
            <KeyRound size={14} /> Reset
          </button>
        </div>
        <div class="set-row">
          <div>
            <b>Connection helper</b>
            <small>{view?.turn ? "On for streams and calls" : "For streams or calls that can't connect"}</small>
          </div>
          <button type="button" class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "helper" } })}>
            {view?.turn ? "Change" : "Set up"}
          </button>
        </div>
        <div class="row-end">
          <button type="button" class="btn btn--danger-ghost" onClick={() => app.set({ modal: { type: "leave" } })}>
            Leave list
          </button>
          <button class="btn btn--primary">Save</button>
        </div>
      </form>
    </div>
  );
}

function Leave() {
  const tag = useApp((s) => s.active);
  const meta = useApp((s) => (s.active ? s.views[s.active]?.meta : null));
  if (!tag) return null;
  return (
    <div class="dlg">
      <DlgHead title={`Leave ${meta?.name ?? "this list"}?`} />
      <div class="dlg-body">
        <p class="muted">It disappears from this device. Your ratings stay for the group. You can come back any time with the invite link.</p>
        <div class="row-end">
          <button class="btn btn--ghost" onClick={closeModal}>
            Stay
          </button>
          <button
            class="btn btn--danger"
            onClick={() => {
              sfx.remove();
              void leaveRoom(tag);
            }}
          >
            Leave
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------- sites ----------------
function SiteDialog({ id }: { id?: string }) {
  const tag = useApp((s) => s.active);
  const site = useApp((s) => (s.active && id ? s.views[s.active]?.sites.find((x) => x.id === id) : undefined));
  const [name, setName] = useState(site?.name ?? "");
  const [url, setUrl] = useState(site?.url ?? "");
  const [err, setErr] = useState("");
  if (!tag) return null;
  const save = (e: Event) => {
    e.preventDefault();
    const u = url.trim();
    const fixed = safeUrl(/^https?:\/\//i.test(u) ? u : "https://" + u);
    if (!u || !fixed || !prettyHost(fixed).includes(".")) return setErr("That link doesn't look right. Try something like netflix.com");
    const host = prettyHost(fixed);
    const nm = (name.trim() || host.split(".")[0].replace(/^./, (c) => c.toUpperCase())).slice(0, 40);
    saveSite(tag, id, nm, fixed);
    sfx.success();
    closeModal();
  };
  return (
    <div class="dlg">
      <DlgHead title={id ? "Edit site" : "Add a site"} sub="Save a place to watch or read." />
      <form class="dlg-body" onSubmit={save}>
        <label class="field">
          <span>Link</span>
          <input
            value={url}
            autoFocus
            placeholder="netflix.com"
            onInput={(e) => {
              setUrl((e.target as HTMLInputElement).value);
              setErr("");
            }}
          />
        </label>
        <label class="field">
          <span>Name (optional)</span>
          <input value={name} maxLength={40} placeholder="Netflix" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
        {err && <p class="form-err">{err}</p>}
        <div class="row-end">
          {id && (
            <button
              type="button"
              class="btn btn--danger-ghost"
              onClick={() => {
                removeSite(tag, id);
                sfx.remove();
                closeModal();
              }}
            >
              Remove
            </button>
          )}
          <button class="btn btn--primary">{id ? "Save" : "Add site"}</button>
        </div>
      </form>
    </div>
  );
}

// ---------------- settings ----------------
function Toggle({ title, hint, on, set }: { title: string; hint: string; on: boolean; set: (on: boolean) => void }) {
  return (
    <div class="set-row">
      <div>
        <b>{title}</b>
        <small>{hint}</small>
      </div>
      <button class={cx("switch", on && "is-on")} role="switch" aria-checked={on} aria-label={title} onClick={() => { sfx.pop(); set(!on); }}>
        <span />
      </button>
    </div>
  );
}

function SettingsDialog() {
  const me = useApp((s) => s.me);
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.update);
  const [name, setName] = useState(me?.name ?? "");
  const [color, setColor] = useState(me?.color ?? 0);
  if (!me) return null;
  const dirty = name.trim() !== me.name || color !== me.color;
  const saveProfile = (e: Event) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean || !dirty) return;
    setName(clean);
    updateMe(clean, color);
    sfx.success();
    toast("Profile updated", { kind: "ok" });
  };
  return (
    <div class="dlg">
      <DlgHead title="Settings" />
      <div class="dlg-body">
        <form class="set-profile-form" onSubmit={saveProfile}>
          <div class="set-profile">
            <Avatar name={name || "?"} color={color} size={56} />
            <div class="set-profile-fields">
              <label class="field">
                <span>Your name</span>
                <input value={name} maxLength={32} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
              </label>
              <ColorRow value={color} onChange={setColor} />
            </div>
          </div>
          {dirty && (
            <button type="submit" class="btn btn--primary btn--block" disabled={!name.trim()}>
              Save profile
            </button>
          )}
        </form>

        <div class="set-row set-row--wrap">
          <div>
            <b>Theme</b>
            <small>Choose dark, light, or follow your device</small>
          </div>
          <div class="theme-seg" role="radiogroup" aria-label="Theme">
            {([
              ["dark", "Dark", Moon],
              ["light", "Light", Sun],
              ["system", "System", Monitor],
            ] as const satisfies readonly [ThemePref, string, typeof Moon][]).map(([value, label, Icon]) => {
              const active = (settings.theme ?? "dark") === value;
              return (
                <button
                  type="button"
                  key={value}
                  role="radio"
                  aria-checked={active}
                  class={cx("theme-opt", active && "is-on")}
                  onClick={(e) => {
                    sfx.tap();
                    const { x, y } = centerOf(e.currentTarget);
                    if (!active) revealFrom(x, y, () => updateSettings({ theme: value }));
                  }}
                >
                  <Icon size={14} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div class="set-row">
          <div>
            <b>Sounds</b>
            <small>Soft clicks and chimes</small>
          </div>
          <button
            class={cx("switch", settings.sound && "is-on")}
            role="switch"
            aria-checked={settings.sound}
            onClick={() => {
              updateSettings({ sound: !settings.sound });
              if (!settings.sound) setTimeout(() => sfx.pop(), 10);
            }}
          >
            <span />
          </button>
        </div>
        {settings.sound && (
          <div class="set-row">
            <div>
              <b>Volume</b>
            </div>
            <input
              type="range"
              class="range"
              min={0.1}
              max={1}
              step={0.05}
              value={settings.volume}
              onInput={(e) => updateSettings({ volume: Number((e.target as HTMLInputElement).value) })}
              onChange={() => sfx.pop()}
            />
          </div>
        )}

        <Toggle title="Mascot pop-ups" hint="The little face cheers on big moments" on={settings.peek !== false} set={(peek) => updateSettings({ peek })} />
        <Toggle title="Less motion" hint="Turns off most animations" on={!!settings.calm} set={(calm) => updateSettings({ calm })} />

        {!isStandalone() && (
          <div class="set-row">
            <div>
              <b>Install the app</b>
              <small>Opens in its own window, updates itself</small>
            </div>
            <button class="btn btn--ghost btn--sm" onClick={() => void promptInstall()}>
              <Download size={15} /> Install
            </button>
          </div>
        )}
        <div class="set-row">
          <div>
            <b>Use on another device</b>
            <small>Move your name, ratings and lists</small>
          </div>
          <button class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "transfer" } })}>
            <Smartphone size={15} /> Transfer
          </button>
        </div>
        <div class="set-row only-desktop">
          <div>
            <b>Keyboard shortcuts</b>
            <small>Press ? anytime to view</small>
          </div>
          <button class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "shortcuts" } })}>
            <Keyboard size={15} /> View
          </button>
        </div>

        <div class="about">
          <Logo size={44} pokeable dressed />
          <div>
            <b>WoahList v{VERSION}</b>
            <small>{update ? `v${update} is ready` : "Up to date. Updates install themselves."}</small>
          </div>
          {update && (
            <button class="btn btn--primary btn--sm" onClick={applyUpdate}>
              Update now
            </button>
          )}
        </div>
        <details class="changelog">
          <summary>What's new</summary>
          {CHANGELOG.map((c) => (
            <div key={c.version}>
              <b>
                v{c.version} <small>{c.date}</small>
              </b>
              <ul>
                {c.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      </div>
    </div>
  );
}

function TransferDialog() {
  const [show, setShow] = useState(false);
  const [input, setInput] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div class="dlg">
      <DlgHead title="Use on another device" sub="Your profile lives on this device. A transfer code copies it, with all your lists, to another one." />
      <div class="dlg-body">
        <p class="note">
          <KeyRound size={14} /> Treat this code like a password. Anyone with it can act as you.
        </p>
        {show ? (
          <CopyField value={exportTransfer()} label="Transfer code" />
        ) : (
          <button class="btn btn--ghost btn--block" onClick={() => setShow(true)}>
            Show my transfer code
          </button>
        )}
        <div class="side-cat">On the new device</div>
        <p class="muted small">
          Open WoahList there and choose "I have a transfer code" on the welcome screen. Or paste a code here to switch this device to that profile.
        </p>
        <label class="field">
          <span>Paste a transfer code</span>
          <input
            value={input}
            placeholder="WLT1.…"
            onInput={(e) => {
              setInput((e.target as HTMLInputElement).value);
              setErr("");
            }}
          />
        </label>
        {err && <p class="form-err">{err}</p>}
        <button
          class="btn btn--primary btn--block"
          disabled={busy || !input.trim()}
          onClick={async () => {
            if (busy) return;
            setBusy(true);
            let reason = "That code doesn't look right.";
            const ok = await importTransfer(input, (message) => { reason = message; });
            setBusy(false);
            if (ok) {
              sfx.success();
              closeModal();
              toast("Profile moved to this device", { kind: "ok" });
            } else {
              sfx.error();
              setErr(reason);
            }
          }}
        >
          Use this profile
        </button>
      </div>
    </div>
  );
}

function InstallHelp() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return (
    <div class="dlg">
      <DlgHead title="Install WoahList" sub="One-time install. After that it updates itself." />
      <div class="dlg-body">
        {canPromptInstall() ? (
          <button class="btn btn--primary btn--block" onClick={() => void promptInstall()}>
            <Download size={16} /> Install now
          </button>
        ) : ios ? (
          <ol class="steps">
            <li>
              Tap the <b>Share</b> button <Share size={14} /> in Safari.
            </li>
            <li>
              Choose <b>Add to Home Screen</b>.
            </li>
            <li>
              Open WoahList from your home screen. If you joined a list in Safari, paste the invite link again inside the app.
            </li>
          </ol>
        ) : (
          <ol class="steps">
            <li>
              Open this page in <b>Chrome, Edge or Brave</b>.
            </li>
            <li>
              Click the <b>install icon</b> at the right end of the address bar (or menu → <b>Install WoahList</b>).
            </li>
            <li>That's it. It opens in its own window and updates itself.</li>
          </ol>
        )}
      </div>
    </div>
  );
}

const SHORTCUTS: [string[], string][] = [
  [["Ctrl+K", "/"], "Add a title, goal or link"],
  [["Ctrl+P", "G"], "Quick jump to any title, tab or action"],
  [["Ctrl+V"], "Paste any link directly onto a list"],
  [["Ctrl+F"], "Filter items in the current view"],
  [["←", "→"], "Step to previous or next item in details"],
  [["Shift", "Click"], "Select multiple items to move or remove"],
  [["Alt", "↑ / ↓"], "Move a card in queue order"],
  [["1 – 4"], "Switch tabs in the current list"],
  [["W", "R", "B"], "Switch between Watchlist, Readlist and Bucketlist"],
  [["5 – 8"], "Jump to Live, Sites, Activity, People"],
  [["[", "]"], "Switch between your shared lists"],
  [["F", "M"], "Full screen or mute stream · M mutes voice chat"],
  [["?"], "Open this shortcuts list"],
  [["Esc"], "Close any dialog, panel or selection"],
];

function ShortcutsDialog() {
  return (
    <div class="dlg">
      <DlgHead title="Keyboard shortcuts" sub="Quick ways to move around on a computer." />
      <div class="dlg-body">
        <div class="shortcuts">
          {SHORTCUTS.map(([keys, desc]) => (
            <div class="shortcut" key={desc}>
              <span>{desc}</span>
              <span class="shortcut-keys">
                {keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
