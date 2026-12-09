// Injects RiftScript button into the game's left nav and manages pages
import * as events from '../core/events.js';
import * as storage from '../core/storage.js';
import * as settings from '../core/settings.js';
import { pollUntilDone } from '../core/util.js';
import { getMode } from '../game/mode.js';
import { getInsatiableTomeLevel } from '../features/tomeDetector.js';
import { getDiscordUser, isLinked, openOAuth, unlinkDiscord, setTimer } from '../features/discord.js';
import { openCombatSimPage } from './combatSimPage.js';
import { renderChecklistPanel } from '../features/checklist.js';
import { registerCustomPage, openCustomPage, closeCustomPage, isCustomPageOpen, mountCustomPage } from './customPage.js';

const MENU_ID = 'riftscript-menu-btn';
const PAGE_TAG = 'riftscript-page';

let activeMenu = 'info';
const isOpen = () => isCustomPageOpen(PAGE_TAG);

function migrateUISettings() {
    // Migrate old mode-scoped UI settings to global keys
    for (const key of ['ui-changes', 'recipe-clickthrough']) {
        if (settings.get(key) != null) continue;
        const old = storage.getData(key);
        if (old != null) settings.set(key, old);
    }
}

// ─── UI Changes ──────────────────────────────────────────────

const UI_CHANGES_ID = 'riftscript-ui-changes';

const UI_SECTIONS = [
    'challenges-page', 'changelog-page', 'daily-quest-page', 'equipment-page',
    'guild-page', 'home-page', 'leaderboards-page', 'market-page', 'merchant-page',
    'quests-page', 'settings-page', 'skill-page', 'upgrade-page', 'taming-page',
    'traits-page', 'mastery-page', 'marks-page', 'profile-page', 'store-page',
    'adventure-page', 'attunement-page',
].join(', ');
const UI_SELECTOR = `:is(${UI_SECTIONS})`;

function applyUIChanges() {
    const enabled = settings.get('ui-changes');
    const existing = document.getElementById(UI_CHANGES_ID);
    if (enabled && !existing) {
        document.documentElement.style.setProperty('--gap', '10px');
        const style = document.createElement('style');
        style.id = UI_CHANGES_ID;
        style.textContent = `
            nav-component button,
            nav-component .link,
            nav-component .compact,
            nav-component .row-button {
                height: auto !important;
            }
            .riftscript-nav-btn {
                padding: 6px 24px !important;
            }
            .riftscript-nav-logo {
                width: 24px !important;
                height: 24px !important;
                font-size: 0.6em !important;
            }
            ${UI_SELECTOR} :not(.multi-row) > :is(
                button.item, button.row, button.socket-button,
                button.level-button, div.item, div.row
            ) {
                padding: 2px 6px !important;
                min-height: 0 !important;
            }
            ${UI_SELECTOR} :not(.multi-row) > :is(
                button.item div.image, button.row div.image,
                div.item div.image, div.item div.placeholder-image,
                div.row div.image, div.row div.image-missing,
                div.row div.avatar-missing
            ) {
                height: 32px !important;
                width: 32px !important;
                min-height: 0 !important;
                min-width: 0 !important;
            }
            ${UI_SELECTOR} div.lock {
                height: unset !important;
                padding: 0 !important;
            }
            ${UI_SELECTOR} div.filters {
                gap: 4px !important;
            }
            ${UI_SELECTOR} button.filter {
                padding: 1px 6px !important;
                min-width: 0 !important;
            }
            action-component div.body > div.image,
            enchant-component div.body > div.image,
            automate-component div.body > div.image,
            daily-quest-page div.body > div.image {
                height: 48px !important;
                width: 48px !important;
            }
            div.progress div.body {
                padding: 8px !important;
            }
            action-component div.bars {
                padding: 0 !important;
            }
            equipment-component button {
                padding: 0 !important;
            }
            inventory-page .items {
                grid-gap: 0 !important;
            }
            div.scroll.custom-scrollbar .header,
            div.scroll.custom-scrollbar button {
                height: 28px !important;
            }
            div.scroll.custom-scrollbar img {
                height: 16px !important;
                width: 16px !important;
            }
            .scroll {
                overflow-y: auto !important;
                -ms-overflow-style: none;
                scrollbar-width: none;
            }
            .scroll::-webkit-scrollbar {
                display: none;
            }
        `;
        document.head.appendChild(style);
    } else if (!enabled && existing) {
        document.documentElement.style.removeProperty('--gap');
        existing.remove();
    }
}

function applyRecipeClickthrough() {
    $('skill-page button.row[disabled]').removeAttr('disabled');
}

// Skill pages with sub-tabs (Outskirts/Village, etc) swap in fresh disabled
// buttons every time the user clicks a tab — no page event fires, so the
// one-shot apply on navigation only catches the initial tab. Run a light
// poller while we're on an action page so newly-rendered tabs also get
// their disabled flags stripped. Self-stops when we leave the page or the
// setting is turned off.
const clickthroughPoller = pollUntilDone(() => {
    const page = events.last('page');
    if (page?.type !== 'action') return false;
    if (!settings.get('recipe-clickthrough')) return false;
    applyRecipeClickthrough();
}, 300);
clickthroughPoller.stop();

// ─── Init ────────────────────────────────────────────────────

const GAME_PAGES = 'skill-page, equipment-page, home-page, market-page, merchant-page, settings-page, taming-page, profile-page, quests-page, guild-page, adventure-page, challenges-page, leaderboards-page, upgrade-page, traits-page, mastery-page, marks-page, store-page, daily-quest-page, changelog-page';

// Self-stopping poller for the nav button. Polls until the button is in the
// DOM, then sleeps. Page changes re-arm it in case Angular tore the button out.
const navBtnPoller = pollUntilDone(() => {
    injectNavButton();
    return document.getElementById(MENU_ID) ? false : true;
}, 1000);

export function initMenu() {
    migrateUISettings();
    applyUIChanges();

    // Re-apply UI changes once game mode is detected (settings may have been
    // saved under a mode-scoped key before this fix)
    events.on('mode', () => {
        migrateUISettings();
        applyUIChanges();
    });

    registerCustomPage(PAGE_TAG, {
        navId: MENU_ID,
        title: 'RiftScript',
        icon: { src: '/assets/items/blueprint.png' },
        render: () => { activeMenu = 'info'; renderPage(); },
    });

    events.on('page', (page) => {
        // Re-arm nav button polling in case Angular removed our button on
        // navigation. The poller self-stops as soon as the button is back.
        if (!document.getElementById(MENU_ID)) navBtnPoller.start();
        if (page.type === 'action' && settings.get('recipe-clickthrough')) {
            setTimeout(applyRecipeClickthrough, 200);
            clickthroughPoller.start();
        }
    });
    window.addEventListener('riftscript-discord-updated', () => {
        if (isOpen()) renderPage();
    });
}

