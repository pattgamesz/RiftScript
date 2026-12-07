# RiftScript

A Tampermonkey userscript that adds quality-of-life features to [Ironwood RPG](https://ironwoodrpg.com), maintained by **Rift Guild**.

Website: [rift-guild.com](https://rift-guild.com) · Script: [rift-script.web.app](https://rift-script.web.app)

Originally forked from [ironwood-scripts](https://github.com/Boldy97/ironwood-scripts) by Pancake (Boldy97). The current codebase has been substantially rewritten — see [Architecture](#architecture).

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. Open <https://rift-script.web.app> and click the install button — Tampermonkey will pick up the userscript header automatically.
3. Reload Ironwood RPG. RiftScript announces itself with `[RiftScript] Ready.` in the browser console.

## Features

| Area | What it adds |
|---|---|
| **Estimator** | Per-skill panel with XP/hour, Actions/hour, time-to-level, time-to-tier, goal-level calc, loot goal tracker, per-action profit. Bottleneck detection on the Items tab — the consumable that runs out first is highlighted, with `lasts X` per row. |
| **Consumables** | Sigils, potions, brews and Mastery Contracts feed into the bottleneck calc. Insatiable Power Tome's HP/s food drain applies to every skill (inline tier dropdown on food rows). Mastery Contract cost equals the produced item's market price × actions/hour. |
| **Combat Sim** | Full-page simulator with the same modifier system as the in-game numbers (efficiency, double-loot, double-XP, food, sigils, brews, tomes, relics, traits, sets, masteries). |
| **Market** | Food and tribute presets that open the game's own sorts (/health, /forest, /mountain, /ocean) plus the 10 best across the whole market, guild quest buy plans, Rift ★ sellers, listing-limit warning, quick min/low/high price-fill buttons, target-amount Buy/Order modals. |
| **Helpers** | Best action & time to goal (fastest unlocked actions by XP/h, materials per hour, next better unlock, hours to 100 / 130), XP/h breakdown (what each bonus adds, using the game's own formula, plus what-ifs), Combat helper (best monsters for your gear, Outskirts requirements, most useful gear upgrade), Adventure map helper (Tier Points, weekly and daily tier upgrades, upgrade targets, Keep tags). |
| **Checklist** | A menu tab with what's still open today and this week and what's ready to claim, each with a countdown; optional count badge on the RiftScript button. |
| **Pets** | Pet manager on the Taming page — H/A/D + passive chips on every pet, best-in-family ★ marker, duplicate detection, perfect-stat filter, family filter and sort. |
| **Discord** | OAuth link with the [Rifty bot](https://rift-guild.com) for action-finished DMs. |
| **Other** | Idle beep, target-amount on Craft modals, load-failure toast, version-update notice. |

## Develop

```bash
npm install
npm run watch      # rebuild on every save
npm run build      # one-shot build → public/riftscript.user.js
npm run deploy:dev # build dev variant, push to the Firebase 'dev' channel
npm run deploy     # build prod, push to the live Firebase channel
```

Point Tampermonkey at the local build by creating a development userscript:

```
// ==UserScript==
// @name         Ironwood RPG - RiftScript Local
// @match        https://ironwoodrpg.com/*
// @grant        GM_xmlhttpRequest
// @connect      api-2.ironwoodrpg.com
// @run-at       document-start
// @require      https://code.jquery.com/jquery-3.6.4.min.js
// @require      file:///absolute/path/to/RiftScript/public/riftscript.user.js
// ==/UserScript==
```

In `chrome://extensions` → Tampermonkey → Details → enable **Allow access to file URLs**.

## Architecture

ES modules bundled into a single IIFE userscript by [esbuild](https://esbuild.github.io). Entry point is `src/main.js`; every feature is its own module with an `initX()` export that wires up DOM listeners or event-bus subscriptions.

Cross-feature plumbing is the tiny event bus in `src/core/events.js` — `events.emit(name, data)`, `events.on(name, handler)`, with a one-event replay cache so subscribers that arrive late still see the last value. Readers in `src/game/` scrape the DOM on a 1-second poller and emit; features subscribe.

| Directory | Purpose |
|---|---|
| `src/bridge/` | Page-world bridge: observes the game's own API responses and runs the game's own formulas (see below). |
| `src/core/` | Auth, event bus, settings, storage, util, HTTP wrapper, shared userCache, game API client. |
| `src/game/` | DOM readers (skill page, market, pets, modes) + the game-data store (`data.js`). |
| `src/features/` | Self-contained features: estimator, combat calc, market filter/competition, pet filter, tome detector, etc. |
| `src/ui/` | Injected panels and styles (estimator panel, combat sim page, menu, Discord card). |
| `public/` | The built userscript (`riftscript.user.js`), the landing page, and the bundled static game data served from Firebase Hosting. |

### Game data

All public game data (items, skills, monsters, drops, ingredients, pets, expeditions, masteries, traits) is served from our own Firebase Hosting at `https://rift-script.web.app/data/`. The script caches it in `localStorage` with the script version as the cache-buster — stale-while-revalidate, so features activate instantly on a warm load and refresh in the background.

### Player data

RiftScript does not poll the game's API. The userscript runs at `document-start` and injects a small page-world script
(`src/bridge/page/main.js`, bundled separately by `build.js`) before the game's own bundle runs. It observes — never
alters — the game's `XMLHttpRequest` / `fetch` traffic to `api*.ironwoodrpg.com` and forwards each response to the
userscript as a `riftscript-api` event (`{ endpoint, method, status, body, at, solo }`). The session token is not read.

- **Player** (`src/core/userCache.js`): every answer that carries the full player object is adopted — `getUser`
  (`{ version, user, time }`; the game calls it at load, on character swap and every 15 minutes while active) and the
  POSTs that answer with the user. Other players' data (`getProfile`, leaderboards) is never adopted. Only when nothing
  was seen 10 s after the game finished loading (script injected late) does RiftScript send one `getUser` itself.
- **Market** (`src/game/marketReader.js`): the `getMarketItems` answer the market page loads; no request of our own.
- **Guild quests** (`src/features/guildQuests.js`): the game's `getGuild` / guild answers. When none is newer than the
  last daily reset, opening the market's Guild tab sends one `getGuild` (at most every 5 min) — the tab can't work
  otherwise.

The last player payload is kept in `localStorage` (24 h) so features have data instantly on the next load.

### Game formulas

The page bridge also rebuilds the game's own `calcEstimates` (XP / actions per hour) and `calcSurvival` (kills, food,
keys, win rate) from the live webpack bundle: it takes webpack's `require` from a no-op chunk, finds the module whose
factory source defines those methods, slices the method bodies, maps every identifier they read to that module's
`X=require(id)` aliases and binds them with `new Function`. Nothing depends on module ids or minified names; a method
that can't be found, uses `this` or reads an unknown identifier disables the engine (logged once) and RiftScript's own
formulas are used. The userscript calls it synchronously (`src/bridge/gameCalc.js`, request / response events inside one
`dispatchEvent`), passing only overrides of the captured player.

- **Estimator**: XP/h, actions/h and combat food/h for the action shown, plus what-ifs (the Insatiable tier picked on
  the Items tab). The game's Estimates tab is the check: one agreement verifies the formulas; disagreement on two
  player snapshots before that disables them; later disagreement means our copy is older than the game's, so the tab
  wins. The panel says which source ran.
- **Combat Sim**: kills/h, food/h, keys/h, win rate and XP/h from the game's formulas on the player's data with the
  sim's inputs applied (labelled "game formulas" / "RiftScript formulas"). Loot, costs and breakdowns stay RiftScript's.

Tests: `node --test 'test/*.test.mjs'`; set `RIFTSCRIPT_BUNDLE=/path/to/main.<hash>.js` to also rebuild and check the
formulas against a client bundle.

## Credits

- Based on [ironwood-scripts](https://github.com/Boldy97/ironwood-scripts) by Boldy97/Pancake (MIT License).
- Combat Sim formulas ported from [Rivea's Ironwood RPG Combat Calc spreadsheet](https://docs.google.com/spreadsheets/d/19iQkvGIyW2f_a3vmF7vNnE2EIEKOOHTNlsKdgnsOtzQ/edit).
