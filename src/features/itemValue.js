// Item value helpers for the loot summary and upgrade-cost cards.
//
// Value of an item: the lowest sell listing seen the last time the market was
// opened (getMarketPrice, <= 24 h old), else the NPC sell price. Untradeable
// items only have the NPC price. Every value keeps where it came from and,
// for market prices, when the price was seen, so the cards can label it.
import { getMarketPrice } from '../game/marketReader.js';

export function itemValue(item, lookup = getMarketPrice) {
    const npc = item?.attributes?.SELL_PRICE || 0;
    if (item && !item.attributes?.UNTRADEABLE) {
        const m = lookup(item.id);
        if (m?.price > 0) return { price: m.price, source: 'market', time: m.time || null };
    }
    return { price: npc, source: npc > 0 ? 'npc' : 'none', time: null };
}

// Sum of amount x price over [{ itemId, amount }]. Returns the total, how
// many lines used each price source and the oldest market price time.
export function valueOfLines(lines, itemsById, lookup = getMarketPrice) {
    const out = { total: 0, market: 0, npc: 0, none: 0, oldest: null, lines: [] };
    for (const l of lines || []) {
        const amount = +l.amount || 0;
        if (!(amount > 0)) continue;
        const item = itemsById?.[l.itemId];
        const v = itemValue(item, lookup);
        const value = amount * v.price;
        out.total += value;
        out[v.source] += 1;
        if (v.source === 'market' && v.time && (out.oldest === null || v.time < out.oldest)) out.oldest = v.time;
        out.lines.push({ itemId: l.itemId, amount, price: v.price, source: v.source, time: v.time, value });
    }
    return out;
}

// "5m", "2h", "1d" (age of a price snapshot).
export function formatAge(ms) {
    if (!(ms >= 0)) return '';
    const m = Math.floor(ms / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m old`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h old`;
    return `${Math.floor(h / 24)}d old`;
}

// Label for a valueOfLines() result: "market · 2h old", "NPC",
// "market + NPC · 2h old", "no price".
export function sourceLabel(v, now = Date.now()) {
    if (!v) return '';
    const parts = [];
    if (v.market) parts.push('market');
    if (v.npc) parts.push('NPC');
    if (!parts.length) return 'no price';
    let label = parts.join(' + ');
    if (v.market && v.oldest) label += ` · ${formatAge(now - v.oldest)}`;
    return label;
}

// Compact gold number: 950, 12,345, 123K, 1.23M, 4.5B.
export function formatGold(n) {
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (a >= 1e9) return sign + trim(a / 1e9, a >= 1e11 ? 0 : a >= 1e10 ? 1 : 2) + 'B';
    if (a >= 1e6) return sign + trim(a / 1e6, a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2) + 'M';
    if (a >= 1e5) return sign + trim(a / 1e3, 0) + 'K';
    return sign + Math.round(a).toLocaleString('en-US');
}

function trim(x, digits) {
    const t = x.toFixed(digits);
    return digits > 0 ? t.replace(/\.?0+$/, '') : t;
}

export function formatCount(n) {
    if (!Number.isFinite(n)) return '—';
    return Math.round(n).toLocaleString('en-US');
}

export function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
