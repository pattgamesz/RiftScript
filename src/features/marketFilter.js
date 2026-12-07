// Market filter — Pancake-style: preset Type filters + saved searches + Rift members highlight.
import * as events from '../core/events.js';
import { trigger as triggerMarketReader, getCapturedListings } from '../game/marketReader.js';
import { getCachedUser } from '../core/userCache.js';
import { buyPlan, stepKey, renderQuestPlan, injectQuestPlanCss } from './questBuyPlan.js';
import { loadRiftMembers, isRiftMember, getMemberInfo, getMemberCount } from '../core/riftMembers.js';
import { data } from '../game/data.js';
import { formatNumber, escapeHtml, escapeAttr, escapeRegex, MOBILE_BREAKPOINT, retryAfter } from '../core/util.js';
import { getQuests as getGuildQuests, scheduleResetRefresh, formatTimeRemaining, nextDailyReset } from './guildQuests.js';
import { renderBestValues, bindBestValues, cheapestLabels, bestValuesOutdated, renderFilterQuests } from './marketBestValues.js';

const PANEL_ID = 'rs-market-panel';
const FILTERS_KEY = 'riftscript_market_filters_v1';
const RIFT_MODE_KEY = 'riftscript_market_rift_mode_v1';
const CURRENT_KEY = 'riftscript_market_current_v1';

// Ratio = listing price ÷ vendor sell price. Lower = better deal.
const RATIO_GOOD_MAX = 3;
const RATIO_NEUTRAL_MAX = 5;

// Cost-per-unit sorts the game has built in: type "/" in the market search, or use its Filter button (Buy tab).
// v1.7.2a added the cost-per-use ones, v1.7.3 food by cost per HP (/health) and the tributes by cost per tribute
// (/forest, /mountain, /ocean). RiftScript no longer filters or re-sorts rows for any of them: picking Food or a
// tribute types the game's command, and saved filters for them open it. What RiftScript still adds for Food and the
// tributes is the whole-market best list (marketBestValues.js) with seller and Rift ★.
export const GAME_COMMANDS = {
    'Food': '/health',
    'Charcoal': '/charcoal',
    'Compost': '/compost',
    'Arcane Powder': '/powder',
    'Pet Snacks': '/snacks',
    'Metal Parts': '/parts',
    'Sigil Pieces': '/pieces',
    'Research Points': '/points',
    'Potion Mix': '/mix',
};
export const TRIBUTE_COMMANDS = { 'Forest': '/forest', 'Mountain': '/mountain', 'Ocean': '/ocean' };

// Per-type valuation overrides. When a type has an `evaluate(item, listing)`
// here, listings are sorted by that function's sortValue (lowest = best),
// and the row chips reflect the returned labels. Categories without an entry
// fall back to the default vendor-price ratio.
//
// evaluate returns null when the listing has nothing valuable in this
// category (e.g. an item without the relevant attribute). null filters it out.
const TYPE_VALUATORS = {
    'Food': {
        match: (item) => (item.attributes?.HEAL || 0) > 0,
        // gold per HP healed — the market floor is 0.80 g/HP across every
        // tier of food, so the thresholds bracket that baseline.
        thresholds: { good: 1.5, neutral: 2.0 },
        evaluate(item, listing) {
            const heal = item.attributes?.HEAL;
            if (!heal) return null;
            const gPerHp = listing.price / heal;
            return {
                sortValue: gPerHp,
                ratioChip: {
                    text: `${gPerHp.toFixed(2)} g/HP`,
                    className: thresholdClass(gPerHp, this.thresholds),
                    title: 'Gold per HP healed (lower = better deal)',
                },
                valueChip: {
                    text: `${heal} HP`,
                    title: 'Total HP this food restores per use',
                },
            };
        },
    },
};

// Smithed gear name pattern — used by the Mountain tribute. Always two
// words (Tier + Slot); upgraded gear uses 3+ words (Superior / Exquisite /
// Perfect prefix), so excluding non-2-word names skips upgrades cleanly.
// Tiers in order 1–10 (client v1.7.1a).
const METAL_TIER_NAMES = ['Copper','Iron','Silver','Gold','Cobalt','Obsidian','Astral','Infernal','Sylvan','Glacial'];
const METAL_TIERS = new Set(METAL_TIER_NAMES);
const METAL_SLOTS = new Set([
    'Helmet','Body','Boots','Gloves','Shield',
    'Sword','Hammer','Pickaxe','Hatchet','Spear','Bow','Scythe','Boomerang',
    'Rod','Spade','Compass','Lantern',
]);
function isSmithedGearItem(item) {
    const parts = (item?.name || '').split(' ');
    if (parts.length !== 2) return false;
    return METAL_TIERS.has(parts[0]) && METAL_SLOTS.has(parts[1]);
}
// Tribute filters — group multiple item categories, no per-item value sort.
// Which items each region accepts is the client's own tribute list (v1.7.1a,
// by technicalName). The name-pattern matchers below are only a fallback for
// items without a technicalName.
const BONES = ['MassiveFang','MassiveBone','GiantFang','GiantBone','LargeFang','LargeBone','MediumFang','MediumBone','Fang','Bone'];
const TRIBUTE_ITEMS = {
    'Forest': new Set([
        ...BONES,
        'ElderwoodLog','ShadowbarkLog','AncientLog','RedwoodLog','IronbarkLog','MahoganyLog','TeakLog','BirchLog','SpruceLog','PineLog',
        ...['Ultimate','Mega','Divine','Super','','Basic'].flatMap(t => ['GatherYield','GatherExp','MultiCraft','CraftExp','CombatLoot','CombatExp'].map(k => `${t}${k}Potion`)),
        ...['Divine','Super','','Basic'].flatMap(t => ['GatherLevel','CraftLevel','Health'].map(k => `${t}${k}Potion`)),
        'Silverbeet','Parsnip','Chilli','Pumpkin','Corn','Tomato','Carrot','Onion','Radish','Potato',
        'Cosmos','Verbena','Snapdragon','Nemesia','Hyacinth','Lilac','Daisy','Rose','Tulip','Peony',
        'Logbook130','Logbook115','Logbook100','Logbook85','Logbook70','Logbook55','Logbook40','Logbook25','Logbook10','Logbook1',
    ]),
    'Mountain': new Set([
        ...BONES,
        ...METAL_TIER_NAMES.flatMap(t => [`${t}Ore`, `${t}Bar`]),
        ...['Faestone','Celestine','Onyx','Moonstone','Diamond','Citrine','Amethyst','Emerald','Topaz','Ruby'].map(g => `${g}Crystal`),
        ...METAL_TIER_NAMES.flatMap(t => [...METAL_SLOTS].map(slot => `${t}${slot}`)),
    ]),
    'Ocean': new Set([
        ...BONES,
        'EliteKey130','EliteKey115','EliteKey100','EliteKey85','EliteKey70','EliteKey55','EliteKey40','EliteKey25',
        ...['Dragonfish','Marlin','KingCrab','Shark','Swordfish','Lobster','Bass','Salmon','Cod','Shrimp'].flatMap(f => [`Cooked${f}`, `${f}Pie`, `Raw${f}`]),
        ...['Faestone','Celestine','Onyx','Moonstone','Diamond','Citrine','Amethyst','Emerald','Topaz','Ruby'].map(g => `${g}Essence`),
        ...['Ultimate','Mega','Divine','Super','Regular','Basic'].flatMap(t => ['Wisdom','Discovery','Power'].map(k => `${t}${k}Sigil`)),
    ]),
};

