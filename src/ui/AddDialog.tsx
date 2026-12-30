import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Check, LoaderCircle, Plus, Search, Sparkles, X } from "lucide-preact";
import { channelFor, isBoardChannel, shelfOfChannel, statusOfChannel, closeModal, toast, useApp } from "../core/store";
import { addBucketItem, addResults, freshResults, getRoom, go } from "../core/engine";
import { BUCKET_CATS, BUCKET_CAT_LABEL, CAT_LABEL, STATUSES, SHELF_LABEL, SHELF_STATUS_INFO, shelfOf, catOf, splitCat, type BucketCat, type Status } from "../core/model";
import { safeUrl } from "../core/crdt";
import { TABS, detailLine, idFor, isLink, norm, sameWork, search, splitTypeWord, tabOf, type Result } from "../core/search";
import { formatHours } from "../core/runtime";
import { sfx } from "../core/sfx";
import { BucketIcon, DlgHead, KindIcon, Poster, cx, navigateChoices, tip } from "./common";

const EXAMPLES = ["Inception", "Frieren", "Solo Leveling", "Severance", "Omniscient Reader", "Project Hail Mary"];
const READ_EXAMPLES = ["Solo Leveling manhwa", "Frieren manga", "Omniscient Reader", "Project Hail Mary novel"];
const BUCKET_IDEAS: { title: string; bcat: BucketCat }[] = [
  { title: "Watch sunrise on a mountain", bcat: "adventure" },
  { title: "Night road trip with no GPS", bcat: "travel" },
  { title: "Try authentic ramen in Japan", bcat: "food" },
  { title: "Stargazing camp together", bcat: "hangout" },
  { title: "Cook a 3-course meal from scratch", bcat: "skill" },
  { title: "Go to a live concert", bcat: "milestone" },
];

export function stableResults(early: Result[], final: Result[]) {
  const rest = [...final];
  return [...early.map((row) => {
    const index = rest.findIndex((r) => r.id === row.id || sameWork(r, row));
    return index < 0 ? row : rest.splice(index, 1)[0];
  }), ...rest];
}

export function AddDialog({ initialQuery }: { initialQuery?: string }) {
  const channel = useApp((s) => s.channel);
  const [mode, setMode] = useState<"media" | "bucket">(shelfOfChannel(channel) === "bucket" ? "bucket" : "media");
  if (mode === "bucket") {
    return <BucketAddDialog initialQuery={initialQuery} onSwitchMedia={() => setMode("media")} />;
  }
  return <MediaAddDialog initialQuery={initialQuery} onSwitchBucket={() => setMode("bucket")} />;
}

