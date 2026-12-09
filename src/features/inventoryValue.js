// Inventory page: a card with the value of the bag plus coins, grouped by
// item type (game client v1.7.1a ItemType enum: Material, Equipment,
// Consumable, Misc, Egg), groups collapsible, most valuable stacks first.
//
// Every item shows its NPC value (game data `price`, the "Each" of the game's
// sell dialog). With the 'inventory-market-value' setting on, the market
// value (lowest sell listing seen on the last market visit) is shown next to
// it, and a stack is highlighted when one price is at least 2x the other, so
// the player sees where it is better sold. With the setting off only NPC
// values are used.
import { data } from '../game/data.js';
import { getCachedUser } from '../core/userCache.js';
import * as settings from '../core/settings.js';
import { getMarketPrice } from '../game/marketReader.js';
import { pageLoop, injectCssOnce, shortNumber, formatAge, npcPrice, isTradeable, escapeHtml } from './pageOverlayKit.js';

const KEY = 'inventory-value';
const MARKET_KEY = 'inventory-market-value';
const COLLAPSE_KEY = 'inventory-value-collapsed';
const CARD_ID = 'rs-inventory-value';
const STYLE_ID = 'rs-inventory-value-css';
const COINS_ID = 1;
export const DIFF_RATIO = 2;

export const ITEM_TYPE_GROUPS = { 1: 'Materials', 2: 'Equipment', 3: 'Consumables', 4: 'Misc', 5: 'Eggs' };
const groupName = type => ITEM_TYPE_GROUPS[type] || 'Other';

// 'market' when the market pays >= ratio x NPC, 'npc' when NPC pays >= ratio x market, else null.
export function sellHint(npc, market, ratio = DIFF_RATIO) {
    if (!(market > 0)) return null;
    if (!(npc > 0)) return 'market';
    if (market >= ratio * npc) return 'market';
    if (npc >= ratio * market) return 'npc';
    return null;
}

// Pure. user: getUser().user; itemsById: data.items.byId; marketPriceOf(id) -> {price, time} | null.
// Returns {coins, groups: [{type, name, npcTotal, marketTotal, bestTotal, count, items: [...]}], npcTotal,
//          marketTotal, bestTotal, marketPriced, unpriced, unknown, marketTime}
// marketTotal values every stack at its market price where one is known, else at NPC; bestTotal takes the
// higher of the two per stack. With useMarket false both equal npcTotal.
export function inventoryValue(user, { itemsById = {}, marketPriceOf = () => null, useMarket = true, ratio = DIFF_RATIO } = {}) {
    const inv = user?.inventory || {};
    const groups = new Map();
    let unknown = 0, unpriced = 0, marketPriced = 0, marketTime = 0;
    let coins = Number.isFinite(+user?.coins) && user?.coins != null ? +user.coins : 0;
    const coinsFromInventory = user?.coins == null;

    for (const [key, entry] of Object.entries(inv)) {
        const id = +(entry?.id ?? key);
        const amount = +(entry?.amount ?? 0) || 0;
        if (amount <= 0) continue;
        if (id === COINS_ID) { if (coinsFromInventory) coins += amount; continue; }
        const item = itemsById[id];
        if (!item) { unknown++; continue; }
        const npcUnit = npcPrice(item);
        let marketUnit = null, mTime = 0;
        if (useMarket && isTradeable(item)) {
            const m = marketPriceOf(id);
            if (m && m.price > 0) { marketUnit = m.price; mTime = m.time || 0; }
        }
        if (npcUnit == null && marketUnit == null) unpriced++;
        if (marketUnit != null) {
            marketPriced++;
            if (mTime && (!marketTime || mTime < marketTime)) marketTime = mTime;
        }
        const npcTotal = (npcUnit || 0) * amount;
        const marketTotal = marketUnit != null ? marketUnit * amount : npcTotal;
        const bestTotal = Math.max(npcTotal, marketUnit != null ? marketUnit * amount : 0);
        const row = {
            id, name: item.name, image: item.image, amount,
            npcUnit, npcTotal,
            marketUnit, marketValue: marketUnit != null ? marketUnit * amount : null,
            bestTotal,
            hint: useMarket ? sellHint(npcUnit, marketUnit, ratio) : null,
            untradeable: !isTradeable(item),
        };
        row.sortValue = useMarket ? bestTotal : npcTotal;
        const type = item.type ?? 0;
        if (!groups.has(type)) groups.set(type, { type, name: groupName(type), npcTotal: 0, marketTotal: 0, bestTotal: 0, count: 0, items: [] });
        const g = groups.get(type);
        g.items.push(row);
        g.count++;
        g.npcTotal += npcTotal;
        g.marketTotal += marketTotal;
        g.bestTotal += bestTotal;
    }

    const list = [...groups.values()];
    for (const g of list) {
        if (!useMarket) { g.marketTotal = g.npcTotal; g.bestTotal = g.npcTotal; }
        g.items.sort((a, b) => b.sortValue - a.sortValue || a.name.localeCompare(b.name));
        g.sortValue = useMarket ? g.bestTotal : g.npcTotal;
    }
    list.sort((a, b) => b.sortValue - a.sortValue || a.name.localeCompare(b.name));
    const sum = k => list.reduce((s, g) => s + g[k], 0);
    return {
        coins, groups: list,
        npcTotal: sum('npcTotal'), marketTotal: sum('marketTotal'), bestTotal: sum('bestTotal'),
        marketPriced, unpriced, unknown, marketTime, useMarket,
    };
}