const FLOWERS = new Set(['Peony', 'Tulip', 'Rose', 'Daisy', 'Lilac', 'Hyacinth', 'Nemesia', 'Snapdragon', 'Verbena', 'Cosmos']);
const VEGETABLES = new Set(['Potato', 'Radish', 'Onion', 'Carrot', 'Tomato', 'Corn', 'Pumpkin', 'Chilli', 'Parsnip', 'Silverbeet']);
// Upgraded gear is prefixed with Superior/Exquisite/Perfect (e.g. "Superior Copper Helmet").
// Runes also use quality prefixes (e.g. "Petty One-handed Rune"). Base smithed gear is
// always a 2-word name like "Copper Helmet" — that's the simplest reliable check.

const isBone = i => /(^| )(Bone|Bone Piece|Fang)( |$)/.test(i.name) || /^(Medium|Large|Giant|Massive) (Bone|Fang)$/.test(i.name);
const isPotion = i => / Potion$/.test(i.name);
const isFlower = i => FLOWERS.has(i.name);
const isVegetable = i => VEGETABLES.has(i.name);
const isLog = i => / Log$/.test(i.name);
const isLogbook = i => / Logbook$/.test(i.name);
const isSmithed = i => isSmithedGearItem(i);
const isBar = i => / Bar$/.test(i.name);
const isOre = i => / Ore$/.test(i.name);
const isCrystal = i => / Crystal$/.test(i.name);
const isSigil = i => / Sigil$/.test(i.name);
const isKey = i => / Key( \d+)?$/.test(i.name);
const isEssence = i => / Essence$/.test(i.name);
const isCookedFood = i => /^Cooked /.test(i.name) || / Pie$/.test(i.name);
const isRawFish = i => /^Raw /.test(i.name);

// Matcher: the client list when the item has a technicalName, else the
// name-pattern fallback.
function tributeMatcher(region, fallback) {
    return i => (i?.technicalName ? TRIBUTE_ITEMS[region].has(i.technicalName) : fallback(i));
}

// Tribute item lists for the whole-market best list. They equal the game's own lists (v1.7.3 data `mb`, checked
// item for item); the game values each item at its price, as buildTributeValuator does.
const TRIBUTES = {
    'Forest': {
        desc: 'potions, flowers, vegetables, wood, logbooks, bones',
        match: tributeMatcher('Forest', i => isPotion(i) || isFlower(i) || isVegetable(i) || isLog(i) || isLogbook(i) || isBone(i)),
    },
    'Mountain': {
        desc: 'smithed items (non-upgraded), bars, ore, crystals, bones',
        match: tributeMatcher('Mountain', i => isSmithed(i) || isBar(i) || isOre(i) || isCrystal(i) || isBone(i)),
    },
    'Ocean': {
        desc: 'sigils, keys, essences, food, raw fish, bones',
        match: tributeMatcher('Ocean', i => isSigil(i) || isKey(i) || isEssence(i) || isCookedFood(i) || isRawFish(i) || isBone(i)),
    },
};

// Search pattern for a list of items: exact names, against the name the game
// searches (searchName when the item has one, e.g. "Ruby Gem").
export function exactNamesPattern(items) {
    return items
        .map(i => i.searchName || i.name)
        .filter(Boolean)
        .map(n => `^${escapeRegex(n)}$`)
        .join('|');
}

export function isTributeItem(region, item) {
    return !!TRIBUTES[region]?.match(item);
}

// Tribute filters use the item's vendor sell price (`price` in the API)
// as the per-item tribute value, since tributes generally scale with item
// value in-game. Listings sort by listing price ÷ vendor value — lower is
// a better deal per tribute point contributed. Thresholds match what the
// best-deal filters use as their default vendor ratio.
function buildTributeValuator(name) {
    return {
        thresholds: { good: 1.5, neutral: 2.5 },
        evaluate(item, listing) {
            // Pull straight from the API's `price` field (mapped onto our
            // SELL_PRICE attribute in data.js). That price is what the game
            // values each item at, and tribute contributions scale with it
            // in-game, so it's the right proxy for tribute weight.
            const price = item.attributes?.SELL_PRICE || 0;
            if (!price) return null;
            const ratio = listing.price / price;
            return {
                sortValue: ratio,
                ratioChip: {
                    text: `${ratio.toFixed(2)}x`,
                    className: thresholdClass(ratio, this.thresholds),
                    title: 'Listing price ÷ item price (lower = better deal per tribute point)',
                },
                valueChip: {
                    text: `${formatNumber(price)} tribute`,
                    title: `Item price from the game data — used as the ${name} tribute weight`,
                },
            };
        },
    };
}
// Guild quest item: cheapest first, no chips (the buy plan marks the rows to buy from).
const QUEST_VALUATOR = { evaluate: (item, listing) => ({ sortValue: listing.price }) };
const TRIBUTE_VALUATORS = {
    'Forest': buildTributeValuator('Forest'),
    'Mountain': buildTributeValuator('Mountain'),
    'Ocean': buildTributeValuator('Ocean'),
};

