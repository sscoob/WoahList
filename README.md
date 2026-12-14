# WoahList

A tiny shared watchlist for you and your friends. Add anything (movies, shows, anime, YouTube links, books, whatever), sort it into **Next Up / Watching / Not Watched / Finished**, and rate it from **-10 to 11**.

**Open it:** https://sscoob.github.io/WoahList/

- No accounts, no ads, free forever.
- Install it once (Chrome / Edge / Brave: install icon in the address bar; iPhone: Share → Add to Home Screen). It updates itself.
- Make a list, send friends the invite link, done.
- **Go Live**: share your screen with the list in up to 4K at 60 fps with sound. Free, no Nitro.

## How it works

- **Installable web app (PWA)** hosted on GitHub Pages. A service worker keeps it working offline; every deploy reaches installed apps automatically.
- **Sync** uses free public [Nostr](https://nostr.com) relays. Each list's data is gzipped and encrypted (AES-256-GCM) with a key that only exists inside the invite link, so relays only ever see noise.
- **Merging**: each person publishes the changes they made; everyone merges them the same way (newest change wins), so edits from different people never clobber each other.
- **Go Live** is peer-to-peer WebRTC: video goes straight from the streamer's browser to each friend (up to 8), never through a server. The handshake rides the same encrypted relays.
- **Search** is keyless: Cinemeta (the IMDb catalog) and TVmaze for movies and shows, AniList (Kitsu as backup) for anime, manga, manhwa, manhua and light/web novels, Open Library for books, Wikipedia for the rest, and YouTube/oEmbed for links. The same title from several sources becomes one result, with type tabs to narrow it down.

## Develop

```
npm install
npm run dev        # http://127.0.0.1:5180/WoahList/
npm test           # unit tests
npm run build      # typecheck + production build into dist/
npm run preview    # serve dist on http://127.0.0.1:5181/WoahList/
npm run e2e        # two-person sync test through real relays (needs preview running)
npm run smoke      # one-person feature test (needs preview running)
npm run update-test # auto-update + offline test (needs preview running)
npm run stream-test # screen-share test with a fake screen, 3 people (needs preview running)
npm run search-ui   # search tabs, types, duplicates, editing a type (needs preview running)
npm run search-live # real search for 20 known titles: ranking, duplicates, failures (needs dev running)
```

Pushing to `main` deploys.
