// Pure data layer for the player's open guild quests. UI lives in marketFilter
// as a tab.
//
// Source: the game's own guild answers, forwarded by the page bridge —
// getGuild (the in-game Guild page loads it on open), guild event / trial
// calls and giveGuildQuestItems (each answers with the updated guild). So the
// list is as fresh as the player's last Guild page visit or contribution.
//
// Manual fallback (the only own request here): when nothing from the game is
// newer than the last daily reset, opening the market's Guild tab sends one
// getGuild (at most every 5 min); the feature can't work otherwise.
import { api } from '../core/api.js';
import { initAuthInterceptor, hasAuth } from '../core/auth.js';
import * as events from '../core/events.js';
import { data } from '../game/data.js';
import { getMode } from '../game/mode.js';
import { onGameResponse } from '../bridge/captures.js';
import { guildFrom } from '../bridge/shared/capture.js';

const DAY_MS = 24 * 60 * 60_000;
const BACKOFF_MS = 5 * 60_000;

let guildCache = null;
let guildCacheTime = 0;
let guildCacheSource = null; // 'game' | 'own'
let inFlight = null;
let lastOwnFetch = 0;
let resetTimer = null;
let listening = false;

export function initGuildQuests() {
    if (listening) return;
    listening = true;
    onGameResponse(cap => {
        if (cap.solo === true) return; // guilds are multiplayer only
        const g = guildFrom(cap);
        if (!g) return;
        guildCache = g;
        guildCacheTime = cap.at || Date.now();
        guildCacheSource = cap.own ? 'own' : 'game';
        events.emit('guild-data', { time: guildCacheTime });
    });
}

export function clearGuildCache() {
    guildCache = null;
    guildCacheTime = 0;
}

// { quests, resetAt, time, source } or null. Never fetches while a guild
// answer newer than the last reset is cached.
export async function getQuests() {
    if (getMode() !== 'multiplayer') return null;
    initGuildQuests();
    const guild = await getGuildData();
    if (!guild) return null;
    const quests = extractOpenQuests(guild);
    const resetRaw = guild?.quests?.reset;
    const resetAt = resetRaw ? Date.parse(resetRaw) : null;
    return { quests, resetAt, time: guildCacheTime, source: guildCacheSource };
}

// Start of the current daily quest window, from a reset timestamp the server
// sent (any day): the latest occurrence of that time of day that is <= now.
export function lastDailyReset(templateResetAt, now = Date.now()) {
    if (!templateResetAt) return null;
    let t = templateResetAt;
    while (t > now) t -= DAY_MS;
    while (t + DAY_MS <= now) t += DAY_MS;
    return t;
}

// True when a guild answer captured at `time` is from before the last reset.
export function isBeforeReset(time, resetAt, now = Date.now()) {
    const last = lastDailyReset(resetAt, now);
    return last != null && time < last;
}

// Schedule a one-shot timer at the reset timestamp. Invokes the callback once
// the cache has been cleared so the caller can re-render with fresh data.
export function scheduleResetRefresh(resetAt, onReset) {
    if (resetTimer) { clearTimeout(resetTimer); resetTimer = null; }
    if (!resetAt) return;
    const delay = Math.max(0, resetAt - Date.now()) + 5_000;
    resetTimer = setTimeout(() => {
        clearGuildCache();
        if (typeof onReset === 'function') onReset();
    }, delay);
}

// The server's reset is at a fixed time each day. If the API's resetAt is
// already in the past (because the server is slow to roll over), shift it
// forward by whole 24h windows until it's in the future.
export function nextDailyReset(templateResetAt) {
    if (!templateResetAt) return null;
    const DAY_MS = 24 * 60 * 60 * 1000;
    const now = Date.now();
    let next = templateResetAt;
    while (next <= now) next += DAY_MS;
    return next;
}

export function formatTimeRemaining(ms) {
    const sec = Math.floor(ms / 1000);
    if (sec <= 0) return 'Resetting…';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
}

async function getGuildData() {
    const now = Date.now();
    const resetAt = guildCache?.quests?.reset ? Date.parse(guildCache.quests.reset) : null;
    if (guildCache && !isBeforeReset(guildCacheTime, resetAt, now)) return guildCache;
    if (inFlight) return inFlight;
    if (now - lastOwnFetch < BACKOFF_MS) return guildCache;
    lastOwnFetch = now;
    inFlight = (async () => {
        try {
            await initAuthInterceptor();
            if (!hasAuth()) return guildCache;
            const resp = await api.getGuild();
            const g = resp?.guild || null;
            if (g && typeof g.quests === 'object') {
                guildCache = g;
                guildCacheTime = Date.now();
                guildCacheSource = 'own';
            }
            return guildCache;
        } catch (e) {
            return guildCache;
        } finally {
            inFlight = null;
        }
    })();
    return inFlight;
}

function extractOpenQuests(guild) {
    const actions = guild?.quests?.actions;
    if (!actions || typeof actions !== 'object') return [];
    const raw = Array.isArray(actions) ? actions : Object.values(actions);

    // Client v1.7.1a: guild.quests.actions[skillId] = { skillId, itemId,
    // current, required, … } (personal quests nest these under `amount`).
    // Items come from data.items, so every tier (incl. 9–10) resolves.
    return raw.map(q => {
        const itemId = q.itemId ?? q.item ?? q.itemID;
        const nested = (q.amount && typeof q.amount === 'object') ? q.amount : null;
        const amount = +(q.required ?? nested?.required ?? (nested ? undefined : q.amount) ?? q.target ?? q.total ?? 0);
        const contributed = +(q.current ?? nested?.current ?? q.contributed ?? q.collected ?? q.progress ?? 0);
        const item = data.items?.byId?.[itemId] || data.items?.byId?.[+itemId];
        const itemName = item?.name || q.itemName || q.name;
        return { itemId, itemName, amount, contributed };
    }).filter(q => q.itemName && q.amount > q.contributed);
}