// ─── Nav Button ──────────────────────────────────────────────

function injectNavButton() {
    if ($(`#${MENU_ID}`).length) return;
    const settingsBtn = $('nav-component button[routerlink="/settings"]');
    if (!settingsBtn.length) return;

    const btn = $(`
        <button id="${MENU_ID}" type="button" class="riftscript-nav-btn">
            <img class="riftscript-nav-icon" src="/assets/items/blueprint.png" alt="">
            <div class="name">RiftScript${RIFTSCRIPT_DEV ? ' <span style="color:#f59e0b;font-size:0.7em">DEV</span>' : ''}</div>
        </button>
    `);

    btn.on('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isOpen()) closeCustomPage();
        else openCustomPage(PAGE_TAG);
    });

    settingsBtn.after(btn);
}

// ─── Page Lifecycle ──────────────────────────────────────────

// ─── Render ──────────────────────────────────────────────────

const MENU_TABS = [
    { id: 'info',     label: 'Info' },
    { id: 'checklist', label: 'Checklist' },
    { id: 'settings', label: 'Settings' },
    { id: 'combat',   label: 'Combat Calc' },
    { id: 'discord',  label: 'Discord' },
    { id: 'prices',   label: 'Custom Prices' },
];

function renderInfoCard() {
    const modeLabel = getMode() === 'multiplayer' ? 'Multiplayer' : 'Singleplayer';
    return `
        <div class="rs-card">
            <div class="rs-card-header">RiftScript</div>
            <div class="rs-row"><span>Version</span><span>${RIFTSCRIPT_VERSION}${RIFTSCRIPT_DEV ? ' [DEV]' : ''}</span></div>
            <div class="rs-row"><span>Game Mode</span><span>${modeLabel}</span></div>
            <div class="rs-row"><span>Made by</span><span>Patt</span></div>
            <div class="rs-row"><span>Website</span><span><a href="https://rift-guild.com" target="_blank" style="color:#4a9eff;text-decoration:none">rift-guild.com</a></span></div>
            <div class="rs-row"><span>Feedback</span><span><a href="https://rift-guild.com/riftscript/" target="_blank" style="color:#4a9eff;text-decoration:none">rift-guild.com/riftscript</a></span></div>
            <div class="rs-row"><span>Script based on</span><span>ironwood-scripts by Pancake</span></div>
            <div class="rs-row"><span>Combat Sim based on</span><span>spreadsheet by Rivea</span></div>
        </div>
    `;
}

function renderCombatCard() {
    return `
        <div class="rs-card">
            <div class="rs-card-header">Combat Simulator</div>
            <div class="rs-row">
                <span>Full combat sandbox with simulation, loot breakdown, and time to level.</span>
                <button class="rs-btn rs-btn-primary" id="rs-open-combatsim">Open Simulator</button>
            </div>
        </div>
    `;
}

function renderPricesCard() {
    const customPrices = storage.getData('custom-prices');
    const priceCount = customPrices ? Object.keys(customPrices).length : 0;
    const body = priceCount > 0 ? `
        <div class="rs-row">
            <span>You have ${priceCount} custom price${priceCount !== 1 ? 's' : ''}</span>
            <button class="rs-btn rs-btn-danger" id="rs-reset-prices">Reset All</button>
        </div>
    ` : `
        <div class="rs-row"><span style="opacity:0.4">No custom prices set. Edit prices on the Items tab.</span></div>
    `;
    return `
        <div class="rs-card">
            <div class="rs-card-header">Custom Prices</div>
            ${body}
        </div>
    `;
}

