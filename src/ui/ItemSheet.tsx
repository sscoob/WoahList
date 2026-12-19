import { useEffect, useRef, useState } from "preact/hooks";
import { ArrowDown, ArrowUp, ArrowUpToLine, Check, Clock, Copy, ExternalLink, Pencil, Play, Trash, X } from "lucide-preact";
import { closeModal, toast, useApp } from "../core/store";
import { editItem, moveInNext, moveToTop, rate, removeItem, restoreItem, setProgress, setTags, setTake, setWatching, startParty } from "../core/engine";
import { CATS, CAT_LABEL, MAX_TAGS, STATUSES, SHELF_LABEL, SHELF_STATUS_INFO, shelfOf, bumpProgress, catOf, colorOf, isReading, normalizeTags, ratingLabel, splitCat, type Cat, type Fmt, type Kind, type ProgressVal, type Status } from "../core/model";
import { safeUrl, shelfItems } from "../core/crdt";
import { prettyHost, siteSearchUrl } from "../core/search";
import { sfx } from "../core/sfx";
import { Avatar, copyText, Poster, RatingChip, KindIcon, cx, timeAgo, tip, useActiveRect } from "./common";
import { RatingSlider } from "./RatingSlider";
import { moveItem, VoteButton } from "./Board";

const MOODS = ["cozy", "hype", "cry", "late-night", "rewatch", "spooky", "short", "peak"];

