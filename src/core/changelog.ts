// Newest first. The first note of the current version shows in the "Updated" toast.
export const CHANGELOG: { version: string; date: string; notes: string[] }[] = [
  {
    version: "1.9.0",
    date: "2026-12-30",
    notes: [
      "Tier List right inside Watchlist and Readlist: open Watchlist → Tier List or Readlist → Tier List directly from the sidebar (or the phone top bar) with zero overlap between the two shelves.",
      "Richer animated Edit List: 50 categorized icons plus any custom emoji, 18 color swatches plus a custom color picker, 7 list icon animations (Float, Pulse, Wiggle, Bounce, Spin, Shine), 4 badge styles, 7 sidebar header moods, custom tagline, Shuffle button, and live preview.",
      "Animated sidebar & nav icons: every icon across Watchlist, Readlist, Bucketlist, Together, and the phone bar now plays its own snappy hover and tap animation to match the sounds.",
    ],
  },
  {
    version: "1.8.0",
    date: "2026-12-30",
    notes: [
      "Episode ratings for shows & anime: open any TV show or anime series to browse seasons and rate individual episodes (-10 to 11) with per-episode hot takes, friend comparisons, spoiler-free protection, and one-tap progress updates.",
      "Your show score updates automatically from the average of your rated episodes (powering cards, Crew Stats, Tier List, and Year Recap), while existing overall show ratings stay untouched.",
      "Seasons and episode titles load automatically from IMDb, TVmaze, AniList, Kitsu, and Wikipedia — and you can add custom episodes or seasons anytime.",
    ],
  },
  {
    version: "1.7.1",
    date: "2026-12-30",
    notes: [
      "Fixed Watchlist movie hours missing older Wikipedia movies, v0.1–v0.3 anime movies, Kitsu films, custom movies, and 2025/2026 IMDb titles missing Cinemeta runtimes (now backed by Wikidata + Kitsu + strict title/year lookup).",
      "Watchlist hours now show a + hint on partial counts, list any movies still missing runtimes as clickable chips, include a Recheck button, and note how many shows/series aren't counted in movie hours.",
    ],
  },
  {
    version: "1.7.0",
    date: "2026-12-30",
    notes: [
      "Data safety & backups: automatic IndexedDB safety vault with local restore points, one-click Back up to all servers now, removed-title recovery, full all-lists JSON backup, and JSON import now restores your own ratings and hot takes too.",
      "Exact Watchlist movie hours: see real cumulative hours across Next Up, Watching, Not Watched, Finished, Not finished, and Total — fetched directly from IMDb/AniList runtimes with exact minute math (never guessed).",
      "Smarter, more forgiving search: typing “spiderman”, “spider man”, “ironman”, “schindlers list”, “dune 2021”, “lotr”, or typos like “interstelar” now finds the exact right movies right at the top.",
    ],
  },
  {
    version: "1.6.0",
    date: "2026-12-28",
    notes: [
      "Crew Tier List in People: see every rated title ranked from WOAH (11) to F, switch between Everyone or any friend, filter by list, and save it as a picture.",
      "Spoiler-free ratings: turn on the eye toggle in any title or Settings to hide friends' scores until you rate it yourself.",
      "Copy any title or bucket goal straight into another of your lists in one tap, or add a custom poster link and note in Edit.",
      "Typing in the board filter is noticeably snappier on big lists.",
    ],
  },
  {
    version: "1.5.0",
    date: "2026-12-25",
    notes: [
      "WoahList is much faster: big lists open sooner, scroll smoothly and use far less battery.",
      "Bad internet no longer keeps you waiting. The app opens from your device after a moment and catches up by itself.",
      "Votes, ratings and moves show up right away, even in a list with hundreds of titles.",
      "The first download is smaller, and updates only fetch what changed.",
    ],
  },
  {
    version: "1.4.0",
    date: "2026-12-25",
    notes: [
      "Big movie art everywhere: Next Up and Watching open with a giant picture, and posters fly into their details.",
      "Pick one is now a real spinning wheel. Friends who are online can watch the same spin with you.",
      "Your year recap is here: open Finished or Crew stats, press Play it, then save the picture for your friends.",
      "Give something an 11 and the whole screen goes WOAH. A friend's 11 does too.",
      "Titles with an average of 10 or more get a shiny gold card, and your top three stand on a podium.",
    ],
  },
  {
    version: "1.3.0",
    date: "2026-12-25",
    notes: [
      "See any friend's ratings and hot takes right inside People — tap the arrow on a member to expand their list.",
      "Crew stats now show your rating spread (from WOAH 11s to rough picks) plus Watchlist, Readlist and Bucketlist progress.",
      "Quick jump (Ctrl+P or G) now supports multi-word searches (like “anime 2024” or “bucket food”) and lets you join, mute or leave voice chat.",
      "Press M anywhere to mute or unmute your mic during a voice call.",
    ],
  },
  {
    version: "1.2.0",
    date: "2026-12-24",
    notes: [
      "The little yellow face is alive now: it watches, naps, cheers and judges your ratings. Go on, boop it.",
      "Voice chat in the Live tab: talk with up to 8 friends, with or without a stream.",
      "Reset your invite link to turn off the old one or remove someone. Friends who stay move over by themselves.",
      "Pick your own picture quality while watching a friend's stream.",
      "More motion everywhere, plus boops for friends. Too much? Turn on Less motion in Settings.",
    ],
  },
  {
    version: "1.1.0",
    date: "2026-12-23",
    notes: [
      "Quick jump (Ctrl+P or G): find any title, goal, tab, or action across every list in one place.",
      "Step through items with ← / → right inside the details sheet — no more closing and reopening cards.",
      "Select multiple items at once (or Shift+Click) to move or remove them in one tap, with Undo.",
      "Folded shelves now stay folded, rating slider got quicker ticks, plus sharper Dark and Light polish.",
    ],
  },
  {
    version: "1.0.0",
    date: "2026-12-23",
    notes: [
      "Filter your list to find matches in every tab.",
      "Switch between posters and compact rows on your Watchlist and Readlist.",
      "Find things you haven’t rated yet, or filter Activity to see what friends thought.",
      "Don’t like the random pick? Tap Spin again for a different one.",
    ],
  },
  {
    version: "0.9.0",
    date: "2026-12-23",
    notes: [
      "See how many items match and clear all filters in one tap.",
      "Fold shelves you’re not using to make more room for the rest.",
      "Use Alt + ↑ or ↓ on a card to move it in the queue. New picks stay at the end.",
    ],
  },
  {
    version: "0.8.0",
    date: "2026-12-21",
    notes: [
      "New Bucketlist: track trips, food spots, adventures and milestones with one-tap check-offs and a progress bar.",
      "Fast goal entry with categories, places, links and ideas, plus crew “I'm down” votes.",
      "Tap Watch, Read or Bucket on your phone, or press W / R / B on your computer to jump between them.",
    ],
  },
  {
    version: "0.7.0",
    date: "2026-12-19",
    notes: [
      "Books, manga and comics now have their own Readlist. Your progress and ratings came along.",
      "Tap Watch or Read on your phone, or press R to switch lists on your computer.",
      "Each list has its own Next Up order. Search both from either list.",
    ],
  },
  {
    version: "0.6.0",
    date: "2026-12-19",
    notes: [
      "Tag titles by mood and vote on what to watch next.",
      "Find tags in search, or sort by Most voted to see the crew’s picks.",
      "Import missing titles and sites from a JSON backup. New backups include tags and progress.",
    ],
  },
  {
    version: "0.5.0",
    date: "2026-12-17",
    notes: [
      "Episode & chapter progress tracking with one-tap +1 and a shared “where we left off” note",
      "Crew Stats & Taste Match in People: toughest critic, hype machine, most 11s, Hall of Fame, and taste match %",
      "Go Live chat & floating emoji reactions right over the stream (peer-to-peer, no servers)",
      "Watch Party ready-check pings (“Starting in 5 min — I'm in!”), Light / Dark / System theme, and Markdown/JSON list export",
    ],
  },
  {
    version: "0.4.1",
    date: "2026-12-16",
    notes: [
      "Smarter, steadier sync and search: safer multi-tab edits, fewer duplicate titles, and no jumpy search picks",
      "Go Live fixes: cleaner stream handshakes, safer screen-picker cancels, and steadier live quality switches",
      "Offline & update polish: scoped offline cache, no reload loops during updates, and smoother touch/rating controls",
    ],
  },
  {
    version: "0.4.0",
    date: "2026-12-14",
    notes: [
      "Manga, manhwa, manhua, light novels, web novels and books: search them all and add them to your lists",
      "Way more movies and shows: search now covers the whole IMDb catalog",
      "Tidier search: no more duplicates, famous titles first, and type tabs (Movies, Anime, Manhwa, Novels…)",
      "Type a type after the title, like “solo leveling manhwa”, to jump straight to it",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-12-13",
    notes: [
      "Sort, filter by type, and a Pick one randomizer when nobody can decide",
      "Phone comfort: bottom tab bar, swipe-down sheets, rating +/- buttons, and queue up/down",
      "Paste any link anywhere, search titles directly on your sites, restore removed titles in Activity, and keyboard shortcuts (?)",
      "Fixed stream unmute, emoji transfer codes, non-Latin custom titles, mid-stream auto-reloads, and multi-device sync",
    ],
  },
  {
    version: "0.2.0",
    date: "2026-12-12",
    notes: [
      "Go Live: share your screen with the list in up to 4K at 60 fps, free",
      "Pick resolution, frame rate and sound; change them while you're live",
      "Watch full screen, pop out, or keep it in a corner while you browse",
    ],
  },
  {
    version: "0.1.1",
    date: "2026-12-12",
    notes: ["Nicer placeholder posters for your own entries", "Long titles no longer stretch notifications"],
  },
  {
    version: "0.1.0",
    date: "2026-12-12",
    notes: [
      "First release: shared watchlists, -10 to 11 ratings, sites, invites",
      "Search movies, shows, anime and YouTube links, pick several at once",
      "Installs like an app and updates itself",
    ],
  },
];
