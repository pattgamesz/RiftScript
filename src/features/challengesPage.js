// Challenges page (<challenges-page>, game client v1.7.1a): keeps the action
// buttons in one spot across the steps, and can lock tiers the player does not
// want to start by accident (Grandmaster by default when switched on).
//
// Game layout (two columns from 750px, stacked below that with the tier list
// on top):
//   .groups
//     .group.last   challenge column: title card (name, image, description
//                   while nothing is started), then per state
//                     not started: .categories (region buttons), Requirements,
//                                  Rewards, .buttons [Buy][Start]
//                     active:      Steps, .buttons [View Action][Auto Complete]
//                     complete:    Select Skill, Reward, [Claim Reward]
//                   (+ .divider and the Stats card below 750px)
//     .group        "Challenges" card: one button.row per tier (.row-active =
//                   the tier on view), Stats card from 750px
// The action row sits below cards whose height depends on the state (the
// title card loses its description, Steps has 1-3 rows, Select Skill lists 6
// or 17 skills), so Start, View Action / Auto Complete and Claim Reward all end
// up at different heights.
//
// Fixed buttons (default on): CSS `order` moves the action row (or the Claim
// Reward button) to the top of the challenge column. Nothing is hidden, the
// game's elements are not moved in the DOM, and since the rules key off the
// game's own classes they keep working when Angular re-renders. The right
// half of the row is always the next step: Start -> Auto Complete (or the
// full-width View Action) -> Claim Reward -> Start.
//
// Blocked tiers (default off): the tier row is greyed out with a note and
// can't be picked (pointer-events off plus a capture-phase click guard that
// only cancels that click). If a blocked tier is on view anyway (the game
// opens the page on the highest unlocked tier), Buy and Start are disabled
// the same way until the player picks another tier. Nothing is ever chosen
// for the player.
import * as settings from '../core/settings.js';
import { data } from '../game/data.js';
import { pageLoop, injectCssOnce } from './pageOverlayKit.js';

export const FIXED_KEY = 'challenge-fixed-buttons';
export const BLOCK_GRANDMASTER_KEY = 'challenge-block-grandmaster';
export const MAX_TIER_KEY = 'challenge-max-tier';
export const GRANDMASTER_TIER = 7;

const STYLE_ID = 'rs-challenges-css';
const FIXED_CLASS = 'rs-ch-fixed';
const BLOCKED_ROW = 'rs-ch-blocked-tier';
const BLOCKED_ACTIONS = 'rs-ch-blocked-actions';
const NOTE_ATTR = 'data-rs-ch-note';
const BUY_MODAL_TITLE = 'Challenge Entry';

// Game data `challenges` (v1.7.1a), used until the game data has loaded.
export const DEFAULT_TIERS = [
    { tier: 1, name: 'Beginner Challenge' },
    { tier: 2, name: 'Easy Challenge' },
    { tier: 3, name: 'Medium Challenge' },
    { tier: 4, name: 'Hard Challenge' },
    { tier: 5, name: 'Expert Challenge' },
    { tier: 6, name: 'Master Challenge' },
    { tier: 7, name: 'Grandmaster Challenge' },
    { tier: 8, name: 'Legendary Challenge' },
];

// ─── Pure helpers ─────────────────────────────────────────

const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

export function tierList() {
    const list = data.challenges?.list;
    return Array.isArray(list) && list.some(c => c?.name && Number.isFinite(+c.tier)) ? list : DEFAULT_TIERS;
}

// Tier number for a tier name as the game renders it ("Master Challenge"), or null.
export function tierOfName(name, tiers = DEFAULT_TIERS) {
    const n = norm(name);
    if (!n) return null;
    const hit = tiers.find(t => norm(t.name) === n);
    return hit ? +hit.tier : null;
}

