// Detects whether the player is in Multiplayer or Singleplayer mode
import * as events from '../core/events.js';
import { pollUntilDone } from '../core/util.js';

let currentMode = null;
let modePoller = null;

// Polls until we know the mode, then sleeps. Page events restart polling so a
// runtime mode switch (e.g. user toggles SP/MP) is picked up promptly.
// Created lazily in initModeDetector so importing this module has no side
// effects (keeps the node tests free of timers / DOM access).
export function initModeDetector() {
    if (!modePoller) {
        modePoller = pollUntilDone(() => {
            detectMode();
            return currentMode ? false : true;
        }, 1000);
    }
    events.on('page', () => {
        // A page event might be from a mode toggle — re-detect to confirm.
        modePoller.start();
    });
}

export function getMode() {
    return currentMode || 'singleplayer';
}

// True once the nav has told us which character is active.
export function isModeKnown() {
    return currentMode !== null;
}

// Resolves once the mode is known (or after timeoutMs). Lets callers that
// send the `is-solo` header avoid guessing before the nav has rendered.
export function whenModeKnown(timeoutMs = 10_000) {
    if (currentMode) return Promise.resolve(currentMode);
    return new Promise(resolve => {
        const start = Date.now();
        const check = () => {
            if (currentMode || Date.now() - start >= timeoutMs) return resolve(currentMode);
            setTimeout(check, 250);
        };
        check();
    });
}

// Maps the text of the nav's character row to a mode. Client v1.7.1a
// (nav-component, the `.row-button` at the top of the scroll area) renders:
//   - " Add Character "  when the account has no single-player character
//     (`!user.hasSolo && !user.isSolo`) → you can only be on multiplayer;
//   - "Single-player"    when `user.isSolo` (the current character is solo);
//   - "Multiplayer"      when `user.hasSolo` (multiplayer character that also
//     owns a solo character).
// The label names the CURRENT character, not the one you can switch to. If
// both flags were ever set the texts concatenate ("Single-playerMultiplayer");
// isSolo is the one that says which character is active, so single wins.
export function modeFromNavText(text) {
    const t = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!t) return null;
    if (/single[\s-]?player/.test(t)) return 'singleplayer';
    if (t.includes('multiplayer')) return 'multiplayer';
    if (t.includes('add character')) return 'multiplayer';
    return null;
}

function detectMode() {
    let text = $('nav-component .row-button .name').first().text();
    // Fallback for older layouts: first starred .name in the nav.
    if (!text.trim()) text = $('nav-component .name.ng-star-inserted').first().text();
    const mode = modeFromNavText(text);
    if (mode && mode !== currentMode) {
        currentMode = mode;
        events.emit('mode', mode);
    }
}
