// The year in review, told as full-screen scenes. Tap to go on, hold to pause.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { ArrowRight, Download, Pause, Play, RotateCcw, Share2, X } from "lucide-preact";
import { closeModal, toast, useApp } from "../core/store";
import { computeRecap, type Recap, type RecapScene } from "../core/recap";
import { RATING_MAX, RATING_MIN, catOf, colorOf, fmtRating } from "../core/model";
import type { Item, RoomView } from "../core/crdt";
import { react } from "../core/mascot";
import { sfx } from "../core/sfx";
import { artOf } from "../core/art";
import { Backdrop, TitleArt } from "./Art";
import { Logo } from "./Logo";
import { drawRecap } from "./recapCard";
import { Avatar, BucketIcon, CountUp, Empty, Poster, RatingChip, confetti, cx, reduceMotion, tip } from "./common";

const SCENE_MS: Partial<Record<RecapScene["kind"], number>> = { intro: 5000, crew: 8500, best: 7500 };

export function RecapStory() {
  const tag = useApp((s) => s.active)!;
  const live = useApp((s) => s.views[tag]);
  const me = useApp((s) => s.me!.pub);
  // Frozen when it opens, so a friend's edit can't pull a scene away while you're reading it.
  const [view] = useState(live);
  const recap = useMemo(() => (view ? computeRecap(view, me) : null), []);
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const press = useRef<{ x: number; y: number; t: number; hold: ReturnType<typeof setTimeout> } | null>(null);
  const still = reduceMotion();
  const last = (recap?.scenes.length ?? 1) - 1;

  const step = (by: number) => setAt((i) => Math.max(0, Math.min(last, i + by)));

  useEffect(() => {
    if (!recap) return;
    const scene = recap.scenes[at];
    sfx.scene(at);
    if (scene.kind === "best") react("star");
    else if (scene.kind === "worst") react("sad");
    else if (scene.kind === "match") react("love");
    if (scene.kind === "outro") {
      react("joy");
      const t = setTimeout(() => {
        confetti(0, innerHeight * 0.75, 26, { power: 1200, angle: -60, spread: 44 });
        confetti(innerWidth, innerHeight * 0.75, 26, { power: 1200, angle: -120, spread: 44 });
      }, 350);
      return () => clearTimeout(t);
    }
  }, [at]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("button") && (e.key === " " || e.key === "Enter")) return;
      if (e.key === "ArrowRight" || e.key === "Enter") step(1);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === " ") setPaused((p) => !p);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!view || !recap) {
    return (
      <div class="recap recap--none">
        <button class="icon-btn full-close" onClick={closeModal} {...tip("Close", "bottom")}><X size={22} /></button>
        <Empty title="Not enough yet" text="Finish at least 3 things this year and your recap shows up here." face="sleepy" />
      </div>
    );
  }

  const scene = recap.scenes[at];
  const release = () => {
    const p = press.current;
    if (p) clearTimeout(p.hold);
    press.current = null;
    return p;
  };

  return (
    <div
      class={cx("recap", paused && "is-paused")}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
        release();
        press.current = { x: e.clientX, y: e.clientY, t: performance.now(), hold: setTimeout(() => setPaused(true), 260) };
      }}
      onPointerUp={(e) => {
        const p = release();
        if (!p) return;
        if (performance.now() - p.t > 260) return setPaused(false);
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 14) return;
        step(e.clientX < innerWidth * 0.3 ? -1 : 1);
      }}
      onPointerCancel={() => release() && setPaused(false)}
    >
      <div class="recap-bars" aria-hidden="true">
        {recap.scenes.map((s, i) => (
          <i key={i} class={cx(i < at && "is-past", i === at && "is-now", still && "is-still")}>
            <b key={`${i}:${at}`} style={{ "--ms": `${SCENE_MS[s.kind] ?? 6500}ms` }} onAnimationEnd={() => i === at && !still && step(1)} />
          </i>
        ))}
      </div>
      <div class="recap-top">
        <button class="icon-btn" {...tip(paused ? "Play" : "Pause", "bottom")} onClick={() => setPaused(!paused)}>
          {paused ? <Play size={19} /> : <Pause size={19} />}
        </button>
        <button class="icon-btn" onClick={() => { sfx.close(); closeModal(); }} {...tip("Close", "bottom")}>
          <X size={22} />
        </button>
      </div>
      <div class={`scene scene--${scene.kind}`} key={at} role="group" aria-label={`${at + 1} of ${recap.scenes.length}`}>
        <Scene scene={scene} recap={recap} view={view} me={me} replay={() => setAt(0)} />
      </div>
    </div>
  );
}