// Tier numbers that can't be picked: Grandmaster when `blockGrandmaster`, and
// every tier above `maxTier` when that is > 0.
export function blockedTiers({ blockGrandmaster = false, maxTier = 0 } = {}, tiers = DEFAULT_TIERS) {
    const out = new Set();
    const max = Number(maxTier) > 0 ? Math.floor(Number(maxTier)) : 0;
    for (const t of tiers) {
        const tier = +t.tier;
        if (!Number.isFinite(tier)) continue;
        if (blockGrandmaster && tier === GRANDMASTER_TIER) out.add(tier);
        if (max && tier > max) out.add(tier);
    }
    return out;
}

export function readOptions() {
    const tiers = tierList();
    const blocked = blockedTiers({
        blockGrandmaster: !!settings.get(BLOCK_GRANDMASTER_KEY, false),
        maxTier: Number(settings.get(MAX_TIER_KEY, 0)) || 0,
    }, tiers);
    return { fixed: settings.getOnDefault(FIXED_KEY), blocked, tiers };
}

// ─── DOM reading (game elements are only read here) ───────

const textOf = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();

export function challengeColumn(page) {
    return page?.querySelector('.groups > .group.last') || null;
}

export function tierRows(page) {
    return page ? [...page.querySelectorAll('.groups > .group:not(.last) button.row')] : [];
}

// Region buttons are only rendered while no challenge is started.
export function isNotStarted(page) {
    return !!challengeColumn(page)?.querySelector(':scope > .categories');
}

// Name of the tier on view: the highlighted tier row, else the title card.
export function selectedTierName(page) {
    const active = tierRows(page).find(r => r.classList.contains('row-active'));
    if (active) return textOf(active.querySelector('.name'));
    return textOf(challengeColumn(page)?.querySelector(':scope > .card .header .name'));
}

function rowBlocked(row, page, opts) {
    const tier = tierOfName(textOf(row.querySelector('.name')), opts.tiers);
    if (tier == null || !opts.blocked.has(tier)) return false;
    // A challenge of that tier already running (started before the setting
    // was switched on): leave its row alone so its state stays readable.
    return isNotStarted(page) || !row.classList.contains('row-active');
}

function selectedBlocked(page, opts) {
    if (!opts.blocked.size || !isNotStarted(page)) return false;
    const tier = tierOfName(selectedTierName(page), opts.tiers);
    return tier != null && opts.blocked.has(tier);
}

// True when a click on `target` would pick a blocked tier, or buy / start a
// challenge while a blocked tier is on view. Read from the DOM at click time.
export function isBlockedClick(target, opts) {
    if (!opts?.blocked?.size || !target?.closest) return false;
    const page = target.closest('challenges-page');
    if (!page) return false;
    const row = target.closest('button.row');
    if (row && tierRows(page).includes(row)) return rowBlocked(row, page, opts);
    const button = target.closest('button');
    if (!button) return false;
    const column = challengeColumn(page);
    // Buy / Start (the only buttons in the action row before a challenge is started).
    if (column && button.parentElement?.classList.contains('buttons') && button.parentElement.parentElement === column) {
        return selectedBlocked(page, opts);
    }
    // "Buy" in the Challenge Entry dialog (Cancel is .warn).
    const modal = button.closest('modal-component');
    if (modal && button.classList.contains('action') && !button.classList.contains('warn')
        && textOf(modal.querySelector('.header .name')) === BUY_MODAL_TITLE) {
        return selectedBlocked(page, opts);
    }
    return false;
}

// ─── DOM marking (classes / attributes only) ──────────────