let activeTab = 'filter';
let riftMode = 'highlight';
let savedFilters = [];
let currentFilter = { type: 'None', amount: 0, search: '', tribute: null };
let questCache = null; // { quests, resetAt, effectiveResetAt } — populated lazily

export function initMarketFilter() {
    savedFilters = migrateSavedFilters(readJSON(FILTERS_KEY, []));
    riftMode = readJSON(RIFT_MODE_KEY, 'highlight');
    currentFilter = { type: 'None', amount: 0, search: '', tribute: null, ...readJSON(CURRENT_KEY, {}) };
    if (!TYPE_VALUATORS[currentFilter.type]) currentFilter.type = 'None';

    loadRiftMembers().catch(e => console.warn('[RiftScript] member load failed:', e));

    events.on('page', onPage);
    events.on('reader-market', applyToListings);
    // When fresh member data arrives (after a background refresh), re-render
    // the panel (member count) and re-trigger the reader so stars appear.
    events.on('rift-members-loaded', () => {
        renderPanel();
        triggerMarketReader();
    });
    // The game answered with fresh guild data (Guild page opened, items
    // given): refresh the Guild tab if it is showing.
    events.on('guild-data', () => {
        if (events.last('page')?.type === 'market') loadQuestsAndRender();
    });
    // Allow external features (e.g. guild quest panel) to set the search.
    events.on('market-filter-search', ({ search }) => {
        if (search) applyFilter({ type: 'None', tribute: null, search });
    });
    // Tabs throttle setTimeout when inactive — when the page becomes visible
    // again, double-check the quest cache hasn't aged past a reset window.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (!questCache || !isQuestCacheStale()) return;
        const page = events.last('page');
        if (page?.type === 'market') loadQuestsAndRender();
    });
    window.addEventListener('resize', handleResize);
}

// The game command a filter stands for (Food / a tribute / a cost-per-use type), or null.
export function gameCommandFor(filter) {
    if (filter?.tribute) return TRIBUTE_COMMANDS[filter.tribute] || null;
    return (filter?.type && GAME_COMMANDS[filter.type]) || null;
}

// Saved filters of the types the game now sorts itself become a saved search for the game's own command
// (e.g. "/charcoal", "/health", "/forest"), so they keep working from the Saved tab.
export function migrateSavedFilters(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    let changed = false;
    for (const f of list) {
        const cmd = gameCommandFor(f);
        const entry = cmd ? { key: `search:${cmd}`, search: cmd } : f;
        if (cmd) changed = true;
        if (entry && !out.some(x => x.key === entry.key)) out.push(entry);
    }
    if (changed) writeJSON(FILTERS_KEY, out);
    return out;
}

function isQuestCacheStale() {
    return !!questCache?.effectiveResetAt && Date.now() >= questCache.effectiveResetAt;
}

let lastPageType = null;
function onPage(page) {
    const wasMarket = lastPageType === 'market';
    lastPageType = page?.type || null;
    if (page?.type !== 'market') return;
    // Only wipe the filter on true entry (navigating in from another page).
    // Don't wipe on sub-tab clicks or re-emits, which would clobber the
    // user's live search / amount inputs mid-typing.
    if (!wasMarket) {
        const back = takeReturnState();
        if (back) {
            // Back from the Guild page round trip: keep what the player had picked.
            currentFilter = { type: 'None', amount: 0, search: '', tribute: null, ...back.filter };
            activeTab = back.tab || activeTab;
            writeJSON(CURRENT_KEY, currentFilter);
            whenSearchReady(() => applyFilter({}));
        } else {
            currentFilter = { type: 'None', amount: 0, search: '', tribute: null };
            writeJSON(CURRENT_KEY, currentFilter);
            setMarketSearch('');
        }
    }
    retryAfter(ensurePanel);
    // Pre-fetch guild quests so the tab count shows up immediately
    loadQuestsAndRender();
}

// Items that belong to a Best-deal type (the valuator's match(), e.g. Food → HEAL > 0), or null.
function getTypeMatchingItems(typeKey) {
    const valuator = TYPE_VALUATORS[typeKey];
    if (!valuator?.match || !data.items?.list) return null;
    const items = data.items.list.filter(i => valuator.match(i));
    return items.length ? items : null;
}

// What a filter types into the game's search box: the game's command for Food and the tributes, the exact item
// name for a guild quest (null when none is active or the item can't be resolved yet).
export function searchPatternFor(filter) {
    if (filter?.quest?.itemId != null) {
        const item = data.items?.byId?.[filter.quest.itemId];
        return item ? exactNamesPattern([item]) : null;
    }
    return gameCommandFor(filter);
}

export const FILTER_TYPES = Object.keys(TYPE_VALUATORS);
export const TRIBUTE_REGIONS = Object.keys(TRIBUTES);
export { getTypeMatchingItems };

// The per-unit measure of a Best-deal type or tribute as { key, match(item),
// evaluate(item, listing) } — the same items and sort value the filter uses
// on the rendered rows (used for the whole-market ranking). Null when no
// filter is active or its items can't be resolved yet.
export function filterValuator(filter) {
    if (filter?.tribute && TRIBUTES[filter.tribute]) {
        const tribute = TRIBUTES[filter.tribute];
        const valuator = TRIBUTE_VALUATORS[filter.tribute];
        return {
            key: `tribute:${filter.tribute}`,
            match: item => !!tribute.match(item),
            evaluate: (item, listing) => valuator.evaluate(item, listing),
        };
    }
    if (!filter?.type || filter.type === 'None') return null;
    const valuator = TYPE_VALUATORS[filter.type];
    const items = getTypeMatchingItems(filter.type);
    if (!valuator || !items?.length) return null;
    const allowed = new Set(items.map(i => i.id));
    return {
        key: `type:${filter.type}`,
        match: item => allowed.has(item.id),
        evaluate: (item, listing) => valuator.evaluate(item, listing),
    };
}