function BucketAddDialog({ initialQuery, onSwitchMedia }: { initialQuery?: string; onSwitchMedia: () => void }) {
  const tag = useApp((s) => s.active);
  const channel = useApp((s) => s.channel);
  const [title, setTitle] = useState(initialQuery && !isLink(initialQuery) ? initialQuery : "");
  const [sub, setSub] = useState("");
  const [url, setUrl] = useState(initialQuery && isLink(initialQuery) ? initialQuery : "");
  const [bcat, setBcat] = useState<BucketCat | undefined>(undefined);
  const [target, setTarget] = useState<Status>(shelfOfChannel(channel) === "bucket" ? statusOfChannel(channel) : "backlog");
  const [err, setErr] = useState("");
  const titleRef = useRef<HTMLInputElement>(null);

  const submit = (e?: Event, keepOpen = false) => {
    e?.preventDefault();
    if (!tag) return;
    const clean = title.trim();
    if (!clean) {
      setErr("Give your goal a title.");
      titleRef.current?.focus();
      return;
    }
    const rawUrl = url.trim();
    const fixedUrl = rawUrl ? safeUrl(/^https?:\/\//i.test(rawUrl) ? rawUrl : "https://" + rawUrl) : undefined;
    if (rawUrl && !fixedUrl) {
      setErr("That link doesn't look right.");
      return;
    }
    addBucketItem(tag, { title: clean, bcat, sub: sub.trim() || undefined, url: fixedUrl }, target);
    sfx.success();
    const ch = channelFor("bucket", target);
    const jump = shelfOfChannel(channel) !== "bucket" || !isBoardChannel(channel);
    toast(`Added ${clean} to Bucketlist · ${SHELF_STATUS_INFO.bucket[target].label}`, {
      kind: "ok",
      action: jump ? { label: "View", run: () => go(tag, ch) } : undefined,
      ms: jump ? 6500 : 3500,
    });
    if (!jump && channel !== ch && !keepOpen) go(tag, ch);
    if (keepOpen) {
      setTitle("");
      setSub("");
      setUrl("");
      setErr("");
      titleRef.current?.focus();
    } else {
      closeModal();
    }
  };

  return (
    <div class="dlg bucket-add">
      <DlgHead
        title="Add to Bucketlist"
        sub="Something to do, visit, try, or make happen together."
      />
      <form class="dlg-body" onSubmit={(e) => submit(e, false)}>
        <label class="field">
          <span>What do you want to do?</span>
          <input
            ref={titleRef}
            value={title}
            maxLength={200}
            autoFocus
            placeholder="e.g. Watch sunrise on a mountain"
            onInput={(e) => {
              setTitle((e.target as HTMLInputElement).value);
              setErr("");
            }}
          />
        </label>

        {!title.trim() && (
          <div class="bucket-ideas">
            <span class="bucket-ideas-lbl"><Sparkles size={12} /> Ideas</span>
            <div class="chips">
              {BUCKET_IDEAS.map((idea) => (
                <button
                  type="button"
                  key={idea.title}
                  class="chip"
                  onClick={() => {
                    sfx.tap();
                    setTitle(idea.title);
                    setBcat(idea.bcat);
                    setErr("");
                    titleRef.current?.focus();
                  }}
                >
                  <BucketIcon cat={idea.bcat} size={13} />
                  {idea.title}
                </button>
              ))}
            </div>
          </div>
        )}

        <div class="field">
          <span>Category (optional)</span>
          <div class="chips" role="group" aria-label="Bucketlist category">
            {BUCKET_CATS.map((c) => (
              <button
                type="button"
                key={c}
                aria-pressed={bcat === c}
                class={cx("chip", bcat === c && "is-on")}
                onClick={() => {
                  sfx.tap();
                  setBcat(bcat === c ? undefined : c);
                }}
              >
                <BucketIcon cat={c} size={13} />
                {BUCKET_CAT_LABEL[c]}
              </button>
            ))}
          </div>
        </div>

        <div class="bucket-row-2">
          <label class="field">
            <span>Where or note (optional)</span>
            <input
              value={sub}
              maxLength={160}
              placeholder="e.g. Kyoto, Japan · summer"
              onInput={(e) => setSub((e.target as HTMLInputElement).value)}
            />
          </label>
          <label class="field">
            <span>Link (optional)</span>
            <input
              value={url}
              placeholder="Maps, Airbnb, or inspo link"
              onInput={(e) => {
                setUrl((e.target as HTMLInputElement).value);
                setErr("");
              }}
            />
          </label>
        </div>

        <div class="field">
          <span>Put in</span>
          <div class="chips" role="radiogroup" aria-label="Bucketlist status" onKeyDown={navigateChoices}>
            {STATUSES.map((st) => (
              <button
                type="button"
                role="radio"
                tabIndex={target === st ? 0 : -1}
                aria-checked={target === st}
                key={st}
                class={cx("chip", target === st && "is-on")}
                onClick={() => {
                  sfx.tap();
                  setTarget(st);
                }}
              >
                {SHELF_STATUS_INFO.bucket[st].label}
              </button>
            ))}
          </div>
        </div>

        {err && <p class="form-err">{err}</p>}

        <div class="bucket-add-foot">
          <button type="button" class="link-btn" onClick={() => { sfx.tap(); onSwitchMedia(); }}>
            Search movies, shows or books instead
          </button>
          <div class="row-end">
            <button
              type="button"
              class="btn btn--ghost btn--sm"
              disabled={!title.trim()}
              onClick={() => submit(undefined, true)}
            >
              Add &amp; keep adding
            </button>
            <button type="submit" class="btn btn--primary btn--sm" disabled={!title.trim()}>
              <Plus size={16} /> Add goal
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function MediaAddDialog({ initialQuery, onSwitchBucket }: { initialQuery?: string; onSwitchBucket: () => void }) {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const channel = useApp((s) => s.channel);
  const shelf = shelfOfChannel(channel) === "read" ? "read" : "watch";
  const [q, setQ] = useState(initialQuery ?? "");
  const [results, setResults] = useState<Result[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [suggested, setSuggested] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState("");
  const [tab, setTab] = useState("all");
  const [picked, setPicked] = useState<Map<string, Result>>(new Map());
  const [cursor, setCursor] = useState(0);
  const [target, setTarget] = useState<Status>(statusOfChannel(channel));
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const parsed = useMemo(() => splitTypeWord(q), [q]);
  // True while the tab was picked by a type word in the query ("... manhwa"), so removing the word resets it.
  const autoTab = useRef(false);
  // Early results are on screen while slow sources finish / the person has clicked or moved through them.
  const shownEarly = useRef(false);
  const touched = useRef(false);

  useEffect(() => {
    const query = parsed.query;
    if (parsed.tab) {
      setTab(parsed.tab);
      autoTab.current = true;
    } else if (autoTab.current) {
      setTab("all");
      autoTab.current = false;
    }
    if (!query) {
      setResults([]);
      setFailed([]);
      setSuggested(undefined);
      setLoading(false);
      setSearched("");
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setResults([]);
    setFailed([]);
    setSuggested(undefined);
    setSearched("");
    shownEarly.current = false;
    touched.current = false;
    const t = setTimeout(
      async () => {
        try {
          const out = await search(query, ctrl.signal, (early) => {
            if (ctrl.signal.aborted) return;
            shownEarly.current = true;
            setResults(early.results);
            setSearched(q.trim());
            setCursor(0);
          });
          if (ctrl.signal.aborted) return;
          // Late results re-sort the list only if the person hasn't started using it; otherwise they go at the end.
          setResults((prev) =>
            shownEarly.current && touched.current ? stableResults(prev, out.results) : out.results,
          );
          if (shownEarly.current) {
            setPicked((prev) => {
              if (!prev.size) return prev;
              const next = new Map<string, Result>();
              for (const p of prev.values()) {
                const row = out.results.find((r) => r.id === p.id || sameWork(r, p)) ?? p;
                next.set(row.id, row);
              }
              return next;
            });
          }
          setFailed(out.failed);
          setSuggested(out.suggested);
          setSearched(q.trim());
          if (!touched.current) setCursor(0);
        } catch {
          if (!ctrl.signal.aborted) {
            setResults([]);
            setFailed(["search"]);
            setSearched(q.trim());
          }
        } finally {
          if (!ctrl.signal.aborted) setLoading(false);
        }
      },
      isLink(query) ? 50 : 400,
    );
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const r of results) c.set(tabOf(r), (c.get(tabOf(r)) ?? 0) + 1);
    return c;
  }, [results]);

  const shownTabs = TABS.filter((t) => counts.get(t.id) || t.id === tab);
  const tabInfo = TABS.find((t) => t.id === tab);

  const custom: Result | null = useMemo(() => {
    const t = splitTypeWord(searched).query;
    if (!t || isLink(t)) return null;
    const cat = tabInfo?.cats[0] ?? (shelf === "read" ? "manga" : "other");
    const src = "custom:" + cat + ":" + (norm(t) || t.toLowerCase());
    return { id: idFor(src), src, title: t, ...splitCat(cat), source: "Your entry", score: 0 };
  }, [searched, tabInfo, shelf]);

  const filtered = tab === "all" ? results : results.filter((r) => tabOf(r) === tab);
  const rows = custom ? [...filtered, custom] : filtered;

  // Already in the list: same id, or the same work added from another source.
  const inListIds = useMemo(() => {
    const ids = new Set<string>();
    if (!view) return ids;
    const items = view.items;
    for (const r of custom ? [...results, custom] : results) if (view.byId.has(r.id) || items.some((i) => sameWork(i, r))) ids.add(r.id);
    return ids;
  }, [results, custom, view]);

  const inList = (r: Result) => inListIds.has(r.id) || !!view?.byId.has(r.id);
  const toggle = (r: Result) => {
    touched.current = true;
    setPicked((prev) => {
      const next = new Map(prev);
      const old = [...next.values()].find((p) => p.id === r.id || sameWork(p, r));
      if (old) {
        next.delete(old.id);
        sfx.unpop();
      } else if (!inList(r)) {
        next.set(r.id, r);
        sfx.pop();
      }
      return next;
    });
  };

  const pickTab = (id: string) => {
    sfx.tap();
    autoTab.current = false;
    touched.current = true;
    setTab(id);
    setCursor(0);
    listRef.current?.scrollTo({ top: 0 });
  };

  const submit = () => {
    if (!tag || !picked.size) return;
    const latest = getRoom(tag);
    if (!latest) return;
    const fresh = freshResults(latest, [...picked.values()]);
    const n = addResults(tag, fresh, target);
    if (n) {
      sfx.success();
      for (const destination of ["watch", "read"] as const) {
        const group = fresh.filter((r) => shelfOf(r) === destination);
        if (!group.length) continue;
        const ch = channelFor(destination, target);
        const jump = destination !== shelf || !isBoardChannel(channel);
        const what = group.length === 1 ? group[0].title : `${group.length} titles`;
        toast(`Added ${what} to ${SHELF_LABEL[destination]} · ${SHELF_STATUS_INFO[destination][target].label}`, {
          kind: "ok",
          action: jump ? { label: "View", run: () => go(tag, ch) } : undefined,
          ms: jump ? 6500 : 3500,
        });
        if (!jump && channel !== ch) go(tag, ch);
      }
    } else toast("These titles are already on the list.");
    closeModal();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      touched.current = true;
      setCursor((c) => Math.max(0, Math.min(rows.length - 1, c + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      touched.current = true;
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (rows[cursor] && searched === q.trim()) toggle(rows[cursor]);
    }
  };

  // Ctrl/Cmd+Enter adds from anywhere in the dialog (even after clicking a result).
  const onDialogKey = (e: KeyboardEvent) => {
    if (!e.isComposing && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submit();
    }
  };

  useEffect(() => {
    listRef.current?.querySelector(".res.is-cursor")?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  return (
    <div class="add" onKeyDown={onDialogKey}>
      <div class="add-head">
        <div class="add-search">
          {loading ? <LoaderCircle size={20} class="spin" /> : <Search size={20} />}
          <input
            ref={inputRef}
            value={q}
            autoFocus
            placeholder={shelf === "read" ? "Search manga, manhwa, novels, books…" : "Search movies, shows, anime… or paste a link"}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            onKeyDown={onKey}
            aria-label="Search"
          />
          {q && (
            <button
              class="icon-btn"
              {...tip("Clear")}
              onClick={() => {
                setQ("");
                inputRef.current?.focus();
              }}
            >
              <X size={18} />
            </button>
          )}
        </div>
        <button
          class="icon-btn only-mobile add-close"
          aria-label="Close"
          onClick={() => {
            sfx.close();
            closeModal();
          }}
        >
          <X size={20} />
        </button>
      </div>

      {results.length > 0 && (
        <div class="add-tabs" role="tablist" aria-label="Filter results by type" onKeyDown={navigateChoices}>
          <button role="tab" aria-selected={tab === "all"} class={cx("chip", tab === "all" && "is-on")} onClick={() => pickTab("all")}>
            All <span class="add-count">{results.length}</span>
          </button>
          {shownTabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} class={cx("chip", tab === t.id && "is-on")} onClick={() => pickTab(tab === t.id ? "all" : t.id)}>
              <KindIcon kind={t.cats[0]} size={13} />
              {t.label} <span class="add-count">{counts.get(t.id) ?? 0}</span>
            </button>
          ))}
        </div>
      )}

      <div class="add-list" ref={listRef}>
        {!q.trim() && (
          <div class="add-intro">
            <p>Search by title or paste a link. Pick as many as you like. Each goes to Watchlist or Readlist based on its type.</p>
            <div class="chips">
              {(shelf === "read" ? READ_EXAMPLES : EXAMPLES).map((ex) => (
                <button key={ex} class="chip" onClick={() => setQ(ex)}>
                  {ex}
                </button>
              ))}
            </div>
            <p class="add-tip">
              Tip: add a type at the end, like <b>solo leveling manhwa</b> or <b>frieren anime</b>, to jump straight to it.{" "}
              <button type="button" class="link-btn" onClick={() => { sfx.tap(); onSwitchBucket(); }}>
                Adding a bucket list goal?
              </button>
            </p>
          </div>
        )}
        {loading && !results.length && q.trim() && (
          <div class="res-skeletons">
            {[0, 1, 2, 3].map((i) => (
              <div class="res res--skeleton" key={i} style={{ "--i": i }}>
                <div class="skeleton res-thumb" />
                <div class="res-text">
                  <div class="skeleton skeleton-line" />
                  <div class="skeleton skeleton-line skeleton-line--short" />
                </div>
              </div>
            ))}
          </div>
        )}
        {!loading && suggested && results.length > 0 && (
          <p class="add-suggest">
            Showing matches for <b>“{suggested}”</b>
          </p>
        )}
        {!loading && tab !== "all" && results.length > 0 && !filtered.length && (
          <p class="add-none">
            No {tabInfo?.label.toLowerCase() ?? "matches"} for “{parsed.query}”.{" "}
            <button class="link-btn" onClick={() => pickTab("all")}>
              Show all {results.length} results
            </button>
          </p>
        )}
        {rows.map((r, i) => {
          const isIn = inList(r);
          const on = picked.has(r.id) || [...picked.values()].some((p) => sameWork(p, r));
          const isCustom = r === custom;
          return (
            <button
              key={r.src}
              aria-pressed={on}
              class={cx("res", on && "is-on", isIn && "is-in", i === cursor && "is-cursor", isCustom && "res--custom")}
              style={{ "--i": Math.min(i, 12) }}
              onClick={() => toggle(r)}
              onMouseMove={() => {
                touched.current = true;
                if (i !== cursor) setCursor(i);
              }}
              disabled={isIn}
            >
              <span class={cx("res-check", on && "is-on")}>{on ? <Check size={14} strokeWidth={3} /> : isCustom ? <Plus size={14} /> : null}</span>
              {isCustom ? (
                <div class="res-thumb res-thumb--custom">
                  <Plus size={18} />
                </div>
              ) : (
                <Poster src={r.poster} title={r.title} kind={catOf(r)} class="res-thumb" />
              )}
              <div class="res-text">
                <div class="res-title">
                  {isCustom ? <>Add “{r.title}” as your own entry</> : r.title}
                  {r.year && !isCustom && <span class="res-year">{r.year}</span>}
                </div>
                <div class="res-sub">
                  <KindIcon kind={catOf(r)} size={12} />
                  <span>{isCustom ? `${CAT_LABEL[catOf(r)]} · add it as typed` : [detailLine(r), r.mins ? formatHours(r.mins) : null].filter(Boolean).join(" · ")}</span>
                </div>
              </div>
              {isIn ? <span class="pill">In list</span> : !isCustom && <span class="res-src">{r.source}</span>}
            </button>
          );
        })}
        {!loading && searched && !results.length && (
          <p class="add-none">{failed.length ? "Couldn't reach the search sources. Check your internet, or add it as your own entry." : `No matches for “${parsed.query}”.`}</p>
        )}
        {!loading && failed.length > 0 && results.length > 0 && <p class="add-warn">{failed.join(" and ")} didn't answer, so some results may be missing.</p>}
      </div>

      {picked.size > 0 && (
        <div class="add-picked" aria-label="Selected titles">
          {[...picked.values()].map((r) => (
            <button key={r.id} class="chip is-on add-pick" onClick={() => toggle(r)} {...tip(`Remove ${r.title}`)}>
              <span>{r.title}</span>
              <X size={12} />
            </button>
          ))}
        </div>
      )}

      <div class="add-foot">
        <div class="add-target">
          <span>Add to</span>
          <div class="chips">
            {STATUSES.map((st) => (
              <button
                key={st}
                aria-pressed={target === st}
                class={cx("chip", target === st && "is-on")}
                onClick={() => {
                  setTarget(st);
                  sfx.tap();
                }}
              >
                {SHELF_STATUS_INFO[shelf][st].label}
              </button>
            ))}
          </div>
        </div>
        <button class="btn btn--primary add-go" disabled={!picked.size} onClick={submit}>
          <Plus size={18} />
          {picked.size ? `Add ${picked.size}` : "Add"}
          <kbd>Ctrl ⏎</kbd>
        </button>
      </div>
    </div>
  );
}
