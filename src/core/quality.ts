// Stream quality presets and the SDP tweaks that make streams start sharp and sound good. Pure: unit-tested.
import type { StreamOpts } from "./store";

export const RESOLUTIONS: { id: StreamOpts["res"]; label: string; h: number }[] = [
  { id: "720", label: "720p", h: 720 },
  { id: "1080", label: "1080p", h: 1080 },
  { id: "1440", label: "1440p", h: 1440 },
  { id: "2160", label: "4K", h: 2160 },
  { id: "src", label: "Source", h: 0 },
];
export const FRAME_RATES: StreamOpts["fps"][] = [15, 30, 60];
export function resLabel(res: string) {
  return RESOLUTIONS.find((r) => r.id === res)?.label ?? res;
}

/** Bits per second we let the encoder use for one viewer. */
export function targetBitrate(height: number, fps: number): number {
  const at60 = height >= 2000 ? 25 : height >= 1400 ? 14 : height >= 1000 ? 8 : height >= 700 ? 4.5 : 2.5; // Mbps
  const f = fps >= 50 ? 1 : fps >= 25 ? 0.62 : 0.4;
  return Math.round(at60 * f * 1e6);
}

const VIDEO_CODECS = new Set(["VP8", "VP9", "H264", "AV1", "H265"]);

/**
 * Edits a viewer's answer before the streamer applies it:
 * - stereo, high-bitrate Opus (the default is speech quality),
 * - a higher starting video bitrate, so the stream starts sharp instead of ramping up from 300 kbps.
 */
export function tuneAnswer(sdp: string, startKbps: number): string {
  const lines = sdp.split(/\r?\n/);
  const video = new Set<string>();
  let opus: string | null = null;
  for (const l of lines) {
    const m = /^a=rtpmap:(\d+) ([\w-]+)\//.exec(l);
    if (!m) continue;
    const codec = m[2].toUpperCase();
    if (codec === "OPUS") opus = m[1];
    else if (VIDEO_CODECS.has(codec)) video.add(m[1]);
  }
  const hasFmtp = new Set<string>();
  const out = lines.map((l) => {
    const m = /^a=fmtp:(\d+) (.*)$/.exec(l);
    if (!m) return l;
    hasFmtp.add(m[1]);
    if (m[1] === opus && !m[2].includes("stereo=1")) return `${l};stereo=1;sprop-stereo=1;maxaveragebitrate=192000`;
    if (startKbps > 0 && video.has(m[1]) && !m[2].includes("x-google-start-bitrate")) return `${l};x-google-start-bitrate=${startKbps}`;
    return l;
  });
  // Codecs with no fmtp line (VP8 usually) get one right after their rtpmap.
  if (startKbps > 0)
    for (let i = out.length - 1; i >= 0; i--) {
      const m = /^a=rtpmap:(\d+) /.exec(out[i]);
      if (m && video.has(m[1]) && !hasFmtp.has(m[1])) out.splice(i + 1, 0, `a=fmtp:${m[1]} x-google-start-bitrate=${startKbps}`);
    }
  return out.join("\r\n");
}

/** Where the bitrate starts (kbps): half the target, at most 5 Mbps, so weak links don't choke at the start. */
export const startKbpsFor = (target: number) => Math.min(5000, Math.round(target / 2000));