// ─── DOM ──────────────────────────────────────────────────

const CSS = `
#${CARD_ID} {
    background-color: #0d2234;
    box-shadow: 0 6px 12px -6px #0006;
    border-radius: 4px;
    margin-top: var(--gap, 16px);
    overflow: hidden;
    min-width: 0;
    max-width: 100%;
}
#${CARD_ID} .rs-iv-header {
    display: flex; align-items: center; gap: var(--margin, 12px);
    padding: 12px var(--gap, 16px); cursor: pointer; user-select: none;
}
#${CARD_ID} .rs-iv-header .rs-iv-title { font-weight: 600; letter-spacing: .25px; flex: 1; }
#${CARD_ID} .rs-iv-header .rs-iv-headval { color: #fff; font-weight: 600; }
#${CARD_ID} .rs-iv-caret { color: #aaa; width: 12px; text-align: center; transition: transform .15s; }
#${CARD_ID} .rs-iv-open > .rs-iv-caret, #${CARD_ID} .rs-iv-header.rs-iv-open .rs-iv-caret { transform: rotate(90deg); }
#${CARD_ID} .rs-iv-row {
    display: flex; align-items: center; gap: var(--margin, 12px);
    border-top: 1px solid #263849; padding: 8px var(--gap, 16px); min-height: 32px;
}
/* min-width: 0 lets long item names shrink (ellipsis) instead of widening the whole inventory page on phones. */
#${CARD_ID} .rs-iv-row .rs-iv-label { flex: 1; min-width: 0; color: #aaa; }
#${CARD_ID} .rs-iv-row .rs-iv-img, #${CARD_ID} .rs-iv-row .rs-iv-tag, #${CARD_ID} .rs-iv-row .rs-iv-val { flex: none; }
#${CARD_ID} .rs-iv-row .rs-iv-val { white-space: nowrap; text-align: right; min-width: 64px; }
#${CARD_ID} .rs-iv-row .rs-iv-val small { color: #aaa; }
#${CARD_ID} .rs-iv-group { cursor: pointer; user-select: none; background-color: #0000001a; }
#${CARD_ID} .rs-iv-group .rs-iv-label { color: #fff; font-weight: 600; }
#${CARD_ID} .rs-iv-group .rs-iv-label span { color: #aaa; font-weight: 400; }
#${CARD_ID} .rs-iv-item .rs-iv-img { width: 24px; height: 24px; display: flex; align-items: center; justify-content: center; }
#${CARD_ID} .rs-iv-item .rs-iv-img img { max-width: 24px; max-height: 24px; }
#${CARD_ID} .rs-iv-item .rs-iv-label { color: #ddd; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${CARD_ID} .rs-iv-item .rs-iv-label span { color: #aaa; }
#${CARD_ID} .rs-iv-item.rs-iv-hint-market { background-color: rgba(83,189,115,0.08); }
#${CARD_ID} .rs-iv-item.rs-iv-hint-npc { background-color: rgba(101,170,219,0.08); }
#${CARD_ID} .rs-iv-tag { font-size: 0.75em; padding: 1px 6px; border-radius: 4px; white-space: nowrap; }
#${CARD_ID} .rs-iv-tag-market { color: #53bd73; background: rgba(83,189,115,0.15); }
#${CARD_ID} .rs-iv-tag-npc { color: #65aadb; background: rgba(101,170,219,0.15); }
#${CARD_ID} .rs-iv-colhead { color: #aaa; font-size: 0.8em; }
#${CARD_ID} .rs-iv-note { color: #aaa; font-size: 0.8em; line-height: 1.35; }
#${CARD_ID} .rs-iv-best { color: #fff; }
@media (max-width: 600px) {
    #${CARD_ID} .rs-iv-row { gap: 8px; padding: 8px 10px; }
    #${CARD_ID} .rs-iv-row .rs-iv-val { min-width: 0; }
    /* The row colour still marks where a stack sells better. */
    #${CARD_ID} .rs-iv-item .rs-iv-tag { display: none; }
}
`;

