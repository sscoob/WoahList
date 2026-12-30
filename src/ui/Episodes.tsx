// Episode-by-episode ratings & hot takes for TV shows and anime series.
// Lazy-loaded inside ItemSheet (extras.ts) so first-screen download stays untouched.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BookmarkCheck, Check, ChevronDown, ChevronRight, Eye, EyeOff, LoaderCircle, Plus, Tv } from "lucide-preact";
import { rateEpisode, setEpisodeTake, setProgress, updateSettings } from "../core/engine";
import {
  epProgressText,
  fetchEpisodeGuide,
  mergeEpisodeGuide,
  parseProgressEp,
  summarizeEpisodes,
  type EpisodeGuide,
  type EpisodeInfo,
} from "../core/episodes";
import { colorOf, fmtEpKey, fmtRating, makeEpKey, ratingLabel } from "../core/model";
import type { Item, RoomView } from "../core/crdt";
import type { Me } from "../core/store";
import { sfx } from "../core/sfx";
import { Avatar, RatingChip, cx, tip } from "./common";
import { RatingSlider } from "./RatingSlider";

const PAGE_SIZE = 50;

function EpTakeInput({ initial, placeholder, onSave }: { initial: string; placeholder: string; onSave: (text: string) => void }) {
  const [text, setText] = useState(initial);
  const saved = useRef(initial);
  const textRef = useRef(text);
  const onSaveRef = useRef(onSave);
  const inputRef = useRef<HTMLInputElement>(null);
  textRef.current = text;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (document.activeElement === inputRef.current) return;
    setText(initial);
    saved.current = initial;
  }, [initial]);

  const commit = () => {
    const clean = textRef.current.trim();
    if (clean === saved.current) return;
    saved.current = clean;
    onSaveRef.current(clean);
  };

  useEffect(() => () => commit(), []);

  return (
    <input
      ref={inputRef}
      class="take-input ep-take-input"
      value={text}
      maxLength={280}
      placeholder={placeholder}
      aria-label={placeholder}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

export function EpisodesSection({
  tag,
  item,
  view,
  me,
  blind,
}: {
  tag: string;
  item: Item;
  view: RoomView;
  me: Me;
  blind: boolean;
}) {
  const [guide, setGuide] = useState<EpisodeGuide | null>(null);
  const [loading, setLoading] = useState(true);
  const [extraKeys, setExtraKeys] = useState<string[]>([]);
  const [season, setSeason] = useState<number | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [addSeason, setAddSeason] = useState("1");
  const [addFrom, setAddFrom] = useState("1");
  const [addTo, setAddTo] = useState("");
  const userPickedSeason = useRef(false);

  // Reset per-item UI state when stepping to another show via <- / ->.
  useEffect(() => {
    setGuide(null);
    setLoading(true);
    setExtraKeys([]);
    setSeason(null);
    setOpenKey(null);
    setPage(0);
    setRevealed(new Set());
    setAddOpen(false);
    userPickedSeason.current = false;

    const ctrl = new AbortController();
    void fetchEpisodeGuide(item, ctrl.signal).then((g) => {
      if (ctrl.signal.aborted) return;
      setGuide(g);
      setLoading(false);
    });
    return () => ctrl.abort();
  }, [item.id, item.src, item.url]);

  const seasons = useMemo(
    () => mergeEpisodeGuide(guide, item.epRatings, item.epTakes, extraKeys),
    [guide, item.epRatings, item.epTakes, extraKeys],
  );
  const summary = useMemo(() => summarizeEpisodes(item, me.pub), [item.epRatings, me.pub]);
  const prog = useMemo(() => parseProgressEp(item.progress?.at), [item.progress?.at]);

  // Auto-select the season matching Progress (e.g. S2 E5 -> Season 2), or the latest rated season, else the first season.
  useEffect(() => {
    if (!seasons.length) return;
    if (season !== null && seasons.some((s) => s.season === season) && userPickedSeason.current) return;
    let pick = seasons[0].season;
    if (prog && seasons.some((s) => s.season === prog.season)) {
      pick = prog.season;
    } else if (summary.bySeason.size > 0) {
      const ratedSeasons = [...summary.bySeason.keys()].filter((n) => seasons.some((s) => s.season === n));
      if (ratedSeasons.length) pick = Math.max(...ratedSeasons);
    }
    if (pick !== season) {
      setSeason(pick);
      const targetSeason = seasons.find((s) => s.season === pick);
      if (prog && prog.season === pick && targetSeason) {
        const idx = targetSeason.episodes.findIndex((e) => e.episode === prog.episode);
        setPage(idx >= 0 ? Math.floor(idx / PAGE_SIZE) : 0);
      } else {
        setPage(0);
      }
    }
  }, [seasons, prog?.season, prog?.episode]);

  const currentSeason = useMemo(
    () => seasons.find((s) => s.season === season) ?? seasons[0] ?? null,
    [seasons, season],
  );

  const openAddForm = () => {
    const sNum = currentSeason?.season && currentSeason.season > 0 ? currentSeason.season : 1;
    const nextEp = currentSeason && currentSeason.season === sNum && currentSeason.episodes.length
      ? currentSeason.episodes[currentSeason.episodes.length - 1].episode + 1
      : 1;
    setAddSeason(String(sNum));
    setAddFrom(String(nextEp));
    setAddTo("");
    setAddOpen((v) => !v);
    sfx.tap();
  };

  const submitAdd = (e: Event) => {
    e.preventDefault();
    const sNum = Math.max(0, Math.min(999, Number(addSeason) | 0));
    const fromNum = Math.max(1, Math.min(9999, Number(addFrom) | 0));
    const rawTo = addTo.trim() ? Number(addTo) | 0 : fromNum;
    const toNum = Math.max(fromNum, Math.min(fromNum + 99, Math.min(9999, rawTo)));
    const added: string[] = [];
    for (let ep = fromNum; ep <= toNum; ep++) {
      const k = makeEpKey(sNum, ep);
      if (k) added.push(k);
    }
    if (!added.length) return;
    setExtraKeys((prev) => [...new Set([...prev, ...added])]);
    userPickedSeason.current = true;
    setSeason(sNum);
    setOpenKey(added[0]);
    setAddOpen(false);
    sfx.pop();
  };

  const eps = currentSeason?.episodes ?? [];
  const totalPages = Math.max(1, Math.ceil(eps.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visibleEps = eps.length > PAGE_SIZE ? eps.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE) : eps;
  const seasonStats = currentSeason ? summary.bySeason.get(currentSeason.season) : undefined;
  const progKey = prog ? makeEpKey(prog.season, prog.episode) : null;

  const selectEpisode = (ep: EpisodeInfo) => {
    sfx.tap();
    setOpenKey((cur) => (cur === ep.key ? null : ep.key));
  };

  const jumpToNext = (ep: EpisodeInfo) => {
    const idx = eps.findIndex((x) => x.key === ep.key);
    if (idx >= 0 && idx + 1 < eps.length) {
      const next = eps[idx + 1];
      setOpenKey(next.key);
      const nextPage = Math.floor((idx + 1) / PAGE_SIZE);
      if (nextPage !== safePage) setPage(nextPage);
      sfx.tap();
    } else {
      setOpenKey(null);
    }
  };

  return (
    <section class="sheet-sec ep-sec" aria-label="Episode ratings">
      <div class="sheet-sec-head">
        <div class="sheet-sec-title">
          <h4>Episodes</h4>
          {summary.myCount > 0 && summary.myAvg !== null && (
            <span class="ep-head-badge" title={`Your average across ${summary.myCount} rated ${summary.myCount === 1 ? "episode" : "episodes"}`}>
              Avg {fmtRating(Math.round(summary.myAvg * 10) / 10)} · {summary.myCount} rated
            </span>
          )}
          <button
            type="button"
            class={cx("icon-btn icon-btn--xs blind-toggle", blind && "is-on")}
            aria-pressed={blind}
            {...tip(blind ? "Spoiler-free is on (hides friends' episode ratings until you rate)" : "Hide friends' episode ratings until you rate")}
            onClick={() => {
              sfx.tap();
              updateSettings({ blind: !blind });
            }}
          >
            {blind ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </div>
        <button type="button" class="btn btn--ghost btn--xs" onClick={openAddForm}>
          <Plus size={13} /> Add ep
        </button>
      </div>

      {addOpen && (
        <form class="ep-add" onSubmit={submitAdd}>
          <label class="ep-add-field">
            <span>Season</span>
            <input type="number" min={0} max={999} value={addSeason} onInput={(e) => setAddSeason((e.target as HTMLInputElement).value)} />
          </label>
          <label class="ep-add-field">
            <span>Episode</span>
            <input type="number" min={1} max={9999} value={addFrom} onInput={(e) => setAddFrom((e.target as HTMLInputElement).value)} />
          </label>
          <label class="ep-add-field">
            <span>To (optional)</span>
            <input type="number" min={1} max={9999} placeholder="e.g. 12" value={addTo} onInput={(e) => setAddTo((e.target as HTMLInputElement).value)} />
          </label>
          <button type="submit" class="btn btn--primary btn--sm">
            Add
          </button>
        </form>
      )}

      {loading && !seasons.length && (
        <div class="ep-loading">
          <LoaderCircle size={15} class="spin" />
          <span>Loading seasons &amp; episodes…</span>
        </div>
      )}

      {!loading && !seasons.length && (
        <div class="ep-empty">
          <Tv size={18} />
          <div>
            <b>No episode list found automatically</b>
            <small>Tap Add ep to add Season 1 (or a range like 1 to 12) and rate each episode.</small>
          </div>
          <button type="button" class="btn btn--primary btn--sm" onClick={openAddForm}>
            <Plus size={14} /> Add episodes
          </button>
        </div>
      )}

      {seasons.length > 0 && (
        <>
          <div class="chips ep-seasons" role="tablist" aria-label="Seasons">
            {seasons.map((s) => {
              const st = summary.bySeason.get(s.season);
              const active = currentSeason?.season === s.season;
              return (
                <button
                  key={s.season}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  class={cx("chip ep-season-chip", active && "is-on")}
                  onClick={() => {
                    sfx.tap();
                    userPickedSeason.current = true;
                    setSeason(s.season);
                    setPage(0);
                    setOpenKey(null);
                  }}
                >
                  <span>{s.label}</span>
                  {st?.crewAvg !== null && st?.crewAvg !== undefined && (
                    <span class="ep-season-avg">{fmtRating(Math.round(st.crewAvg * 10) / 10)}</span>
                  )}
                </button>
              );
            })}
          </div>

          {currentSeason && (
            <div class="ep-season-meta">
              <span>
                {currentSeason.label} · {eps.length} {eps.length === 1 ? "episode" : "episodes"}
                {seasonStats?.crewAvg !== null && seasonStats?.crewAvg !== undefined
                  ? ` · Avg ${fmtRating(Math.round(seasonStats.crewAvg * 10) / 10)} (${seasonStats.crewCount} rated)`
                  : ""}
              </span>
              {guide?.source && <span class="muted">via {guide.source}</span>}
            </div>
          )}

          {totalPages > 1 && (
            <div class="chips ep-pages" role="group" aria-label="Episode range">
              {Array.from({ length: totalPages }, (_, i) => {
                const start = eps[i * PAGE_SIZE]?.episode ?? i * PAGE_SIZE + 1;
                const end = eps[Math.min(eps.length - 1, (i + 1) * PAGE_SIZE - 1)]?.episode ?? (i + 1) * PAGE_SIZE;
                return (
                  <button
                    key={i}
                    type="button"
                    class={cx("chip ep-page-chip", safePage === i && "is-on")}
                    aria-pressed={safePage === i}
                    onClick={() => {
                      sfx.tap();
                      setPage(i);
                      setOpenKey(null);
                    }}
                  >
                    {start}–{end}
                  </button>
                );
              })}
            </div>
          )}

          <div class="ep-list">
            {visibleEps.map((ep) => {
              const ratingsByWho = item.epRatings?.[ep.key] ?? {};
              const takesByWho = item.epTakes?.[ep.key] ?? {};
              const myVal = ratingsByWho[me.pub] ?? null;
              const otherPubs = Object.keys(ratingsByWho).filter((p) => p !== me.pub);
              const allVals = Object.values(ratingsByWho);
              const epAvg = allVals.length ? allVals.reduce((a, b) => a + b, 0) / allVals.length : null;
              const isOpen = openKey === ep.key;
              const isHere = progKey === ep.key;
              const hideOthers = blind && myVal === null && !revealed.has(ep.key) && otherPubs.length > 0;
              const hasTake = !!takesByWho[me.pub]?.text || (!hideOthers && otherPubs.some((p) => !!takesByWho[p]?.text));
              const friendEntries = view.members
                .filter((m) => m.pub !== me.pub && (ratingsByWho[m.pub] !== undefined || takesByWho[m.pub]?.text))
                .sort((a, b) => (ratingsByWho[b.pub] ?? -99) - (ratingsByWho[a.pub] ?? -99));
              const idx = eps.findIndex((x) => x.key === ep.key);
              const hasNext = idx >= 0 && idx + 1 < eps.length;

              return (
                <div key={ep.key} class={cx("ep-item", isOpen && "is-open", isHere && "is-here")}>
                  <button
                    type="button"
                    class="ep-row"
                    aria-expanded={isOpen}
                    onClick={() => selectEpisode(ep)}
                  >
                    <span class={cx("ep-num", myVal !== null && "is-rated", isHere && "is-here")}>E{ep.episode}</span>
                    <span class="ep-info">
                      <b class="ep-title">
                        {ep.title}
                        {isHere && <span class="ep-here-tag">Here</span>}
                      </b>
                      {(ep.aired || hasTake) && (
                        <small class="ep-sub">
                          {ep.aired ? ep.aired : ""}
                          {ep.aired && hasTake ? " · " : ""}
                          {hasTake ? "Has notes" : ""}
                        </small>
                      )}
                    </span>
                    <span class="ep-scores">
                      {myVal !== null ? (
                        <RatingChip value={myVal} size="sm" />
                      ) : hideOthers ? (
                        <span class="rchip rchip--sm rchip--blind" title="Rate this episode to reveal friends' scores">?</span>
                      ) : epAvg !== null ? (
                        <RatingChip value={epAvg} count={allVals.length} size="sm" />
                      ) : (
                        <span class="ep-rate-hint">Rate</span>
                      )}
                      {myVal !== null && otherPubs.length > 0 && epAvg !== null && (
                        <span class="ep-crew-mini" title={`Crew average across ${allVals.length} people`}>
                          Crew {fmtRating(Math.round(epAvg * 10) / 10)}
                        </span>
                      )}
                      <ChevronDown size={14} class="ep-chev" />
                    </span>
                  </button>

                  {isOpen && (
                    <div class="ep-detail">
                      <div class="ep-detail-bar">
                        <span class="ep-detail-code">{fmtEpKey(ep.key)}</span>
                        <div class="ep-detail-acts">
                          <button
                            type="button"
                            class={cx("btn btn--ghost btn--xs", isHere && "is-done")}
                            onClick={() => {
                              const label = epProgressText(ep.key);
                              setProgress(tag, item.id, { at: label, ...(item.progress?.note ? { note: item.progress.note } : {}) });
                              sfx.pop();
                            }}
                          >
                            {isHere ? <Check size={12} /> : <BookmarkCheck size={12} />}
                            {isHere ? "Current spot" : `Set progress`}
                          </button>
                          {hasNext && (
                            <button type="button" class="btn btn--ghost btn--xs" onClick={() => jumpToNext(ep)}>
                              Next ep <ChevronRight size={13} />
                            </button>
                          )}
                        </div>
                      </div>

                      <RatingSlider
                        value={myVal}
                        onCommit={(v) => {
                          rateEpisode(tag, item.id, ep.key, v);
                        }}
                      />

                      <EpTakeInput
                        key={`${item.id}:${ep.key}`}
                        initial={takesByWho[me.pub]?.text ?? ""}
                        placeholder={`Your thought on ${fmtEpKey(ep.key)} (optional)`}
                        onSave={(text) => {
                          setEpisodeTake(tag, item.id, ep.key, text);
                          sfx.pop();
                        }}
                      />

                      {hideOthers ? (
                        <div class="blind-box ep-blind">
                          <EyeOff size={16} />
                          <div class="blind-box-text">
                            <b>{otherPubs.length === 1 ? "1 friend rated this episode" : `${otherPubs.length} friends rated this episode`}</b>
                            <small>Rate it above to see their scores and reactions.</small>
                          </div>
                          <button
                            type="button"
                            class="btn btn--ghost btn--sm"
                            onClick={() => {
                              sfx.tap();
                              setRevealed((prev) => new Set([...prev, ep.key]));
                            }}
                          >
                            Reveal
                          </button>
                        </div>
                      ) : (
                        friendEntries.length > 0 && (
                          <div class="ep-friends">
                            {friendEntries.map((m) => {
                              const v = ratingsByWho[m.pub];
                              const tk = takesByWho[m.pub]?.text;
                              return (
                                <div key={m.pub} class="ep-friend">
                                  <Avatar name={m.name} color={m.color} size={24} />
                                  <div class="ep-friend-text">
                                    <b style={{ "--mc": colorOf(m.color) }}>{m.name}</b>
                                    {tk ? <span class="vote-take">“{tk}”</span> : v !== undefined ? <span class="muted">{ratingLabel(v)}</span> : null}
                                  </div>
                                  {v !== undefined && <RatingChip value={v} size="sm" />}
                                </div>
                              );
                            })}
                          </div>
                        )
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
