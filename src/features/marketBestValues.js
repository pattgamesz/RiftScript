// Best values across the whole market, for the market panel's Filter tab.
//
// The game downloads every listing in one getMarketItems answer but only
// renders the first 250 rows of a search. The Best-deal / tribute filters in
// marketFilter.js rank those rendered rows; this module ranks ALL sell
// listings from that same answer (marketReader's capture, no request of our
// own) by the same per-unit measure and lists the cheapest ones.
//
// Read-only: picking an entry only types that item's name into the game's
// search box (through the callback marketFilter passes in).
import * as settings from '../core/settings.js';
import { data } from '../game/data.js';
import { getCapturedListings } from '../game/marketReader.js';
import { getCachedUser } from '../core/userCache.js';
import { isRiftMember, getMemberInfo } from '../core/riftMembers.js';
import { formatNumber, escapeHtml, escapeAttr, MOBILE_BREAKPOINT, pollWhileVisible } from '../core/util.js';
import { injectCssOnce } from './pageOverlayKit.js';

export const BEST_VALUES_SETTING = 'marketBestValues';
export const FILTER_QUESTS_SETTING = 'marketFilterGuildQuests';

const LIMIT = 10;
const MOBILE_LIMIT = 5;

// ─── Ranking (pure) ─────────────────────────────────────────

