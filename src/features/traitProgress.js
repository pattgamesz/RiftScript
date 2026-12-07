// Traits page: progress to the next level on every equipped and unequipped
// trait row.
//
// Curve (game client v1.7.1a):
//   exp for level L:  L = 1 -> 0; L <= 100 -> floor(1.2 * L^3.5);
//                     else floor(12e6 * (3500^0.01)^(L - 100))
//   level of exp x:   x <= 0 -> 1; x <= 12e6 -> floor(((x + 1) / 1.2)^(1/3.5));
//                     else floor(ln((x + 1) / 12e6) / ln(3500^0.01) + 100)
//   trait level = min(levelOf(floor(storage[id].exp)), 130)
//   progress %  = floor((exp - exp(L)) / (exp(L + 1) - exp(L)) * 1e4) / 100, 100 at level 130
// (the same number the game shows as "XP Progress" when a trait is opened).
import { data } from '../game/data.js';
import { getCachedUser } from '../core/userCache.js';
import { getOnDefault } from '../core/settings.js';
import { pageLoop, injectCssOnce, shortNumber } from './pageOverlayKit.js';

const KEY = 'trait-progress';
const CHIP_CLASS = 'rs-tp-chip';
const STYLE_ID = 'rs-trait-progress-css';
export const TRAIT_MAX_LEVEL = 130;

const STEP = Math.pow(3500, 0.01);

export function traitExpForLevel(level) {
    if (level === 1) return 0;
    if (level <= 100) return Math.floor(1.2 * Math.pow(level, 3.5));
    return Math.floor(12e6 * Math.pow(STEP, level - 100));
}

export function traitLevelOfExp(exp) {
    if (exp <= 0) return 1;
    if (exp <= 12e6) return Math.floor(Math.pow((exp + 1) / 1.2, 1 / 3.5));
    return Math.floor(Math.log((exp + 1) / 12e6) / Math.log(STEP) + 100);
}

// Pure: {level, max, percent, expInto, expSpan, expToNext} for a trait's exp.
export function traitProgress(rawExp) {
    const exp = Math.floor(+rawExp || 0);
    const level = Math.min(traitLevelOfExp(exp), TRAIT_MAX_LEVEL);
    if (level >= TRAIT_MAX_LEVEL) return { level, max: true, percent: 100, expInto: 0, expSpan: 0, expToNext: 0 };
    const lo = traitExpForLevel(level);
    const hi = traitExpForLevel(level + 1);
    const percent = Math.floor((exp - lo) / (hi - lo) * 1e4) / 100;
    return { level, max: false, percent, expInto: exp - lo, expSpan: hi - lo, expToNext: Math.max(0, hi - exp) };
}

// ─── DOM ──────────────────────────────────────────────────

const CSS = `
traits-page .${CHIP_CLASS} {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    margin-left: var(--margin, 12px);
    white-space: nowrap;
    line-height: 1.2;
    font-size: 0.9em;
}
traits-page .${CHIP_CLASS} .rs-tp-pct { color: #fff; font-weight: 600; }
traits-page .${CHIP_CLASS} .rs-tp-next { color: #aaa; font-size: 0.8em; }
traits-page .${CHIP_CLASS}.rs-tp-max .rs-tp-pct { color: #53bd73; }
traits-page .${CHIP_CLASS}.rs-tp-stale { opacity: 0.45; }
`;

function cleanup() {
    document.querySelectorAll(`traits-page .${CHIP_CLASS}`).forEach(n => n.remove());
}

let nameIndex = null;
function traitIdForName(name) {
    if (!nameIndex) {
        const list = data.traits?.list;
        if (!list?.length) return null;
        nameIndex = Object.fromEntries(list.map(t => [t.name, t.id]));
    }
    return nameIndex[name] ?? null;
}

// Level the row shows: unequipped rows "Lv. N" in .level, equipped rows
// "Lv. start -> current" in .diff (last number).
function shownLevel(row) {
    const diff = row.querySelector('.diff');
    const txt = diff ? diff.textContent : row.querySelector('.level')?.textContent || '';
    const nums = txt.match(/\d+/g);
    return nums ? +nums[nums.length - 1] : null;
}

function apply() {
    const user = getCachedUser()?.user;
    const storage = user?.traits?.storage;
    if (!storage || !data.traits) return;
    for (const row of document.querySelectorAll('traits-page button.row')) {
        const title = row.querySelector('.title');
        if (!title) continue;
        const id = traitIdForName(title.textContent.trim());
        const existing = row.querySelector(`:scope > .${CHIP_CLASS}`);
        const t = id != null ? (storage[id] ?? storage[String(id)]) : null;
        if (!t) { existing?.remove(); continue; }
        const p = traitProgress(t.exp);
        const shown = shownLevel(row);
        const stale = shown != null && shown !== p.level;
        const html = p.max
            ? '<span class="rs-tp-pct">Max</span>'
            : `<span class="rs-tp-pct">${p.percent.toFixed(2)}%</span><span class="rs-tp-next">${shortNumber(p.expToNext)} XP to Lv. ${p.level + 1}</span>`;
        const title2 = stale
            ? 'Player data is older than this page; it updates with the next player data refresh.'
            : p.max ? `Lv. ${TRAIT_MAX_LEVEL} (max)` : `Lv. ${p.level}: ${p.expInto.toLocaleString()} / ${p.expSpan.toLocaleString()} XP`;
        const cls = `${CHIP_CLASS}${p.max ? ' rs-tp-max' : ''}${stale ? ' rs-tp-stale' : ''}`;
        const sig = cls + html + title2;
        if (existing && existing.dataset.sig === sig) continue;
        const el = existing || document.createElement('div');
        el.className = cls;
        el.dataset.sig = sig;
        el.innerHTML = html;
        el.title = title2;
        if (!existing) row.appendChild(el);
    }
}

export function initTraitProgress() {
    injectCssOnce(STYLE_ID, CSS);
    pageLoop({ pageType: 'traits', tag: 'traits-page', enabled: () => getOnDefault(KEY), apply, cleanup });
}