function collapsedState() {
    const s = settings.get(COLLAPSE_KEY, null);
    return s && typeof s === 'object' ? s : { card: false, groups: {} };
}

function saveCollapsed(state) {
    settings.set(COLLAPSE_KEY, state);
}

function marketPriceOf(id) {
    try { return getMarketPrice(id); } catch (e) { return null; }
}

const coinImg = '<img src="/assets/misc/coin.png" style="width:14px;height:14px;vertical-align:-2px;margin-left:3px" alt="">';
const fmt = n => `${shortNumber(n)}${coinImg}`;

function itemRow(r, useMarket) {
    const npc = r.npcUnit != null ? fmt(r.npcTotal) : '<small>—</small>';
    const npcTitle = r.npcUnit != null ? `NPC: ${r.npcUnit.toLocaleString()} each` : 'No NPC price';
    let market = '';
    if (useMarket) {
        const mTitle = r.untradeable ? 'Untradeable' : r.marketUnit != null ? `Market: ${r.marketUnit.toLocaleString()} each (lowest listing)` : 'No market price from your last market visit';
        market = `<div class="rs-iv-val" title="${escapeHtml(mTitle)}">${r.marketUnit != null ? fmt(r.marketValue) : '<small>—</small>'}</div>`;
    }
    const tag = r.hint === 'market' ? '<span class="rs-iv-tag rs-iv-tag-market" title="Market price is at least 2× the NPC price">sell on market</span>'
        : r.hint === 'npc' ? '<span class="rs-iv-tag rs-iv-tag-npc" title="NPC price is at least 2× the market price">sell to NPC</span>' : '';
    return `
        <div class="rs-iv-row rs-iv-item${r.hint ? ' rs-iv-hint-' + r.hint : ''}">
            <div class="rs-iv-img">${r.image ? `<img src="/assets/${escapeHtml(r.image)}" alt="">` : ''}</div>
            <div class="rs-iv-label">${escapeHtml(r.name)} <span>× ${r.amount.toLocaleString()}</span></div>
            ${tag}
            <div class="rs-iv-val" title="${escapeHtml(npcTitle)}">${npc}</div>
            ${market}
        </div>`;
}