function renderChangelogCard() {
    return `
        <div class="rs-card">
            <div class="rs-card-header">Changelog</div>
            <div class="rs-changelog">
                                <div class="rs-changelog-section">v1.7.3.4 — Expected loot with double loot chance, Combat Sim and settings on phones</div>
                                <ul>
                                    <li><b>Expected loot:</b> the Expected value on the Loot card now counts your Double Loot / Double Yield / Multi Craft chance (and the Bountiful Harvest tome when gathering), the same way the game does. Before, it was too low by that chance (e.g. about 49% too low with +49% Double Ranged Loot Chance).</li>
                                    <li><b>Combat Sim on phones:</b> one column, with the monster list, Simulate and the results first and your setup below. Equipment, relic mods, attunement and map rows fit the screen.</li>
                                    <li><b>Fix:</b> the RiftScript page (Settings and the other tabs) was wider than the screen on phones, so the setting names were off-screen. It's now one column there, with the tab menu as buttons at the top.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.7.3.3 — Idle house structures, Outskirts breakdown, mobile fix</div>
                                <ul>
                                    <li><b>House timer:</b> the timer next to House in the game menu now says <b>Idle</b> when one of your automation structures has nothing running (or "2 idle", …), and <b>Claim</b> when a run has finished, before counting down to the next one. Hover it to see every structure.</li>
                                    <li><b>Menu timers in whole hours:</b> new option under Settings → General: "23h" instead of "23h 03m" (rounded down).</li>
                                    <li><b>XP/h breakdown on Outskirts:</b> the card now also shows on Outskirts actions, not only in the Village.</li>
                                    <li><b>Level-limited potions and sigils:</b> Mega and Ultimate potions and sigils only work on Lv. 115+ actions. The XP/h breakdown now warns when the one you wear does nothing on the action you're on, and a swap suggestion says why (e.g. Divine instead of Ultimate on a lower action).</li>
                                    <li><b>Combat helper on Outskirts:</b> when no gear upgrade is listed it now says why: gear only decides whether you can do an Outskirts action, it doesn't change the XP/h there. Gear upgrades that raise XP/h are on the monster pages.</li>
                                    <li><b>Fix:</b> the inventory value card no longer makes the inventory wider than the screen on phones when a group (Equipment, Materials, Consumables) is open.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.7.3.2 — Helpers: best action, XP/h breakdown, combat, adventure maps, checklist</div>
                                <ul>
                                    <li><b>Best action:</b> a card on skill pages with your fastest unlocked actions by XP/h, how much faster the best one is than the action you're viewing, materials per hour and how long your bag lasts, the next better unlock, and the time to level 100 and 130.</li>
                                    <li><b>XP/h breakdown:</b> see how much XP/h each bonus gives you (tool, runes, tomes, jewellery, potions, traits, marks, attunement, relics, house, guild, map passives) and what the next tool upgrade or an unused potion would add, using the game's own formula.</li>
                                    <li><b>Combat helper:</b> on monster and Outskirts pages, your best monsters for your current gear (XP/h, kills, food, keys, survival), what you still need for an Outskirts action, and which single gear upgrade helps most.</li>
                                    <li><b>Adventure map helper:</b> Tier Points, the weekly Research Point upgrade and the free daily tier-up at a glance. Each map shows which passive an upgrade would raise, T11/T12 passives show their real (T10) chance, and maps worth keeping get a Keep tag.</li>
                                    <li><b>Checklist tab:</b> a new tab in this menu lists what's still open today and this week (daily and guild quests, map creations, tier upgrades, weekly adventures, challenge entries) and what's ready to claim or still running, each with a countdown. A small green number on the RiftScript button counts what's ready to claim (can be turned off in the tab).</li>
                                    <li>All of these can be switched off under Settings → Helpers.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.7.3.1 — Guild quest shopping, weekly reminders, whole-market deals (game v1.7.3)</div>
                                <ul>
                                    <li><b>Guild quests in the market:</b> open quests sit in the Filter tab. Click one to see only that item, cheapest first, with a plan for what's still needed: which listings to buy from, how many from each and the total cost. Rows to buy from get a green "buy N" tag. Quest data older than 5 minutes gets an Update button that opens the Guild page and comes straight back.</li>
                                    <li><b>Game update v1.7.2a:</b> the game now sorts the market by cost per use itself (type <b>/</b> in the search, e.g. /charcoal, /parts), so RiftScript's own Charcoal, Compost, Metal Parts, Arcane Powder, Sigil Pieces, Potion Mix, Pet Snacks and Research Points filters are gone. Saved filters for them now open the game's sort. Guild quests, saved searches and Rift ★ stay. Rift ★ also shows in the game's cost-per-use view. Fruit searches ("Apple Fruit"), the new Attunement Effect mastery passive (attunement chance) and the game's new fight win rate are in.</li>
                                    <li><b>Game update v1.7.3:</b> game data refreshed. Combat Sim map passives now count up to tier 10 at any Exploring level (the game removed the Exploring soft cap; old tier 11–12 passives count as 10). The game now sorts food by cost per HP (<b>/health</b>) and tribute items by cost per tribute (<b>/forest</b>, <b>/mountain</b>, <b>/ocean</b>) itself, with the same item lists and values RiftScript used. Picking Food or a tribute in RiftScript's Filter tab now types that command, and saved Food / tribute filters open it. The game's 250-row limit no longer hides tribute items, so the old search workaround is gone. Market prices are no longer misread while one of these sorts is on.</li>
                                    <li><b>Whole-market best values:</b> Food and each tribute list the 10 best listings across the whole market, with the seller and Rift ★. The filter list shows the cheapest current value per filter.</li>
                                    <li><b>Weekly reminders:</b> a badge next to Adventure when a weekly adventure is still unused near the weekly reset, and next to Challenges when you bought fewer entries than your weekly target (Settings).</li>
                                    <li><b>Challenges page:</b> the buttons you click step by step stay in one spot. Optional: block the Grandmaster tier (or every tier above one you choose) so it can't be bought or started by accident.</li>
                                    <li><b>Pets:</b> a "worse" tag on pets that another pet of the same family beats on every point, plus an "only worse / duplicates" filter.</li>
                                    <li><b>Daily quests:</b> pick your preferred skills with the gear icon on the Quests page; their quests get highlighted.</li>
                                    <li><b>Fixes:</b> best-deal searches match exact item names, skill levels go past 130 like in the game, dropdown lists are readable on Windows, inventory value sits below your items.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.7.0 — Up to date with game v1.7.1a</div>
                                <ul>
                                    <li><b>New:</b> menu timers (House, Attunement, Adventure, Guild), attunement panel, live loot summary, upgrade costs on Smithing / Smelting / Enchanting, Mastery % and Trait %, inventory value (with market prices).</li>
                                    <li><b>Fresh game data straight from the game client:</b> tiers 9–10 (Shadowbark, Elderwood, Sylvan, Glacial, Marlin, Dragonfish), Mega/Ultimate potions and sigils, Tomes 9–10, level 115/130 monsters and expeditions. A notice shows when the game is newer than RiftScript's data.</li>
                                    <li><b>Estimator:</b> drop chances were read wrong (e.g. Pine Tree showed 100% apples instead of 5%), so gold/hr was too high on most skills. Item value now uses the lowest market listing you last saw, else the NPC price. Tier countdown runs to level 130. Potions, sigils and brews count 20 per hour.</li>
                                    <li><b>Combat Sim:</b> monster list is back, including elites and Outskirts. Accuracy, armour, style advantage, XP/hr, food heal values, Elite Keys per hour, Insatiable tome and potion values now follow the game. Outskirts shows win chance and whether you can start it.</li>
                                    <li><b>Market:</b> your own listings no longer count as competitors, the Min price button works again, the listing-limit warning reads the real total, target button uses "Selling".</li>
                                    <li><b>Pets &amp; expeditions:</b> all 10 expeditions, pet levels to 130, ability cap per pet tier.</li>
                                    <li><b>RiftScript and Combat Sim pages open instantly:</b> no more flashing through the Merchant and Settings pages, the game's own page title and menu highlight keep working, the back button no longer lands on empty pages, and a page that was open comes back after a reload.</li>
                                    <li><b>Uses the game's own data and formulas:</b> player, market and guild data are read from the game's own responses instead of separate requests (RiftScript now sends at most one request of its own per session, only when it was loaded too late to see the game's). Estimator and Combat Sim numbers come from the game's own formulas, checked against the Estimates tab; the panel and the sim say which formulas ran.</li>
                                    <li><b>Other:</b> Insatiable tome detection up to tier 10, XP/hr read correctly on the Estimates tab, single/multiplayer detection fixed for players without a single-player character, login token refreshed so player data keeps loading after an hour.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.6.11 — Tribute filter fix: actually clear the game's search box</div>
                                <ul>
                                    <li><b>Selecting a Tribute filter (Forest / Mountain / Ocean) now reliably clears the game's search input.</b> Previously, if you'd typed something in the game's search box before clicking a tribute, Angular silently rolled back our attempt to clear it — the stale search stayed active and intersected with the tribute matcher. Reported symptom: <i>"only logs visible in Forest, nothing visible in Ocean"</i> (the stuck word was "Log"). Fix uses the native <code>HTMLInputElement</code> value setter so Angular sees the clear as real user input and doesn't revert it.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.6.10 — Skill calculator polish: charcoal cost + gold-first layout</div>
                                <ul>
                                    <li><b>Charcoal now counted as a per-action material</b> — every Cooking action (raw fish + pies) and every Smelting bar consumes 1–8 charcoal per action depending on tier. The skill calculator now includes that cost in materials gold/hr and counts charcoal toward the bottleneck "runs out first" detection. Charcoal price is pulled from the same market value the Charcoal filter shows.</li>
                                    <li><b>Gold/hr promoted to the primary line</b> on every Produced + Consumed row, with the units/hr dropping to the muted line below. Costs stay red. Easier to read the row at a glance when you're deciding which action is actually profitable.</li>
                                    <li><b>Dropped the redundant "X stored" line</b> from consumed rows — the game's own Materials card right next to the calculator already shows it.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.6.6 — Market filter rewrite + hybrid game-data API</div>
                                <ul>
                                    <li><b>Best-deal market filters revamped</b> — each preset (Food, Charcoal, Compost, Arcane Powder, Pet Snacks, Metal Parts, Sigil Pieces, Research Points, Potion Mix) now sorts by the metric that actually matters: gold per HP, gold per coal, gold per compost, etc. Each row shows the per-item yield + the cost efficiency with a colour threshold.</li>
                                    <li><b>Tribute filters</b> (Forest / Mountain / Ocean) use the API's <code>price</code> as the per-item tribute weight. Listings sorted by listing price ÷ tribute value — lower is a better deal per tribute point.</li>
                                    <li><b>Hybrid game-data source</b> — items / actions / drops / ingredients / monsters / skills / structures now come from game data extracted from the game client (served with RiftScript). Pets / petPassives / expeditions still self-hosted in the original Pancake shape so the expedition calc stays stable.</li>
                                    <li><b>Recipe Clickthrough</b> re-applies on every sub-tab open — skills with Outskirts / Village tabs no longer fall back to disabled buttons after switching.</li>
                                    <li><b>Pet panel</b>: expedition tier / week dropdowns no longer revert to old values mid-click; panel re-renders skip while a <code>&lt;select&gt;</code> is open. Pet reader reset to the v1.5.6 behaviour the panel was built on.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.5.8 — Craft target button + script load polish</div>
                                <ul>
                                    <li><b>Target button on crafting modals</b> — same idea as the market Target button: type a desired total quantity, click Target, and the input drops to exactly what you still need to craft (target − owned). Native game styling via button clone. Toggle in Settings → Skills (default on).</li>
                                    <li><b>Smoother under the hood</b> — debounced the pet modal scanner so Angular's frequent re-renders no longer trigger 50+ DOM scans per second; debounced the post-modal re-render so rapid pet clicks no longer stack up full panel rebuilds; the market filter no longer clears your live search on sub-tab clicks.</li>
                                    <li><b>Self-stopping pollers</b> — nav button injection, mode detection and the pet panel re-injection loop now stop the moment their work is done (and re-arm on page change), so the script sips CPU instead of ticking forever in the background. Polling also pauses on hidden tabs.</li>
                                    <li><b>Load-failure toast</b> — if game data or auth token isn't available 15–30s after startup, a bottom-right toast appears with a Refresh button. No more silently broken script after a slow page load.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.5.7 — Pet chip layout polish + 4-passive breeding banner</div>
                                <ul>
                                    <li><b>Stable passive chip order</b> — every pet's chip row now reads the same way: Melee Block → Ranged Evade → Magic Resist → Loot Find → Egg Find → Health / Attack / Defense → Hunger last. No more shuffling between pets.</li>
                                    <li><b>Single-ability pets line up too</b> — pets with only one ability get an invisible spacer chip in the second slot, so H/A/D and passive columns are aligned across every row.</li>
                                    <li><b>4-passive breeding banner</b> in the pet detail / hatchling modal — instant verdict on whether the roll is a keeper:
                                        <ul>
                                            <li><b>Gold</b> when all 4 passives are level 4+ (no Hunger): "✨ First 4-perfect-passive pet in this family — keeper!" or "✓ 4 perfect passives — family has N other 4-passive pet(s)"</li>
                                            <li><b>Green</b> when 4 passives but not all perfect: "First pet in this family with 4 passives" or similar with the family count</li>
                                            <li>No banner shown when the pet has fewer than 4 passives.</li>
                                        </ul>
                                    </li>
                                    <li>rift-script.web.app landing page refreshed with the actual current feature list + auto-stamped version footer.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.5.6 — Per-icon chip colors (toggle, off by default)</div>
                                <ul>
                                    <li><b>Colored chip icons</b> — every chip type now has its own muted hue so the type reads at a glance: red Health, blue Defense, orange Attack, green Wood, cyan Fish, pink Flowers, gold Loot, white Egg, etc. Dampened palette (no neon).</li>
                                    <li><b>New toggle</b> "Colored chip icons" in the Pets-sub-tab settings — <b>off by default</b>. Flip it on if you want the colored icons; turn it off for the plain look.</li>
                                    <li>Best-in-family green outline and perfect-stat gold outline stay on regardless of the icon-color toggle.</li>
                                    <li>Legend updated to reflect the new icons and color rules.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.5.5 — Pet chip icons, modal highlights, color split</div>
                                <ul>
                                    <li><b>Font Awesome icons</b> replace H/A/D and passive abbreviations on every pet chip — heart for Health, shield for Defense, burst for Attack, fist for Melee, crosshairs for Ranged, wand for Magic, etc. Tooltip on hover still shows the full passive name + level + effect.</li>
                                    <li><b>Ability chips</b> (Wood / Bones / Fish / Flowers / Ore / Veges / Crystals / Logbooks) now render as our own icon chips at the front of every pet's chip row, replacing the game's native tags.</li>
                                    <li><b>Toggle</b> "RiftScript pet chips" at the top of the Pets-sub-tab settings — off restores the game's native tags untouched.</li>
                                    <li><b>Color split</b>: perfect markers (100% on a stat, 300% total, or level-4+ passive) are now <span style="color:#fbbf24">gold</span>; best-in-family stays <span style="color:#4ade80">green</span>.</li>
                                    <li><b>Pet detail modal highlights</b>: opening any pet (incl. hatchlings) outlines the modal gold for perfect or green for best-in-family. Health / Attack / Defense / Total / passive rows also get a per-row tint so you can spot which specific stat outshines the rest of the family — instant keeper-check on a fresh hatch.</li>
                                    <li>Guild Quests tab forces a fresh getGuild fetch every time it's opened, plus a notice reminding to visit the in-game Guild page first.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.5.1 – v1.5.3 — Pet panel polish + feedback link</div>
                                <ul>
                                    <li><b>Expedition Calculator data persists across taming sub-tabs</b> — switching to the in-game Expedition / Breeding sub-tab no longer wipes the team. The reader now detects which sub-tab you're on and only treats the Pets sub-tab DOM as authoritative; other sub-tabs re-use the last good scrape.</li>
                                    <li>Team membership is now cached in localStorage so the expedition calc has data even after a hard refresh on the Expedition sub-tab.</li>
                                    <li>Pet panel re-injects itself when Angular swaps sub-tab content, and its tab/form handlers use document delegation so they survive every re-render.</li>
                                    <li><b>Feedback link</b> added to the Info card — share what works, what doesn't, and what you'd like next at <a href="https://rift-guild.com/riftscript/" target="_blank" style="color:#4a9eff;text-decoration:none">rift-guild.com/riftscript</a>.</li>
                                    <li>Console cleanup — dropped chatty startup logs; only warnings and errors remain so real issues still surface.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.5.0 — Combat Simulator: complete Rivea sheet port</div>
                                <ul>
                                    <li><b>Combat Sim now mirrors the entire Rivea spreadsheet</b> — every named range that affects XP/loot/profit is wired up. Mark variants (Primary/Defense/FullSet/RegionSet), Trait set bonuses, Runic Tome chain, Eff Skill Rune, Adventure Profit per-item rates, and 14 relic-effect toggles.</li>
                                    <li><b>Three earlier-broken masteries now actually work</b>: Coin Drop (loot value), Double XP (XP/hr), Lantern (key cost reduction).</li>
                                    <li><b>Insatiable in the simulator</b>: real per-hit proc rolls (T8 + Wisdom + Relic ≈ 24% extra-hit chance), not just a flat XP boost.</li>
                                    <li><b>Pet Manager / Expedition calc now survives sub-tab navigation</b>: the panel re-injects itself on every taming sub-tab (Pets / Ranch / Breeding / Expedition) and re-emits the last good pet scrape so the expedition calc keeps its data.</li>
                                    <li>Seed input for reproducible simulations.</li>
                                    <li>Equipment-derived fields no longer overwrite manual edits.</li>
                                    <li>Outskirts kills/hr fix (efficiency no longer double-applied).</li>
                                    <li>Many smaller bug fixes from v1.4.1 – v1.4.6.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.4.1 – v1.4.4 — Combat Simulator overhaul</div>
                                <ul>
                                    <li><b>Bug fixes</b>: XP/hr and Loot/hr now include every modifier shown in the breakdown panels (potion, brew, relic, trait, mark, guild, masteries) — previously only the equipment chip values were applied.</li>
                                    <li><b>Outskirts fix</b>: kills/hr no longer double-applies efficiency when grinding Outskirts content.</li>
                                    <li><b>Potion/Brew fix</b>: the +XP / +Loot effect from your selected potion/brew is now actually used in the math (was silently 0).</li>
                                    <li><b>Sheet-conformant formulas</b>: full port of Rivea's Tiers / Sigils / MapMods / Potions / Brews tables. Potion bonuses now scale correctly with Potent mastery, Wisdom Tome, and Potent Relic stacking.</li>
                                    <li><b>New Modifiers tab cards</b>: Masteries (Potent / Savage / Insatiable / Coin / Double XP / Lantern tier + Runic level), Sigil selector, Active Map (mod type + tier + state), Relic Effects (doublers for Potent/Savage/Insatiable + Outskirts XP relic).</li>
                                    <li><b>Insatiable XP procs</b> toggle (+50% XP per kill when active).</li>
                                    <li><b>Seed input</b> for deterministic, reproducible runs — same seed → same dice rolls.</li>
                                    <li>Equipment-derived efficiency / loot / XP fields no longer overwrite your manual edits when you change equipment.</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.4.0</div>
                                <ul>
                                    <li><b>Pet Manager</b> on the Taming page — inline H/A/D + passive chips on every pet (click once to cache), best-in-family ★ marker, exact duplicate detection, "Only perfect stats" filter, family + sort options</li>
                                    <li><b>Expedition Calculator</b> tab in the Pet Manager — per-tier success chance, drops, food cost, egg chance, EXP per run; weekly rotation auto-detected; plan ahead for next week / in 2 weeks</li>
                                    <li><b>Guild Quests tab</b> on the market filter — open quests with live reset countdown, click a quest to instantly search the market for it</li>
                                    <li>Drag-and-drop reorder for saved market filters</li>
                                    <li>Rift member ★ moved to a cleaner spot; vendor/ratio chips now sit next to the price</li>
                                    <li>Market filter auto-resets each time you enter the market page</li>
                                    <li>Target button on Buy/Order modals now matches the game's native button styling</li>
                                    <li>Compact UI now also applies to the Attunement page</li>
                                    <li>Idle Beep is off by default and no longer false-triggers on page navigation</li>
                                    <li>Faster startup: game data cached locally with background refresh (no third-party data API)</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.3.5</div>
                                <ul>
                                    <li>Pet stats now sourced from the getUser API — each pet's data lookup is unique (no more sharing stats between same-name pets)</li>
                                    <li>Sort uses CSS order instead of moving DOM nodes — stable position-based fallback for breeders</li>
                                    <li>Hunger passive always shown red regardless of tier</li>
                                    <li>Cached counter updates instantly when you click a new pet</li>
                                    <li>Fix: jQuery handler crash that broke the entire pet panel</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.3.4</div>
                                <ul>
                                    <li>Removed runtime dependency on third-party data API — public game data is now exclusively served from our own hosting</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.3.3</div>
                                <ul>
                                    <li>Public game data now served from our own hosting first — fixes pet panel and other features for Firefox users who couldn't reach the live API's cert chain</li>
                                    <li>Pet panel shows a clear error message if data still fails to load</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.3.2</div>
                                <ul>
                                    <li>Pet panel moves to the right sidebar on desktop (above on mobile)</li>
                                    <li>Pet stat chips now match the game's tag style exactly and sit on a second row under the in-game tags</li>
                                    <li>Passives are shown as initials+level chips with full name on hover — level 4 turns green</li>
                                    <li>Perfect 300% total roll highlights the game's own % tag green (no duplicate chip)</li>
                                    <li>Legend explaining all colors and the modal-cache flow</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.3.1</div>
                                <ul>
                                    <li>Pet manager — inline H/A/D stat chips on every pet, no rename gymnastics</li>
                                    <li>Stats are scraped from the pet detail modal and cached in localStorage — click any pet once to populate</li>
                                    <li>Gold ★ on the best pet per family (highest total stats) and green chips on best per-stat in family</li>
                                    <li>Sort the pet list by level, health, attack, defense, total stats, or family</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.3.0</div>
                                <ul>
                                    <li>Market: Competition indicator (dots on your own listings if others match/undercut)</li>
                                    <li>Market: Price buttons (Min / Low / High quick-fill when listing)</li>
                                    <li>Market: Listing limit warning when more than 250 listings exist for an item</li>
                                    <li>Market: Target amount button on Buy/Order modals — fills only what you still need</li>
                                    <li>Pets: family filter and duplicate-pet highlighting on the Taming page</li>
                                    <li>Idle Beep: short tone when your active action stops</li>
                                    <li>Settings page now grouped (General / Market / Pets) with per-feature toggles</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.2.2</div>
                                <ul>
                                    <li>Value ratio switched to listing price ÷ vendor sell price — thresholds: green ≤ 3×, orange 3–5×, red &gt; 5×</li>
                                    <li>"Show best (amount)" only applies when you click outside the field, so you can type multi-digit numbers</li>
                                    <li>Saved filters correctly restore the Show best amount when reapplied</li>
                                    <li>Fixed browser crash when switching between tribute filters (huge regex no longer injected, batched DOM reorder)</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.2.1</div>
                                <ul>
                                    <li>All filters now use the same value metric: listing price ÷ minimum market price (more accurate than the old conversion-yield ratio)</li>
                                    <li>Saved filters include the "Show best" amount, including for tributes</li>
                                    <li>Market filter panel sits above the listings on mobile (≤ 750px) so it's reachable without scrolling</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.2.0</div>
                                <ul>
                                    <li>Tribute filters — Forest, Mountain, and Ocean tribute presets in the Filter dropdown</li>
                                    <li>Vendor sell price chip on every tribute listing for quick reference</li>
                                    <li>Color-coded ratio chip (listing ÷ min market price) — green ≤2×, orange 2–3×, red ≥3×</li>
                                    <li>Tribute listings auto-sort with the best deals on top</li>
                                    <li>Mountain tribute excludes upgraded gear (Superior / Exquisite / Perfect) and runes</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.1.6</div>
                                <ul>
                                    <li>Rift Members highlight on the market now actually works — switched seller lookup to the Ironwood API for reliable matching</li>
                                    <li>Market filter loads instantly on page open (no more click-a-tab-to-trigger)</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.1.5</div>
                                <ul>
                                    <li>Market Filter — preset Type categories (Food, Charcoal, Compost, …) with best-deal sort and ratio chip, plus saved filters</li>
                                    <li>Rift Members toggle on market listings — highlight or show only listings sold by Rift / RiftAcademy / RiftChill members</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.1.4</div>
                                <ul>
                                    <li>Loot Goal — set a target amount for any gathered item and see a live time estimate</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.1.3</div>
                                <ul>
                                    <li>Fixed UI Changes and Recipe Clickthrough not staying enabled after reload</li>
                                    <li>Fixed game data failing to load when the API is temporarily unreachable</li>
                                    <li>Game data is now cached locally — features keep working even if the API goes down</li>
                                    <li>Added automatic retry for failed API requests</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.1.2</div>
                                <ul>
                                    <li>Combat Simulator page — simulate fights with full modifier support, equipment selector, and content settings</li>
                                    <li>Set Amount timer on skill pages</li>
                                    <li>Navigation and page routing fixes</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.1.1</div>
                                <ul>
                                    <li>Fixed minor bugs</li>
                                </ul>
                                <div class="rs-changelog-section" style="margin-top:16px;padding-top:12px;border-top:1px solid #2a3a50">v1.1.0</div>
                                <div class="rs-changelog-section">Combat Calculator</div>
                                <ul>
                                    <li>New Combat Calc tab in the RiftScript menu</li>
                                    <li>Auto-fetches your player stats, monster stats, equipment bonuses, and food from the game API</li>
                                    <li>Shows fetched values alongside editable fields so you can simulate "what if" scenarios</li>
                                    <li>Calculates kills/hr, XP/hr, food/hr, loot/hr, and profit/hr</li>
                                    <li>Uses merchant sell prices (singleplayer) or market minimum prices (multiplayer) for loot values</li>
                                    <li>Respects custom prices set on the Items tab</li>
                                </ul>
                                <div class="rs-changelog-section">Game Data Integration</div>
                                <ul>
                                    <li>RiftScript now reads your game session to fetch player stats, equipment, and inventory for the Combat Calculator</li>
                                    <li>Your token is only used to call the official Ironwood API — it's never stored or sent anywhere else</li>
                                    <li>Full source code is open</li>
                                </ul>
                                <div class="rs-changelog-section">UI Changes</div>
                                <ul>
                                    <li>Compact Nav replaced with full UI Changes — now matches Pancake's script</li>
                                    <li>Smaller rows, images, filters, inventory grid, progress bars, and hidden scrollbars</li>
                                    <li>Multiplayer/Singleplayer switch button also gets compacted</li>
                                </ul>
                                <div class="rs-changelog-section">RiftScript Page</div>
                                <ul>
                                    <li>RiftScript now opens as a proper game page instead of an overlay</li>
                                    <li>No more broken buttons when the menu is open</li>
                                </ul>
                                <div class="rs-changelog-section">Menu Restructure</div>
                                <ul>
                                    <li>New tab layout: Info, Settings, Combat Calc, Discord, Custom Prices</li>
                                    <li>Info tab shows version, game mode, credits, and changelog</li>
                                    <li>Version number now shown dynamically</li>
                                </ul>
                                <div class="rs-changelog-section">Other</div>
                                <ul>
                                    <li>Recipe Clickthrough setting with description tooltip</li>
                                    <li>Discord linking moved to its own tab with privacy info</li>
                                    <li>Project is now open source: <a href="https://github.com/pattgamesz/RiftScript" target="_blank" style="color:#4a9eff;text-decoration:none">github.com/pattgamesz/RiftScript</a></li>
                                </ul>
            </div>
        </div>
    `;
}