// Every Best-deal type and tribute as { key, valuator } (dropdown summaries).
function allFilterValuators() {
    return [
        ...FILTER_TYPES.map(type => filterValuator({ type })),
        ...TRIBUTE_REGIONS.map(tribute => filterValuator({ tribute })),
    ].filter(Boolean).map(v => ({ key: v.key, valuator: v }));
}



// ─── Panel ──────────────────────────────────────────────────

function ensurePanel() {
    const $component = $('market-listings-component');
    if (!$component.length) return;
    if ($(`#${PANEL_ID}`).length) return;
    const $panel = $(`<div id="${PANEL_ID}" class="rs-market-panel"></div>`);

    if (window.innerWidth < MOBILE_BREAKPOINT) {
        // Mobile: place the panel before the entire market component, so it sits
        // above the listings (not inside the flex-row of .groups).
        $component.before($panel);
    } else {
        // Desktop: append to the last group (sidebar position next to the listings)
        const $parent = $component.find('> .groups > :last-child');
        if (!$parent.length) return;
        $parent.append($panel);
    }
    renderPanel();
}

let resizeTimer;
function handleResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        const $existing = $(`#${PANEL_ID}`);
        if (!$existing.length) return;
        const onMobile = window.innerWidth < MOBILE_BREAKPOINT;
        const isAboveComponent = $existing.next().is('market-listings-component');
        if (onMobile !== isAboveComponent) {
            $existing.remove();
            ensurePanel();
        }
    }, 200);
}

function renderPanel() {
    const $panel = $(`#${PANEL_ID}`);
    if (!$panel.length) return;

    const memberCount = getMemberCount();
    const memberCountLabel = memberCount
        ? `${memberCount} Rift members loaded`
        : 'Loading Rift members…';

    const questCount = questCache?.quests?.length;
    $panel.html(`
        <div class="rs-mp-tabs">
            <button class="rs-mp-tab ${activeTab === 'filter' ? 'active' : ''}" data-tab="filter">Filter</button>
            <button class="rs-mp-tab ${activeTab === 'saved' ? 'active' : ''}" data-tab="saved">
                Saved ${savedFilters.length ? `<span class="rs-mp-count">${savedFilters.length}</span>` : ''}
            </button>
            <button class="rs-mp-tab ${activeTab === 'guild' ? 'active' : ''}" data-tab="guild">
                Guild ${questCount ? `<span class="rs-mp-count">${questCount}</span>` : ''}
            </button>
        </div>
        <div class="rs-mp-body">
            ${activeTab === 'filter' ? renderFilterTab(memberCountLabel)
            : activeTab === 'saved' ? renderSavedTab()
            : renderGuildTab()}
        </div>
    `);

    if (activeTab === 'filter') {
        $panel.find('.rs-mp-type').on('change', function() {
            const val = $(this).val();
            if (val === 'None') {
                applyFilter({ type: 'None', tribute: null, search: '', amount: 0 });
            } else if (val.startsWith('tribute:')) {
                applyFilter({ tribute: val.slice('tribute:'.length), amount: 0 });
            } else if (val.startsWith('type:')) {
                applyFilter({ type: val.slice('type:'.length), search: '', tribute: null, amount: 0 });
            }
        });
        $panel.find('.rs-mp-rift-mode').on('change', function() {
            riftMode = $(this).val();
            writeJSON(RIFT_MODE_KEY, riftMode);
            triggerMarketReader();
        });
        $panel.find('.rs-mp-refresh-members').on('click', async function() {
            const $btn = $(this);
            $btn.prop('disabled', true).text('Loading…');
            try {
                await loadRiftMembers({ force: true });
                triggerMarketReader();
            } finally {
                renderPanel();
            }
        });
        $panel.find('.rs-mp-save').on('click', saveCurrentFilter);
        $panel.find('.rs-mp-clear').on('click', clearFilter);
        const valuator = filterValuator(currentFilter);
        if (valuator) {
            bindBestValues($panel, {
                key: valuator.key,
                valuator,
                // Only types the item's name into the game's search box; the
                // active filter stays on (its chips and sort still apply).
                onPick: item => {
                    setMarketSearch(exactNamesPattern([item]));
                    triggerMarketReader();
                },
                onShowAll: () => applyFilter({}),
                rerender: renderPanel,
            });
        }
        bindQuestRows($panel.find('.rs-bv-quests'));
    } else if (activeTab === 'guild') {
        bindQuestRows($panel);
        // Refresh whenever the cached data is from a previous reset window
        if (!questCache || isQuestCacheStale()) loadQuestsAndRender();
    } else {
        $panel.find('.rs-mp-apply').on('click', function() {
            applySavedFilter($(this).data('key'));
        });
        $panel.find('.rs-mp-remove').on('click', function(e) {
            e.stopPropagation();
            removeSavedFilter($(this).data('key'));
        });

        // HTML5 drag-and-drop reorder of saved filters
        let draggedKey = null;
        $panel.find('.rs-mp-saved-row')
            .on('dragstart', function(e) {
                draggedKey = String($(this).attr('data-key'));
                if (e.originalEvent?.dataTransfer) {
                    e.originalEvent.dataTransfer.effectAllowed = 'move';
                    e.originalEvent.dataTransfer.setData('text/plain', draggedKey);
                }
                $(this).addClass('rs-mp-dragging');
            })
            .on('dragend', function() {
                $(this).removeClass('rs-mp-dragging');
                $panel.find('.rs-mp-drag-over').removeClass('rs-mp-drag-over');
                draggedKey = null;
            })
            .on('dragover', function(e) {
                if (!draggedKey) return;
                e.preventDefault();
                if (e.originalEvent?.dataTransfer) e.originalEvent.dataTransfer.dropEffect = 'move';
                $panel.find('.rs-mp-drag-over').removeClass('rs-mp-drag-over');
                $(this).addClass('rs-mp-drag-over');
            })
            .on('drop', function(e) {
                e.preventDefault();
                const targetKey = String($(this).attr('data-key'));
                if (!draggedKey || draggedKey === targetKey) return;
                const from = savedFilters.findIndex(f => f.key === draggedKey);
                const to = savedFilters.findIndex(f => f.key === targetKey);
                if (from < 0 || to < 0) return;
                const [moved] = savedFilters.splice(from, 1);
                savedFilters.splice(to, 0, moved);
                writeJSON(FILTERS_KEY, savedFilters);
                renderPanel();
            });
    }

    $panel.find('.rs-mp-tab').on('click', function() {
        activeTab = $(this).data('tab');
        renderPanel();
        // The Guild tab shows the game's own last guild answer (Guild page
        // visit or contribution); a getGuild of our own is only sent when
        // nothing is newer than the last daily reset (see guildQuests.js).
        if (activeTab === 'guild') loadQuestsAndRender();
    });
}

