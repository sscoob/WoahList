import { useMemo } from "preact/hooks";
import { Award, BarChart3, Flame, Scale, Sparkles, Trophy, Zap } from "lucide-preact";
import type { RoomView } from "../core/crdt";
import { go } from "../core/engine";
import { catOf, colorOf, fmtRating } from "../core/model";
import { sfx } from "../core/sfx";
import { computeRoomStats, type MemberStat } from "../core/stats";
import { computeWatchlistRuntime, formatHours } from "../core/runtime";
import { app, channelFor, openModal, useApp } from "../core/store";
import { RecapButton } from "./RecapButton";
import { Avatar, BucketIcon, CountUp, Empty, Poster, KindIcon, RatingChip, cx } from "./common";

export function StatsPanel({ tag, view }: { tag: string; view: RoomView }) {
  const myPub = useApp((s) => s.me?.pub);
  const stats = useMemo(() => computeRoomStats(view, myPub), [view, myPub]);
  const watchRt = useMemo(() => computeWatchlistRuntime(view), [view.watchByStatus]);

  if (stats.totalRatings < 2) {
    return (
      <Empty
        title="Not enough ratings yet"
        text="Add two ratings to see your first stats. Rate the same things as a friend to compare tastes."
        face="sleepy"
      />
    );
  }

  const openItem = (id: string) => {
    sfx.open();
    openModal({ type: "item", id });
  };

  const awards: { key: string; label: string; detail: string; stat: MemberStat; icon: typeof Trophy }[] = [];
  if (stats.awards.hypeMachine) {
    awards.push({
      key: "hype",
      label: "Hype machine",
      detail: `${fmtRating(Math.round(stats.awards.hypeMachine.avg * 10) / 10)} avg`,
      stat: stats.awards.hypeMachine,
      icon: Flame,
    });
  }
  if (stats.awards.toughestCritic) {
    awards.push({
      key: "critic",
      label: "Toughest critic",
      detail: `${fmtRating(Math.round(stats.awards.toughestCritic.avg * 10) / 10)} avg`,
      stat: stats.awards.toughestCritic,
      icon: Scale,
    });
  }
  if (stats.awards.mostElevens) {
    const n = stats.awards.mostElevens.elevens;
    awards.push({
      key: "woah",
      label: "Biggest WOAH fan",
      detail: `${n} ${n === 1 ? "eleven" : "elevens"}`,
      stat: stats.awards.mostElevens,
      icon: Sparkles,
    });
  }
  if (stats.awards.mostActive) {
    awards.push({
      key: "active",
      label: "Most active",
      detail: `${stats.awards.mostActive.count} rated`,
      stat: stats.awards.mostActive,
      icon: Zap,
    });
  }

  const topCats = stats.categoryCounts.slice(0, 5);
  const maxCat = topCats[0]?.count ?? 1;
  const maxTier = Math.max(1, ...stats.ratingTiers.map((t) => t.count));

  return (
    <div class="stats-panel">
      <RecapButton view={view} onOpen={() => { sfx.open(); openModal({ type: "recap" }); }} />
      <div class="stats-overview" style={{ "--i": 0 }}>
        <div class="stat-tile">
          <b><CountUp to={stats.totalItems} /></b>
          <span>{stats.totalItems === 1 ? "Item" : "Items"}</span>
        </div>
        <div class="stat-tile">
          <b><CountUp to={stats.finishedCount} delay={60} /></b>
          <span>Finished</span>
        </div>
        <div class="stat-tile">
          <b><CountUp to={stats.totalRatings} delay={120} /></b>
          <span>Ratings</span>
        </div>
        <div class="stat-tile stat-tile--accent">
          <b>{stats.groupAvg !== null ? <CountUp to={Math.round(stats.groupAvg * 10) / 10} digits={Number.isInteger(Math.round(stats.groupAvg * 10) / 10) ? 0 : 1} delay={180} /> : "—"}</b>
          <span>Crew avg</span>
        </div>
      </div>

      {stats.tasteMatches.length > 0 && (
        <section class="stats-card" style={{ "--i": 1 }}>
          <div class="stats-head">
            <h3>Taste match</h3>
            <span class="muted small">2+ shared ratings</span>
          </div>
          <div class="match-list">
            {stats.tasteMatches.map((m) => {
              const mine = !!myPub && (m.a.pub === myPub || m.b.pub === myPub);
              return (
                <div key={`${m.a.pub}:${m.b.pub}`} class={cx("match-row", mine && "is-mine")}>
                  <div class="match-top">
                    <div class="match-who">
                      <span class="match-avatars">
                        <Avatar name={m.a.name} color={m.a.color} size={24} />
                        <Avatar name={m.b.name} color={m.b.color} size={24} />
                      </span>
                      <span class="match-names">
                        <b style={{ "--mc": colorOf(m.a.color) }}>{m.a.pub === myPub ? "You" : m.a.name}</b>
                        <span class="muted"> & </span>
                        <b style={{ "--mc": colorOf(m.b.color) }}>{m.b.pub === myPub ? "You" : m.b.name}</b>
                      </span>
                    </div>
                    <span class="match-score">
                      <small class="muted">{m.shared} shared</small>
                      <b><CountUp to={m.pct} />%</b>
                    </span>
                  </div>
                  <div class="stats-bar">
                    <div class="stats-bar-fill" style={{ width: `${m.pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {awards.length > 0 && (
        <section class="stats-card" style={{ "--i": 2 }}>
          <div class="stats-head">
            <h3>Crew awards</h3>
            <Award size={15} class="muted" />
          </div>
          <div class="award-grid">
            {awards.map((a) => {
              const Icon = a.icon;
              return (
                <div key={a.key} class="award-chip">
                  <span class="award-icon">
                    <Icon size={15} />
                  </span>
                  <Avatar name={a.stat.member.name} color={a.stat.member.color} size={28} />
                  <div class="award-text">
                    <small>{a.label}</small>
                    <b style={{ "--mc": colorOf(a.stat.member.color) }}>
                      {a.stat.member.pub === myPub ? "You" : a.stat.member.name}
                    </b>
                    <span>{a.detail}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {stats.hallOfFame.length > 0 && (
        <section class="stats-card" style={{ "--i": 3 }}>
          <div class="stats-head">
            <h3 class="stats-title">
              <Trophy size={15} class="stats-amber" />
              Hall of fame
            </h3>
            <button
              type="button"
              class="link-btn stats-tiers-link"
              onClick={() => {
                sfx.tap();
                app.set({ peopleTab: "tiers" });
              }}
            >
              Full tier list
            </button>
          </div>
          <div class={`fame fame--${stats.hallOfFame.length}`}>
            {stats.hallOfFame.map((item, idx) => (
              <button key={item.id} class="fame-spot" style={{ "--p": idx }} onClick={() => openItem(item.id)}>
                <span class="fame-pic">
                  {item.bucket ? <span class="reel-goal"><BucketIcon cat={item.bcat} size={34} /></span> : <Poster src={item.poster} title={item.title} kind={catOf(item)} />}
                  {idx === 0 && <span class="foil" aria-hidden="true" />}
                </span>
                <span class="fame-step">
                  <i>{idx + 1}</i>
                  <RatingChip value={item.avg} count={Object.keys(item.ratings).length} size="sm" />
                </span>
                <b class="fame-name">{item.title}</b>
              </button>
            ))}
          </div>
        </section>
      )}

      {stats.mostControversial && (
        <section class="stats-card" style={{ "--i": 4 }}>
          <div class="stats-head">
            <h3>Most divisive</h3>
            <span class="stats-spread">{stats.mostControversial.spread} pt spread</span>
          </div>
          <button class="stats-item" onClick={() => openItem(stats.mostControversial!.item.id)}>
            <span class="stats-item-main">
              <b>{stats.mostControversial.item.title}</b>
              <small>
                {stats.mostControversial.item.bucket ? <BucketIcon cat={stats.mostControversial.item.bcat} size={12} /> : <KindIcon kind={catOf(stats.mostControversial.item)} size={12} />}
                <span>
                  Rated from {fmtRating(stats.mostControversial.min)} to {fmtRating(stats.mostControversial.max)}
                </span>
              </small>
            </span>
            <RatingChip
              value={stats.mostControversial.item.avg}
              count={Object.keys(stats.mostControversial.item.ratings).length}
              size="sm"
            />
          </button>
        </section>
      )}

      {stats.ratingTiers.some((t) => t.count > 0) && (
        <section class="stats-card" style={{ "--i": 5 }}>
          <div class="stats-head">
            <h3>Rating spread</h3>
            <BarChart3 size={15} class="muted" />
          </div>
          <div class="cat-bars">
            {stats.ratingTiers.map((t) => (
              <div key={t.key} class={cx("cat-row tier-row", t.key === "woah" && "is-woah", t.key === "rough" && "is-rough")}>
                <span class="cat-label">
                  <span>{t.label}</span>
                </span>
                <div class="stats-bar">
                  <div class="stats-bar-fill" style={{ width: `${t.count ? Math.max(4, Math.round((t.count / maxTier) * 100)) : 0}%` }} />
                </div>
                <span class="cat-count">{t.count}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {stats.shelfProgress.length > 0 && (
        <section class="stats-card" style={{ "--i": 6 }}>
          <div class="stats-head">
            <h3>Shelf progress</h3>
            <span class="muted small">Tap to open</span>
          </div>
          <div class="shelf-prog-list">
            {stats.shelfProgress.map((s) => (
              <button
                key={s.shelf}
                type="button"
                class="shelf-prog-row"
                onClick={() => {
                  sfx.tap();
                  go(tag, channelFor(s.shelf, s.done > 0 ? "done" : "next"));
                }}
              >
                <div class="shelf-prog-top">
                  <b>{s.label}</b>
                  <span>
                    {s.done} / {s.total} · {s.pct}%
                    {s.shelf === "watch" && watchRt.byStatus.done.mins > 0 ? ` · ${formatHours(watchRt.byStatus.done.mins)} watched` : ""}
                  </span>
                </div>
                <div class="stats-bar">
                  <div class="stats-bar-fill" style={{ width: `${s.pct}%` }} />
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {topCats.length > 0 && (
        <section class="stats-card" style={{ "--i": 7 }}>
          <div class="stats-head">
            <h3>What’s on your lists</h3>
            <span class="muted small">{stats.totalItems} total</span>
          </div>
          <div class="cat-bars">
            {topCats.map((c) => (
              <div key={c.cat} class="cat-row">
                <span class="cat-label">
                  {c.cat === "bucket" ? <BucketIcon size={13} /> : <KindIcon kind={c.cat} size={13} />}
                  <span>{c.label}</span>
                </span>
                <div class="stats-bar">
                  <div class="stats-bar-fill" style={{ width: `${Math.round((c.count / maxCat) * 100)}%` }} />
                </div>
                <span class="cat-count">{c.count}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
