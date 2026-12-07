// What the page-world bridge forwards, and how its captures are read.
// Shared by the page bridge and the userscript; pure, no DOM.
//
// A capture is the game's own response to one of its own API calls:
//   { endpoint, method, status, body, at, solo }
// `endpoint` is the last path segment (getUser, getMarketItems, …), `solo`
// the request's is-solo header (true / false / null when absent).

export const CAPTURE_EVENT = 'riftscript-api';
export const BRIDGE_READY_EVENT = 'riftscript-bridge-ready';

const BASE = 'https://ironwoodrpg.com/';

export function isGameApiUrl(url) {
    if (!url) return false;
    try {
        const u = new URL(String(url), BASE);
        return u.protocol === 'https:' && /^api[\w-]*\.ironwoodrpg\.com$/i.test(u.hostname);
    } catch (e) {
        return false;
    }
}

export function endpointOf(url) {
    try {
        const parts = new URL(String(url), BASE).pathname.split('/').filter(Boolean);
        return parts[parts.length - 1] || '';
    } catch (e) {
        return '';
    }
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

// The full player object (what getUser answers under `user`).
export function isFullUser(u) {
    return isObj(u) && isObj(u.skills) && isObj(u.equipment) && isObj(u.inventory);
}

// GET endpoints answering with the player's own user. Every POST acts on the
// player's own account, so a user in a POST answer is theirs too. Other GETs
// (getProfile, leaderboards, …) can carry other players' data: never adopted.
const OWN_USER_GETS = new Set(['getUser', 'getGuildEvent', 'getGuildTrial']);
const OWN_GUILD_GETS = new Set(['getGuild', 'getGuildEvent', 'getGuildTrial']);

// { user, version, time, fromGetUser } when the capture carries the full
// player object, else null. Client v1.7.1a: getUser → { version, user, time };
// claim/equip-relic/expedition/… POSTs → the user itself; guild event/trial →
// { user, guild }; any call rejected with "Sync" → { message, user, time }.
export function userPayloadFrom(cap) {
    if (!cap || !isObj(cap.body)) return null;
    const { endpoint, body } = cap;
    const method = String(cap.method || 'GET').toUpperCase();
    if (method !== 'POST' && !OWN_USER_GETS.has(endpoint)) return null;
    let user = null, version = null, time = null;
    if (isFullUser(body.user)) {
        user = body.user;
        if (typeof body.version === 'string' && body.version) version = body.version;
        if (body.time != null) time = body.time;
    } else if (isFullUser(body)) {
        user = body;
    }
    if (!user) return null;
    return { user, version, time, fromGetUser: endpoint === 'getUser' };
}

// Same character? Only getUser may switch character (the game's swap calls
// it); any other answer must match the character we already hold.
export function sameCharacter(a, b) {
    if (!a || !b) return true;
    if (typeof a.isSolo === 'boolean' && typeof b.isSolo === 'boolean' && a.isSolo !== b.isSolo) return false;
    if (a.displayName && b.displayName && a.displayName !== b.displayName) return false;
    return true;
}

// Mode of the character a capture belongs to: the user's own isSolo flag,
// else the request's is-solo header, else null.
export function modeOf(cap, user) {
    if (user && typeof user.isSolo === 'boolean') return user.isSolo ? 'singleplayer' : 'multiplayer';
    if (cap && cap.solo === true) return 'singleplayer';
    if (cap && cap.solo === false) return 'multiplayer';
    return null;
}

// The player's guild (with its quests) from getGuild / guild POST answers.
export function guildFrom(cap) {
    if (!cap || !isObj(cap.body) || !(cap.status >= 200 && cap.status < 300)) return null;
    const method = String(cap.method || 'GET').toUpperCase();
    if (method !== 'POST' && !OWN_GUILD_GETS.has(cap.endpoint)) return null;
    const g = cap.body.guild;
    return isObj(g) && isObj(g.quests) ? g : null;
}

// The getMarketItems answer ({ listings, … }) or null.
export function marketFrom(cap) {
    if (!cap || cap.endpoint !== 'getMarketItems' || !(cap.status >= 200 && cap.status < 300)) return null;
    return isObj(cap.body) || Array.isArray(cap.body) ? cap.body : null;
}

// Parses a capture event's detail (a JSON string). Null when malformed.
export function decodeCapture(detail) {
    if (typeof detail !== 'string') return null;
    try {
        const c = JSON.parse(detail);
        return c && typeof c.endpoint === 'string' ? c : null;
    } catch (e) {
        return null;
    }
}

// Merges calculation overrides into a copy of the player object.
// `overrides` replaces top-level fields; `patch` merges one level deep
// (e.g. { equipment: { 254: {…} } } swaps one slot, a null value empties it).
export function mergeUser(base, overrides, patch) {
    const u = Object.assign({}, base || {}, isObj(overrides) ? overrides : {});
    if (isObj(patch)) {
        for (const k of Object.keys(patch)) {
            const p = patch[k];
            u[k] = isObj(p) ? Object.assign({}, isObj(u[k]) ? u[k] : {}, p) : p;
        }
    }
    return u;
}