function setAttr(el, name, value) {
    if (value == null) { if (el.hasAttribute(name)) el.removeAttribute(name); }
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

// Idempotent: only touches the DOM when something changes.
export function markPage(page, opts, doc = page?.ownerDocument) {
    doc?.documentElement?.classList.toggle(FIXED_CLASS, !!opts.fixed);
    if (!page) return;
    for (const row of tierRows(page)) {
        const blocked = opts.blocked.size > 0 && rowBlocked(row, page, opts);
        row.classList.toggle(BLOCKED_ROW, blocked);
        setAttr(row, 'aria-disabled', blocked ? 'true' : null);
    }
    const column = challengeColumn(page);
    const actionsBlocked = selectedBlocked(page, opts);
    const name = actionsBlocked ? selectedTierName(page) : '';
    for (const row of column ? column.querySelectorAll(':scope > .buttons') : []) {
        row.classList.toggle(BLOCKED_ACTIONS, actionsBlocked);
        setAttr(row, NOTE_ATTR, actionsBlocked ? `${name} is blocked in RiftScript settings. Pick another tier to start one.` : null);
    }
}

export function unmarkPage(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return;
    doc.documentElement?.classList.remove(FIXED_CLASS);
    for (const el of doc.querySelectorAll(`.${BLOCKED_ROW}`)) {
        el.classList.remove(BLOCKED_ROW);
        el.removeAttribute('aria-disabled');
    }
    for (const el of doc.querySelectorAll(`.${BLOCKED_ACTIONS}`)) {
        el.classList.remove(BLOCKED_ACTIONS);
        el.removeAttribute(NOTE_ATTR);
    }
}

// ─── CSS ──────────────────────────────────────────────────

const COL = `html.${FIXED_CLASS} challenges-page .groups > .group.last`;
const CSS = `
${COL} { display: flex; flex-direction: column; }
${COL} > .buttons,
${COL} > .action-button { order: -1; margin-top: 0 !important; margin-bottom: var(--gap, 16px); }
${COL} > .buttons > .action-button { margin-top: 0 !important; }
@media (max-width: 749px) {
    /* Keeps the page at least a screen tall below the buttons, so it can't get
       shorter than the scroll position (and shift the buttons) between steps. */
    ${COL} { min-height: 100vh; }
}

challenges-page button.row.${BLOCKED_ROW} { pointer-events: none; cursor: default; }
challenges-page button.row.${BLOCKED_ROW} > .image,
challenges-page button.row.${BLOCKED_ROW} > .amount { opacity: .4; filter: grayscale(1); }
challenges-page button.row.${BLOCKED_ROW} .name { color: #aaa; line-height: 16px; }
challenges-page button.row.${BLOCKED_ROW} .name::after {
    content: 'Blocked in RiftScript settings';
    display: block; font-size: 12px; line-height: 14px; font-weight: 400; color: #db6565;
}

challenges-page .group.last > .buttons.${BLOCKED_ACTIONS} { flex-wrap: wrap; }
challenges-page .group.last > .buttons.${BLOCKED_ACTIONS} > button {
    flex: 1 1 0; min-width: 0; opacity: .4; filter: grayscale(1); pointer-events: none; cursor: default;
}
challenges-page .group.last > .buttons.${BLOCKED_ACTIONS}::after {
    content: attr(${NOTE_ATTR});
    flex: 0 0 100%; font-size: 12px; line-height: 16px; color: #db6565; text-align: center;
}
`;

// ─── Wiring ───────────────────────────────────────────────

let loop = null;

function apply() {
    markPage(document.querySelector('challenges-page'), readOptions());
}

// Capture-phase click listener on the document.
export function guardClick(e) {
    const page = e.target?.closest?.('challenges-page');
    if (!page) return;
    if (isBlockedClick(e.target, readOptions())) {
        e.preventDefault();
        e.stopPropagation();
        return;
    }
    // The game re-renders during this click; re-mark right after it.
    setTimeout(() => loop?.refresh(), 0);
}

export function initChallengesPage() {
    injectCssOnce(STYLE_ID, CSS);
    document.addEventListener('click', guardClick, true);
    loop = pageLoop({
        pageType: 'challenges',
        tag: 'challenges-page',
        enabled: () => { const o = readOptions(); return o.fixed || o.blocked.size > 0; },
        apply,
        cleanup: () => unmarkPage(),
        ms: 300,
    });
}
