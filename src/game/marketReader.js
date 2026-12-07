// Reads market listings from the DOM and enriches them with seller names
// from the game's own getMarketItems response (the market page loads it when
// it opens and after every buy / edit; the page bridge forwards it — no
// request of our own).
import * as events from '../core/events.js';
import { parseNumber, debounce } from '../core/util.js';
import { data } from './data.js';
import { onGameResponse } from '../bridge/captures.js';
import { marketFrom } from '../bridge/shared/capture.js';

const LISTING_ROW = 'market-listings-component .search ~ button';
let inProgress = false;
let warnedNoData = false;

// Listings from the last captured getMarketItems answer (flat list of all
// current listings). Replaced whenever the game fetches the market again.
let apiCache = null;
let apiCacheTime = 0;

// Lowest current sell-listing price per item, taken from the same
// getMarketItems response (no extra request). Persisted so the estimator can
// value items with real market prices after a reload. API listing type "1" is
// Sell, "2" is Order (client v1.7.1a enum).
const PRICE_KEY = 'riftscript_market_prices_v1';
const PRICE_MAX_AGE_MS = 24 * 60 * 60_000;
let priceSnapshot = null; // { time, prices: { [itemId]: lowestSellPrice } }

export function initMarketReader() {
    onGameResponse(onCapture);
    events.on('page', onPage);
    $(document).on('input', 'market-listings-component .search > input', debounce(trigger, 500));
    $(document).on('click', 'market-listings-component .card > .tabs > button', () => {
        setTimeout(trigger, 200);
    });
}

function onPage(page) {
    if (page?.type !== 'market') return;
    // Listing rows render asynchronously after the market-listings-component
    // mounts. Retry until rows appear (or we've waited 5s).
    let attempts = 0;
    const maxAttempts = 20;
    const poll = () => {
        attempts++;
        const ready = $('market-listings-component .search ~ button').length > 0;
        if (ready) {
            trigger();
            return;
        }
        if (attempts < maxAttempts) {
            setTimeout(poll, 250);
        }
    };
    poll();
}

export function trigger() {
    const page = events.last('page');
    if (page?.type !== 'market') return;
    readMarketScreen();
}

function onCapture(cap) {
    const body = marketFrom(cap);
    if (!body) return;
    apiCache = normalizeApiResponse(body);
    apiCacheTime = cap.at || Date.now();
    console.log(`[RiftScript] Market data from the game: ${apiCache.length} listings with sellers.`);
    savePriceSnapshot(apiCache, apiCacheTime);
    // Rows render from this same answer; re-read them with sellers attached.
    if (typeof $ !== 'undefined') setTimeout(trigger, 250);
}

// The listings the market page is showing (null until the game loaded them).
export function getCapturedListings() {
    return apiCache ? { listings: apiCache, time: apiCacheTime } : null;
}

// Normalize the API response to a flat array of {item, amount, price, type, seller}
// Confirmed shape: { listings: [{ id, createdAt, name, cost, amount, itemId, type }], ... }
function normalizeApiResponse(resp) {
    // Merge every array-typed field; we don't know which holds the seller-attributed
    // listings (could be `listings`, `items`, or both).
    let raw = [];
    if (Array.isArray(resp)) raw = resp;
    else if (resp && typeof resp === 'object') {
        for (const v of Object.values(resp)) if (Array.isArray(v)) raw = raw.concat(v);
    }
    return raw.map(r => ({
        item: r.itemId ?? r.item ?? r.itemID,
        amount: Number(r.amount ?? r.quantity ?? r.count ?? 0),
        price: Number(r.cost ?? r.price ?? r.gold ?? 0),
        type: normalizeType(r.type ?? r.listingType ?? r.side ?? ''),
        seller: r.name ?? r.sellerName ?? r.seller ?? r.playerName ?? r.displayName
              ?? r.userName ?? r.username ?? r.player ?? r.user ?? r.owner ?? null,
    })).filter(l => l.item != null && l.seller);
}