const TAB_RENDERERS = {
    info: () => renderInfoCard() + renderChangelogCard(),
    checklist: renderChecklistPanel,
    settings: renderSettingsCard,
    combat: renderCombatCard,
    discord: renderDiscordCard,
    prices: renderPricesCard,
};

function renderMenuSidebar() {
    const buttons = MENU_TABS
        .map(t => `<button class="rs-menu-btn ${activeMenu === t.id ? 'active' : ''}" data-menu="${t.id}">${t.label}</button>`)
        .join('');
    return `
        <div class="rs-card">
            <div class="rs-card-header">Menu</div>
            ${buttons}
        </div>
    `;
}

function renderPage() {
    $(PAGE_TAG).remove();

    const tabContent = (TAB_RENDERERS[activeMenu] || (() => ''))();
    const page = $(`
        <${PAGE_TAG}>
            <div class="rs-layout">
                <div class="rs-col-left">${tabContent}</div>
                <div class="rs-col-right">${renderMenuSidebar()}</div>
            </div>
        </${PAGE_TAG}>
    `);

    // Bind events
    page.find('.rs-menu-btn').on('click', function() {
        activeMenu = $(this).data('menu');
        renderPage();
    });

    page.find('#rs-reset-prices').on('click', function() {
        storage.save('custom-prices', {});
        renderPage();
    });

    page.find('#rs-ui-changes').on('change', function() {
        settings.set('ui-changes', $(this).is(':checked'));
        applyUIChanges();
    });

    page.find('#rs-recipe-clickthrough').on('change', function() {
        settings.set('recipe-clickthrough', $(this).is(':checked'));
        applyRecipeClickthrough();
        // Toggle the poller immediately so the user doesn't have to navigate
        // away and back for tabs to start clicking through.
        const p = events.last('page');
        if ($(this).is(':checked') && p?.type === 'action') {
            clickthroughPoller.start();
        } else {
            clickthroughPoller.stop();
        }
    });

    page.find('.rs-feature-toggle').on('change', function() {
        const key = $(this).data('key');
        settings.set(key, $(this).is(':checked'));
    });



    page.find('#rs-discord-link').on('click', () => openOAuth());
    page.find('#rs-discord-unlink').on('click', () => {
        unlinkDiscord();
        renderPage();
    });
    page.find('#rs-discord-test-timer').on('click', async function() {
        const btn = $(this);
        btn.text('Sending…').prop('disabled', true);
        try {
            await setTimer({
                action: 'Test',
                skill: 'RiftScript',
                seconds: 10,
                message: 'This is a test notification from RiftScript!',
            });
            btn.text('Sent ✓');
            setTimeout(() => btn.text('Test Timer').prop('disabled', false), 3000);
        } catch (e) {
            btn.text('Failed').prop('disabled', false);
            console.error('[RiftScript] Test timer error:', e);
        }
    });

    page.find('#rs-open-combatsim').on('click', () => {
        openCombatSimPage();
    });

    mountCustomPage(PAGE_TAG, page);
}

