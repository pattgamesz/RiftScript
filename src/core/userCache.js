// Shared player-data cache, fed by the game's own traffic.
//
// The page bridge forwards every response of the game's API (src/bridge/);
// each one that carries the full player object is adopted here: getUser
// ({ version, user, time }) and every POST answering with the user (claims,
// relics, expeditions, guild events, "Sync" rejections, …). The game syncs
// getUser itself (at load, on character swap, every 15 min while active), so
// there is no refetch timer here.
//
// Only when nothing was captured ~10 s after the game finished loading (the
// script was injected after the game's first getUser) does RiftScript send
// ONE getUser of its own (auth.js is only used for that).
//
// - localStorage-backed: the last payload is served at once on the next load
//   until the game's first response replaces it (24 h max age).
// - Mode-aware: the payload belongs to one character. A payload of the other
//   character is treated as missing until the game sends this one's.
// - Emits 'user-data' ({ version, user, time }) on every adoption.
import { api } from './api.js';
import { initAuthInterceptor, hasAuth } from './auth.js';
import * as events from './events.js';
import { getMode, isModeKnown, whenModeKnown } from '../game/mode.js';
import { onGameResponse, dispatchCapture, bridgeRunning } from '../bridge/captures.js';
import { gameCalc } from '../bridge/gameCalc.js';
import { userPayloadFrom, sameCharacter, modeOf } from '../bridge/shared/capture.js';

const STORAGE_KEY = 'riftscript_user_cache_v1';
const MAX_STALE_MS = 24 * 60 * 60 * 1000;
const FALLBACK_AFTER_MS = 10_000;   // after the game has loaded
const FALLBACK_GIVE_UP_MS = 90_000; // stop waiting for the game to load
const SAVE_DELAY_MS = 2_000;

let memCache = null;   // { version, user, time }
let memTime = 0;
let memMode = null;
let liveAt = 0;        // when this session last adopted live data (0 = not yet)
let hydrated = false;
let started = false;
let fallbackState = 'idle'; // 'idle' | 'running' | 'done'
let saveTimer = null;
const waiters = [];

function hydrate() {
    if (hydrated) return;
    hydrated = true;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed?.data && typeof parsed.time === 'number' && Date.now() - parsed.time < MAX_STALE_MS) {
            memCache = parsed.data;
            memTime = parsed.time;
            memMode = parsed.mode || null;
            // Late subscribers (events.on replay) get the stored payload even
            // before the game's first response arrives.
            events.emit('user-data', memCache);
        }
    } catch (e) { /* corrupt cache, ignore */ }
}

function save() {
    saveTimer = null;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ data: memCache, time: memTime, mode: memMode }));
    } catch (e) { /* quota / serialization */ }
}

function scheduleSave() {
    if (!saveTimer) saveTimer = setTimeout(save, SAVE_DELAY_MS);
}

// Cache belongs to the other character (only decidable once the mode is known).
function wrongMode() {
    return isModeKnown() && memMode !== null && memMode !== getMode();
}

function wake() {
    while (waiters.length) waiters.shift()();
}

// Adopts one captured response if it carries the player's full user object.
// Returns true when adopted. Exported for tests.
export function adoptCapture(cap) {
    hydrate();
    const p = userPayloadFrom(cap);
    if (!p) return false;
    // Only getUser may switch character; anything else must match what we
    // hold from this session.
    if (!p.fromGetUser && liveAt && memCache?.user && !sameCharacter(memCache.user, p.user)) return false;
    const mode = modeOf(cap, p.user) || memMode;
    const sameMode = mode === memMode;
    memCache = {
        version: p.version || (sameMode ? memCache?.version : null) || memCache?.version || null,
        user: p.user,
        time: p.time ?? (sameMode ? memCache?.time : null) ?? null,
    };
    memTime = cap.at || Date.now();
    memMode = mode;
    liveAt = memTime;
    scheduleSave();
    events.emit('user-data', memCache);
    wake();
    return true;
}

// Starts listening to the game's traffic. Call as early as possible (the
// game's first getUser comes right after its auth is ready).
export function initUserCache() {
    if (started) return;
    started = true;
    hydrate();
    onGameResponse(adoptCapture);
    scheduleFallback(Date.now());
}

// The game renders its nav only after its own getUser answered, so "nav is
// there but nothing was captured" means we missed it.
function gameLoaded() {
    try { return !!document.querySelector('nav-component'); } catch (e) { return false; }
}

function scheduleFallback(startedAt) {
    let loadedAt = 0;
    const tick = () => {
        if (liveAt || fallbackState !== 'idle') return;
        const now = Date.now();
        if (!loadedAt && gameLoaded()) loadedAt = now;
        if (loadedAt && now - loadedAt >= FALLBACK_AFTER_MS && now - startedAt >= FALLBACK_AFTER_MS) return void fetchOnce();
        if (now - startedAt >= FALLBACK_GIVE_UP_MS) { fallbackState = 'done'; wake(); return; }
        setTimeout(tick, 1000);
    };
    setTimeout(tick, 1000);
}

// The one own request: getUser with the game's session token. Its answer goes
// through the same adoption path as a captured one.
async function fetchOnce() {
    if (fallbackState !== 'idle') return;
    fallbackState = 'running';
    try {
        await initAuthInterceptor();
        if (!hasAuth() || liveAt) return;
        await whenModeKnown();
        if (liveAt) return;
        const solo = getMode() === 'singleplayer';
        const body = await api.getUser();
        let why = 'page bridge did not start';
        if (bridgeRunning()) {
            const st = gameCalc.status();
            why = `page bridge running, but no game requests seen; hooks: ${(st.hooks || []).join('+') || 'none'}, requests seen: ${st.xhrSends ?? '?'}, game API: ${st.xhrApi ?? '?'}, page world: ${st.pageWorld ?? '?'}`;
        }
        console.log(`[RiftScript] No player data seen from the game yet (${why}); fetched it once.`);
        dispatchCapture({ endpoint: 'getUser', method: 'GET', status: 200, body, at: Date.now(), solo, own: true });
    } catch (e) {
        console.warn('[RiftScript] getUser fallback failed:', e.message);
    } finally {
        fallbackState = 'done';
        wake();
    }
}

function waitForLive(timeoutMs) {
    if (liveAt || fallbackState === 'done') return Promise.resolve();
    return new Promise(resolve => {
        const t = setTimeout(resolve, timeoutMs);
        waiters.push(() => { clearTimeout(t); resolve(); });
    });
}

// Player data ({ version, user, time }) or null. Never sends a request:
// waits (bounded) for the game's own answer or the one-time fallback, then
// serves whatever is cached for the current character.
export async function getUser() {
    hydrate();
    if (!liveAt) await waitForLive(FALLBACK_GIVE_UP_MS);
    return wrongMode() ? null : memCache;
}

// Synchronous read of whatever is currently cached. Never fetches.
export function getCachedUser() {
    hydrate();
    return wrongMode() ? null : memCache;
}

// When the cached payload was captured (ms epoch; 0 when none). Identifies a
// player snapshot for the formula self-check.
export function getUserSnapshotTime() {
    return memCache ? memTime : 0;
}

// True once this session has seen live player data (captured or fallback).
export function hasLiveUser() {
    return liveAt > 0;
}
