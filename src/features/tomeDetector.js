// Detects the player's Insatiable Power Tome tier from the shared player data
// (core/userCache.js, fed by the game's own responses; no request here) and
// caches it in localStorage.
//
// Client v1.7.1a: the tome sits in its own equipment slot "254"
// (InsatiablePowerTome); items "Insatiable Power Tome 1" … "10" carry
// stats { allEfficiency: n, hungerHeal: n } and the item text reads
// "Consume n/5 HP/s from equipped food during any action". So tier n drains
// n × 0.2 HP/s. (The Insatiable mastery passive doubles both the efficiency
// and the drain; that passive isn't modelled here.)
//
// Used by the estimator to model the tome's HP/s food drain on every skill
// (not just combat).
import * as events from '../core/events.js';
import { data } from '../game/data.js';

const STORAGE_KEY = 'riftscript_insatiable_tome_v1';
export const MAX_LEVEL = 10;
const NAME_PREFIX = 'Insatiable Power Tome';
const TOME_SLOT = '254';

let cachedLevel = null;
let attempted = false;

function loadCache() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (typeof parsed?.level === 'number') cachedLevel = parsed.level;
    } catch (e) { /* corrupt cache, ignore */ }
}

function saveCache(level) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ level, time: Date.now() }));
    } catch (e) { /* quota, ignore */ }
}

// Sync getter for the rest of the script. Returns 0 if unknown.
export function getInsatiableTomeLevel() {
    if (cachedLevel === null) loadCache();
    return cachedLevel || 0;
}

// Linear HP/s drain: T-N = N × 0.2 HP/s.
export function getInsatiableHps() {
    return getInsatiableTomeLevel() * 0.2;
}

// Manual override from the Items tab dropdown. 0 clears the cache.
export function setInsatiableTomeLevel(level) {
    level = Math.max(0, Math.min(MAX_LEVEL, +level || 0));
    cachedLevel = level;
    if (level === 0) {
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    } else {
        saveCache(level);
    }
}

// Re-checks on every player-data update (the game's own syncs), so a tome
// upgraded from T8 to T9/T10 is picked up without a reload.
export async function initTomeDetector() {
    loadCache();
    if (attempted) return;
    attempted = true;

    // Wait for data.items so we can map IDs → item names.
    for (let i = 0; i < 60; i++) {
        if (data.items) break;
        await new Promise(r => setTimeout(r, 1000));
    }
    if (!data.items) return;

    let lastLevel;
    events.on('user-data', (resp) => {
        if (!resp?.user) return;
        const level = findInsatiableTomeLevel(resp, data.items.byId);
        if (level === null || level === lastLevel) return;
        lastLevel = level;
        if (level > 0) console.log(`[RiftScript] Insatiable Tome detected: T${level} (${(level * 0.2).toFixed(1)} HP/s)`);
        if (level !== cachedLevel) setInsatiableTomeLevel(level);
    });
}

// Item id of the tome of a tier (1–10), or null.
export function tomeItemIdForTier(tier, itemsList) {
    if (!(tier > 0)) return null;
    const it = (itemsList || []).find(x => x?.name === `${NAME_PREFIX} ${tier}`);
    return it ? it.id : null;
}

// Tier of the tome worn in slot 254: 0 when the slot is empty, null when the
// response has no equipment at all (can't tell). Exported for tests.
export function findInsatiableTomeLevel(resp, itemsById) {
    const equipment = resp?.user?.equipment ?? resp?.equipment;
    if (!equipment || typeof equipment !== 'object') return null;
    const worn = equipment[TOME_SLOT];
    if (!worn?.id) return 0;
    return tierOf(itemsById?.[worn.id] ?? itemsById?.[+worn.id]);
}

function tierOf(item) {
    if (!item?.name?.startsWith(NAME_PREFIX)) return 0;
    const m = item.name.match(/(\d+)\s*$/);
    const fromName = m ? +m[1] : 0;
    const tier = fromName || +(item.attributes?.TIER || item.tier || 0);
    return Math.max(0, Math.min(MAX_LEVEL, tier));
}