// ─── Settings Card ───────────────────────────────────────────

// Number inputs (class rs-feature-number, data-key, data-min, data-max) save on
// change. Delegated once so it survives every re-render of the page.
let numberSettingsBound = false;
function bindNumberSettings() {
    if (numberSettingsBound) return;
    numberSettingsBound = true;
    $(document).on('change', `${PAGE_TAG} .rs-feature-number`, function() {
        const $el = $(this);
        const min = Number($el.data('min'));
        const max = Number($el.data('max'));
        let v = Number(String($el.val()).replace(',', '.'));
        if (!Number.isFinite(v) || v < 0) v = 0;
        if (Number.isFinite(min)) v = Math.max(min, v);
        if (Number.isFinite(max)) v = Math.min(max, v);
        $el.val(v);
        settings.set($el.data('key'), v);
    });
}

function renderSettingsCard() {
    bindNumberSettings();
    const uiChanges = settings.get('ui-changes');
    const recipeClickthrough = settings.get('recipe-clickthrough');
    const setting = (key, label, desc, defaultOn = false) => {
        const stored = settings.get(key);
        const checked = stored === null ? defaultOn : !!stored;
        return `
            <div class="rs-row rs-setting-row">
                <div class="rs-setting-info">
                    <span>${label}</span>
                    <span class="rs-setting-desc">${desc}</span>
                </div>
                <label class="rs-toggle">
                    <input type="checkbox" class="rs-feature-toggle" data-key="${key}" ${checked ? 'checked' : ''}>
                    <span class="rs-toggle-slider"></span>
                </label>
            </div>
        `;
    };
    const numberSetting = (key, label, desc, { min = 0, max = 9999, step = 1, fallback = 0 } = {}) => {
        const stored = Number(settings.get(key));
        const value = Number.isFinite(stored) ? stored : fallback;
        return `
            <div class="rs-row rs-setting-row">
                <div class="rs-setting-info">
                    <span>${label}</span>
                    <span class="rs-setting-desc">${desc}</span>
                </div>
                <input type="number" class="rs-combat-input rs-feature-number" data-key="${key}" data-min="${min}" data-max="${max}" min="${min}" max="${max}" step="${step}" value="${value}">
            </div>
        `;
    };
    return `
        <div class="rs-card">
            <div class="rs-card-header">General</div>
            <div class="rs-row rs-setting-row">
                <div class="rs-setting-info">
                    <span>UI Changes</span>
                    <span class="rs-setting-desc">Compact UI — smaller rows, images, filters, hidden scrollbars, and reduced spacing throughout the game.</span>
                </div>
                <label class="rs-toggle">
                    <input type="checkbox" id="rs-ui-changes" ${uiChanges ? 'checked' : ''}>
                    <span class="rs-toggle-slider"></span>
                </label>
            </div>
            <div class="rs-row rs-setting-row">
                <div class="rs-setting-info">
                    <span>Recipe Clickthrough</span>
                    <span class="rs-setting-desc">Allows clicking on locked recipes to view their requirements.</span>
                </div>
                <label class="rs-toggle">
                    <input type="checkbox" id="rs-recipe-clickthrough" ${recipeClickthrough ? 'checked' : ''}>
                    <span class="rs-toggle-slider"></span>
                </label>
            </div>
            <div class="rs-row rs-setting-row">
                <div class="rs-setting-info">
                    <span>Idle Beep</span>
                    <span class="rs-setting-desc">Plays a short beep when your current action stops (you become idle). Off by default.</span>
                </div>
                <label class="rs-toggle">
                    <input type="checkbox" class="rs-feature-toggle" data-key="idle-beep" ${settings.get('idle-beep') ? 'checked' : ''}>
                    <span class="rs-toggle-slider"></span>
                </label>
            </div>
            ${setting('nav-timer-hours-only', 'Menu timers in whole hours', 'Show menu timers as whole hours, rounded down ("23h" instead of "23h 03m", "28h" instead of "1d 4h"). Under an hour they keep counting down in minutes.', false)}
            ${numberSetting('nav-timer-warn-hours', 'Menu timers turn red below (hours)', 'Timers in the game menu turn red when less than this many hours are left. 0 = off.', { min: 0, max: 168, step: 0.5 })}
        </div>
        <div class="rs-card">
            <div class="rs-card-header">Weekly Reminders</div>
            ${setting('nav-reminder-adventure', 'Adventure reminder', 'Badge next to Adventure in the game menu when weekly adventures are still unused: on the last day before the weekly reset (Monday 00:00 UTC), or already the last two days when none was used.', true)}
            ${setting('nav-reminder-challenges', 'Challenge reminder', 'Badge next to Challenges in the game menu on the last day before the weekly reset when you bought fewer challenge entries this week than your target.', true)}
            ${numberSetting('nav-reminder-challenges-target', 'Weekly challenge entries to buy', 'How many challenge entries you want to buy each week (the coin price doubles with each one). 0 = off.', { min: 0, max: 99, step: 1, fallback: 1 })}
        </div>
        <div class="rs-card">
            <div class="rs-card-header">Helpers</div>
            ${setting('best-action', 'Best action &amp; time to goal', 'On skill pages: your fastest unlocked actions by XP/h, the gap to the action shown, materials per hour and how long your bag lasts, the next better unlock, and the time to level 100 and 130.', true)}
            ${setting('xp-breakdown', 'XP/h breakdown', 'On skill pages: what your XP/h is made of (how much you would lose without each bonus) and a few what-ifs (next tool or tome upgrade, a potion, sigil or brew you own but are not using). Uses the game\'s own formula.', true)}
            ${setting('combat-helper', 'Combat helper', 'On monster and Outskirts pages: the best monsters for your gear (XP/h, kills, food, keys, survival), what an Outskirts action still needs, and the gear upgrade that helps most.', true)}
            ${setting('adventure-helper', 'Adventure map helper', 'On the Adventure page: Map Effect, Tier Points, the weekly Research Point upgrade and the free daily tier-up, which passive each map\'s upgrade would raise, the real chance of T11/T12 passives and a Keep tag on maps worth keeping.', true)}
        </div>
        <div class="rs-card">
            <div class="rs-card-header">Challenges &amp; Quests</div>
            ${setting('challenge-fixed-buttons', 'Challenge buttons in a fixed spot', 'Challenges page: Buy / Start, View Action / Auto Complete and Claim Reward always sit at the top of the challenge card, so they don\'t move between steps.', true)}
            ${setting('challenge-block-grandmaster', 'Block Grandmaster challenge', 'Challenges page: greys out the Grandmaster tier so it can\'t be selected, and disables Buy / Start while it is shown.', false)}
            ${numberSetting('challenge-max-tier', 'Highest challenge tier allowed', 'Challenges page: tiers above this one are greyed out and can\'t be started (1 = Beginner … 6 = Master … 8 = Legendary). 0 = no limit.', { min: 0, max: 8, step: 1, fallback: 0 })}
            ${setting('quest-highlight', 'Highlight preferred quests', 'Quests page: a gear icon in the Daily Quests header lets you pick skills; their daily quests get highlighted.', true)}
        </div>
        <div class="rs-card">
            <div class="rs-card-header">Progress &amp; Value</div>
            ${setting('mastery-progress', 'Mastery progress', 'Mastery page: completion % on every unfinished skill and the cost of buying the missing tier items.', true)}
            ${setting('trait-progress', 'Trait progress', 'Traits page: progress to the next level on every trait.', true)}
            ${setting('inventory-value', 'Inventory value', 'Inventory page: total value of your bag plus coins, grouped by item type.', true)}
            ${setting('inventory-market-value', 'Inventory market value', 'Uses market prices from your last market visit. These can be outdated or incomplete, so values may be off.', true)}
        </div>
        <div class="rs-card">
            <div class="rs-card-header">Market</div>
            ${setting('marketBestValues', 'Whole-market best values', 'In the Filter tab, list the 10 cheapest listings across the whole market for the selected Best-deal type or tribute, and show the cheapest value next to each filter.', true)}
            ${setting('marketFilterGuildQuests', 'Guild quests in market filter', 'Show open guild quests (item + amount left) at the bottom of the Filter tab. Click one to search for it.', true)}
            ${setting('market-competition', 'Competition indicator', 'Colored dot on your own listings if others match (orange) or undercut (red) your price.', true)}
            ${setting('market-listing-limit', 'Listing limit warning', 'Banner when more than 250 listings exist for the current item — game UI caps at 250.', true)}
            ${setting('market-price-buttons', 'Price buttons', 'Adds Min / Low / High quick-fill buttons next to the Price input when listing.', true)}
            ${setting('market-target-amount', 'Target amount', 'Adds a Target button on Buy/Order modals — fills only what you need to reach a desired total.', true)}
        </div>
        <div class="rs-card">
            <div class="rs-card-header">Skills</div>
            ${setting('craft-target-amount', 'Craft target amount', 'Adds a Target button on the Craft modal — fills only what you need to craft to reach a desired total.', true)}
            ${(() => {
                const lvl = getInsatiableTomeLevel();
                const checked = settings.getOnDefault('insatiable-tome-active');
                const label = lvl > 0
                    ? `Insatiable Power Tome (T${lvl} — ${(lvl * 0.2).toFixed(1)} HP/s)`
                    : 'Insatiable Power Tome';
                const desc = `Adds the tome's HP/s food drain (level × 0.2) to every skill's food bottleneck calc — not just combat. Set your tier inline on the Items tab of any skill (or it auto-detects from getUser when possible).`;
                return `
                    <div class="rs-row rs-setting-row">
                        <div class="rs-setting-info">
                            <span>${label}</span>
                            <span class="rs-setting-desc">${desc}</span>
                        </div>
                        <label class="rs-toggle">
                            <input type="checkbox" class="rs-feature-toggle" data-key="insatiable-tome-active" ${checked ? 'checked' : ''}>
                            <span class="rs-toggle-slider"></span>
                        </label>
                    </div>
                `;
            })()}
        </div>
        <div class="rs-card">
            <div class="rs-card-header">Pets</div>
            <div class="rs-row">
                <span style="font-size:0.78em;color:rgba(255,255,255,0.5);line-height:1.4">
                    Toggles for the pet panel live on the Taming → Pets page itself: family filter and duplicate highlighting.
                    Pet stat tools (renamer / highlighter / redesign) need Pancake's encoded-name system — coming later.
                </span>
            </div>
        </div>
    `;
}