function normalizeType(t) {
    const s = String(t).toUpperCase();
    if (s === '1' || s === 'SELL') return 'SELL';
    if (s === '2' || s === 'ORDER' || s === 'BUY') return 'BUY';
    return s;
}

// { [itemId]: lowest sell price } from normalized API listings.
export function lowestSellPrices(listings) {
    const out = {};
    for (const l of listings || []) {
        if (l.type !== 'SELL' || !(l.price > 0) || !(l.amount > 0)) continue;
        const k = String(l.item);
        if (out[k] === undefined || l.price < out[k]) out[k] = l.price;
    }
    return out;
}

function savePriceSnapshot(listings, time) {
    const prices = lowestSellPrices(listings);
    if (!Object.keys(prices).length) return;
    priceSnapshot = { time, prices };
    try { localStorage.setItem(PRICE_KEY, JSON.stringify(priceSnapshot)); } catch (e) { /* quota */ }
}

// Lowest sell-listing price seen the last time the market was opened, or
// null when unknown / older than 24 h. Never fetches.
export function getMarketPrice(itemId) {
    if (!priceSnapshot) {
        try { priceSnapshot = JSON.parse(localStorage.getItem(PRICE_KEY) || 'null'); } catch (e) { priceSnapshot = null; }
        if (!priceSnapshot) priceSnapshot = { time: 0, prices: {} };
    }
    if (!priceSnapshot.time || Date.now() - priceSnapshot.time > PRICE_MAX_AGE_MS) return null;
    const p = priceSnapshot.prices?.[String(itemId)];
    return p > 0 ? { price: p, time: priceSnapshot.time } : null;
}

// Own rows (client v1.7.1a, market-listings-component): the row button gets
// the `disabled` *class* when the listing is not the best price, so it says
// nothing about ownership. On the Buy / Orders tabs the item name gets the
// `primary` class when `user.displayName === listing.name`; that's the own
// marker. On the Listings tab every row is the player's own.
export function isOwnRow($el, tabType) {
    if (tabType === 'OWN') return true;
    return $el.find('.name.primary').length > 0;
}

// Total listings for the current tab/search, from the `.count` text above the
// rows ("1,234 Listings"; tiny layout uses a short number like "1.2K").
// True when a listing's cost cell shows the game's per-unit value ("12.5 / Use", "0.8 / HP", "3.1 / Trib") instead of a price.
export function isPerUnitCost(text) {
    return /\/\s*[A-Za-z]/.test(String(text || ''));
}

export function parseListingTotal(text) {
    const m = /([\d.,]+)\s*([KMB])?/i.exec(String(text || ''));
    if (!m) return null;
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
    const n = parseFloat(m[1].replace(/,/g, ''));
    return Number.isFinite(n) ? Math.round(n * mult) : null;
}

async function readMarketScreen() {
    if (inProgress) return;
    if (!$('market-listings-component').length) return;
    inProgress = true;
    try {
        const selectedTab = $('market-listings-component .card > .tabs > button.tab-active').text().trim().toLowerCase();
        const tabType = selectedTab === 'orders' ? 'BUY' : selectedTab === 'listings' ? 'OWN' : 'SELL';

        const domListings = [];
        $(LISTING_ROW).each((_i, el) => {
            const $el = $(el);
            const name = $el.find('.name').first().text().trim();
            const item = data.items.byName[name];
            if (!item) return;
            const amount = parseNumber($el.find('.amount').first().text());
            // Read price from .cost but strip our own chips first — they live
            // inside .cost and would otherwise pollute parseNumber on re-read.
            const $costClone = $el.find('.cost').first().clone();
            $costClone.find('.rs-value-chip, .rs-ratio-chip').remove();
            // The game's cost-per-unit sorts show "12.5 / Use" (/charcoal, v1.7.2a), "0.8 / HP" (/health) or "3.1 / Trib"
            // (/forest, /mountain, /ocean, v1.7.3) instead of the price.
            const costText = $costClone.text();
            const price = isPerUnitCost(costText) ? null : parseNumber(costText);
            const listingType = tabType !== 'OWN'
                ? tabType
                : $el.find('.tag').length ? 'BUY' : 'SELL';
            const isOwn = isOwnRow($el, tabType);
            domListings.push({
                type: listingType,
                item: item.id,
                itemName: name,
                amount,
                price,
                isOwn,
                seller: null,
                element: $el,
            });
        });

        // Attach seller info from the game's own getMarketItems answer.
        if (tabType !== 'OWN' && domListings.length && apiCache) {
            attachSellers(domListings, apiCache, tabType);
        } else if (tabType !== 'OWN' && domListings.length && !warnedNoData) {
            warnedNoData = true;
            setTimeout(() => {
                if (!apiCache) console.warn('[RiftScript] Market rows found, but no market data from the game was seen: seller names (and Rift stars) are unavailable.');
            }, 3000);
        }

        const total = tabType === 'OWN'
            ? null
            : parseListingTotal($('market-listings-component .sort .count').first().text());
        events.emit('reader-market', {
            type: tabType,
            count: domListings.length,
            rows: $(LISTING_ROW).length,
            total,
            listings: domListings,
        });
    } catch (e) {
        console.warn('[RiftScript] market reader error:', e);
    } finally {
        inProgress = false;
    }
}