function sameName(a, b) {
    return !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

// Ranks sell listings by a valuator's per-unit measure (lowest = best).
//
//   listings:  normalized market listings {item, amount, price, type, seller}
//   valuator:  { match(item) -> bool, evaluate(item, listing) -> {sortValue, ratioChip, valueChip} | null }
//   itemsById: item lookup (data.items.byId)
//   ownName:   the player's display name; their own listings are skipped
//
// Only SELL listings with a price and an amount count (orders are ignored).
// Ties on the per-unit value: the larger listing first, then the lower
// price, then item name and seller (so the order is stable).
//
// Returns { rows: [{ listing, item, value, ev }], matched } where `matched`
// is how many listings had a value in this category.
export function rankBestValues(listings, { valuator, itemsById, ownName = null, limit = LIMIT } = {}) {
    if (!valuator || !Array.isArray(listings) || !itemsById) return { rows: [], matched: 0 };
    const all = [];
    for (const l of listings) {
        if (!l || l.type !== 'SELL') continue;
        if (!(l.price > 0) || !(l.amount > 0)) continue;
        if (ownName && sameName(l.seller, ownName)) continue;
        const item = itemsById[l.item];
        if (!item || !valuator.match(item)) continue;
        const ev = valuator.evaluate(item, l);
        if (!ev || !Number.isFinite(ev.sortValue)) continue;
        all.push({ listing: l, item, value: ev.sortValue, ev });
    }
    all.sort(compareRows);
    return { rows: limit > 0 ? all.slice(0, limit) : all, matched: all.length };
}

function compareRows(a, b) {
    return (a.value - b.value)
        || (b.listing.amount - a.listing.amount)
        || (a.listing.price - b.listing.price)
        || String(a.item.name).localeCompare(String(b.item.name))
        || String(a.listing.seller || '').localeCompare(String(b.listing.seller || ''));
}

// Lowest per-unit value of each valuator in one pass over the listings.
// `entries` is [{ key, valuator }]; returns { [key]: row | undefined }.
export function cheapestPerValuator(listings, entries, { itemsById, ownName = null } = {}) {
    const out = {};
    for (const { key, valuator } of entries) {
        out[key] = rankBestValues(listings, { valuator, itemsById, ownName, limit: 1 }).rows[0];
    }
    return out;
}

// "just now", "3 min ago", "2 h ago", "1 d ago".
export function formatDataAge(time, now = Date.now()) {
    if (!time) return '';
    const sec = Math.max(0, (now - time) / 1000);
    if (sec < 60) return 'just now';
    if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
    return `${Math.floor(sec / 86400)} d ago`;
}

// ─── Memoized reads of the captured market data ─────────────

let memo = { time: -1, own: null, ranks: new Map(), cheapest: null };

function ownDisplayName() {
    return getCachedUser()?.user?.displayName || null;
}

function freshMemo(captured) {
    const own = ownDisplayName();
    if (memo.time !== captured.time || memo.own !== own) {
        memo = { time: captured.time, own, ranks: new Map(), cheapest: null };
    }
    return memo;
}

function rankedFor(key, valuator, captured) {
    const m = freshMemo(captured);
    if (!m.ranks.has(key)) {
        m.ranks.set(key, rankBestValues(captured.listings, {
            valuator, itemsById: data.items?.byId, ownName: m.own,
        }));
    }
    return m.ranks.get(key);
}

export function isBestValuesEnabled() {
    return settings.getOnDefault(BEST_VALUES_SETTING);
}

// True when the captured market data changed since the last render, so the
// panel should be redrawn.
let renderedTime = null;
export function bestValuesOutdated() {
    const cap = getCapturedListings();
    return (cap?.time ?? null) !== renderedTime;
}

// Cheapest per-unit text per filter key (for the dropdown labels), e.g.
// { 'type:Food': '0.80 g/HP' }. Empty when there is no data or it is off.
export function cheapestLabels(entries) {
    const captured = getCapturedListings();
    renderedTime = captured?.time ?? null;
    if (!captured || !data.ready || !isBestValuesEnabled()) return {};
    injectCss(); // keeps the longer dropdown labels inside the panel
    const m = freshMemo(captured);
    if (!m.cheapest) {
        m.cheapest = cheapestPerValuator(captured.listings, entries, { itemsById: data.items?.byId, ownName: m.own });
    }
    const out = {};
    for (const [key, row] of Object.entries(m.cheapest)) {
        if (row?.ev?.ratioChip?.text) out[key] = row.ev.ratioChip.text;
    }
    return out;
}

// ─── Rendering ──────────────────────────────────────────────

let expanded = false;
let lastKey = null;

// HTML of the "Best across the whole market" block for the active filter.
// `key` identifies the filter (e.g. "type:Food"), `valuator` as in
// rankBestValues, `currentSearch` is what the game's search box holds now
// (to mark the picked entry).
export function renderBestValues({ key, valuator, currentSearch = '', patternOf }) {
    if (!isBestValuesEnabled() || !valuator) return '';
    injectCss();
    if (key !== lastKey) { lastKey = key; expanded = false; }

    const captured = getCapturedListings();
    renderedTime = captured?.time ?? null;
    startAgeTicker();
    const head = (extra = '') => `
        <div class="rs-bv-head">
            <span class="rs-bv-title">Best across the whole market</span>${extra}
        </div>`;
    if (!captured) {
        return `<div class="rs-bv">${head()}
            <div class="rs-bv-note">The game's market data hasn't been seen yet; the list appears once the game loads its listings.</div>
        </div>`;
    }
    if (!data.ready) {
        return `<div class="rs-bv">${head()}<div class="rs-bv-note">Waiting for game data…</div></div>`;
    }

    const { rows, matched } = rankedFor(key, valuator, captured);
    const age = `<span class="rs-bv-age" data-time="${captured.time}">${escapeHtml(formatDataAge(captured.time))}</span>`;
    const sub = `<div class="rs-bv-sub">${formatNumber(matched)} listing${matched === 1 ? '' : 's'} · market data from ${age}</div>`;
    if (!rows.length) {
        return `<div class="rs-bv">${head()}${sub}<div class="rs-bv-note">No sell listings for this filter right now.</div></div>`;
    }

    const narrow = typeof window !== 'undefined' && window.innerWidth < MOBILE_BREAKPOINT;
    const shown = narrow && !expanded ? rows.slice(0, MOBILE_LIMIT) : rows;
    const pickedAny = rows.some(r => patternOf(r.item) === currentSearch);
    const showAll = pickedAny
        ? '<button class="rs-bv-link rs-bv-show-all" title="Show every item of this filter again">show all</button>'
        : '';
    const more = shown.length < rows.length
        ? `<button class="rs-bv-link rs-bv-more">Show ${rows.length - shown.length} more</button>`
        : '';

    return `<div class="rs-bv">${head(showAll)}${sub}
        <div class="rs-bv-list">${shown.map((r, i) => rowHtml(r, i, patternOf(r.item) === currentSearch)).join('')}</div>
        ${more}
    </div>`;
}

function rowHtml({ listing, item, ev }, index, picked) {
    const img = item.image
        ? `<img class="rs-bv-img" src="/assets/${escapeAttr(item.image)}" alt="">`
        : '<span class="rs-bv-img"></span>';
    const chip = ev.ratioChip
        ? `<span class="rs-bv-chip ${escapeAttr(ev.ratioChip.className || '')}" title="${escapeAttr(ev.ratioChip.title || '')}">${escapeHtml(ev.ratioChip.text)}</span>`
        : '';
    const rift = isRiftMember(listing.seller)
        ? `<span class="rs-bv-star" title="${escapeAttr(getMemberInfo(listing.seller)?.guildName || 'Rift')}">★</span>`
        : '';
    const extra = ev.valueChip?.text ? ` · ${escapeHtml(ev.valueChip.text)} each` : '';
    return `
        <button class="rs-bv-row${picked ? ' rs-bv-picked' : ''}" data-index="${index}"
            title="Show ${escapeAttr(item.name)} in the market search">
            ${img}
            <span class="rs-bv-main">
                <span class="rs-bv-line">
                    <span class="rs-bv-name">${escapeHtml(item.name)}</span>
                    ${chip}
                </span>
                <span class="rs-bv-line rs-bv-meta">
                    <span class="rs-bv-price">${formatNumber(listing.amount)} × ${formatNumber(listing.price)} g${extra}</span>
                    <span class="rs-bv-seller">${rift}${escapeHtml(listing.seller || '')}</span>
                </span>
            </span>
        </button>`;
}

// Wires the block rendered by renderBestValues inside `$root`.
//   onPick(item):  type this item's exact name into the game's search
//   onShowAll():   restore the filter's own search pattern
//   rerender():    redraw the panel
export function bindBestValues($root, { key, valuator, onPick, onShowAll, rerender }) {
    $root.find('.rs-bv-row').on('click', function() {
        const captured = getCapturedListings();
        if (!captured) return;
        const row = rankedFor(key, valuator, captured).rows[+$(this).attr('data-index')];
        if (!row) return;
        $root.find('.rs-bv-picked').removeClass('rs-bv-picked');
        $(this).addClass('rs-bv-picked');
        onPick(row.item);
    });
    $root.find('.rs-bv-more').on('click', () => { expanded = true; rerender(); });
    $root.find('.rs-bv-show-all').on('click', () => onShowAll());
}

// Compact guild quest list for the Filter tab. `rowsHtml` is the Guild tab's
// own quest rows (same buttons, same click behaviour).
export function renderFilterQuests({ rowsHtml, count, resetIn }) {
    if (!settings.getOnDefault(FILTER_QUESTS_SETTING) || !count) return '';
    injectCss();
    const timer = resetIn ? `<span class="rs-bv-age">resets in ${escapeHtml(resetIn)}</span>` : '';
    return `
        <div class="rs-mp-divider"></div>
        <div class="rs-bv rs-bv-quests">
            <div class="rs-bv-head"><span class="rs-bv-title">Guild quests</span>${timer}</div>
            <div class="rs-gq-list">${rowsHtml}</div>
        </div>`;
}

// Keeps "market data from N min ago" current without redrawing the panel.
let ageTicker = null;
function startAgeTicker() {
    if (ageTicker || typeof document === 'undefined') return;
    ageTicker = pollWhileVisible(() => {
        const els = document.querySelectorAll('.rs-bv-age[data-time]');
        for (const el of els) el.textContent = formatDataAge(+el.getAttribute('data-time'));
    }, 30_000);
}

function injectCss() {
    injectCssOnce('rs-best-values-css', `
.rs-bv { padding: 4px 0 6px; }
.rs-bv-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 6px 14px 2px; color: rgba(255,255,255,0.85); font-weight: 600; font-size: 0.85em;
}
.rs-bv-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rs-bv-sub, .rs-bv-note {
    padding: 0 14px 4px; color: rgba(255,255,255,0.4); font-size: 0.75em; line-height: 1.4;
}
.rs-bv-note { font-style: italic; padding-top: 4px; }
.rs-bv-age { color: rgba(255,255,255,0.45); font-weight: 400; font-size: 0.95em; flex-shrink: 0; }
.rs-bv-list { display: flex; flex-direction: column; }
.rs-bv-row {
    all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 8px;
    width: 100%; padding: 5px 14px; cursor: pointer;
    border-top: 1px solid rgba(255,255,255,0.04); color: rgba(255,255,255,0.85);
}
.rs-bv-row:first-child { border-top: none; }
.rs-bv-row:hover { background: rgba(74,158,255,0.08); color: #fff; }
.rs-bv-row.rs-bv-picked { background: rgba(74,158,255,0.14); box-shadow: inset 2px 0 0 #4a9eff; }
.rs-bv-img { width: 24px; height: 24px; flex-shrink: 0; object-fit: contain; image-rendering: pixelated; }
.rs-bv-main { display: flex; flex-direction: column; flex: 1; min-width: 0; gap: 1px; }
.rs-bv-line { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.rs-bv-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.88em; }
.rs-bv-chip {
    flex-shrink: 0; padding: 1px 6px; border-radius: 8px; font-size: 0.75em; font-weight: 600;
    background: rgba(74,158,255,0.15); color: #4a9eff; white-space: nowrap;
}
.rs-bv-meta { font-size: 0.75em; color: rgba(255,255,255,0.45); }
.rs-bv-price { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.rs-bv-seller { flex-shrink: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; }
.rs-bv-star { color: #fbbf24; margin-right: 3px; text-shadow: 0 0 4px rgba(251,191,36,0.6); }
.rs-bv-link {
    all: unset; cursor: pointer; color: #4a9eff; font-size: 0.8em; font-weight: 600;
}
.rs-bv-link:hover { text-decoration: underline; }
.rs-bv-more { display: block; padding: 4px 14px 0; }
.rs-bv-quests .rs-gq-quest { padding: 5px 14px; }
#rs-market-panel .rs-mp-type { max-width: min(230px, 62vw); text-overflow: ellipsis; }
`);
}
