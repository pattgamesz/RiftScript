// Attunement panel: on the Attunement page, a card after the game's Stats card with, per region slot, the trigger
// chance, the attuned crafts per hour / day, what a day of crafts needs (tribute, materials) and yields, valued at
// market price (fallback NPC price). Read-only, from the cached player data. Mechanics: attunementMath.js (client v1.7.1a).
import * as events from '../core/events.js';
import { getCachedUser } from '../core/userCache.js';
import { escapeHtml } from '../core/util.js';
import { data } from '../game/data.js';
import { getMarketPrice } from '../game/marketReader.js';
import { formatCountdown, BASE_CHANCE } from './attunementMath.js';
import { userOf, slotDefs, slotReport, currentEfficiency } from './attunementData.js';

const CARD_ID = 'rs-attunement-panel';
const STYLE_ID = 'rs-attunement-panel-css';
const HOURS = 24;

// ─── pure helpers (tested) ────────────────────────────────────────────────

// Value of one item: market price (≤ 24 h old) or the NPC sell price. -> { price, source: 'market'|'npc'|null, time }
export function itemValue(itemId, { market = getMarketPrice, items = data.items } = {}) {
    const m = market(itemId);
    if (m && m.price > 0) return { price: m.price, source: 'market', time: m.time };
    const npc = items?.byId?.[itemId]?.attributes?.SELL_PRICE;
    return npc > 0 ? { price: npc, source: 'npc', time: null } : { price: 0, source: null, time: null };
}

export function ageLabel(time, now = Date.now()) {
    if (!time) return '';
    const min = Math.max(0, Math.round((now - time) / 60_000));
    if (min < 60) return `${min}m ago`;
    return `${Math.round(min / 60)}h ago`;
}

// One day of a slot in coins: yield - materials - tribute (1 tribute = 1 coin of NPC value, see TRIBUTE_NOTE).
export function slotDayValue(report, valueOf) {
    if (!report?.craftsPerDay) return null;
    const yieldV = report.yieldItem != null ? valueOf(report.yieldItem).price * report.yieldPerDay : 0;
    const matV = report.needs.reduce((s, n) => s + valueOf(n.itemId).price * n.perDay, 0);
    const tribute = report.tributePerDay || 0;
    return { yield: yieldV, materials: matV, tribute, net: yieldV - matV - tribute };
}