// Match each DOM row to an API listing. Try most-specific to least-specific keys.
function attachSellers(domListings, apiList, tabType) {
    // Build three pools of decreasing specificity
    const byItemPriceAmt = new Map();
    const byItemPrice = new Map();
    const byItemAmt = new Map();
    const byItem = new Map();
    const apiTypes = new Set();
    for (const api of apiList) {
        apiTypes.add(api.type || '(empty)');
        const it = String(api.item);
        const k3 = `${it}|${api.price}|${api.amount}`;
        const k2 = `${it}|${api.price}`;
        if (!byItemPriceAmt.has(k3)) byItemPriceAmt.set(k3, []);
        if (!byItemPrice.has(k2))    byItemPrice.set(k2, []);
        const ka = `${it}|${api.amount}`;
        if (!byItemAmt.has(ka))      byItemAmt.set(ka, []);
        if (!byItem.has(it))         byItem.set(it, []);
        byItemPriceAmt.get(k3).push(api.seller);
        byItemPrice.get(k2).push(api.seller);
        byItemAmt.get(ka).push(api.seller);
        byItem.get(it).push(api.seller);
    }
    let m3 = 0, m2 = 0, m1 = 0;
    for (const dom of domListings) {
        const it = String(dom.item);
        // No price on the row (cost-per-use view): match on item and amount.
        if (dom.price == null) {
            const b = byItemAmt.get(`${it}|${dom.amount}`) || byItem.get(it);
            if (b?.length) { dom.seller = b.shift(); m2++; }
            continue;
        }
        const k3 = `${it}|${dom.price}|${dom.amount}`;
        const k2 = `${it}|${dom.price}`;
        let bucket = byItemPriceAmt.get(k3);
        if (bucket?.length) { dom.seller = bucket.shift(); m3++; continue; }
        bucket = byItemPrice.get(k2);
        if (bucket?.length) { dom.seller = bucket.shift(); m2++; continue; }
        bucket = byItem.get(it);
        if (bucket?.length) { dom.seller = bucket.shift(); m1++; continue; }
    }
    const total = m3 + m2 + m1;
    // Only log if matching breaks, so the console stays quiet in normal use.
    if (total === 0 && domListings.length && apiList.length) {
        console.warn(`[RiftScript] seller-match failed: 0/${domListings.length} matched. API total=${apiList.length}, types=${[...apiTypes].join(',')}`);
        console.warn('[RiftScript] sample DOM row:', { item: domListings[0].item, itemName: domListings[0].itemName, price: domListings[0].price, amount: domListings[0].amount, type: domListings[0].type });
        const apiSample = apiList.find(a => String(a.item) === String(domListings[0].item)) || apiList[0];
        console.warn('[RiftScript] sample API row:', apiSample);
    }
}