function Pic({ item, sharp = false }: { item: Item; sharp?: boolean }) {
  if (item.bucket) return <div class="reel-goal"><BucketIcon cat={item.bcat} size={30} /><span>{item.title}</span></div>;
  return <Poster src={item.poster} sharp={sharp ? artOf(item).poster : undefined} title={item.title} kind={catOf(item)} />;
}

function Scene({ scene, recap, view, me, replay }: { scene: RecapScene; recap: Recap; view: RoomView; me: string; replay: () => void }) {
  const name = view.meta?.name ?? "Your list";
  switch (scene.kind) {
    case "intro": {
      const wall = Array.from({ length: 40 }, (_, i) => scene.posters[(i * 7 + (i >> 3)) % scene.posters.length]);
      return (
        <>
          <div class="wall" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((c) => (
              <div class="wall-col" key={c} style={{ "--c": c }}>
                {[...wall.slice(c * 8, c * 8 + 8), ...wall.slice(c * 8, c * 8 + 8)].map((it, i) => <div key={i}><Pic item={it} /></div>)}
              </div>
            ))}
          </div>
          <div class="scene-mid intro-mid">
            <Logo size={104} mood="happy" />
            <h2>{name}</h2>
            <div class="intro-year">{[...String(recap.year)].map((d, i) => <b key={i} style={{ "--i": i }}>{d}</b>)}</div>
            <p>{recap.final ? "What a year. Let's look back." : "So far, so good. Let's look back."}</p>
          </div>
        </>
      );
    }
    case "count":
      return (
        <>
        {recap.items.some((i) => i.poster) && <Backdrop item={recap.items.find((i) => i.poster)!} class="scene-bg scene-bg--dim" />}
        <div class="scene-mid">
          <div class="count-num"><CountUp to={scene.total} ms={1600} delay={250} /></div>
          <h2>things finished together</h2>
          <p>{scene.parts.map((p) => `${p.n} ${p.label}`).join(", ")}.{scene.busiest && ` ${scene.busiest.label} was the busiest month, with ${scene.busiest.n}.`}</p>
          <div class="count-wall">
            {recap.items.slice(0, 18).map((it, i) => <div key={it.id} style={{ "--i": i }}><Pic item={it} /></div>)}
          </div>
        </div>
        </>
      );
    case "best":
      return (
        <>
          <Backdrop item={scene.item} class="scene-bg" />
          <div class="scene-low">
            <h2>The crew's favorite</h2>
            <TitleArt item={scene.item} class="best-title" as="div" />
            <div class="best-line">
              <RatingChip value={scene.item.avg} size="lg" />
              <span>from {Object.keys(scene.item.ratings).length === 1 ? "one rating" : `${Object.keys(scene.item.ratings).length} ratings`}</span>
            </div>
            {scene.runners.length > 0 && (
              <div class="best-next">
                {scene.runners.map((it, i) => (
                  <div key={it.id} style={{ "--i": i }}>
                    <div class="best-pic"><Pic item={it} /></div>
                    <span>{it.title}</span>
                    <RatingChip value={it.avg} size="sm" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      );
    case "worst":
      return (
        <>
        <Backdrop item={scene.item} class="scene-bg scene-bg--grey" />
        <div class="scene-mid">
          <h2>And then there was…</h2>
          <div class="worst-pic"><Pic item={scene.item} sharp /></div>
          <h3>{scene.item.title}</h3>
          <div class="worst-line"><Logo size={54} mood="sad" track={false} /><RatingChip value={scene.item.avg} size="lg" /></div>
          <p>We don't talk about it.</p>
        </div>
        </>
      );
    case "fight": {
      const side = (m: typeof scene.high, v: number, cls: string) => (
        <div class={cx("side", cls)}>
          <Avatar name={m.name} color={m.color} size={84} />
          <b>{m.pub === me ? "You" : m.name}</b>
          <RatingChip value={v} size="lg" />
          {scene.item.takes[m.pub] && <q>{scene.item.takes[m.pub].text}</q>}
        </div>
      );
      return (
        <>
        <Backdrop item={scene.item} class="scene-bg scene-bg--dim" />
        <div class="scene-mid">
          <h2>Nobody agreed on {scene.item.title}</h2>
          <div class="fight">
            {side(scene.low, scene.min, "side--low")}
            <div class="fight-pic"><Pic item={scene.item} sharp /></div>
            {side(scene.high, scene.max, "side--high")}
          </div>
          <p>{scene.max - scene.min} points apart. Friendship survived, we hope.</p>
        </div>
        </>
      );
    }
    case "you": {
      const pct = (v: number) => `${((v - RATING_MIN) / (RATING_MAX - RATING_MIN)) * 100}%`;
      const m = view.memberMap.get(me);
      return (
        <>
        {scene.top && <Backdrop item={scene.top} class="scene-bg scene-bg--dim" />}
        <div class="scene-mid">
          <Avatar name={m?.name ?? "You"} color={m?.color} size={92} />
          <p class="you-lead">You are</p>
          <h2 class="you-type">{scene.type.name}</h2>
          <p>{scene.type.line}</p>
          <div class="you-scale">
            <i class="you-dot" style={{ left: pct(scene.crew) }}><span>Crew {fmtRating(Math.round(scene.crew * 10) / 10)}</span></i>
            <i class="you-dot you-dot--me" style={{ left: pct(scene.avg) }}><span>You {fmtRating(Math.round(scene.avg * 10) / 10)}</span></i>
          </div>
          <p>You rated {scene.n} of them{scene.top ? `. Your favorite: ${scene.top.title}.` : "."}</p>
        </div>
        </>
      );
    }
    case "match": {
      const { a, b, pct, shared } = scene.match;
      const both = recap.items.filter((i) => Math.min(i.ratings[a.pub] ?? -99, i.ratings[b.pub] ?? -99) >= 8)
        .sort((x, y) => y.ratings[a.pub] + y.ratings[b.pub] - x.ratings[a.pub] - x.ratings[b.pub]).slice(0, 4);
      return (
        <>
        {both[0] && <Backdrop item={both[0]} class="scene-bg scene-bg--dim" />}
        <div class="scene-mid">
          <div class="match-pair">
            <Avatar name={a.name} color={a.color} size={120} />
            <Avatar name={b.name} color={b.color} size={120} />
          </div>
          <div class="count-num"><CountUp to={pct} ms={1500} delay={700} />%</div>
          <h2>{a.pub === me ? "You" : a.name} and {b.name} {pct >= 75 ? "are taste twins" : "agree the most"}</h2>
          <p>{scene.mine ? "Your closest match" : "The closest match in the crew"}, from {shared} {shared === 1 ? "title" : "titles"} {scene.mine ? "you" : "they"} both rated.</p>
          {both.length > 0 && (
            <div class="both">
              <span>{scene.mine ? "You" : "They"} both loved</span>
              {both.map((it, i) => <div key={it.id} style={{ "--i": i }}><Pic item={it} /></div>)}
            </div>
          )}
        </div>
        </>
      );
    }
    case "crew":
      return (
        <>
        {recap.items.some((i) => i.poster) && <Backdrop item={recap.items.filter((i) => i.poster).at(-1)!} class="scene-bg scene-bg--dim" />}
        <div class="scene-mid">
          <h2>The awards go to…</h2>
          <div class="podium">
            {scene.awards.map((w, i) => (
              <div key={w.label} style={{ "--i": i }}>
                <Avatar name={w.member.name} color={w.member.color} size={58} />
                <span>
                  <b style={{ color: colorOf(w.member.color) }}>{w.member.pub === me ? "You" : w.member.name}</b>
                  <strong>{w.label}</strong>
                  <small>{w.detail}</small>
                </span>
              </div>
            ))}
          </div>
        </div>
        </>
      );
    case "outro":
      return <Outro recap={recap} view={view} name={name} replay={replay} />;
  }
}

function Outro({ recap, view, name, replay }: { recap: Recap; view: RoomView; name: string; replay: () => void }) {
  const [pic, setPic] = useState<{ url: string; file: File } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let url = "";
    drawRecap(recap, view, name).then((blob) => {
      if (!live) return;
      url = URL.createObjectURL(blob);
      setPic({ url, file: new File([blob], `woahlist-${recap.year}.png`, { type: "image/png" }) });
    }).catch(() => live && setFailed(true));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  const canShare = !!pic && matchMedia("(hover: none)").matches && !!navigator.canShare?.({ files: [pic.file] });
  return (
    <div class="scene-mid outro">
      <div class="outro-pic">
        {pic ? <img src={pic.url} alt={`${name} ${recap.year} recap picture`} /> : failed ? <Logo size={90} mood="dizzy" /> : <Logo size={90} mood="curious" />}
      </div>
      <div class="outro-side">
        <h2>{recap.final ? `That was ${recap.year}` : `That's ${recap.year} so far`}</h2>
        <p>{failed ? "The picture didn't work this time, but the memories did." : "Save the picture and show your friends."}</p>
        <div class="outro-acts">
          {pic && canShare && (
            <button class="btn btn--primary btn--lg" onClick={() => void navigator.share({ files: [pic.file] }).catch(() => {})}>
              <Share2 size={18} /> Share
            </button>
          )}
          {pic && (
            <a class={cx("btn btn--lg", !canShare && "btn--primary")} href={pic.url} download={pic.file.name} onPointerDown={(e) => e.stopPropagation()}
              onClick={() => { sfx.success(); toast("Picture saved", { kind: "ok" }); }}>
              <Download size={18} /> Save picture
            </a>
          )}
          <button class="btn btn--lg" onClick={replay}><RotateCcw size={18} /> Play again</button>
        </div>
      </div>
    </div>
  );
}

/** The way in: a wide button with this year's posters fanned out. Hidden until there's enough to tell. */
/** Only promises what the story really shows. */
function teaser(recap: Recap): string {
  const has = (k: RecapScene["kind"]) => recap.scenes.some((s) => s.kind === k);
  const extra = [has("best") && "one big favorite", has("fight") && "one big argument"].filter(Boolean);
  return `${recap.items.length} finished${extra.length ? `, ${extra.join(" and ")}` : " together"}.`;
}

export function RecapButton({ view, onOpen }: { view: RoomView; onOpen: () => void }) {
  const me = useApp((s) => s.me?.pub ?? "");
  const recap = useMemo(() => computeRecap(view, me), [view, me]);
  if (!recap) return null;
  const pics = recap.items.filter((i) => i.poster).sort((a, b) => (b.avg ?? -99) - (a.avg ?? -99)).slice(0, 5);
  return (
    <button class="recap-card" onClick={onOpen}>
      <span class="recap-card-text">
        <b>{recap.year}{recap.final ? " recap" : " so far"}</b>
        <small>{teaser(recap)}</small>
        <span class="recap-card-go">Play it <ArrowRight size={16} /></span>
      </span>
      <span class="recap-card-fan" aria-hidden="true">
        {pics.map((it, i) => <span key={it.id} style={{ "--i": i - (pics.length - 1) / 2 }}><Pic item={it} /></span>)}
      </span>
    </button>
  );
}