function renderFilterTab(memberCountLabel) {
    const currentValue = currentFilter.tribute
        ? `tribute:${currentFilter.tribute}`
        : (currentFilter.type && currentFilter.type !== 'None' ? `type:${currentFilter.type}` : 'None');

    // Cheapest per-unit value across the whole market, next to each option.
    const cheapest = cheapestLabels(allFilterValuators());
    const withCheapest = (label, key) => (cheapest[key] ? `${label} · ${escapeHtml(cheapest[key])}` : label);
    const presetOptions = FILTER_TYPES
        .map(t => `<option value="type:${t}" ${currentValue === `type:${t}` ? 'selected' : ''}>${withCheapest(t, `type:${t}`)}</option>`)
        .join('');
    const tributeOptions = Object.entries(TRIBUTES)
        .map(([name, t]) => `<option value="tribute:${name}" ${currentValue === `tribute:${name}` ? 'selected' : ''}>${withCheapest(`${name} tribute`, `tribute:${name}`)}</option>`)
        .join('');

    const tributeHint = currentFilter.tribute
        ? `<div class="rs-mp-hint-row">${TRIBUTES[currentFilter.tribute].desc}</div>`
        : '';
    const valuator = filterValuator(currentFilter);
    const bestHtml = valuator
        ? renderBestValues({
            key: valuator.key,
            valuator,
            currentSearch: getMarketSearchValue(),
            patternOf: item => exactNamesPattern([item]),
        })
        : '';

    return `
        ${renderActiveQuestPlan()}
        <div class="rs-mp-row">
            <div class="rs-mp-label">Filter</div>
            <select class="rs-mp-type rs-mp-select">
                <option value="None" ${currentValue === 'None' ? 'selected' : ''}>None</option>
                <optgroup label="Best deal">${presetOptions}</optgroup>
                <optgroup label="Tributes">${tributeOptions}</optgroup>
            </select>
        </div>
        ${tributeHint}
        <div class="rs-mp-hint-row">The game sorts Food (<b>/health</b>), the tributes (<b>/forest</b>, <b>/mountain</b>, <b>/ocean</b>), charcoal, metal parts and the other cost-per-use items itself: type <b>/</b> in the market search (Buy tab). Picking one here types it for you and lists the best across the whole market.</div>
        ${bestHtml}
        <div class="rs-mp-divider"></div>
        <div class="rs-mp-row">
            <div class="rs-mp-label">Rift members</div>
            <select class="rs-mp-rift-mode rs-mp-select">
                <option value="off" ${riftMode === 'off' ? 'selected' : ''}>Off</option>
                <option value="highlight" ${riftMode === 'highlight' ? 'selected' : ''}>Highlight</option>
                <option value="exclusive" ${riftMode === 'exclusive' ? 'selected' : ''}>Show only</option>
            </select>
        </div>
        <div class="rs-mp-row">
            <span class="rs-mp-hint">${memberCountLabel}</span>
            <button class="rs-mp-btn rs-mp-refresh-members">Refresh</button>
        </div>
        <div class="rs-mp-divider"></div>
        <div class="rs-mp-row">
            <button class="rs-mp-btn rs-mp-save">Save current filter</button>
            <button class="rs-mp-btn rs-mp-btn-warning rs-mp-clear">Clear filter</button>
        </div>
        ${renderFilterTabQuests()}
    `;
}

// Open guild quests, compact, at the bottom of the Filter tab (same rows and
// click as the Guild tab). Nothing when there are none or no data yet.
function renderFilterTabQuests() {
    const quests = questCache?.quests;
    if (!quests?.length) return '';
    const resetIn = questCache.effectiveResetAt
        ? formatTimeRemaining(questCache.effectiveResetAt - Date.now())
        : '';
    return renderFilterQuests({ rowsHtml: questFreshnessHtml() + questRowsHtml(quests), count: quests.length, resetIn });
}

function questRowsHtml(quests) {
    injectQuestPlanCss();
    const cap = getCapturedListings();
    const activeId = currentFilter.quest?.itemId != null ? String(currentFilter.quest.itemId) : null;
    return quests.map(q => {
        const remaining = Math.max(0, (q.amount || 0) - (q.contributed || 0));
        const itemName = q.itemName || `#${q.itemId}`;
        const cheapest = cap?.listings?.length && remaining
            ? buyPlan(cap.listings, { itemId: q.itemId, needed: remaining, ownName: ownName() }).cheapest
            : null;
        const from = cheapest != null ? `<span class="rs-gq-from">from ${formatNumber(cheapest)}</span>` : '';
        const active = activeId != null && String(q.itemId) === activeId;
        return `
            <button class="rs-gq-quest${active ? ' rs-gq-active' : ''}" data-item-id="${escapeAttr(String(q.itemId))}" data-search="${escapeAttr(itemName)}"
                title="${active ? 'Click again to clear' : `Show the cheapest ${escapeAttr(itemName)} on the market`}">
                <span class="rs-gq-name">${escapeHtml(itemName)}${from}</span>
                <span class="rs-gq-need">${formatNumber(remaining)} left</span>
            </button>
        `;
    }).join('');
}

// ─── Guild quest buy plan ───────────────────────────────────

const QUEST_STALE_MS = 5 * 60_000;
const RETURN_KEY = 'riftscript-market-return';
const ownName = () => getCachedUser()?.user?.displayName || null;
let lastMarketData = null;
let lastPlanSig = '';
let refreshing = false;

