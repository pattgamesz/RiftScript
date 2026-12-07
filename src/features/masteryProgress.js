// Mastery page: completion % and the cost of the missing tier items on every
// skill row whose mastery is not complete yet.
//
// Requirements (game client v1.7.1a, mastery-page + calcMasteryItems):
//   - skill XP  >= 24,000,000 (MASTERY_EXP)
//   - coins     >= 10,000,000 (MASTERY_COST)
//   - every tier item handed in: tier t needs 15,000 x t items for crafting
//     skills, 25,000 x t for combat skills and Taming, 30,000 x t otherwise;
//     the tier is the item's own tier (ITEM_DATA[item].tier).
// The client lists these 10 rows (XP, coins, 8 items) and enables Claim when
// all are met; it shows no overall %. We show the average of the 10 capped
// fractions (each row min(have / need, 1)).
//
// "Buy the rest" = the items still missing after what is handed in and what
// is in the bag, priced at the market's lowest sell listing (last market
// visit), else at the NPC price (labelled NPC).
import { data } from '../game/data.js';
import { getCachedUser } from '../core/userCache.js';
import { getOnDefault } from '../core/settings.js';
import { getMarketPrice } from '../game/marketReader.js';
import { pageLoop, injectCssOnce, shortNumber, formatAge, floorPercent, bestKnownPrice, escapeHtml } from './pageOverlayKit.js';

const KEY = 'mastery-progress';
const CHIP_CLASS = 'rs-mp-chip';
const STYLE_ID = 'rs-mastery-progress-css';

export const MASTERY_EXP = 24_000_000;
export const MASTERY_COST = 10_000_000;
const TAMING = 15;

// Tier items per skill, tier 1..8 (game client v1.7.1a MASTERY_DATA[skill].tiers).
// Used only when the game data does not carry the table itself (data.masteries).
export const MASTERY_TIER_ITEMS = {
    1: [10, 11, 12, 13, 14, 15, 16, 17],                    // Woodcutting: logs
    2: [20, 21, 22, 23, 24, 26, 27, 28],                    // Mining: ores
    3: [40, 41, 42, 43, 44, 45, 46, 47],                    // Smelting: bars
    4: [202, 212, 222, 232, 242, 262, 272, 282],            // Smithing: swords
    5: [1200, 1201, 1202, 1203, 1204, 1205, 1206, 1207],    // Delving: crystals
    6: [400, 405, 406, 407, 408, 409, 410, 411],            // One-handed: bones / fangs
    7: [400, 405, 406, 407, 408, 409, 410, 411],            // Two-handed
    8: [400, 405, 406, 407, 408, 409, 410, 411],            // Defense
    9: [305, 308, 311, 314, 317, 320, 325, 342],            // Fishing: raw fish
    10: [328, 329, 330, 331, 332, 333, 334, 345],           // Cooking: pies
    11: [70, 71, 72, 73, 74, 75, 76, 77],                   // Enchanting: essences
    12: [760, 763, 766, 765, 716, 715, 726, 725],           // Alchemy: potions
    13: [350, 351, 352, 353, 354, 355, 356, 357],           // Farming: flowers
    14: [400, 405, 406, 407, 408, 409, 410, 411],           // Ranged
    15: [10, 21, 352, 363, 317, 409, 16, 28],               // Taming: other skills' items
    16: [1210, 1211, 1212, 1213, 1214, 1215, 1216, 1218],   // Imbuing: sigils
    17: [1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257],   // Exploring: logbooks
};

// Items needed for one tier (client calcMasteryItems).
export function itemsPerTier(skillType, skillId, tier) {
    const t = +tier || 0;
    if (skillType === 'Crafting') return 15_000 * t;
    if (skillType === 'Combat' || +skillId === TAMING) return 25_000 * t;
    return 30_000 * t;
}

// Tier items of one skill as [{id, tier}], tier = the item's own tier.
export function tierItemsFor(skillId, gameData = data) {
    const fromData = gameData?.masteries?.byId?.[skillId]?.tiers;
    const ids = fromData ? Object.keys(fromData).sort((a, b) => a - b).map(k => +fromData[k]) : MASTERY_TIER_ITEMS[skillId];
    if (!ids) return [];
    return ids.map((id, i) => ({ id, tier: +(gameData?.items?.byId?.[id]?.tier) || i + 1 }));
}

const amountOf = (map, id) => +(map?.[id] ?? map?.[String(id)] ?? 0) || 0;
const invAmount = (user, id) => +(user?.inventory?.[id]?.amount ?? user?.inventory?.[String(id)]?.amount ?? 0) || 0;