function TagEditor({ tags, save }: { tags: string[]; save: (tags: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const full = tags.length >= MAX_TAGS;
  const add = (text: string) => {
    const next = normalizeTags([...tags, ...text.split(",")]);
    if (next.length > tags.length) {
      save(next);
      sfx.tap();
    }
    setDraft("");
  };
  return (
    <section class="sheet-sec">
      <div class="sheet-sec-head">
        <h4>Tags</h4>
        <small class="muted">{full ? "Remove a tag to add another" : `${tags.length} of ${MAX_TAGS}`}</small>
      </div>
      <div class="chips tag-editor">
        {[...new Set([...MOODS, ...tags])].map((t) => {
          const active = tags.includes(t);
          return (
            <button key={t} type="button" class={cx("chip", active && "is-on")} aria-pressed={active}
              disabled={full && !active} onClick={() => {
                save(active ? tags.filter((v) => v !== t) : [...tags, t]);
                sfx.tap();
              }}>
              <span>{t}</span>{active && <X size={12} />}
            </button>
          );
        })}
        <input class="take-input" value={draft} disabled={full} placeholder="Add a tag" aria-label="Add a tag" enterKeyHint="done"
          onInput={(e) => {
            const text = e.currentTarget.value;
            if (text.includes(",")) add(text);
            else setDraft(text);
          }}
          onKeyDown={(e) => {
            if (!e.isComposing && (e.key === "Enter" || e.key === ",")) {
              e.preventDefault();
              add(e.currentTarget.value);
            }
          }} />
        {draft.trim() && <button type="button" class="chip" disabled={full} onClick={() => add(draft)}>Add</button>}
      </div>
    </section>
  );
}

export function ItemSheet({ id }: { id: string }) {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const me = useApp((s) => s.me);
  const item = view?.byId.get(id);
  const [editing, setEditing] = useState(false);
  const [partyOpen, setPartyOpen] = useState(false);
  const [copiedTitle, setCopiedTitle] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const segRef = useRef<HTMLDivElement>(null);
  const seg = useActiveRect(segRef, ".seg-btn.is-active", [item?.status.st, editing]);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  if (!tag || !view || !item || !me) {
    return (
      <div class="sheet sheet--gone">
        <p>This title was removed from the list.</p>
        <button class="btn" onClick={closeModal}>
          Close
        </button>
      </div>
    );
  }

  const myRating = item.ratings[me.pub] ?? null;
  const members = view.members.filter((m) => !m.left || item.ratings[m.pub] !== undefined);
  const others = members
    .filter((m) => m.pub !== me.pub)
    .sort((a, b) => (item.ratings[b.pub] ?? -99) - (item.ratings[a.pub] ?? -99));
  const adder = view.memberMap.get(item.by);
  const mover = view.memberMap.get(item.statusBy);
  const progBy = item.progressBy ? view.memberMap.get(item.progressBy) : undefined;
  const sites = view.sites;
  const shelf = shelfOf(item);
  const reading = shelf === "read";
  const info = SHELF_STATUS_INFO[shelf];
  const nextList = shelfItems(view, shelf).next;
  const nextIdx = item.status.st === "next" ? nextList.findIndex((x) => x.id === item.id) : -1;

  const open = (url: string) => {
    if (!reading) setWatching(item.title);
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const copyTitle = async () => {
    if (!await copyText(item.title)) return;
    sfx.copy();
    setCopiedTitle(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedTitle(false), 1500);
  };

  const bgPoster = item.poster ? item.poster.replace(/["\\]/g, "\\$&") : undefined;

  return (
    <div class="sheet">
      <div class="sheet-hero">
        {bgPoster && <div class="sheet-backdrop" style={{ backgroundImage: `url("${bgPoster}")` }} />}
        <button
          class="icon-btn sheet-close"
          onClick={() => {
            sfx.close();
            closeModal();
          }}
          {...tip("Close")}
        >
          <X size={20} />
        </button>
        <Poster src={item.poster} title={item.title} kind={catOf(item)} class="sheet-poster" />
        <div class="sheet-info">
          {editing ? (
            <EditForm
              initial={item}
              onDone={(patch) => {
                setEditing(false);
                if (patch) {
                  editItem(tag, item, patch);
                  const destination = shelfOf(patch);
                  if (shelf !== destination) {
                    setPartyOpen(false);
                    toast(`Moved ${patch.title} to ${SHELF_LABEL[destination]} · ${SHELF_STATUS_INFO[destination][item.status.st].label}`, { kind: "ok" });
                  }
                  sfx.success();
                }
              }}
            />
          ) : (
            <>
              <div class="sheet-kind">
                <KindIcon kind={catOf(item)} size={13} />
                {[CAT_LABEL[catOf(item)], item.year].filter(Boolean).join(" · ")}
              </div>
              <h2 class="sheet-title">{item.title}</h2>
              {item.sub && <p class="sheet-sub">{item.sub}</p>}
              <div class="sheet-links">
                {item.url && (
                  <button class="btn btn--primary btn--sm" onClick={() => open(item.url!)}>
                    <Play size={15} /> Open
                    <small>{prettyHost(item.url)}</small>
                  </button>
                )}
                <button class="btn btn--ghost btn--sm" onClick={() => setEditing(true)}>
                  <Pencil size={14} /> Edit
                </button>
                {!reading && <button
                  class={cx("btn btn--sm", partyOpen ? "btn--primary" : "btn--ghost")}
                  onClick={() => {
                    sfx.tap();
                    setPartyOpen((v) => !v);
                  }}
                >
                  <Clock size={14} /> Watch party
                </button>}
                <button class="icon-btn sheet-copy" onClick={() => void copyTitle()} {...tip(copiedTitle ? "Copied!" : "Copy title")}>
                  {copiedTitle ? <Check size={15} /> : <Copy size={15} />}
                </button>
              </div>
              {!reading && partyOpen && (
                <div class="party-pick" role="group" aria-label="Start a watch party">
                  <span class="party-pick-label">Start:</span>
                  {[
                    { label: "Now", mins: 0 },
                    { label: "5m", mins: 5 },
                    { label: "15m", mins: 15 },
                    { label: "30m", mins: 30 },
                  ].map((opt) => (
                    <button
                      key={opt.label}
                      class="chip chip--pick"
                      onClick={() => {
                        startParty(tag, item.title, opt.mins, item.id);
                        sfx.live();
                        setPartyOpen(false);
                        toast(
                          opt.mins === 0
                            ? `Pinged the crew: starting ${item.title} now`
                            : `Pinged the crew: starting ${item.title} in ${opt.mins}m`,
                          { kind: "ok" },
                        );
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <div class="sheet-body">
        <div class="seg" ref={segRef} role="radiogroup" aria-label="Status">
          {seg && <span class="seg-glider" style={{ transform: `translateX(${seg.left}px)`, width: `${seg.width}px` }} />}
          {STATUSES.map((st: Status) => (
            <button
              key={st}
              role="radio"
              aria-checked={item.status.st === st}
              class={cx("seg-btn", item.status.st === st && "is-active", st === "done" && "seg-btn--done")}
              onClick={(e) => moveItem(tag, item, st, e.currentTarget)}
            >
              {info[st].label}
            </button>
          ))}
        </div>
        <div class="sheet-moved">
          <VoteButton tag={tag} item={item} view={view} me={me.pub} showNames />
          <span>
            {info[item.status.st].label}
            {nextIdx >= 0 ? ` #${nextIdx + 1} of ${nextList.length}` : ""} · moved by {mover?.name ?? "someone"} {timeAgo(item.status.at)}
          </span>
          {nextIdx >= 0 && nextList.length > 1 && (
            <span class="sheet-queue-acts">
              {nextIdx > 0 && (
                <button
                  class="link-btn"
                  onClick={() => {
                    moveToTop(tag, item.id);
                    sfx.pop();
                  }}
                >
                  <ArrowUpToLine size={13} /> {reading ? "Read" : "Watch"} this first
                </button>
              )}
              <button
                class="icon-btn icon-btn--xs"
                disabled={nextIdx <= 0}
                {...tip("Move earlier in Next Up")}
                onClick={() => {
                  moveInNext(tag, item.id, -1);
                  sfx.tap();
                }}
              >
                <ArrowUp size={13} />
              </button>
              <button
                class="icon-btn icon-btn--xs"
                disabled={nextIdx >= nextList.length - 1}
                {...tip("Move later in Next Up")}
                onClick={() => {
                  moveInNext(tag, item.id, 1);
                  sfx.tap();
                }}
              >
                <ArrowDown size={13} />
              </button>
            </span>
          )}
        </div>

        <section class="sheet-sec">
          <ProgressBox
            key={item.id}
            cat={catOf(item)}
            initial={item.progress}
            byName={progBy?.name}
            atTime={item.progressAt}
            onSave={(p) => setProgress(tag, item.id, p)}
          />
        </section>

        <TagEditor tags={item.tags} save={(tags) => setTags(tag, item.id, tags)} />

        <section class="sheet-sec">
          <h4>Your rating</h4>
          <RatingSlider
            value={myRating}
            onCommit={(v) => {
              rate(tag, item.id, v);
            }}
          />
          <TakeInput
            key={item.id}
            initial={item.takes[me.pub]?.text ?? ""}
            onSave={(t) => {
              setTake(tag, item.id, t);
              sfx.pop();
            }}
          />
          {myRating !== null && item.status.st !== "done" && (
            <button class="hint-btn" onClick={(e) => moveItem(tag, item, "done", e.currentTarget)}>
              {reading ? "Read" : "Rated"} it? Mark as Finished
            </button>
          )}
        </section>

        <section class="sheet-sec">
          <div class="sheet-sec-head">
            <h4>Everyone</h4>
            {item.avg !== null && (
              <span class="sheet-avg">
                Group <RatingChip value={item.avg} size="md" /> <small>{ratingLabel(Math.round(item.avg))}</small>
              </span>
            )}
          </div>
          <div class="votes">
            {others.length === 0 && <p class="muted">Nobody else is in this list yet. Invite friends to compare ratings.</p>}
            {others.map((m) => {
              const v = item.ratings[m.pub];
              const take = item.takes[m.pub]?.text;
              return (
                <div class={cx("vote", v === undefined && "is-none")} key={m.pub}>
                  <Avatar name={m.name} color={m.color} size={30} />
                  <div class="vote-text">
                    <b style={{ "--mc": colorOf(m.color) }}>{m.name}</b>
                    {take ? <span class="vote-take">“{take}”</span> : <span class="muted">{v === undefined ? "Hasn't rated" : ratingLabel(v)}</span>}
                  </div>
                  {v !== undefined ? <RatingChip value={v} size="md" /> : <span class="rchip rchip--none">–</span>}
                </div>
              );
            })}
          </div>
        </section>

        {sites.length > 0 && (
          <section class="sheet-sec">
            <h4>{reading ? "Read on" : "Watch on"}</h4>
            <div class="site-chips">
              {sites.map((s) => {
                const target = siteSearchUrl(s.url, item.title, reading);
                return (
                  <button
                    key={s.id}
                    class="site-chip"
                    onClick={() => open(target.url)}
                    {...(target.direct ? tip(`Search "${item.title}" on ${s.name}`) : {})}
                  >
                    <img src={favicon(s.url)} alt="" width={16} height={16} referrerpolicy="no-referrer" />
                    {s.name}
                    <ExternalLink size={12} />
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <div class="sheet-foot">
          <span>
            Added by <b>{adder?.name ?? "someone"}</b> {timeAgo(item.at)}
          </span>
          <button
            class="btn btn--danger-ghost btn--sm"
            onClick={() => {
              removeItem(tag, item.id);
              sfx.remove();
              closeModal();
              toast(`Removed ${item.title}`, {
                action: {
                  label: "Undo",
                  run: () => {
                    restoreItem(tag, item.id);
                    sfx.pop();
                  },
                },
                ms: 6000,
              });
            }}
          >
            <Trash size={14} /> Remove
          </button>
        </div>
      </div>
    </div>
  );
}

export function favicon(url: string) {
  return `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(prettyHost(url))}`;
}

function progressHint(cat: Cat): string {
  if (cat === "show" || cat === "anime") return "e.g. S2 E5";
  if (isReading(cat)) return "e.g. Ch. 42";
  if (cat === "game") return "e.g. Part 3";
  return "e.g. 00:42:15";
}

function ProgressBox({
  cat,
  initial,
  byName,
  atTime,
  onSave,
}: {
  cat: Cat;
  initial?: ProgressVal;
  byName?: string;
  atTime?: number;
  onSave: (p: ProgressVal | null) => void;
}) {
  const initAt = initial?.at ?? "";
  const initNote = initial?.note ?? "";
  const [at, setAt] = useState(initAt);
  const [note, setNote] = useState(initNote);
  const rootRef = useRef<HTMLDivElement>(null);
  const saved = useRef({ at: initAt, note: initNote });
  const atRef = useRef(at);
  const noteRef = useRef(note);
  const onSaveRef = useRef(onSave);
  atRef.current = at;
  noteRef.current = note;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (rootRef.current?.contains(document.activeElement)) return;
    setAt(initAt);
    setNote(initNote);
    saved.current = { at: initAt, note: initNote };
  }, [initAt, initNote]);

  const flush = () => {
    const a = atRef.current.trim();
    const n = noteRef.current.trim();
    if (a === saved.current.at && n === saved.current.note) return;
    saved.current = { at: a, note: n };
    onSaveRef.current(a || n ? { at: a, ...(n ? { note: n } : {}) } : null);
  };

  // Never lose edits if the user hits Escape or closes the sheet without blurring first.
  useEffect(() => () => flush(), []);

  const nextBump = bumpProgress(at, cat);

  const bump = () => {
    const next = bumpProgress(atRef.current, cat);
    const n = noteRef.current.trim();
    atRef.current = next;
    setAt(next);
    saved.current = { at: next, note: n };
    onSaveRef.current(n ? { at: next, note: n } : { at: next });
    sfx.pop();
  };

  const clear = () => {
    atRef.current = "";
    noteRef.current = "";
    setAt("");
    setNote("");
    saved.current = { at: "", note: "" };
    onSaveRef.current(null);
    sfx.unpop();
  };

  return (
    <div class="prog-box" ref={rootRef}>
      <div class="sheet-sec-head">
        <h4>Progress</h4>
        {initial && atTime && (
          <span class="prog-meta">
            {byName ?? "someone"} · {timeAgo(atTime)}
          </span>
        )}
      </div>
      <div class="prog-row">
        <input
          class="take-input prog-at"
          value={at}
          maxLength={40}
          placeholder={progressHint(cat)}
          aria-label="Progress position"
          onInput={(e) => {
            atRef.current = (e.target as HTMLInputElement).value;
            setAt(atRef.current);
          }}
          onBlur={flush}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
        <button
          type="button"
          class="btn btn--sm prog-bump"
          onMouseDown={(e) => e.preventDefault()}
          onClick={bump}
          {...tip(at.trim() ? `Bump to ${nextBump}` : `Start at ${nextBump}`)}
        >
          +1
        </button>
        {(at.trim() || note.trim() || initial) && (
          <button
            type="button"
            class="btn btn--ghost btn--sm prog-clear"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clear}
            {...tip("Clear progress")}
          >
            Clear
          </button>
        )}
      </div>
      <input
        class="take-input prog-note"
        value={note}
        maxLength={140}
        placeholder="Where we left off (optional)"
        aria-label="Where we left off"
        onInput={(e) => {
          noteRef.current = (e.target as HTMLInputElement).value;
          setNote(noteRef.current);
        }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}

function TakeInput({ initial, onSave }: { initial: string; onSave: (t: string) => void }) {
  const [text, setText] = useState(initial);
  const saved = useRef(initial);
  const textRef = useRef(text);
  const onSaveRef = useRef(onSave);
  textRef.current = text;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (document.activeElement?.classList.contains("take-input")) return;
    setText(initial);
    saved.current = initial;
  }, [initial]);

  const flush = () => {
    const t = textRef.current.trim();
    if (t === saved.current) return;
    saved.current = t;
    onSaveRef.current(t);
  };

  // Never lose a hot take if the user hits Escape or closes the sheet without blurring first.
  useEffect(() => () => flush(), []);

  return (
    <div class="take">
      <input
        class="take-input"
        value={text}
        maxLength={280}
        placeholder="Your hot take (optional)"
        onInput={(e) => { textRef.current = (e.target as HTMLInputElement).value; setText(textRef.current); }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}

type EditPatch = { title: string; url?: string; kind: Kind; fmt?: Fmt };

function EditForm({ initial, onDone }: { initial: { title: string; url?: string; kind: Kind; fmt?: Fmt }; onDone: (p: EditPatch | null) => void }) {
  const [title, setTitle] = useState(initial.title);
  const [url, setUrl] = useState(initial.url ?? "");
  const [cat, setCat] = useState<Cat>(catOf(initial));
  const [err, setErr] = useState("");
  const submit = (e: Event) => {
    e.preventDefault();
    if (!title.trim()) return setErr("Give it a title.");
    const u = url.trim();
    const fixed = u ? safeUrl(/^https?:\/\//i.test(u) ? u : "https://" + u) : undefined;
    if (u && !fixed) return setErr("That link doesn't look right.");
    const { kind, fmt } = splitCat(cat);
    onDone({ title: title.trim(), url: fixed, kind, fmt });
  };
  return (
    <form class="edit-form" onSubmit={submit}>
      <label class="field">
        <span>Title</span>
        <input value={title} maxLength={200} onInput={(e) => setTitle((e.target as HTMLInputElement).value)} autoFocus />
      </label>
      <label class="field">
        <span>{isReading(cat) ? "Link (where to read)" : "Link (where to watch)"}</span>
        <input value={url} placeholder="https://…" onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
      </label>
      <div class="chips" role="radiogroup" aria-label="Type">
        {CATS.map((k) => (
          <button type="button" role="radio" aria-checked={cat === k} key={k} class={cx("chip", cat === k && "is-on")} onClick={() => setCat(k)}>
            {CAT_LABEL[k]}
          </button>
        ))}
      </div>
      {err && <p class="form-err">{err}</p>}
      <div class="row-end">
        <button type="button" class="btn btn--ghost btn--sm" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" class="btn btn--primary btn--sm">
          Save
        </button>
      </div>
    </form>
  );
}
