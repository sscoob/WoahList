import { useMemo } from "preact/hooks";
import { Mic, MicOff, Phone, PhoneOff } from "lucide-preact";
import { useApp } from "../core/store";
import { go } from "../core/engine";
import { canTalk, inCall, joinVoice, leaveVoice, MAX_VOICE, toggleMute, type Caller } from "../core/voice";
import { colorOf } from "../core/model";
import { sfx } from "../core/sfx";
import { Avatar, cx, tip } from "./common";

interface CallerView extends Caller {
  name: string;
  color: number;
  talking: boolean;
  linked: boolean;
}

export function useCallers(tag: string | null): CallerView[] {
  const presence = useApp((s) => (tag ? s.presence[tag] : undefined));
  const view = useApp((s) => (tag ? s.views[tag] : undefined));
  const voice = useApp((s) => (s.voice?.tag === tag ? s.voice : null));
  const me = useApp((s) => s.me);
  const tick = useApp((s) => (presence ? s.tick : 0));
  return useMemo(() => {
    if (!tag) return [];
    return inCall(tag).map((c) => {
      const m = c.pub === me?.pub ? me : view?.memberMap.get(c.pub);
      return {
        ...c,
        name: m?.name ?? "Someone",
        color: m?.color ?? 0,
        talking: !c.muted && !!voice?.talking.includes(c.pub),
        linked: c.pub === me?.pub || !voice || voice.linked.includes(c.pub),
      };
    });
  }, [presence, view, voice, me, tick, tag]);
}

function Face({ c, size }: { c: CallerView; size: number }) {
  return (
    <span class={cx("caller", c.talking && "is-talking", !c.linked && "is-joining")} style={{ "--mc": colorOf(c.color) }} {...tip(c.muted ? `${c.name} is muted` : c.linked ? c.name : `Connecting to ${c.name}…`)}>
      <Avatar name={c.name} color={c.color} size={size} />
      {c.muted && (
        <i class="caller-mute">
          <MicOff size={Math.round(size * 0.3)} />
        </i>
      )}
    </span>
  );
}

/** The voice card at the top of the Live channel. */
export function VoiceCard({ tag }: { tag: string }) {
  const callers = useCallers(tag);
  const voice = useApp((s) => s.voice);
  const here = voice?.tag === tag;
  if (!canTalk()) return null;
  return (
    <section class={cx("voice-card", callers.length > 0 && "is-busy")} aria-label="Voice chat">
      <div class="voice-info">
        <span class="voice-icon">
          <Mic size={18} />
          {callers.length > 0 && <Waves on={callers.some((c) => c.talking)} />}
        </span>
        <span>
          <b>Voice chat</b>
          <small>{callers.length ? `${callers.length} of ${MAX_VOICE} in the call` : "Talk while you watch. Nobody's in yet."}</small>
        </span>
      </div>
      {callers.length > 0 && (
        <div class="voice-faces">
          {callers.map((c) => (
            <Face key={c.vid} c={c} size={40} />
          ))}
        </div>
      )}
      <div class="voice-acts">
        {here ? (
          <CallButtons />
        ) : (
          <button class="btn btn--primary btn--sm" disabled={callers.length >= MAX_VOICE} onClick={() => void joinVoice(tag)}>
            <Phone size={15} /> {callers.length ? "Join call" : "Start call"}
          </button>
        )}
      </div>
    </section>
  );
}

function Waves({ on }: { on: boolean }) {
  return (
    <span class={cx("waves", on && "is-on")} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function CallButtons() {
  const muted = useApp((s) => !!s.voice?.muted);
  return (
    <>
      <button class={cx("btn btn--sm mic-btn", muted && "is-muted")} aria-pressed={muted} onClick={toggleMute}>
        {muted ? <MicOff size={15} /> : <Mic size={15} />} {muted ? "Unmute" : "Mute"}
      </button>
      <button class="btn btn--danger btn--sm" onClick={() => leaveVoice()}>
        <PhoneOff size={15} /> Leave
      </button>
    </>
  );
}

/** Stays on every screen while I'm in a call. */
export function VoiceBar() {
  const voice = useApp((s) => s.voice);
  const active = useApp((s) => s.active);
  const channel = useApp((s) => s.channel);
  const watching = useApp((s) => !!s.viewing && s.viewing.tag === s.active);
  const callers = useCallers(voice?.tag ?? null);
  if (!voice || (active === voice.tag && channel === "live" && !watching)) return null;
  return (
    <div class="banner voice-bar">
      <button
        class="voice-bar-who"
        aria-label="Open the voice chat"
        onClick={() => {
          sfx.tap();
          go(voice.tag, "live");
        }}
      >
        <Waves on={callers.some((c) => c.talking)} />
        <span class="voice-faces">
          {callers.map((c) => (
            <Face key={c.vid} c={c} size={26} />
          ))}
        </span>
        <span class="voice-bar-text">{callers.length < 2 ? "Waiting for friends" : "In voice chat"}</span>
      </button>
      <div class="voice-acts">
        <CallButtons />
      </div>
    </div>
  );
}
