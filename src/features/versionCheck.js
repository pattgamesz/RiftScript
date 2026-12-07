// Version checker — compares local version with latest deployed version, and
// the game version the player's client reports with the game version
// RiftScript's data file was extracted from.
import { gmFetchText } from '../core/request.js';
import * as events from '../core/events.js';
import { data } from '../game/data.js';

const CURRENT_VERSION = RIFTSCRIPT_VERSION;
const CHECK_INTERVAL = 1000 * 60 * 30; // Check every 30 minutes
const INSTALL_URL = 'https://rift-script.web.app/riftscript.user.js';

export function initVersionCheck() {
    // Check after a short delay, then periodically
    setTimeout(check, 5000);
    setInterval(check, CHECK_INTERVAL);
    // Game version vs data version: getUser() answers {version, user, time}; the
    // shared userCache emits it as 'user-data' (no extra API call here).
    events.on('user-data', checkGameVersion);
    events.on('game-data', () => checkGameVersion(events.last('user-data')));
}

const GAME_NOTICE_ID = 'riftscript-gamedata-notice';
const GAME_DISMISS_KEY = 'riftscript-gamedata-notice-dismissed';

function checkGameVersion(userResp) {
    const game = userResp?.version;
    const ours = data.meta?.clientVersion;
    if (typeof game !== 'string' || !game || !ours || game === ours) return;
    const pair = `${game}|${ours}`;
    try { if (localStorage.getItem(GAME_DISMISS_KEY) === pair) return; } catch (e) { /* noop */ }
    if (typeof $ === 'undefined' || $(`#${GAME_NOTICE_ID}`).length) return;
    const notice = $(`
        <div id="${GAME_NOTICE_ID}" class="rs-update-notice" style="bottom:90px">
            <div class="rs-update-text">
                <strong>Game updated to ${escapeText(game)}</strong>
                <span>RiftScript data is from ${escapeText(ours)}, some numbers may be off</span>
            </div>
            <button class="rs-update-dismiss">✕</button>
        </div>
    `);
    notice.find('.rs-update-dismiss').on('click', () => {
        try { localStorage.setItem(GAME_DISMISS_KEY, pair); } catch (e) { /* noop */ }
        notice.remove();
    });
    $('body').append(notice);
}

function escapeText(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function check() {
    try {
        // Fetch the deployed script and extract version from the header
        const text = await gmFetchText(INSTALL_URL + '?_=' + Date.now());
        const match = text.match(/@version\s+([\d.]+)/);
        if (!match) return;

        const latestVersion = match[1];
        if (latestVersion !== CURRENT_VERSION) {
            showUpdateNotice(latestVersion);
        }
    } catch (e) {
        // Silently fail
    }
}

function showUpdateNotice(newVersion) {
    // Don't show if already showing
    if ($('#riftscript-update-notice').length) return;

    const notice = $(`
        <div id="riftscript-update-notice" class="rs-update-notice">
            <div class="rs-update-text">
                <strong>RiftScript Update Available</strong>
                <span>v${CURRENT_VERSION} → v${newVersion}</span>
            </div>
            <a href="${INSTALL_URL}" target="_blank" class="rs-update-btn">Update</a>
            <button class="rs-update-dismiss">✕</button>
        </div>
    `);

    notice.find('.rs-update-dismiss').on('click', () => notice.remove());

    $('body').append(notice);
}
