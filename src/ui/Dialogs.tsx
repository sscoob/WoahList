import { useEffect, useRef, useState } from "preact/hooks";
import { Check, Copy, Dices, Download, Keyboard, KeyRound, Monitor, Moon, Palette, Share, ShieldCheck, Smartphone, Sun, Upload } from "lucide-preact";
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
import {
  COLORS,
  LIST_BANNERS,
  LIST_FX,
  LIST_SHAPES,
  LIST_SWATCHES,
  ROOM_ICONS,
  ROOM_ICON_GROUPS,
  colorOf,
  type ListBanner,
  type ListFx,
  type ListShape,
  type Meta,
} from "../core/model";
import { safeUrl } from "../core/crdt";
import { prettyHost } from "../core/match";
import { CHANGELOG } from "../core/changelog";
import { exportRoomJson, exportRoomMarkdown } from "../core/export";
import { extractPersonalBackup, planImport, type ImportPlan, type PersonalEntry } from "../core/import";
import { VERSION, applyUpdate } from "../core/update";
import { sfx } from "../core/sfx";
import { Avatar, ColorRow, centerOf, copyText, DlgHead, cx, isStandalone, revealFrom } from "./common";
import { Logo } from "./Logo";
import { ItemSheet } from "./ItemSheet";
import { AddDialog } from "./AddDialog";
import { JumpDialog } from "./JumpDialog";
import { Reel } from "./Reel";
import { RecapStory } from "./Recap";
import { canPromptInstall, promptInstall } from "./install";
import { GoLiveDialog } from "./Stream";
import { HelperDialog, ResetDialog } from "./ListTools";
import { SafetyDialog } from "./SafetyDialog";

/** What is inside the open dialog. The frame around it is ModalHost. */
export function DialogBody({ m }: { m: Modal }) {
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
    case "safety":
      return <SafetyDialog />;
  }
}

// ---------------- create / join ----------------
const FX_LABEL: Record<ListFx, string> = {
  none: "Still",
  float: "Float",
  pulse: "Pulse",
  wiggle: "Wiggle",
  bounce: "Bounce",
  spin: "Spin",
  shine: "Shine",
};
const SHAPE_LABEL: Record<ListShape, string> = {
  squircle: "Squircle",
  circle: "Circle",
  ring: "Ring",
  glow: "Glow",
};
const BANNER_LABEL: Record<ListBanner, string> = {
  none: "Clean",
  amber: "Amber",
  ocean: "Ocean",
  sunset: "Sunset",
  aurora: "Aurora",
  rose: "Rose",
  midnight: "Midnight",
};

