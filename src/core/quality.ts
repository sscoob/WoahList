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

/** Picture sizes a viewer can ask for. 0 = whatever the streamer picked. */
export const VIEW_SIZES = [0, 720, 480, 360] as const;
export const viewLabel = (h: number) => (h ? `${h}p` : "Full");

/** Bits per second we let the encoder use for one viewer. */
export function targetBitrate(height: number, fps: number): number {
  const at60 = height >= 2000 ? 25 : height >= 1400 ? 14 : height >= 1000 ? 8 : height >= 700 ? 4.5 : height >= 420 ? 2.5 : 1.2; // Mbps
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
  return sdp.replace(/\r?\n/g, "\r\n").split(/(?=^m=)/m).map((section) => {
    const lines = section.split("\r\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const match = /^a=rtpmap:(\d+) ([\w-]+)\//i.exec(lines[i]);
      if (!match) continue;
      const codec = match[2].toUpperCase();
      const prefix = "a=fmtp:" + match[1] + " ";
      const index = lines.findIndex((line) => line.startsWith(prefix));
      const params = index < 0 ? [] : lines[index].slice(prefix.length).split(";").map((p) => p.trim()).filter(Boolean);
      if (codec === "OPUS" && section.startsWith("m=audio ")) {
        for (const param of ["stereo=1", "sprop-stereo=1", "maxaveragebitrate=192000"]) {
          const key = param.split("=")[0] + "=";
          const old = params.findIndex((p) => p.startsWith(key));
          if (old < 0) params.push(param);
          else params[old] = param;
        }
      } else if (section.startsWith("m=video ") && startKbps > 0 && VIDEO_CODECS.has(codec)) {
        if (!params.some((p) => p.startsWith("x-google-start-bitrate="))) params.push("x-google-start-bitrate=" + startKbps);
      } else continue;
      if (index < 0) lines.splice(i + 1, 0, prefix + params.join(";"));
      else lines[index] = prefix + params.join(";");
    }
    return lines.join("\r\n");
  }).join("");
}

/** Where the bitrate starts (kbps): half the target, at most 5 Mbps, so weak links don't choke at the start. */
export const startKbpsFor = (target: number) => Math.min(5000, Math.round(target / 2000));
