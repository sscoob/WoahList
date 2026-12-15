import { describe, expect, it } from "vitest";
import { startKbpsFor, targetBitrate, tuneAnswer } from "../src/core/quality";

const ANSWER = [
  "v=0",
  "o=- 1 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "a=rtpmap:111 opus/48000/2",
  "a=fmtp:111 minptime=10;useinbandfec=1",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98",
  "a=rtpmap:96 VP8/90000",
  "a=rtpmap:97 rtx/90000",
  "a=fmtp:97 apt=96",
  "a=rtpmap:98 H264/90000",
  "a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
  "",
].join("\r\n");

describe("tuneAnswer", () => {
  const out = tuneAnswer(ANSWER, 4000);
  const lines = out.split("\r\n");

  it("turns on stereo, high-bitrate Opus", () => {
    expect(lines).toContain("a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=192000");
  });
  it("adds a start bitrate to video codecs, including ones without an fmtp line", () => {
    expect(lines[lines.indexOf("a=rtpmap:96 VP8/90000") + 1]).toBe("a=fmtp:96 x-google-start-bitrate=4000");
    expect(lines).toContain("a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f;x-google-start-bitrate=4000");
  });
  it("leaves retransmission (rtx) lines alone and keeps CRLF + trailing newline", () => {
    expect(lines).toContain("a=fmtp:97 apt=96");
    expect(out.endsWith("\r\n")).toBe(true);
    expect(out.includes("\n") && !/[^\r]\n/.test(out)).toBe(true);
  });
  it("is idempotent", () => {
    expect(tuneAnswer(out, 4000)).toBe(out);
  });

  it("sets each Opus parameter once, even if only sprop-stereo was present", () => {
    const partial = ANSWER.replace("minptime=10;useinbandfec=1", "sprop-stereo=1;stereo=0;maxaveragebitrate=64000");
    expect(tuneAnswer(partial, 0)).toContain("sprop-stereo=1;stereo=1;maxaveragebitrate=192000");
  });

  it("creates missing audio parameters and scopes reused payload IDs to their media section", () => {
    const reused = ANSWER.replace("a=fmtp:111 minptime=10;useinbandfec=1\r\n", "").replaceAll("96", "111");
    const out = tuneAnswer(reused, 4000);
    expect(out).toContain("a=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=1;sprop-stereo=1;maxaveragebitrate=192000");
    expect(out).toContain("a=rtpmap:111 VP8/90000\r\na=fmtp:111 x-google-start-bitrate=4000");
  });
  it("does nothing to video when start is 0", () => {
    expect(tuneAnswer(ANSWER, 0)).not.toContain("x-google");
  });
});

describe("bitrates", () => {
  it("scales with resolution and frame rate", () => {
    expect(targetBitrate(1080, 60)).toBe(8_000_000);
    expect(targetBitrate(2160, 60)).toBe(25_000_000);
    expect(targetBitrate(1440, 30)).toBeLessThan(targetBitrate(1440, 60));
    expect(targetBitrate(720, 15)).toBeLessThan(targetBitrate(720, 30));
  });
  it("starts at half the target, capped at 5 Mbps", () => {
    expect(startKbpsFor(8_000_000)).toBe(4000);
    expect(startKbpsFor(25_000_000)).toBe(5000);
  });
});