function closestClassicColor(hex: string): number {
  const idx = COLORS.findIndex((c) => c.toLowerCase() === hex.toLowerCase());
  if (idx >= 0) return idx;
  const rgb = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const [r, g, b] = rgb(hex);
  let best = 0;
  let bestD = Infinity;
  COLORS.forEach((c, i) => {
    const [cr, cg, cb] = rgb(c);
    const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

export interface ListStyleDraft {
  name: string;
  desc: string;
  icon: string;
  color: number;
  bg?: string;
  fx: ListFx;
  shape: ListShape;
  banner: ListBanner;
}

export function IconPicker(props: {
  icon: string;
  color: number;
  bg?: string;
  fx?: ListFx;
  shape?: ListShape;
  banner?: ListBanner;
  name?: string;
  desc?: string;
  full?: boolean;
  onIcon: (i: string) => void;
  onColor: (c: number, bg?: string) => void;
  onFx?: (fx: ListFx) => void;
  onShape?: (shape: ListShape) => void;
  onBanner?: (banner: ListBanner) => void;
  onRandomize?: () => void;
}) {
  const [cat, setCat] = useState<string>("all");
  const activeColor = props.bg ?? colorOf(props.color);
  const fx = props.fx ?? "none";
  const shape = props.shape ?? "squircle";
  const banner = props.banner ?? "none";
  const icons = cat === "all" ? ROOM_ICONS : (ROOM_ICON_GROUPS.find((g) => g.id === cat)?.icons ?? ROOM_ICONS);

  return (
    <div class={cx("picker-rich", !props.full && "picker-rich--compact")}>
      <div class="picker-banner" data-banner={banner} style={{ "--lc": activeColor }}>
        <div class="picker-preview" data-shape={shape} data-fx={fx} style={{ "--lc": activeColor }}>
          <span class="list-ico-glyph">{props.icon || "🍿"}</span>
        </div>
        <div class="picker-banner-text">
          <b>{props.name?.trim() || "Your list"}</b>
          <small>{props.desc?.trim() || (fx !== "none" ? `${FX_LABEL[fx]} animation · ${SHAPE_LABEL[shape]}` : "Live preview — synced to everyone")}</small>
        </div>
        {props.onRandomize && (
          <button
            type="button"
            class="btn btn--ghost btn--xs picker-rand"
            onClick={() => {
              sfx.pop();
              props.onRandomize!();
            }}
          >
            <Dices size={14} /> Shuffle
          </button>
        )}
      </div>

      <div class="picker-section">
        <div class="picker-sec-head">
          <div class="chips picker-cats" role="tablist" aria-label="Icon category">
            <button
              type="button"
              role="tab"
              aria-selected={cat === "all"}
              class={cx("chip picker-cat", cat === "all" && "is-on")}
              onClick={() => {
                sfx.tap();
                setCat("all");
              }}
            >
              All
            </button>
            {ROOM_ICON_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={cat === g.id}
                class={cx("chip picker-cat", cat === g.id && "is-on")}
                onClick={() => {
                  sfx.tap();
                  setCat(g.id);
                }}
              >
                {g.label}
              </button>
            ))}
          </div>
          <label class="picker-custom-emoji" title="Type any custom emoji or 1-2 letters">
            <input
              value={props.icon}
              maxLength={8}
              placeholder="Any…"
              aria-label="Custom emoji"
              onInput={(e) => props.onIcon((e.target as HTMLInputElement).value.slice(0, 8))}
            />
          </label>
        </div>
        <div class="emoji-grid emoji-grid--wide">
          {icons.map((e) => (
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
      </div>

      <div class="picker-section">
        <span class="picker-lbl">Color</span>
        <div class="colors colors--rich">
          {LIST_SWATCHES.map((hex) => {
            const on = activeColor.toLowerCase() === hex.toLowerCase();
            return (
              <button
                type="button"
                key={hex}
                class={cx("swatch", on && "is-on")}
                style={{ background: hex }}
                aria-label={`Color ${hex}`}
                aria-pressed={on}
                onClick={() => {
                  props.onColor(closestClassicColor(hex), hex);
                  sfx.tap();
                }}
              />
            );
          })}
          <label class={cx("swatch swatch--custom", !LIST_SWATCHES.some((s) => s.toLowerCase() === activeColor.toLowerCase()) && "is-on")} title="Pick any custom color">
            <Palette size={13} />
            <input
              type="color"
              value={activeColor}
              aria-label="Custom color"
              onInput={(e) => {
                const hex = (e.target as HTMLInputElement).value.toLowerCase();
                if (/^#[0-9a-f]{6}$/.test(hex)) props.onColor(closestClassicColor(hex), hex);
              }}
            />
          </label>
        </div>
      </div>

      {props.onFx && (
        <div class="picker-section">
          <span class="picker-lbl">Icon animation</span>
          <div class="chips picker-chips" role="radiogroup" aria-label="Icon animation">
            {LIST_FX.map((opt) => (
              <button
                key={opt}
                type="button"
                role="radio"
                aria-checked={fx === opt}
                class={cx("chip", fx === opt && "is-on")}
                onClick={() => {
                  props.onFx!(opt);
                  sfx.tap();
                }}
              >
                {FX_LABEL[opt]}
              </button>
            ))}
          </div>
        </div>
      )}

      {props.full && props.onShape && (
        <div class="picker-section">
          <span class="picker-lbl">Badge style</span>
          <div class="chips picker-chips" role="radiogroup" aria-label="Badge style">
            {LIST_SHAPES.map((opt) => (
              <button
                key={opt}
                type="button"
                role="radio"
                aria-checked={shape === opt}
                class={cx("chip", shape === opt && "is-on")}
                onClick={() => {
                  props.onShape!(opt);
                  sfx.tap();
                }}
              >
                {SHAPE_LABEL[opt]}
              </button>
            ))}
          </div>
        </div>
      )}

      {props.full && props.onBanner && (
        <div class="picker-section">
          <span class="picker-lbl">Sidebar header mood</span>
          <div class="chips picker-chips" role="radiogroup" aria-label="Sidebar header mood">
            {LIST_BANNERS.map((opt) => (
              <button
                key={opt}
                type="button"
                role="radio"
                aria-checked={banner === opt}
                class={cx("chip picker-banner-chip", banner === opt && "is-on")}
                data-banner-dot={opt}
                onClick={() => {
                  props.onBanner!(opt);
                  sfx.tap();
                }}
              >
                <i class="banner-dot" data-banner={opt} />
                {BANNER_LABEL[opt]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CreateJoin({ joinCode }: { joinCode?: string }) {
  const [tab, setTab] = useState<"create" | "join">(joinCode !== undefined ? "join" : "create");
  const [name, setName] = useState("");
  const [icon, setIcon] = useState(ROOM_ICONS[Math.floor(Math.random() * 10)]);
  const [color, setColor] = useState(0);
  const [bg, setBg] = useState<string | undefined>(undefined);
  const [fx, setFx] = useState<ListFx>("none");
  const [code, setCode] = useState(joinCode ?? "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const create = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const tag = await createRoom(name || `${app.get().me?.name ?? "Our"}'s list`, icon, color, { bg, fx });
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
          <IconPicker
            icon={icon}
            color={color}
            bg={bg}
            fx={fx}
            name={name}
            onIcon={setIcon}
            onColor={(c, hex) => {
              setColor(c);
              setBg(hex);
            }}
            onFx={setFx}
          />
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

export function ImportJson({ tag }: { tag: string }) {
  const picker = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [reading, setReading] = useState(false);
  const [plan, setPlan] = useState<{ base: ImportPlan; personal: PersonalEntry[] } | null>(null);
  const [error, setError] = useState("");
  const preview = async (file: File) => {
    if (busy.current) return;
    busy.current = true;
    setReading(true);
    setPlan(null);
    setError("");
    try {
      const text = await file.text();
      const s = app.get();
      const view = s.views[tag];
      if (view) {
        const base = planImport(text, view);
        const personal = s.me ? extractPersonalBackup(text, s.me) : [];
        setPlan({ base, personal });
      }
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
      const res = importBackup(tag, plan.base, plan.personal);
      const ratings = "ratings" in res ? res.ratings : 0;
      const added = [
        res.titles && counted(res.titles, "title"),
        ratings && counted(ratings, "rating"),
        res.sites && counted(res.sites, "site"),
      ].filter(Boolean);
      toast(added.length ? `Imported ${added.join(", ")}` : "Everything is already here.", { kind: "ok" });
      sfx.success();
      setPlan(null);
    } catch {
      setError("Couldn't import the backup. Open the list and try again.");
    } finally {
      busy.current = false;
    }
  };
  const ratingCount = plan
    ? plan.personal.reduce((n, p) => n + (p.rating !== undefined ? 1 : 0) + Object.keys(p.epRatings ?? {}).length, 0)
    : 0;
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
          <b>Found {counted(plan.base.total, "title")} — {plan.base.items.length} new, {plan.base.total - plan.base.items.length} already here</b>
          <small>
            {plan.base.sites.length > 0 && `Includes ${counted(plan.base.sites.length, "new site")}. `}
            {ratingCount > 0 && `Includes ${counted(ratingCount, "of your ratings")}. `}
            Existing titles and ratings stay as they are.
          </small>
          {(plan.base.items.length > 0 || plan.base.sites.length > 0 || ratingCount > 0) && (
            <button type="button" class="btn btn--primary btn--sm" onClick={confirm}>
              Import {plan.base.items.length ? counted(plan.base.items.length, "title") : ratingCount ? counted(ratingCount, "rating") : counted(plan.base.sites.length, "site")}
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
  const [desc, setDesc] = useState(meta?.desc ?? "");
  const [icon, setIcon] = useState(meta?.icon ?? "🍿");
  const [color, setColor] = useState(meta?.color ?? 0);
  const [bg, setBg] = useState<string | undefined>(meta?.bg);
  const [fx, setFx] = useState<ListFx>(meta?.fx ?? "none");
  const [shape, setShape] = useState<ListShape>(meta?.shape ?? "squircle");
  const [banner, setBanner] = useState<ListBanner>(meta?.banner ?? "none");
  const [copiedMd, setCopiedMd] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  if (!tag) return null;
  const randomize = () => {
    const pick = <T,>(arr: readonly T[]) => arr[Math.floor(Math.random() * arr.length)];
    const hex = pick(LIST_SWATCHES);
    setIcon(pick(ROOM_ICONS));
    setColor(closestClassicColor(hex));
    setBg(hex);
    setFx(pick(LIST_FX.slice(1)));
    setShape(pick(LIST_SHAPES));
    setBanner(pick(LIST_BANNERS.slice(1)));
  };
  const save = (e: Event) => {
    e.preventDefault();
    const next: Meta = {
      name: name.trim() || meta?.name || "Watchlist",
      icon: icon.trim() || "🍿",
      color,
      ...(desc.trim() ? { desc: desc.trim().slice(0, 80) } : {}),
      ...(bg ? { bg } : {}),
      ...(fx !== "none" ? { fx } : {}),
      ...(shape !== "squircle" ? { shape } : {}),
      ...(banner !== "none" ? { banner } : {}),
    };
    renameRoom(tag, next);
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
    <div class="dlg dlg--list-edit">
      <DlgHead title="Edit list" sub="Changes show up for everyone." />
      <form class="dlg-body" onSubmit={save}>
        <IconPicker
          full
          icon={icon}
          color={color}
          bg={bg}
          fx={fx}
          shape={shape}
          banner={banner}
          name={name}
          desc={desc}
          onIcon={setIcon}
          onColor={(c, hex) => {
            setColor(c);
            setBg(hex);
          }}
          onFx={setFx}
          onShape={setShape}
          onBanner={setBanner}
          onRandomize={randomize}
        />
        <div class="edit-list-fields">
          <label class="field">
            <span>List name</span>
            <input value={name} maxLength={40} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          </label>
          <label class="field">
            <span>Tagline <small class="muted">(optional)</small></span>
            <input
              value={desc}
              maxLength={80}
              placeholder="e.g. Friday movie nights & anime"
              onInput={(e) => setDesc((e.target as HTMLInputElement).value)}
            />
          </label>
        </div>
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
            <b>Data safety &amp; backups</b>
            <small>Check server sync, device vault, and restore points</small>
          </div>
          <button type="button" class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "safety" } })}>
            <ShieldCheck size={14} /> Open
          </button>
        </div>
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

        <Toggle title="Spoiler-free ratings" hint="Hide friends' scores until you rate a title" on={!!settings.blind} set={(blind) => updateSettings({ blind })} />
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
            <b>Data safety &amp; backups</b>
            <small>Sync health, device vault, restore removed titles</small>
          </div>
          <button class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "safety" } })}>
            <ShieldCheck size={15} /> Open
          </button>
        </div>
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
