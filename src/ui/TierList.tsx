import { useEffect, useMemo, useState } from "preact/hooks";
import { Download, LoaderCircle, Share2, Users } from "lucide-preact";
import type { RoomView } from "../core/crdt";
import { SHELF_LABEL, catOf, fmtRating, type Shelf } from "../core/model";
import { buildTierList } from "../core/tiers";
import { sfx } from "../core/sfx";
import { openModal, toast, useApp } from "../core/store";
import { drawTierCard } from "./tierCard";
import { Avatar, BucketIcon, Empty, Poster, RatingChip, cx, tip } from "./common";

export function TierList({ view, fixedShelf }: { view: RoomView; fixedShelf?: "watch" | "read" }) {
  const myPub = useApp((s) => s.me?.pub);
  const [member, setMember] = useState<string>("crew");
  const [shelf, setShelf] = useState<Shelf | "all">(fixedShelf ?? "all");
  const [saving, setSaving] = useState(false);
  const activeShelf: Shelf | "all" = fixedShelf ?? shelf;

  const data = useMemo(() => buildTierList(view, { shelf: activeShelf, member }), [view, activeShelf, member]);

  // Reset filters cleanly if a selected member or shelf no longer has rated items.
  useEffect(() => {
    if (member !== "crew" && !data.raters.some((r) => r.member.pub === member)) setMember("crew");
  }, [member, data.raters]);

  useEffect(() => {
    if (!fixedShelf && shelf !== "all" && !data.shelves.includes(shelf)) setShelf("all");
  }, [fixedShelf, shelf, data.shelves]);

  if (data.total === 0) {
    const label = fixedShelf ? SHELF_LABEL[fixedShelf] : null;
    const hint =
      fixedShelf === "watch"
        ? "Rate a few movies, shows or anime and your Watchlist tier list builds itself here."
        : fixedShelf === "read"
          ? "Rate a few manga, manhwa, novels or books and your Readlist tier list builds itself here."
          : "Rate a few titles and your crew's tier list builds itself here.";
    return (
      <Empty
        title={label ? `No ${label} ratings yet` : "No ratings yet"}
        text={hint}
        face="sleepy"
      />
    );
  }

  const chosenMember = member === "crew" ? null : data.raters.find((r) => r.member.pub === member)?.member ?? null;
  const whoLabel = chosenMember ? (chosenMember.pub === myPub ? "Your" : `${chosenMember.name}'s`) : "Crew";
  const shelfLabel = activeShelf === "all" ? "" : ` · ${SHELF_LABEL[activeShelf]}`;
  const listName = view.meta?.name || "WoahList";

  const exportImage = async (share: boolean) => {
    if (saving || !data.rows.length) return;
    setSaving(true);
    try {
      const subtitle = `${whoLabel} ratings${shelfLabel} · ${data.total} rated`;
      const blob = await drawTierCard(data, { listName, subtitle });
      const slug = listName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "woahlist";
      const fileName = `${slug}-tier-list.png`;
      const file = new File([blob], fileName, { type: "image/png" });
      if (share && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: `${listName} Tier List` }).catch(() => {});
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      sfx.success();
      toast("Tier list picture saved", { kind: "ok" });
    } catch {
      sfx.error();
      toast("Couldn't make the picture right now. Try again.", { kind: "error" });
    } finally {
      setSaving(false);
    }
  };

  const canShareFiles = typeof navigator !== "undefined" && matchMedia("(hover: none)").matches && typeof navigator.share === "function";

  return (
    <div class="tiers-panel">
      <div class="tiers-head">
        <div class="tiers-filters">
          <div class="chips" role="group" aria-label="Whose ratings">
            <button
              type="button"
              class={cx("chip", member === "crew" && "is-on")}
              aria-pressed={member === "crew"}
              onClick={() => {
                sfx.tap();
                setMember("crew");
              }}
            >
              <Users size={13} />
              Everyone
            </button>
            {data.raters.map((r) => (
              <button
                key={r.member.pub}
                type="button"
                class={cx("chip tier-who-chip", member === r.member.pub && "is-on")}
                aria-pressed={member === r.member.pub}
                onClick={() => {
                  sfx.tap();
                  setMember(r.member.pub);
                }}
              >
                <Avatar name={r.member.name} color={r.member.color} size={18} />
                <span>{r.member.pub === myPub ? "You" : r.member.name}</span>
              </button>
            ))}
          </div>
          {!fixedShelf && data.shelves.length > 1 && (
            <div class="chips" role="group" aria-label="Filter by list">
              <button
                type="button"
                class={cx("chip", shelf === "all" && "is-on")}
                aria-pressed={shelf === "all"}
                onClick={() => {
                  sfx.tap();
                  setShelf("all");
                }}
              >
                All
              </button>
              {data.shelves.map((s) => (
                <button
                  key={s}
                  type="button"
                  class={cx("chip", shelf === s && "is-on")}
                  aria-pressed={shelf === s}
                  onClick={() => {
                    sfx.tap();
                    setShelf(s);
                  }}
                >
                  {SHELF_LABEL[s]}
                </button>
              ))}
            </div>
          )}
        </div>
        <div class="tiers-acts">
          {canShareFiles && (
            <button type="button" class="btn btn--ghost btn--sm" disabled={saving || !data.total} onClick={() => void exportImage(true)}>
              <Share2 size={15} /> Share
            </button>
          )}
          <button type="button" class="btn btn--primary btn--sm" disabled={saving || !data.total} onClick={() => void exportImage(false)}>
            {saving ? <LoaderCircle size={15} class="spin" /> : <Download size={15} />}
            {saving ? "Drawing…" : "Save picture"}
          </button>
        </div>
      </div>

      <div class="tier-rows" role="list" aria-label="Tier list">
        {data.rows.map((row, idx) => (
          <section
            key={row.tier.key}
            role="listitem"
            class={cx("tier-band", `tier-band--${row.tier.key}`)}
            style={{ "--i": idx }}
          >
            <div class="tier-badge" {...tip(`${row.tier.hint} (${row.tier.range})`)}>
              <b>{row.tier.label}</b>
              <small>{row.tier.range}</small>
            </div>
            <div class="tier-tiles">
              {row.items.map((entry) => {
                const label = `${entry.item.title} · ${fmtRating(Math.round(entry.score * 10) / 10)}`;
                return (
                  <button
                    key={entry.item.id}
                    type="button"
                    class={cx("tier-tile", entry.score >= 10 && "is-gold", entry.item.bucket && "is-bucket")}
                    {...tip(label)}
                    onClick={() => {
                      sfx.open();
                      openModal({ type: "item", id: entry.item.id, ids: data.orderedIds });
                    }}
                  >
                    {entry.item.bucket ? (
                      <div class="tier-goal">
                        <BucketIcon cat={entry.item.bcat} size={22} />
                        <span>{entry.item.title}</span>
                      </div>
                    ) : (
                      <Poster src={entry.item.poster} title={entry.item.title} kind={catOf(entry.item)} />
                    )}
                    <span class="tier-score">
                      <RatingChip value={entry.score} count={member === "crew" ? entry.count : undefined} size="sm" />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