export function fmt(n) {
    if (!Number.isFinite(n)) return '–';
    const a = Math.abs(n);
    if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
    if (a >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
    if (a >= 100) return Math.round(n).toLocaleString('en-US');
    if (a >= 10) return n.toFixed(1).replace(/\.0$/, '');
    return n.toFixed(2).replace(/\.?0+$/, '') || '0';
}

// ─── render ───────────────────────────────────────────────────────────────

// Tribute is made from region items at their NPC price (client qc(): tribute per item = item price, x25 runes and
// legendaries), so a point of tribute costs one coin of NPC value.
const TRIBUTE_NOTE = '1 tribute = 1 coin: the game turns an item into tribute at its NPC price';

const img = (src, cls = 'rs-att-img') => (src ? `<img class="${cls}" src="/assets/${escapeHtml(src)}" alt="">` : '<span class="rs-att-img"></span>');
const itemName = id => data.items?.byId?.[id]?.name || `#${id}`;
const itemImage = id => data.items?.byId?.[id]?.image;
const lasts = sec => (Number.isFinite(sec) ? formatCountdown(sec) : '–');

function priceTag(v, now) {
    if (v.source === 'market') return `<span class="rs-att-src">market ${ageLabel(v.time, now)}</span>`;
    if (v.source === 'npc') return '<span class="rs-att-src">NPC</span>';
    return '<span class="rs-att-src">no price</span>';
}

function slotHtml(r, now) {
    const s = r.slot;
    const chanceParts = `${BASE_CHANCE}% base + ${fmt(r.chance - BASE_CHANCE)}% upgrades`;
    const head = `<div class="rs-att-row rs-att-slot">${img(s.image)}<div class="rs-att-col"><div class="rs-att-name">${escapeHtml(s.name)}</div>`;
    if (!r.unlocked) return `${head}<div class="rs-att-sub">Locked</div></div><div class="rs-att-val">${fmt(r.chance)}%</div></div>`;
    if (r.empty) return `${head}<div class="rs-att-sub">Empty · ${chanceParts}</div></div><div class="rs-att-val">${fmt(r.chance)}%</div></div>`;
    const actionName = r.action?.name || `action ${r.actionId}`;
    const skillName = data.skills?.byId?.[r.skillId]?.displayName || '';
    const status = r.stopped ? '<span class="rs-att-bad">Stopped</span> · ' : '';
    let html = `${head}<div class="rs-att-sub">${status}${escapeHtml(actionName)}${skillName ? ' · ' + escapeHtml(skillName) : ''} · ${chanceParts}</div></div>`
        + `<div class="rs-att-val" title="Trigger chance per completed action">${fmt(r.chance)}%</div></div>`;
    if (!r.action) return html;

    const approx = '≈ '; // efficiency is only partly known (see the info row)
    html += `<div class="rs-att-row"><div class="rs-att-col"><div>Crafts</div><div class="rs-att-sub">every ${r.tier + 1} held seconds (tier ${r.tier} + 1)</div></div>`
        + `<div class="rs-att-val">${approx}${fmt(r.craftsPerHour)} / h · ${fmt(r.craftsPerDay)} / day</div></div>`;

    const valueOf = id => itemValue(id);
    // Needs per day.
    const tributeLasts = r.tributePerCraft > 0 ? (Math.floor(r.tributeHave / r.tributePerCraft) / r.craftsPerHour) * 3600 : Infinity;
    html += `<div class="rs-att-row">${img('misc/attunement.png')}<div class="rs-att-col"><div>Tribute${r.limit === 'tribute' ? ' <span class="rs-att-bad">first to run out</span>' : ''}</div>`
        + `<div class="rs-att-sub">${r.tributeKnown ? `${fmt(r.tributePerCraft)} per craft · have ${fmt(r.tributeHave)} · lasts ${lasts(tributeLasts)}` : 'cost unknown for this action'}</div></div>`
        + `<div class="rs-att-val"><span class="rs-att-bad">−${fmt(r.tributePerDay)}</span> / day<div class="rs-att-src" title="${TRIBUTE_NOTE}">≈ ${fmt(r.tributePerDay)} coins</div></div></div>`;
    for (const n of r.needs) {
        const v = valueOf(n.itemId);
        const nLasts = n.amount > 0 ? (Math.floor(n.have / n.amount) / r.craftsPerHour) * 3600 : Infinity;
        html += `<div class="rs-att-row">${img(itemImage(n.itemId))}<div class="rs-att-col"><div>${escapeHtml(itemName(n.itemId))}${r.limit === n.key ? ' <span class="rs-att-bad">first to run out</span>' : ''}</div>`
            + `<div class="rs-att-sub">${fmt(n.amount)} per craft · have ${fmt(n.have)} · lasts ${lasts(nLasts)}</div></div>`
            + `<div class="rs-att-val"><span class="rs-att-bad">−${fmt(n.perDay)}</span> / day<div>${fmt(v.price * n.perDay)} coins ${priceTag(v, now)}</div></div></div>`;
    }
    // Yield per day.
    if (r.yieldItem != null) {
        const v = valueOf(r.yieldItem);
        html += `<div class="rs-att-row">${img(itemImage(r.yieldItem))}<div class="rs-att-col"><div>${escapeHtml(itemName(r.yieldItem))}</div><div class="rs-att-sub">1 per craft</div></div>`
            + `<div class="rs-att-val"><span class="rs-att-good">+${fmt(r.yieldPerDay)}</span> / day<div>${fmt(v.price * r.yieldPerDay)} coins ${priceTag(v, now)}</div></div></div>`;
    }
    const day = slotDayValue(r, valueOf);
    if (day) {
        html += `<div class="rs-att-row"><div class="rs-att-col"><div>Net per day</div><div class="rs-att-sub">loot − materials − tribute · plus ${fmt(r.chance)}% of every action's XP as ${escapeHtml(skillName || 'skill')} XP</div></div>`
            + `<div class="rs-att-val ${day.net >= 0 ? 'rs-att-good' : 'rs-att-bad'}">${approx}${day.net >= 0 ? '+' : ''}${fmt(day.net)} coins</div></div>`;
    }
    html += `<div class="rs-att-row"><div class="rs-att-col"><div>Runs out in</div><div class="rs-att-sub">while an action runs · the slot then stops</div></div><div class="rs-att-val">${approx}${lasts(r.runoutSeconds)}</div></div>`;
    if (r.attId != null) {
        const p = r.passive;
        html += `<div class="rs-att-row">${img('items/attunement-shard.png')}<div class="rs-att-col"><div>Shards</div><div class="rs-att-sub">drop chance is rolled by the server</div></div>`
            + `<div class="rs-att-val">${fmt(r.shards || 0)}${p ? `<div class="rs-att-good">${escapeHtml(p.name)} ${p.level + 1} affordable (${p.cost})</div>` : ''}</div></div>`;
    }
    return html;
}

export function panelHtml(user, now = Date.now()) {
    const eff = currentEfficiency(data, user);
    const effValue = eff ? eff.value : 0;
    const slots = slotDefs(data).map(s => slotReport(data, user, s, { efficiency: effValue, hours: HOURS }));
    const effNote = eff
        ? `Rates per hour of play. Every efficiency repeat rolls the slots too; counted: ${fmt(effValue)}% efficiency (${eff.level} levels × 0.25${eff.ring ? ` + ring ${fmt(eff.ring)}%` : ''}). Runes, traits, guild, marks and passives add more (≈).`
        : 'No action running: slots only roll on completed actions. Rates shown without efficiency (≈).';
    return `<div class="rs-att-header"><div class="rs-att-title">Attunement Yield</div><div class="rs-att-tag">RiftScript</div></div>`
        + slots.map(r => `<div class="rs-att-block">${slotHtml(r, now)}</div>`).join('')
        + `<div class="rs-att-info">${escapeHtml(effNote)} A day = ${HOURS} h of play.</div>`;
}

// ─── DOM ──────────────────────────────────────────────────────────────────

const CSS = `
#${CARD_ID} { background-color: #0d2234; box-shadow: 0 6px 12px -6px #0006; border-radius: 4px; margin-top: var(--gap, 12px); color: #fff; }
#${CARD_ID} .rs-att-header { display: flex; align-items: center; padding: 12px var(--gap, 12px); }
#${CARD_ID} .rs-att-title { font-weight: 600; letter-spacing: .25px; }
#${CARD_ID} .rs-att-tag { margin-left: auto; color: #aaa; font-size: .75rem; }
#${CARD_ID} .rs-att-block { border-top: 1px solid #263849; }
#${CARD_ID} .rs-att-block + .rs-att-block { border-top: 4px solid #263849; }
#${CARD_ID} .rs-att-row { display: flex; align-items: center; gap: var(--margin, 8px); padding: 10px var(--gap, 12px); border-top: 1px solid #263849; min-height: 48px; box-sizing: border-box; }
#${CARD_ID} .rs-att-block > .rs-att-row:first-child { border-top: none; }
#${CARD_ID} .rs-att-slot .rs-att-name { font-weight: 600; letter-spacing: .25px; }
#${CARD_ID} .rs-att-img { width: 32px; min-width: 32px; height: 32px; object-fit: contain; display: inline-block; }
#${CARD_ID} .rs-att-col { flex: 1; overflow: hidden; }
#${CARD_ID} .rs-att-sub { color: #aaa; font-size: .875rem; }
#${CARD_ID} .rs-att-val { margin-left: auto; text-align: right; white-space: nowrap; }
#${CARD_ID} .rs-att-src { color: #aaa; font-size: .75rem; }
#${CARD_ID} .rs-att-good { color: #53bd73; }
#${CARD_ID} .rs-att-bad { color: #db6565; }
#${CARD_ID} .rs-att-info { color: #aaa; font-size: .875rem; padding: 12px var(--gap, 12px); border-top: 1px solid #263849; }
`;

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
}