// What is still needed for a quest item: the latest guild data, else what it was when picked.
function questNeeded(q) {
    const live = questCache?.quests?.find(x => String(x.itemId) === String(q.itemId));
    return live ? Math.max(0, (live.amount || 0) - (live.contributed || 0)) : (q.needed || 0);
}

// { plan, source: 'market' | 'rows', time } for the picked quest: the whole market when the game's market
// answer was seen, else the rows the page shows (Buy tab).
function activeQuestPlan() {
    const q = currentFilter.quest;
    if (!q) return null;
    const needed = questNeeded(q);
    const cap = getCapturedListings();
    if (cap?.listings?.length) {
        return { needed, source: 'market', time: cap.time, plan: buyPlan(cap.listings, { itemId: q.itemId, needed, ownName: ownName() }) };
    }
    const rows = lastMarketData?.type === 'SELL' ? lastMarketData.listings : [];
    return { needed, source: 'rows', time: 0, plan: buyPlan(rows, { itemId: q.itemId, needed, ownName: ownName() }) };
}

function renderActiveQuestPlan() {
    const q = currentFilter.quest;
    if (!q) return '';
    injectQuestPlanCss();
    const p = activeQuestPlan();
    const ms = p.time ? Date.now() - p.time : 0;
    const dataAge = !p.time ? '' : ms < 60_000 ? 'just now' : `${formatTimeRemaining(ms)} ago`;
    return renderQuestPlan({ name: q.name, image: q.image, needed: p.needed }, p.plan, { source: p.source, dataAge });
}

// Marks the rows the plan buys from ("buy N"); the quest filter already sorts them cheapest first.
function markQuestPlan(kept) {
    const p = activeQuestPlan();
    if (!p) return;
    const take = new Map();
    for (const st of p.plan.steps) take.set(stepKey(st.seller, st.price, st.amount), st.take);
    for (const l of kept) {
        const n = take.get(stepKey(l.seller, l.price, l.amount));
        if (!n) continue;
        take.delete(stepKey(l.seller, l.price, l.amount));
        addChip(l.element, 'rs-value-chip', { text: `buy ${formatNumber(n)}`, className: 'rs-qp-buy-chip', title: 'Part of the cheapest way to fill this guild quest' });
    }
}

function pickQuest(itemId) {
    const q = questCache?.quests?.find(x => String(x.itemId) === String(itemId));
    const item = data.items?.byId?.[itemId] || (q?.itemName && data.items?.byName?.[q.itemName]);
    if (!item) {
        if (q?.itemName) applyFilter({ type: 'None', tribute: null, search: q.itemName });
        return;
    }
    if (currentFilter.quest && String(currentFilter.quest.itemId) === String(item.id)) {
        clearFilter();
        return;
    }
    activeTab = 'filter';
    const needed = q ? Math.max(0, (q.amount || 0) - (q.contributed || 0)) : 0;
    applyFilter({ type: 'None', tribute: null, search: '', quest: { itemId: item.id, name: item.name, image: item.image, needed } });
}

function questDataStale() {
    return !questCache?.time || Date.now() - questCache.time > QUEST_STALE_MS;
}

function questFreshnessHtml() {
    if (!questDataStale()) return '';
    const age = questCache?.time ? `${formatTimeRemaining(Date.now() - questCache.time)} old` : 'not loaded yet';
    const canNav = !!document.querySelector('nav-component button[routerlink="/guild"]');
    return `<div class="rs-mp-row rs-gq-fresh">
        <span class="rs-mp-hint">Quest data is ${escapeHtml(age)}.</span>
        ${canNav ? `<button class="rs-mp-btn rs-gq-refresh" title="Opens the Guild page so the game loads the latest quests, then comes back here">${refreshing ? 'Updating…' : 'Update'}</button>` : ''}
    </div>`;
}

// Opens the game's Guild page (the game loads the guild there, quests included) and comes back to the market
// as soon as that answer is in (or after 8 s). Only runs on the player's click.
function refreshViaGuildPage() {
    if (refreshing) return;
    const guildBtn = document.querySelector('nav-component button[routerlink="/guild"]');
    if (!guildBtn) return;
    refreshing = true;
    try { sessionStorage.setItem(RETURN_KEY, JSON.stringify({ filter: currentFilter, tab: activeTab, at: Date.now() })); } catch (e) { /* noop */ }
    const started = Date.now();
    let done = false;
    const back = () => {
        if (done) return;
        done = true;
        refreshing = false;
        clearTimeout(timer);
        // Only when the player is still on the Guild page (they may have gone elsewhere meanwhile).
        if (events.last('page')?.type !== 'guild') { takeReturnState(); return; }
        const marketBtn = document.querySelector('nav-component button[routerlink="/market"]');
        if (marketBtn) marketBtn.click();
        else takeReturnState();
    };
    events.on('guild-data', (d) => { if (!done && (d?.time || 0) >= started) setTimeout(back, 300); });
    const timer = setTimeout(back, 8000);
    guildBtn.click();
}

function takeReturnState() {
    let saved = null;
    try {
        saved = JSON.parse(sessionStorage.getItem(RETURN_KEY) || 'null');
        sessionStorage.removeItem(RETURN_KEY);
    } catch (e) { /* noop */ }
    return saved && Date.now() - (saved.at || 0) < 30_000 ? saved : null;
}

function whenSearchReady(fn, tries = 0) {
    if ($('market-listings-component .search > input').length) return void fn();
    if (tries < 25) setTimeout(() => whenSearchReady(fn, tries + 1), 200);
}

function bindQuestRows($panel) {
    $panel.find('.rs-gq-quest').on('click', function() {
        const id = $(this).attr('data-item-id');
        if (id) pickQuest(id);
    });
    $panel.find('.rs-gq-refresh').on('click', refreshViaGuildPage);
}

function renderSavedTab() {
    if (!savedFilters.length) {
        return `<div class="rs-mp-empty">No saved filters yet. Pick a Type or type a search, then "Save current filter".</div>`;
    }
    return savedFilters.map(f => `
        <div class="rs-mp-saved-row" draggable="true" data-key="${escapeAttr(f.key)}">
            <span class="rs-mp-drag-handle" title="Drag to reorder">⋮⋮</span>
            <button class="rs-mp-btn rs-mp-apply" data-key="${escapeAttr(f.key)}">${escapeHtml(filterLabel(f))}</button>
            <button class="rs-mp-btn rs-mp-btn-danger rs-mp-remove" data-key="${escapeAttr(f.key)}" title="Remove">×</button>
        </div>
    `).join('');
}

