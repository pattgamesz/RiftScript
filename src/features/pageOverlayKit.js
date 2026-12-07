// Small shared helpers for the read-only page overlays (mastery %, trait %,
// inventory value): number / age formatting, item prices, one-time CSS
// injection and a page-scoped re-inject loop.
//
// Nothing here talks to the game: prices come from the game data (NPC) and
// from the market snapshot of the player's last market visit.
import * as events from '../core/events.js';

// ─── Formatting ───────────────────────────────────────────

// 1234 -> "1.23K", 12_345_678 -> "12.3M" (3 significant digits, like the game's shortNumber pipe).
export function shortNumber(n) {
    if (!Number.isFinite(n)) return '—';
    const sign = n < 0 ? '-' : '';
    const a = Math.abs(n);
    const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    for (const [v, s] of units) {
        if (a >= v) {
            const x = a / v;
            const digits = x >= 100 ? 0 : x >= 10 ? 1 : 2;
            return sign + trimZeros(x.toFixed(digits)) + s;
        }
    }
    return sign + (a >= 100 ? Math.round(a).toString() : trimZeros(a.toFixed(a >= 10 ? 1 : 2)));
}

function trimZeros(s) {
    return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

// Age of a timestamp: "just now", "12m", "3h", "2d".
export function formatAge(time, now = Date.now()) {
    if (!time) return '';
    const sec = Math.max(0, (now - time) / 1000);
    if (sec < 60) return 'just now';
    if (sec < 3600) return `${Math.floor(sec / 60)}m`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
    return `${Math.floor(sec / 86400)}d`;
}

// Floors to `digits` decimals so 99.96 % never shows as 100 %.
export function floorPercent(p, digits = 1) {
    const f = Math.pow(10, digits);
    return Math.floor(p * f + 1e-9) / f;
}

export function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ─── Prices ───────────────────────────────────────────────

// NPC sell price per unit (game data `price`, shown as "Each" in the game's
// sell dialog), or null.
export function npcPrice(item) {
    const p = item?.attributes?.SELL_PRICE;
    return Number.isFinite(p) && p > 0 ? p : null;
}

export function isTradeable(item) {
    return !!item && !item.attributes?.UNTRADEABLE;
}

// Price used to value / buy an item: the market's lowest sell listing when
// known (and tradeable), else the NPC price. `marketPriceOf(id)` -> {price, time} | null.
// Returns {price, source: 'market' | 'npc', time} or null when neither exists.
export function bestKnownPrice(item, marketPriceOf) {
    if (!item) return null;
    if (isTradeable(item) && marketPriceOf) {
        const m = marketPriceOf(item.id);
        if (m && m.price > 0) return { price: m.price, source: 'market', time: m.time || 0 };
    }
    const npc = npcPrice(item);
    return npc != null ? { price: npc, source: 'npc', time: 0 } : null;
}

// ─── DOM plumbing ─────────────────────────────────────────

export function injectCssOnce(id, css) {
    if (typeof document === 'undefined' || document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = css;
    document.head.appendChild(style);
}

// Runs `apply()` every `ms` while the page `pageType` (route segment) is open
// and `enabled()` holds, so injected nodes come back after Angular re-renders.
// `apply` must be idempotent and cheap. Calls `cleanup()` when the page is
// left or the feature is switched off. Returns {refresh} to force a run now.
export function pageLoop({ pageType, tag, enabled, apply, cleanup, ms = 500 }) {
    let timer = null;
    let onPage = false;

    const tick = () => {
        if (typeof document !== 'undefined' && document.hidden) return;
        const present = !tag || document.querySelector(tag);
        if (!enabled()) { cleanup(); return; }
        if (!present) return;
        try { apply(); } catch (e) { console.error('[RiftScript]', pageType, e); }
    };
    const start = () => {
        if (timer) return;
        timer = setInterval(tick, ms);
        tick();
    };
    const stop = () => {
        if (timer) clearInterval(timer);
        timer = null;
        cleanup();
    };

    events.on('page', p => {
        onPage = p?.type === pageType;
        if (onPage) start(); else stop();
    });
    events.on('user-data', () => { if (onPage) tick(); });

    return { refresh: () => { if (onPage) tick(); } };
}
