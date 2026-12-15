import { afterEach, expect, it, vi } from "vitest";
import { combine, parseAnilist, parseOpenLibrary, parseTvmaze, parseWiki, sameWork, search, splitTypeWord, youtubeId } from "../src/core/search";
import { stableResults } from "../src/ui/AddDialog";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function reply(url: string) {
  if (url.includes("anilist.co")) return { data: { a: { media: [] }, m: { media: [] } } };
  if (url.includes("tvmaze")) return [];
  return {};
}

it("shows the first useful answer even when all providers miss the early deadline", async () => {
  vi.useFakeTimers();
  let finish!: (r: Response) => void;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("openlibrary")) return new Promise<Response>((r) => { finish = r; });
    if (url.includes("/movie/")) {
      await new Promise((r) => setTimeout(r, 1800));
      return Response.json({ metas: [{ id: "tt100001", name: "Late movie", releaseInfo: 2020 }] });
    }
    return Response.json(reply(url));
  });
  const early = vi.fn();
  const pending = search("Late movie", new AbortController().signal, early);
  await vi.advanceTimersByTimeAsync(1600);
  expect(early).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(early).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ results: [expect.objectContaining({ title: "Late movie" })] }));
  finish(Response.json({ docs: [] }));
  expect((await pending).failed).toEqual([]);
  expect(early).toHaveBeenCalledTimes(1);
});

it("aborts during rate-limit backoff and starts no requests for an already cancelled query", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async (url: string) => url.includes("anilist") ? new Response(null, { status: 429 }) : Response.json(reply(url)));
  vi.stubGlobal("fetch", fetcher);
  const ctrl = new AbortController();
  const pending = search("Cancelled backoff", ctrl.signal);
  await vi.advanceTimersByTimeAsync(1);
  ctrl.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(search("https://example.com/movie", ctrl.signal)).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(8000);
  expect(fetcher).toHaveBeenCalledTimes(6);
  expect(vi.getTimerCount()).toBe(0);
});

it("uses Kitsu on a GraphQL error and retries a partially failed Kitsu search", async () => {
  const fetcher = vi.fn(async (url: string) => {
    if (url.includes("anilist")) return Response.json({ errors: [{ message: "Unavailable" }] });
    if (url.includes("edge/anime")) return Response.json({ data: [{ id: "2", attributes: { canonicalTitle: "Fallback" } }] });
    if (url.includes("edge/manga")) return new Response(null, { status: 503 });
    return Response.json(reply(url));
  });
  vi.stubGlobal("fetch", fetcher);
  for (let i = 0; i < 2; i++) {
    const out = await search("Fallback", new AbortController().signal);
    expect(out.failed).toEqual(["Kitsu"]);
    expect(out.results[0].title).toBe("Fallback");
  }
  expect(fetcher).toHaveBeenCalledTimes(16);
});

it("caches complete answers without aliasing punctuation-sensitive titles", async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(reply(url)));
  vi.stubGlobal("fetch", fetcher);
  for (const q of ["C++", "c++", "C#"]) await search(q, new AbortController().signal);
  expect(fetcher).toHaveBeenCalledTimes(12);
});

it("keeps a link intact, and only normalizes video IDs on YouTube hosts", () => {
  const id = "abcdefghijk";
  expect(splitTypeWord("https://example.org/anime")).toEqual({ query: "https://example.org/anime" });
  expect(youtubeId("https://other.example/youtu.be/" + id)).toBeNull();
  expect(youtubeId("https://youtube.com/watch?x=1&v=" + id)).toBe(id);
  expect(sameWork({ title: "example.org", kind: "other", src: "url:a" }, { title: "example.org", kind: "other", src: "url:b" })).toBe(false);
  expect(sameWork({ title: "Again", kind: "movie", src: "imdb:tt12345" }, { title: "Again", kind: "movie", imdb: "tt12346" })).toBe(false);
});

it("keeps author matches and native titles, skips broken rows, and preserves signed poster URLs", () => {
  const [book] = parseOpenLibrary({ docs: [null, { key: "/works/OL1W", title: "A different title", author_name: ["Example Author"], cover_i: 2 }] }, "Example Author");
  expect(book.match).toBe(100);
  const poster = "https://example.org/poster?image=1";
  const [anime] = parseAnilist({ data: { a: { media: [null, { id: 2, title: { native: "Native" }, coverImage: { large: poster } }] } } }, "Native");
  expect(anime).toMatchObject({ title: "Native", poster });
  expect(parseTvmaze([null, { show: {} }, { show: { id: 1, name: "Show" } }], "Show")).toHaveLength(1);
  const generic = { ...anime, kind: "show" as const, source: "IMDb", id: "early", score: 120 };
  const better = { ...anime, match: 0, score: 10 };
  const [merged] = combine([[generic, better]]);
  expect(merged).toMatchObject({ kind: "anime", match: 100 });
  expect(stableResults([generic], [book, merged])).toEqual([merged, book]);
});

it("distinguishes numeric book titles, numbered volumes, novel series and screen adaptations", () => {
  const docs = ["Station 11", "Station 11 Vol. 12 Special"].map((title, i) => ({ key: "/works/OL" + i + "W", title, cover_i: 3 }));
  expect(parseOpenLibrary({ docs }, "Station 11").map((r) => r.title)).toEqual(["Station 11"]);
  const pages = [null, { pageid: 1, title: "Story", index: 1, description: "Polish novel series" },
    { pageid: 2, title: "Story (film)", index: 2, description: "Film based on a manga" }];
  expect(parseWiki({ query: { pages } }, "Story").map((r) => r.kind)).toEqual(["book", "movie"]);
});