function renderGuildTab() {
    // Contribution data is only as fresh as the game's last guild answer
    // (the in-game Guild page or a contribution). Say when that was so users
    // don't buy against stale "left" amounts.
    const asOf = questCache?.time
        ? ` (as of ${escapeHtml(new Date(questCache.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))})`
        : '';
    const notice = `<div class="rs-mp-hint-row" style="font-style:normal;color:#fbbf24">
        Quest progress${asOf} updates when you open the in-game <b>Guild → Quests</b> page;
        open it before buying so this list reflects the latest contributions.
    </div>`;
    if (!questCache) {
        return `${notice}<div class="rs-mp-empty">Loading guild quests…</div>`;
    }
    const { quests, effectiveResetAt } = questCache;
    const timerHtml = effectiveResetAt
        ? `<div class="rs-mp-hint-row" style="font-style:normal">Resets in <span style="color:#fbbf24;font-weight:600">${escapeHtml(formatTimeRemaining(effectiveResetAt - Date.now()))}</span></div>`
        : '';
    if (!quests.length) {
        return `${notice}${timerHtml}<div class="rs-mp-empty">No open guild quests right now.</div>`;
    }
    return `${notice}${timerHtml}${questFreshnessHtml()}<div class="rs-gq-list">${questRowsHtml(quests)}</div>`;
}

async function loadQuestsAndRender() {
    const result = await getGuildQuests();
    if (!result) return;
    // The server's reset time-of-day is constant; compute the next occurrence
    // locally so the countdown is always accurate regardless of API lag.
    const effectiveResetAt = nextDailyReset(result.resetAt);
    questCache = { ...result, effectiveResetAt };

    scheduleResetRefresh(effectiveResetAt, () => {
        questCache = null;
        const page = events.last('page');
        if (page?.type === 'market') loadQuestsAndRender();
    });
    renderPanel();
}

function filterLabel(f) {
    if (f.quest) return `Quest: ${f.quest.name}`;
    if (f.tribute) return `${f.tribute} tribute`;
    if (f.type && f.type !== 'None') return f.type;
    const tribute = Object.entries(TRIBUTE_COMMANDS).find(([, cmd]) => cmd === f.search);
    if (tribute) return `${tribute[0]} tribute (game sort)`;
    const game = Object.entries(GAME_COMMANDS).find(([, cmd]) => cmd === f.search);
    if (game) return `${game[0]} (game sort)`;
    return f.search || '(empty)';
}

// ─── Filter actions ─────────────────────────────────────────

function applyFilter(patch) {
    // Selecting a type clears tribute and vice versa, but never auto-clear
    // amount/search — let the caller (dropdown handler or saved-filter restore)
    // decide whether to keep them.
    if (patch.type && patch.type !== 'None') patch.tribute = null;
    if (patch.tribute && !('type' in patch)) patch.type = 'None';
    if (!('quest' in patch) && ('type' in patch || 'tribute' in patch || 'search' in patch)) patch.quest = null;
    Object.assign(currentFilter, patch);
    writeJSON(CURRENT_KEY, currentFilter);

    // Update the in-game search box to match the active filter: the game's own
    // command for Food / a tribute (the game filters and sorts those rows), the
    // exact item name for a guild quest.
    const pattern = searchPatternFor(currentFilter);
    if (pattern) {
        setMarketSearch(pattern);
    } else if (currentFilter.search) {
        setMarketSearch(currentFilter.search);
    }

    triggerMarketReader();
    renderPanel();
}

function clearFilter() {
    currentFilter = { type: 'None', amount: 0, search: '', tribute: null };
    writeJSON(CURRENT_KEY, currentFilter);
    setMarketSearch('');
    triggerMarketReader();
    renderPanel();
}

function saveCurrentFilter() {
    let key, entry;
    const cmd = gameCommandFor(currentFilter);
    if (cmd) {
        key = `search:${cmd}`;
        entry = { key, search: cmd };
    } else if (currentFilter.quest) {
        key = `search:${currentFilter.quest.name}`;
        entry = { key, search: currentFilter.quest.name };
    } else {
        const search = getMarketSearchValue();
        if (!search) return;
        key = `search:${search}`;
        entry = { key, search };
    }
    if (savedFilters.some(f => f.key === key)) return;
    savedFilters.push(entry);
    writeJSON(FILTERS_KEY, savedFilters);
    activeTab = 'saved';
    renderPanel();
}

function removeSavedFilter(key) {
    savedFilters = savedFilters.filter(f => f.key !== key);
    writeJSON(FILTERS_KEY, savedFilters);
    renderPanel();
}

function applySavedFilter(key) {
    const f = savedFilters.find(x => x.key === key);
    if (!f) return;
    const tribute = Object.entries(TRIBUTE_COMMANDS).find(([, cmd]) => cmd === f.search)?.[0];
    const type = f.search === GAME_COMMANDS.Food ? 'Food' : null;
    if (f.tribute || tribute) {
        applyFilter({ tribute: f.tribute || tribute, amount: 0, search: '' });
    } else if (f.type || type) {
        applyFilter({ type: f.type || type, amount: 0, search: '', tribute: null });
    } else {
        applyFilter({ type: 'None', amount: 0, search: f.search || '', tribute: null });
    }
}

// ─── Apply to listings (ratio sort + rift highlight) ────────