export function renderCard(v, collapsed, now = Date.now()) {
    const useMarket = v.useMarket;
    const headTotal = v.coins + (useMarket ? v.bestTotal : v.npcTotal);
    const cardOpen = !collapsed.card;
    const parts = [];
    parts.push(`
        <div class="rs-iv-header${cardOpen ? ' rs-iv-open' : ''}" data-rs-iv="card">
            <span class="rs-iv-caret">▸</span>
            <div class="rs-iv-title">Inventory Value</div>
            <div class="rs-iv-headval" title="Coins + items${useMarket ? ' (each stack at the better of market and NPC)' : ' (NPC prices)'}">${fmt(headTotal)}</div>
        </div>`);
    if (cardOpen) {
        parts.push(`<div class="rs-iv-row"><div class="rs-iv-label">Coins</div><div class="rs-iv-val">${fmt(v.coins)}</div></div>`);
        parts.push(`<div class="rs-iv-row"><div class="rs-iv-label">Items at NPC prices</div><div class="rs-iv-val">${fmt(v.npcTotal)}</div></div>`);
        if (useMarket) {
            const age = v.marketTime ? `, ${formatAge(v.marketTime, now)} old` : '';
            parts.push(`<div class="rs-iv-row"><div class="rs-iv-label">Items at market prices <small>(NPC where none${age})</small></div><div class="rs-iv-val">${fmt(v.marketTotal)}</div></div>`);
            parts.push(`<div class="rs-iv-row"><div class="rs-iv-label">Items, each sold where it pays more</div><div class="rs-iv-val rs-iv-best">${fmt(v.bestTotal)}</div></div>`);
            if (!v.marketPriced) parts.push('<div class="rs-iv-row"><div class="rs-iv-note">No market prices yet: open the Market once to load them.</div></div>');
        }
        if (v.groups.length) {
            parts.push(`<div class="rs-iv-row"><div class="rs-iv-label rs-iv-colhead">Item</div><div class="rs-iv-val rs-iv-colhead">NPC</div>${useMarket ? '<div class="rs-iv-val rs-iv-colhead">Market</div>' : ''}</div>`);
        }
        for (const g of v.groups) {
            const open = collapsed.groups?.[g.type] === false;
            const gVal = useMarket ? `<div class="rs-iv-val">${fmt(g.npcTotal)}</div><div class="rs-iv-val">${fmt(g.marketTotal)}</div>` : `<div class="rs-iv-val">${fmt(g.npcTotal)}</div>`;
            parts.push(`
                <div class="rs-iv-row rs-iv-group${open ? ' rs-iv-open' : ''}" data-rs-iv="group" data-type="${g.type}">
                    <span class="rs-iv-caret">▸</span>
                    <div class="rs-iv-label">${escapeHtml(g.name)} <span>(${g.count})</span></div>
                    ${gVal}
                </div>`);
            if (open) for (const r of g.items) parts.push(itemRow(r, useMarket));
        }
        if (v.unknown || v.unpriced) {
            const bits = [];
            if (v.unpriced) bits.push(`${v.unpriced} without any price`);
            if (v.unknown) bits.push(`${v.unknown} unknown to the game data`);
            parts.push(`<div class="rs-iv-row"><div class="rs-iv-note">Not counted: ${bits.join(', ')}.</div></div>`);
        }
        if (useMarket) parts.push('<div class="rs-iv-row"><div class="rs-iv-note">Market values use the lowest sell listing from your last market visit; they can be outdated or incomplete.</div></div>');
    }
    return parts.join('');
}

let lastSig = '';

function cleanup() {
    document.getElementById(CARD_ID)?.remove();
    lastSig = '';
}

function onCardClick(e) {
    const el = e.target.closest('[data-rs-iv]');
    if (!el) return;
    const state = collapsedState();
    if (el.dataset.rsIv === 'card') state.card = !state.card;
    else {
        state.groups = state.groups || {};
        const t = el.dataset.type;
        state.groups[t] = state.groups[t] === false; // default collapsed
    }
    saveCollapsed(state);
    lastSig = '';
    apply();
}

function apply() {
    const user = getCachedUser()?.user;
    if (!user || !data.items) return;
    const group = document.querySelector('inventory-page .groups > .group');
    if (!group) return;
    const useMarket = settings.getOnDefault(MARKET_KEY);
    // A few hundred stacks at most: cheap enough to recompute every tick; the DOM is only touched on change.
    const value = inventoryValue(user, { itemsById: data.items.byId, marketPriceOf, useMarket });
    const collapsed = collapsedState();
    const html = renderCard(value, collapsed);
    let card = document.getElementById(CARD_ID);
    if (card && card.parentElement !== group) { card.remove(); card = null; }
    if (!card) {
        card = document.createElement('div');
        card.id = CARD_ID;
        card.addEventListener('click', onCardClick);
        lastSig = '';
    }
    // Below the game's items card, so the items stay at the top of the page.
    if (group.lastElementChild !== card) group.append(card);
    if (lastSig === html) return;
    card.innerHTML = html;
    lastSig = html;
}

export function initInventoryValue() {
    injectCssOnce(STYLE_ID, CSS);
    pageLoop({ pageType: 'inventory', tag: 'inventory-page', enabled: () => settings.getOnDefault(KEY), apply, cleanup });
}
