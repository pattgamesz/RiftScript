// Ironwood RPG data API client
//
// Public game data is RiftScript's own file public/data/game.json, served from
// our Firebase Hosting (prod, or the dev channel for dev builds). It is
// extracted from the game client bundle by tools/extract-game-data.mjs; the
// adapter in game/gameDataAdapter.js maps it onto the indexed `data.*` shape.
//
// Player, market and guild data normally come from the game's own responses
// (src/bridge/). The authenticated calls below are fallbacks only: one getUser
// when nothing was captured (core/userCache.js) and getGuild for the market's
// Guild tab when the in-game Guild page was not opened (features/guildQuests.js).
// They use the game's own session token (read from IndexedDB; never persisted)
// and are never retried.
import { getAuthToken } from './auth.js';
import { gmFetch } from './request.js';
import { getMode } from '../game/mode.js';

const SELF_HOSTED_ROOT = (typeof RIFTSCRIPT_DEV !== 'undefined' && RIFTSCRIPT_DEV)
    ? 'https://rift-script--dev-c0gp2hsh.web.app/data'
    : 'https://rift-script.web.app/data';
const API_AUTH_ROOT = 'https://api-2.ironwoodrpg.com';

// `cacheTag` only varies the query string (script version + game version) so a
// new script or game release bypasses the 1-day browser/CDN cache of the file.
function fetchHosted(file, cacheTag) {
    const q = cacheTag ? `?v=${encodeURIComponent(cacheTag)}` : '';
    return gmFetch(`${SELF_HOSTED_ROOT}/${file}.json${q}`, {
        headers: { 'Content-Type': 'application/json' },
        retries: 2,
    });
}

function fetchAuth(path) {
    const token = getAuthToken();
    if (!token) throw new Error('No auth token available');
    return gmFetch(`${API_AUTH_ROOT}/${path}`, {
        retries: 0,
        headers: {
            'Content-Type': 'application/json',
            'token': token,
            'is-solo': getMode() === 'singleplayer' ? 'true' : 'false',
        }
    });
}

export const api = {
    // The whole game-data file (items, actions, monsters, pets, expeditions, …).
    fetchGameData: (cacheTag) => fetchHosted('game', cacheTag),

    // Fallback-only authenticated endpoints (see header).
    getUser:             () => fetchAuth('getUser'),
    getGuild:            () => fetchAuth('getGuild'),
};