function applyToListings(marketData) {
    if (!marketData?.listings) return;
    // New market data from the game (page opened, after a buy / edit):
    // redraw the whole-market best list and the dropdown summaries.
    if (activeTab === 'filter' && bestValuesOutdated()) renderPanel();
    const memberCount = getMemberCount();
    const isOwnTab = marketData.type === 'OWN';

    // Reset visuals first
    for (const l of marketData.listings) clearListingDecor(l.element);
    if (isOwnTab) return;

    // Food and the tributes: the game's own command filters and sorts the rows (searchPatternFor), nothing to hide here.
    let kept = marketData.listings;

    lastMarketData = marketData;
    if (currentFilter.quest) {
        const id = String(currentFilter.quest.itemId);
        kept = filterByMembership(marketData, (_, listing) => String(listing.item) === id);
        markQuestPlan(kept);
        // Without the game's market answer the plan comes from these rows: keep the panel in step with them.
        if (activeTab === 'filter' && !getCapturedListings()) {
            const sig = JSON.stringify(activeQuestPlan()?.plan?.steps || []);
            if (sig !== lastPlanSig) { lastPlanSig = sig; renderPanel(); }
        }
    }

    if (riftMode !== 'off' && memberCount) applyRiftHighlight(kept);
}

// `match(item, listing)` returns true if the listing belongs in the active filter.
// Decorates kept listings with value + ratio chips, hides the rest, reorders by sort value,
// and returns the kept listings (possibly empty).
function filterByMembership(marketData, match) {
    const valuator = currentFilter.quest ? QUEST_VALUATOR : null;
    const matching = [];
    for (const l of marketData.listings) {
        const item = data.items?.byId?.[l.item];
        if (!item) continue;
        if (!match(item, l)) continue;

        if (valuator) {
            const ev = valuator.evaluate(item, l);
            if (!ev) continue; // listing has no value in this category — drop
            l._eval = ev;
            l._sort = ev.sortValue;
        } else {
            // Default: cost relative to the vendor sell price.
            const vendorPrice = item.attributes?.SELL_PRICE || 0;
            const ratio = vendorPrice > 0 ? l.price / vendorPrice : Infinity;
            l._eval = {
                sortValue: ratio,
                ratioChip: Number.isFinite(ratio)
                    ? { text: `${formatNumber(ratio)}x`, className: ratioClass(ratio),
                        title: 'Listing price ÷ vendor sell price (lower = better deal)' }
                    : null,
                valueChip: vendorPrice
                    ? { text: formatNumber(vendorPrice), title: 'Vendor sell price per item' }
                    : null,
            };
            l._sort = ratio;
        }
        matching.push(l);
    }
    // SELL: lower sort value = better deal (ascending). BUY: reverse.
    const dir = marketData.type === 'BUY' ? -1 : 1;
    matching.sort((a, b) => dir * (a._sort - b._sort));

    const limited = matching;
    const keepSet = new Set(limited);

    for (const l of marketData.listings) {
        if (!keepSet.has(l)) { l.element.hide(); continue; }
        if (l._eval?.valueChip) addChip(l.element, 'rs-value-chip', l._eval.valueChip);
        if (l._eval?.ratioChip) addChip(l.element, 'rs-ratio-chip', l._eval.ratioChip);
    }
    reorderListings(limited);
    return limited;
}

function thresholdClass(value, thresholds) {
    if (value <= thresholds.good) return 'rs-ratio-good';
    if (value <= thresholds.neutral) return 'rs-ratio-neutral';
    return 'rs-ratio-bad';
}

function applyRiftHighlight(listings) {
    for (const listing of listings) {
        const isRift = listing.seller && isRiftMember(listing.seller);
        if (riftMode === 'exclusive') listing.element.toggle(!!isRift);
        if (!isRift) continue;
        listing.element.addClass('rs-rift-listing');
        if (listing.element.find('.rs-rift-badge').length) continue;
        const info = getMemberInfo(listing.seller);
        const guildLabel = info?.guildName || 'Rift';
        const badge = `<span class="rs-rift-badge" title="${escapeAttr(guildLabel)}">★</span>`;
        const $amount = listing.element.find('.amount').first();
        if ($amount.length) $amount.after(badge);
        else listing.element.find('.name').first().after(badge);
    }
}

// Generic chip injector — prepends into .cost so the chip inherits the
// right-aligned position the game pushes the price into.
function addChip($el, baseClass, { text, className = '', title = '' }) {
    if ($el.find(`.${baseClass}`).length) return;
    const cls = className ? `${baseClass} ${className}` : baseClass;
    const chip = `<span class="${cls}" title="${escapeAttr(title)}">${escapeHtml(text)}</span>`;
    const $cost = $el.find('.cost').first();
    if ($cost.length) $cost.prepend(chip);
    else $el.find('.amount').first().after(chip);
}

function ratioClass(ratio) {
    if (ratio <= RATIO_GOOD_MAX) return 'rs-ratio-good';
    if (ratio <= RATIO_NEUTRAL_MAX) return 'rs-ratio-neutral';
    return 'rs-ratio-bad';
}

function reorderListings(listings) {
    if (!listings.length) return;
    const parent = listings[0].element[0]?.parentNode;
    if (!parent) return;
    // Batch-move via DocumentFragment so the browser does one layout pass.
    const frag = document.createDocumentFragment();
    for (const l of listings) frag.appendChild(l.element[0]);
    parent.appendChild(frag);
}

function clearListingDecor($el) {
    $el.removeClass('rs-rift-listing');
    $el.find('.rs-rift-badge, .rs-ratio-chip, .rs-value-chip').remove();
    $el.show();
}

// ─── Helpers ────────────────────────────────────────────────

function getMarketSearchValue() {
    return $('market-listings-component .search > input').val()?.trim() || '';
}

function setMarketSearch(value) {
    const $input = $('market-listings-component .search > input');
    if (!$input.length) return;
    if (value === '') {
        // Use the native HTMLInputElement value setter only for the clear
        // case. A plain $input.val('') is silently reverted by Angular's
        // ngModel — leaving any stale prior search active. A stuck search
        // intersected with the tribute matcher produced seemingly-broken
        // reports ("only logs in Forest, nothing in Ocean"). Empty string
        // is also safe to push through the native setter — no regex
        // content to crash the game's filter the way long type/tribute
        // regexes would (see v1.6.12 revert).
        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        nativeSetter.call($input[0], '');
    } else {
        $input.val(value);
    }
    $input[0].dispatchEvent(new Event('input', { bubbles: true }));
}

function readJSON(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
    } catch (e) {
        return fallback;
    }
}

function writeJSON(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* quota */ }
}