// The game's Stats card (client v1.7.1a attunement-page: .card > .header > .name "Stats", rows "<Region> Attunement Chance").
export function findStatsCard(root) {
    for (const card of root.querySelectorAll('attunement-page .card')) {
        const name = card.querySelector(':scope > .header > .name');
        if (name && name.textContent.trim() === 'Stats' && /Attunement Chance/.test(card.textContent)) return card;
    }
    return null;
}

let poll = null;
let lastSig = null;
let lastRenderAt = 0;

function onAttunementPage() {
    const p = events.last('page');
    return p?.type === 'attunement' || /^\/attunement/.test(location.pathname);
}

// One pass: place the card right after the Stats card and refresh its content when the data changed (or every 30 s).
export function syncPanel(root = document, now = Date.now()) {
    const stats = findStatsCard(root);
    const existing = root.getElementById ? root.getElementById(CARD_ID) : root.querySelector(`#${CARD_ID}`);
    if (!stats) { return false; }
    const user = userOf(getCachedUser());
    if (!user || !data.ready) { existing?.remove(); return false; }
    let card = existing;
    if (!card) {
        card = document.createElement('div');
        card.id = CARD_ID;
        lastSig = null;
    }
    if (stats.nextElementSibling !== card) stats.after(card);
    const sig = getCachedUser();
    if (sig !== lastSig || now - lastRenderAt > 30_000 || !card.firstChild) {
        card.innerHTML = panelHtml(user, now);
        lastSig = sig;
        lastRenderAt = now;
    }
    return true;
}

function stop() {
    if (poll) clearInterval(poll);
    poll = null;
    document.getElementById(CARD_ID)?.remove();
}

function start() {
    ensureStyle();
    if (poll) return;
    const run = () => {
        if (document.hidden) return;
        if (!onAttunementPage()) { stop(); return; }
        try { syncPanel(); } catch (e) { console.warn('[RiftScript] attunement panel:', e); }
    };
    poll = setInterval(run, 500);
    run();
}

export function initAttunementPanel() {
    events.on('page', p => { if (p?.type === 'attunement') start(); else stop(); });
    events.on('user-data', () => { lastSig = null; });
}