// Pure: progress of one mastery.
// opts: {skillId, skillType, tierItems: [{id, tier}], user, itemsById, priceOf(item) -> {price, source, time} | null}
export function masteryProgress({ skillId, skillType, tierItems, user, itemsById = {}, priceOf = () => null }) {
    const m = user?.masteries?.skills?.[skillId] ?? user?.masteries?.skills?.[String(skillId)] ?? null;
    if (m?.complete) return { complete: true, percent: 100, parts: [], missing: [], buyCost: 0, sources: { market: 0, npc: 0, none: 0 }, marketTime: 0 };

    const exp = +(user?.skills?.[skillId]?.exp ?? user?.skills?.[String(skillId)]?.exp ?? 0) || 0;
    const coins = +(user?.coins ?? 0) || 0;
    const parts = [
        { kind: 'xp', label: 'XP', have: exp, need: MASTERY_EXP },
        { kind: 'coins', label: 'Coins', have: coins, need: MASTERY_COST },
    ];
    const missing = [];
    let buyCost = 0;
    const sources = { market: 0, npc: 0, none: 0 };
    let marketTime = 0;

    for (const { id, tier } of tierItems) {
        const need = itemsPerTier(skillType, skillId, tier);
        const given = amountOf(m?.items, id);
        const item = itemsById[id] || null;
        parts.push({ kind: 'item', id, label: item?.name || `Item ${id}`, have: given, need });
        const left = Math.max(0, need - given);
        if (!left) continue;
        const inBag = invAmount(user, id);
        const toBuy = Math.max(0, left - inBag);
        const p = toBuy > 0 ? priceOf(item) : null;
        const entry = { id, name: item?.name || `Item ${id}`, left, inBag, toBuy, unit: p?.price ?? null, source: p?.source ?? null, cost: p ? p.price * toBuy : 0 };
        missing.push(entry);
        if (toBuy > 0) {
            if (!p) sources.none++;
            else {
                sources[p.source]++;
                buyCost += entry.cost;
                if (p.source === 'market' && p.time && (!marketTime || p.time < marketTime)) marketTime = p.time;
            }
        }
    }
    for (const p of parts) p.frac = p.need > 0 ? Math.min(1, Math.max(0, p.have / p.need)) : 1;
    const percent = 100 * parts.reduce((s, p) => s + p.frac, 0) / parts.length;
    return { complete: false, percent, parts, missing, buyCost, sources, marketTime };
}

// "market · 3h", "NPC", "market 3h + NPC", "" when nothing has to be bought.
export function priceLabel(sources, marketTime, now = Date.now()) {
    const bits = [];
    if (sources.market) bits.push(`market${marketTime ? ' ' + formatAge(marketTime, now) : ''}`);
    if (sources.npc) bits.push('NPC');
    if (sources.none) bits.push(`${sources.none} unpriced`);
    return bits.join(' + ');
}

// ─── DOM ──────────────────────────────────────────────────

const CSS = `
mastery-page .${CHIP_CLASS} {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    margin-left: var(--margin, 12px);
    white-space: nowrap;
    line-height: 1.2;
    font-size: 0.9em;
}
mastery-page .${CHIP_CLASS} .rs-mp-pct { color: #fff; font-weight: 600; }
mastery-page .${CHIP_CLASS} .rs-mp-cost { color: #aaa; font-size: 0.8em; }
mastery-page .${CHIP_CLASS} .rs-mp-cost.rs-mp-done { color: #53bd73; }
`;

function cleanup() {
    document.querySelectorAll(`mastery-page .${CHIP_CLASS}`).forEach(n => n.remove());
}

function skillIdForName(name) {
    const s = data.skills?.byName?.[name] || data.skills?.list?.find(x => x.name === name || x.displayName === name);
    return s ? +s.id : null;
}

function marketPriceOf(id) {
    try { return getMarketPrice(id); } catch (e) { return null; }
}

function chipHtml(r) {
    const pct = `${floorPercent(r.percent, 1).toFixed(1)}%`;
    const toBuy = r.missing.some(x => x.toBuy > 0);
    const label = priceLabel(r.sources, r.marketTime);
    const cost = toBuy
        ? `<span class="rs-mp-cost">buy rest ≈ ${shortNumber(r.buyCost)}${label ? ' · ' + escapeHtml(label) : ''}</span>`
        : `<span class="rs-mp-cost rs-mp-done">${r.missing.length ? 'items in bag' : 'items done'}</span>`;
    const lines = r.parts.map(p => `${p.label}: ${shortNumber(p.have)} / ${shortNumber(p.need)} (${floorPercent(p.frac * 100, 1)}%)`);
    for (const x of r.missing) {
        if (x.toBuy > 0) lines.push(`Buy ${x.name}: ${x.toBuy.toLocaleString()} × ${x.unit != null ? shortNumber(x.unit) : '?'}${x.source ? ' (' + (x.source === 'market' ? 'market' : 'NPC') + ')' : ''}`);
        else if (x.inBag) lines.push(`${x.name}: ${x.left.toLocaleString()} missing, in bag`);
    }
    lines.push('Market prices are from your last market visit and can be outdated.');
    return { pct, html: `<span class="rs-mp-pct">${pct}</span>${cost}`, title: lines.join('\n') };
}

function apply() {
    const resp = getCachedUser();
    const user = resp?.user;
    if (!user || !data.items || !data.skills) return;
    const rows = document.querySelectorAll('mastery-page button.row');
    for (const row of rows) {
        const nameEl = row.querySelector(':scope > .name');
        const amountEl = row.querySelector(':scope > .amount');
        if (!nameEl || !amountEl) continue;
        const skillId = skillIdForName(nameEl.textContent.trim());
        const existing = row.querySelector(`:scope > .${CHIP_CLASS}`);
        if (/complete/i.test(amountEl.textContent)) { existing?.remove(); continue; }
        if (!skillId || (!MASTERY_TIER_ITEMS[skillId] && !data.masteries)) { existing?.remove(); continue; }
        const skill = data.skills.byId?.[skillId];
        const r = masteryProgress({
            skillId,
            skillType: skill?.type,
            tierItems: tierItemsFor(skillId),
            user,
            itemsById: data.items.byId,
            priceOf: item => bestKnownPrice(item, marketPriceOf),
        });
        if (r.complete) { existing?.remove(); continue; }
        const c = chipHtml(r);
        const sig = c.html + c.title;
        if (existing && existing.dataset.sig === sig) continue;
        const el = existing || document.createElement('div');
        el.className = CHIP_CLASS;
        el.dataset.sig = sig;
        el.innerHTML = c.html;
        el.title = c.title;
        if (!existing) amountEl.before(el);
    }
}

export function initMasteryProgress() {
    injectCssOnce(STYLE_ID, CSS);
    pageLoop({ pageType: 'mastery', tag: 'mastery-page', enabled: () => getOnDefault(KEY), apply, cleanup });
}