// ─── Discord Card ────────────────────────────────────────────

function renderDiscordCard() {
    const user = getDiscordUser();
    if (user) {
        const avatarUrl = user.avatar
            ? `https://cdn.discordapp.com/avatars/${user.userId}/${user.avatar}.png?size=64`
            : 'https://cdn.discordapp.com/embed/avatars/0.png';
        return `
            <div class="rs-card">
                <div class="rs-card-header">Discord</div>
                <div class="rs-row">
                    <span style="display:flex;align-items:center;gap:8px">
                        <img src="${avatarUrl}" style="width:24px;height:24px;border-radius:50%">
                        ${user.username}
                    </span>
                    <span style="color:#4ade80">Linked</span>
                </div>
                <div class="rs-row">
                    <span>Timer notifications</span>
                    <span>Enabled</span>
                </div>
                <div class="rs-row">
                    <span>Send a test DM in ~10 seconds</span>
                    <button class="rs-btn rs-btn-primary" id="rs-discord-test-timer">Test Timer</button>
                </div>
                <div class="rs-row">
                    <span></span>
                    <button class="rs-btn rs-btn-danger" id="rs-discord-unlink">Unlink Discord</button>
                </div>
            </div>
        `;
    }
    return `
        <div class="rs-card">
            <div class="rs-card-header">Discord</div>
            <div class="rs-row">
                <span>Link your Discord to receive timer notifications via DM from Rifty.</span>
            </div>
            <div class="rs-row">
                <span style="opacity:0.5;font-size:0.8em;line-height:1.4">We only request your Discord ID (to send DMs), username, and avatar (to show your linked status). No other data is accessed or stored.</span>
            </div>
            <div class="rs-row">
                <span></span>
                <button class="rs-btn rs-btn-primary" id="rs-discord-link">Link Discord</button>
            </div>
        </div>
    `;
}
