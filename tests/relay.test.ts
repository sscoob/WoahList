import { afterEach, expect, it, vi } from "vitest";
import type { Event } from "../src/core/relay";

const pool = vi.hoisted(() => ({ ensureRelay: vi.fn(), publish: vi.fn(() => [Promise.resolve("ok")]) }));
vi.mock("nostr-tools/pool", () => ({ SimplePool: class { ensureRelay = pool.ensureRelay; publish = pool.publish; } }));
import { KIND_DOC, RELAYS, publish, subscribe } from "../src/core/relay";

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it("publishes documents only to relays that finished reading, and retries timed-out subscriptions", async () => {
  vi.useFakeTimers();
  const handlers = new Map<string, { oneose(): void; onclose(): void }>();
  pool.ensureRelay.mockImplementation(async (url: string) => ({
    subscribe: (_filter: unknown, h: { oneose(): void; onclose(): void }) => {
      handlers.set(url, h);
      return { close: h.onclose };
    },
  }));
  const ready = vi.fn();
  const close = subscribe(["room"], vi.fn(), ready);
  await vi.advanceTimersByTimeAsync(0);
  const doc = { kind: KIND_DOC } as Event;
  expect(await publish(doc)).toBe(false);
  const late = handlers.get(RELAYS[1])!;
  handlers.get(RELAYS[0])!.oneose();
  await vi.advanceTimersByTimeAsync(13_000);
  late.oneose(); // The library may still fire its synthetic timeout after close().
  expect(ready).toHaveBeenCalledTimes(1);
  expect(await publish(doc)).toBe(true);
  expect(pool.publish).toHaveBeenLastCalledWith([RELAYS[0]], doc, expect.anything());
  await vi.advanceTimersByTimeAsync(15_000);
  expect(handlers.get(RELAYS[1])).not.toBe(late);
  handlers.get(RELAYS[1])!.oneose();
  expect(await publish(doc)).toBe(true);
  expect(pool.publish).toHaveBeenLastCalledWith([RELAYS[0], RELAYS[1]], doc, expect.anything());
  close();
  late.oneose();
  expect(await publish(doc)).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
