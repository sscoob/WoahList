import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Check, LoaderCircle, Plus, Search, X } from "lucide-preact";
import { app, closeModal, toast, useApp } from "../core/store";
import { addResults } from "../core/engine";
import { STATUSES, STATUS_INFO, type Status } from "../core/model";
import { idFor, isLink, norm, search, type Result } from "../core/search";
import { sfx } from "../core/sfx";
import { KindIcon, Poster, cx, tip } from "./common";

const EXAMPLES = ["Project Hail Mary", "Frieren", "Severance", "Spider-Verse", "Arcane"];

export function AddDialog({ initialQuery }: { initialQuery?: string }) {
  const tag = useApp((s) => s.active);
  const view = useApp((s) => (s.active ? s.views[s.active] : undefined));
  const channel = useApp((s) => s.channel);
  const [q, setQ] = useState(initialQuery ?? "");
  const [results, setResults] = useState<Result[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState("");
  const [picked, setPicked] = useState<Map<string, Result>>(new Map());
  const [cursor, setCursor] = useState(0);
  const [target, setTarget] = useState<Status>((STATUSES as string[]).includes(channel) ? (channel as Status) : "next");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setResults([]);
      setFailed([]);
      setLoading(false);
      setSearched("");
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setResults([]);
    setFailed([]);
    setSearched("");
    const t = setTimeout(
      async () => {
        try {
          const out = await search(query, ctrl.signal);
          if (ctrl.signal.aborted) return;
          setResults(out.results);
          setFailed(out.failed);
          setSearched(query);
          setCursor(0);
        } catch {
          if (!ctrl.signal.aborted) {
            setResults([]);
            setFailed(["search"]);
            setSearched(query);
          }
        } finally {
          if (!ctrl.signal.aborted) setLoading(false);
        }
      },
      isLink(query) ? 50 : 320,
    );
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const custom: Result | null = useMemo(() => {
    const t = searched.trim();
    if (!t || isLink(t)) return null;
    const src = "custom:" + (norm(t) || t.toLowerCase());
    return { id: idFor(src), src, title: t, kind: "other", source: "Your entry", score: 0 };
  }, [searched]);

  const rows = custom ? [...results, custom] : results;

  const inList = (r: Result) => !!view?.byId.has(r.id);
  const toggle = (r: Result) => {
    if (inList(r)) return;
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(r.id)) {
        next.delete(r.id);
        sfx.unpop();
      } else {
        next.set(r.id, r);
        sfx.pop();
      }
      return next;
    });
  };

  const submit = () => {
    if (!tag || !picked.size) return;
    const fresh = [...picked.values()].filter((r) => !view?.byId.has(r.id));
    const n = addResults(tag, fresh, target);
    if (n) {
      sfx.success();
      toast(n === 1 ? `Added ${fresh[0].title} to ${STATUS_INFO[target].label}` : `Added ${n} titles to ${STATUS_INFO[target].label}`, { kind: "ok" });
      if (app.get().channel !== target && (STATUSES as string[]).includes(app.get().channel)) app.set({ channel: target });
    }
    closeModal();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(rows.length - 1, c + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (rows[cursor] && searched === q.trim()) toggle(rows[cursor]);
    }
  };

  // Ctrl/Cmd+Enter adds from anywhere in the dialog (even after clicking a result).
  const onDialogKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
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
            placeholder="Search movies, shows, anime… or paste a link"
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

      <div class="add-list" ref={listRef}>
        {!q.trim() && (
          <div class="add-intro">
            <p>Type a title, or paste a YouTube (or any) link. Pick as many as you want, then add them in one go.</p>
            <div class="chips">
              {EXAMPLES.map((ex) => (
                <button key={ex} class="chip" onClick={() => setQ(ex)}>
                  {ex}
                </button>
              ))}
            </div>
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
        {rows.map((r, i) => {
          const isIn = inList(r);
          const on = picked.has(r.id);
          return (
            <button
              key={r.src}
              class={cx("res", on && "is-on", isIn && "is-in", i === cursor && "is-cursor", r === custom && "res--custom")}
              style={{ "--i": Math.min(i, 12) }}
              onClick={() => toggle(r)}
              onMouseMove={() => i !== cursor && setCursor(i)}
              disabled={isIn}
            >
              <span class={cx("res-check", on && "is-on")}>{on ? <Check size={14} strokeWidth={3} /> : r === custom ? <Plus size={14} /> : null}</span>
              {r === custom ? (
                <div class="res-thumb res-thumb--custom">
                  <Plus size={18} />
                </div>
              ) : (
                <Poster src={r.poster} title={r.title} kind={r.kind} class="res-thumb" />
              )}
              <div class="res-text">
                <div class="res-title">
                  {r === custom ? <>Add “{r.title}” as your own entry</> : r.title}
                  {r.year && r !== custom && <span class="res-year">{r.year}</span>}
                </div>
                <div class="res-sub">
                  {r !== custom && <KindIcon kind={r.kind} size={12} />}
                  <span>{r === custom ? "Add it as typed" : r.sub || r.source}</span>
                </div>
              </div>
              {isIn ? <span class="pill">In list</span> : r !== custom && <span class="res-src">{r.source}</span>}
            </button>
          );
        })}
        {!loading && searched && !results.length && (
          <p class="add-none">{failed.length ? "Couldn't reach the search sources. Check your internet, or add it as your own entry." : `No matches for “${searched}”.`}</p>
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
                class={cx("chip", target === st && "is-on")}
                onClick={() => {
                  setTarget(st);
                  sfx.tap();
                }}
              >
                {STATUS_INFO[st].label}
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
