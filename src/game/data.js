// Game data cache — stale-while-revalidate. On startup we use cached data
// immediately (instant feature activation) and refresh in the background.
//
// Source: RiftScript's own public/data/game.json (tools/extract-game-data.mjs,
// extracted from the game client bundle; see core/api.js). The pure adapter in
// gameDataAdapter.js turns it into the indexed `data.*` structure every
// consumer (estimator, market filter, pet reader, combat sim, …) reads.
//
// Cache: one localStorage entry keyed by script version AND the data's game
// client version (`riftscript-gamedata-v<script>-<client>`), plus a pointer key
// naming the current entry. A new script build or a re-extracted file for a new
// game version therefore gets its own entry; older ones are pruned.
import { api } from '../core/api.js';
import * as events from '../core/events.js';
import { getCachedUser } from '../core/userCache.js';
import { buildGameData } from './gameDataAdapter.js';

const SCRIPT_VERSION = typeof RIFTSCRIPT_VERSION !== 'undefined' ? RIFTSCRIPT_VERSION : '0';
const CACHE_PREFIX = 'riftscript-gamedata';
const POINTER_KEY = `${CACHE_PREFIX}-current`;
const cacheKeyFor = raw => `${CACHE_PREFIX}-v${SCRIPT_VERSION}-${raw?._meta?.clientVersion || 'unknown'}`;

export const data = {
    skills: null,
    actions: null,
    items: null,
    drops: null,
    ingredients: null,
    structures: null,
    monsters: null,
    pets: null,
    petPassives: null,
    expeditions: null,
    expeditionDrops: null,
    meta: null,
    ready: false,
    cached: false,
};

function pruneOldCaches(keep) {
    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith(CACHE_PREFIX) && k !== keep && k !== POINTER_KEY) localStorage.removeItem(k);
        }
    } catch (e) { /* noop */ }
}

function saveCache(raw) {
    const key = cacheKeyFor(raw);
    // Prune first: the old entry plus the new one may not both fit in the quota.
    pruneOldCaches(key);
    try {
        localStorage.setItem(key, JSON.stringify(raw));
        localStorage.setItem(POINTER_KEY, key);
    } catch (e) { /* quota exceeded — run uncached */ }
}

function loadCache() {
    try {
        const key = localStorage.getItem(POINTER_KEY);
        // Only entries written by this script version: a new build may expect a new data shape.
        if (!key || !key.startsWith(`${CACHE_PREFIX}-v${SCRIPT_VERSION}-`)) return null;
        const stored = localStorage.getItem(key);
        return stored ? JSON.parse(stored) : null;
    } catch (e) { return null; }
}

function processRawData(raw) {
    const built = buildGameData(raw);
    Object.assign(data, built);
    data.ready = true;
    events.emit('game-data', data.meta);
}

// The game version the player's client reports (getUser().version, shared userCache; no extra call). Used only to bust the
// browser/CDN cache of game.json when the game has been updated.
function gameVersionHint() {
    const v = getCachedUser()?.version;
    return typeof v === 'string' ? v : '';
}

function fetchFresh() {
    return api.fetchGameData(`${SCRIPT_VERSION}${gameVersionHint() ? '-' + gameVersionHint() : ''}`);
}

export async function loadGameData() {
    const cached = loadCache();

    if (cached) {
        // Stale-while-revalidate: use cache immediately so features activate
        // instantly, then refresh in the background.
        try {
            processRawData(cached);
            data.cached = true;
        } catch (e) {
            console.warn('[RiftScript] Cached game data unusable, refetching:', e.message);
        }
        if (data.ready) {
            fetchFresh().then(raw => {
                const same = raw?._meta?.extractedAt && raw._meta.extractedAt === cached?._meta?.extractedAt;
                if (same) { data.cached = false; return; }
                try {
                    processRawData(raw);
                    data.cached = false;
                    saveCache(raw);
                } catch (e) { /* keep cache */ }
            }).catch(() => { /* keep cache */ });
            return;
        }
    }

    // No cache — fetch synchronously (first ever load or version bump)
    try {
        const raw = await fetchFresh();
        processRawData(raw);
        data.cached = false;
        saveCache(raw);
    } catch (e) {
        console.error('[RiftScript] Initial game data fetch failed and no cache — features limited:', e.message);
    }
}
