import { useEffect, useState } from "preact/hooks";
import { Check, CloudUpload, Download, HardDrive, History, KeyRound, LoaderCircle, Lock, RotateCcw, ShieldCheck, Smartphone } from "lucide-preact";
import { app, toast, useApp } from "../core/store";
import { backupNow, getRoom, restoreItem, restoreSnapshot } from "../core/engine";
import { exportAllRoomsJson, exportRoomJson } from "../core/export";
import { listSnapshots, requestPersistence, vaultStatus, type RoomSnapshot, type VaultStatus } from "../core/vault";
import { SHELF_LABEL } from "../core/model";
import { sfx } from "../core/sfx";
import { DlgHead, cx, timeAgo } from "./common";
import { ImportJson } from "./Dialogs";

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SafetyDialog() {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const order = useApp((s) => s.order);
  const relays = useApp((s) => s.relays);
  const online = useApp((s) => s.online);
  const unsynced = useApp((s) => (s.active ? !!s.unsynced[s.active] : false));
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [snaps, setSnaps] = useState<RoomSnapshot[]>([]);
  const [backingUp, setBackingUp] = useState(false);
  const [lastBackup, setLastBackup] = useState<{ ok: boolean; msg: string } | null>(null);

  const refresh = () => {
    void vaultStatus().then(setStatus);
    if (tag) void listSnapshots(tag).then(setSnaps);
  };

  useEffect(() => {
    refresh();
  }, [tag]);

  const runBackupNow = async () => {
    if (!tag || backingUp) return;
    setBackingUp(true);
    setLastBackup(null);
    try {
      const r = await backupNow(tag);
      refresh();
      if (r.ok) {
        sfx.success();
        const msg = r.relays > 0 ? `Backed up across ${r.relays} of ${r.total} servers + saved a local restore point.` : "Saved a local restore point.";
        setLastBackup({ ok: true, msg });
        toast(`Backed up to ${r.relays} of ${r.total} servers`, { kind: "ok" });
      } else {
        sfx.error();
        setLastBackup({ ok: false, msg: "Couldn't reach the sync servers right now. Your copy is still safe on this device." });
      }
    } finally {
      setBackingUp(false);
    }
  };

  const askPersist = async () => {
    const ok = await requestPersistence();
    refresh();
    if (ok) {
      sfx.success();
      toast("Browser storage is now marked protected", { kind: "ok" });
    } else {
      toast("Your browser decides storage protection automatically. Use Download JSON for an extra copy.");
    }
  };

  const downloadOne = () => {
    if (!view) return;
    const slug = (view.meta?.name || "watchlist").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "watchlist";
    downloadText(`${slug}.woahlist.json`, exportRoomJson(view));
    sfx.copy();
    toast("Downloaded list backup", { kind: "ok" });
  };

  const downloadAll = () => {
    const date = new Date().toISOString().slice(0, 10);
    const list = order
      .map((t) => {
        const v = getRoom(t);
        return v ? { tag: t, view: v } : null;
      })
      .filter((x): x is { tag: string; view: NonNullable<typeof view> } => !!x);
    downloadText(`woahlist-all-lists-${date}.json`, exportAllRoomsJson(list));
    sfx.copy();
    toast(`Downloaded backup of all ${order.length} lists`, { kind: "ok" });
  };

  const removed = view?.removed ?? [];
  const syncGood = online && relays.connected >= 2 && !unsynced;

  return (
    <div class="dlg safety-dlg">
      <DlgHead
        title="Data safety & backups"
        sub="Your progress, ratings and lists are encrypted, saved twice on this device, and synced across 7 servers."
      />
      <div class="dlg-body">
        <div class="safety-grid">
          <div class={cx("safety-stat", syncGood && "is-good", !online && "is-warn")}>
            <span class="safety-ico"><ShieldCheck size={17} /></span>
            <div>
              <b>{!online ? "Offline (saved locally)" : unsynced ? "Syncing changes…" : `Synced to ${relays.connected} of ${relays.total} servers`}</b>
              <small>Every change is signed and encrypted with AES-256-GCM before leaving your device.</small>
            </div>
          </div>
          <div class={cx("safety-stat", status?.supported && "is-good")}>
            <span class="safety-ico"><HardDrive size={17} /></span>
            <div>
              <b>{status?.supported ? `Device vault active · ${snaps.length} restore ${snaps.length === 1 ? "point" : "points"}` : "Local storage active"}</b>
              <small>
                {status?.persisted === true
                  ? "Protected storage is on — your browser won't randomly clear your data."
                  : "Automatic local mirror protects against accidental storage clears."}
              </small>
            </div>
            {status?.persisted === false && (
              <button type="button" class="btn btn--ghost btn--sm" onClick={() => void askPersist()}>
                Protect
              </button>
            )}
          </div>
        </div>

        {tag && view && (
          <div class="set-row set-row--wrap">
            <div>
              <b>Re-send to all servers now</b>
              <small>Re-uploads all signed history for “{view.meta?.name ?? "this list"}” so relays never drop old data.</small>
            </div>
            <button type="button" class="btn btn--primary btn--sm" disabled={backingUp || !online} onClick={() => void runBackupNow()}>
              {backingUp ? <LoaderCircle size={15} class="spin" /> : <CloudUpload size={15} />}
              {backingUp ? "Backing up…" : "Back up now"}
            </button>
          </div>
        )}
        {lastBackup && (
          <p class="safety-note" role="status">
            {lastBackup.ok && <Check size={14} />} {lastBackup.msg}
          </p>
        )}

        {tag && view && (
          <div class="set-row export-row">
            <div>
              <b>Backup files (JSON)</b>
              <small>Saves titles, progress, tags, runtimes, sites, ratings and hot takes. Restores your own ratings too.</small>
            </div>
            <div class="export-acts">
              <button type="button" class="btn btn--ghost btn--sm" onClick={downloadOne}>
                <Download size={14} /> This list
              </button>
              {order.length > 1 && (
                <button type="button" class="btn btn--ghost btn--sm" onClick={downloadAll}>
                  <Download size={14} /> All {order.length} lists
                </button>
              )}
              <ImportJson key={tag} tag={tag} />
            </div>
          </div>
        )}

        {tag && removed.length > 0 && (
          <div class="safety-sec">
            <div class="safety-sec-head">
              <b>Recently removed ({removed.length})</b>
              <small class="muted">Nothing is truly deleted — restore any title with all its ratings.</small>
            </div>
            <div class="safety-list">
              {removed.slice(0, 8).map((r) => (
                <div key={r.id} class="safety-item">
                  <div class="safety-item-text">
                    <b>{r.title}</b>
                    <small>{SHELF_LABEL[r.shelf]} · removed {timeAgo(r.at)}</small>
                  </div>
                  <button
                    type="button"
                    class="btn btn--ghost btn--sm"
                    onClick={() => {
                      restoreItem(tag, r.id);
                      sfx.pop();
                      toast(`Restored ${r.title}`, { kind: "ok" });
                    }}
                  >
                    <RotateCcw size={13} /> Restore
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tag && snaps.length > 0 && (
          <div class="safety-sec">
            <div class="safety-sec-head">
              <b><History size={14} /> Local restore points</b>
              <small class="muted">Recover missing titles or your ratings without erasing newer edits.</small>
            </div>
            <div class="safety-list">
              {snaps.map((s) => (
                <div key={s.key} class="safety-item">
                  <div class="safety-item-text">
                    <b>{new Date(s.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</b>
                    <small>{s.items} {s.items === 1 ? "item" : "items"} · {s.ratings} {s.ratings === 1 ? "rating" : "ratings"}</small>
                  </div>
                  <button
                    type="button"
                    class="btn btn--ghost btn--sm"
                    onClick={() => {
                      const res = restoreSnapshot(tag, s);
                      if (res.restored || res.ratings) {
                        sfx.success();
                        const parts = [
                          res.restored && `${res.restored} ${res.restored === 1 ? "title" : "titles"}`,
                          res.ratings && `${res.ratings} ${res.ratings === 1 ? "rating" : "ratings"}`,
                        ].filter(Boolean);
                        toast(`Restored ${parts.join(" and ")}`, { kind: "ok" });
                      } else {
                        toast("Everything in this restore point is already in your list.");
                      }
                    }}
                  >
                    <RotateCcw size={13} /> Restore missing
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div class="set-row set-row--wrap">
          <div>
            <b>Protect your identity &amp; access</b>
            <small>Save your transfer code in case you lose this device, or reset your invite link anytime.</small>
          </div>
          <div class="export-acts">
            <button type="button" class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "transfer" } })}>
              <Smartphone size={14} /> Transfer code
            </button>
            {tag && (
              <button type="button" class="btn btn--ghost btn--sm" onClick={() => app.set({ modal: { type: "reset" } })}>
                <KeyRound size={14} /> Reset invite link
              </button>
            )}
          </div>
        </div>

        <p class="note">
          <Lock size={14} /> Only people with your list's invite link can decrypt it. Relays only ever see encrypted noise.
        </p>
      </div>
    </div>
  );
}
