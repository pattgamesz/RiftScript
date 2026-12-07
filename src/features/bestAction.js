// Best action card — on non-combat skill action pages, under the Stats /
// Estimates card:
//   1. the unlocked actions of the skill ranked by XP / hour for this player
//      (top 3), and the gap between the action shown and the best one;
//   2. for recipes: materials per hour and how long the bag lasts;
//   3. the next action that unlocks at a higher level and beats the best;
//   4. hours to level 100 and 130 when always using the best unlocked action.
//
// XP / hour comes from the game's own formulas (bridge/gameCalc.js, the
// client's calcEstimates on the player data the game sent). Other levels are
// what-ifs: the skill's exp is patched to that level. Without the formulas
// the base speed is used (estimator.js), scaled to the estimate of the action
// shown, and Outskirts actions are left out (their gate can't be checked).
//
// Unlock rules (game client v1.7.3, skill page canStart / canOutskirts):
//   - action.level <= skill level (level potions and relic level mods can
//     add a few levels; not counted here);
//   - Outskirts: a weapon and a survival rate of 100 (calcSurvival), which
//     depends on gear and combat levels, not on the gathering level;
//   - the tome crafts are one-time crafts (uniqueCraft) and never ranked;
//   - materials must be in the bag: shown per action, not used to rank.
// Read-only: nothing here talks to the game's server.
import * as events from '../core/events.js';
import * as settings from '../core/settings.js';
import { getCachedUser, getUserSnapshotTime } from '../core/userCache.js';
import { levelToExp, expToLevel, debounce, pollWhileVisible } from '../core/util.js';
import { data } from '../game/data.js';
import { gameCalc } from '../bridge/gameCalc.js';
import { fallbackActionsPerHour } from './estimator.js';
import { CURRENCY_FIELD } from './attunementMath.js';
import { injectCssOnce, shortNumber, escapeHtml } from './pageOverlayKit.js';

export const SETTING_KEY = 'best-action';
const CARD_ID = 'rs-best-action';
const CSS_ID = 'rs-best-action-css';

export const GOAL_LEVELS = [100, 130];
const TOP = 3;
const RANK_EVAL = 12;   // unlocked actions checked with the game's formulas (best base rate first)
const NEW_EVAL = 3;     // newly unlocked actions checked per unlock level
const STEP = 5;         // XP / hour re-checked at least every STEP levels (efficiency grows with level)
const MAX_CALLS = 100;  // formula calls per render, at most

// ─── Pure helpers (tested) ────────────────────────────────

const same = (a, b) => String(a) === String(b);

// XP / hour from the base speed and exp of the game data, no bonuses.
export function baseXpPerHour(action) {
    return (+action?.exp || 0) * fallbackActionsPerHour(action?.speed);
}

// One-time crafts: their product is untradeable gear (the six tomes of
// Enchanting, uniqueCraft in the client).
export function isUniqueCraft(D, action) {
    for (const d of D.drops?.byAction?.[action.id] || []) {
        if (!(d.chance >= 1) || (d.type && d.type !== 'GUARANTEED')) continue;
        const it = D.items?.byId?.[d.item];
        if (it?.attributes?.UNTRADEABLE && it.equipment) return true;
    }
    return false;
}

// Rankable actions of a skill: its own activities and Outskirts actions,
// without one-time crafts. [{ id, name, image, level, outskirts, proxy, ingredients }]
export function skillCandidates(D, skillId) {
    const skill = D.skills?.byId?.[skillId];
    if (!skill) return [];
    const out = [];
    const seen = new Set();
    for (const ref of skill.actions || []) {
        const a = D.actions?.byId?.[ref.id];
        if (!a || seen.has(String(a.id))) continue;
        if (a.type !== 'ACTIVITY' && a.type !== 'OUTSKIRTS') continue;
        if (isUniqueCraft(D, a)) continue;
        seen.add(String(a.id));
        out.push({
            id: a.id, name: a.name, image: a.image, level: +a.level || 1,
            outskirts: a.type === 'OUTSKIRTS' || !!a.isOutskirts,
            proxy: baseXpPerHour(a),
            ingredients: D.ingredients?.byAction?.[a.id] || [],
        });
    }
    return out;
}

// Amount of one ingredient in the player's bag; the per-action currencies
// (charcoal, compost, …) are top-level numbers on the user, not items.
export function haveAmount(D, user, ing) {
    if (ing.synthetic) {
        const field = CURRENCY_FIELD[D.items?.byId?.[ing.item]?.name];
        return field ? +(user?.[field] || 0) || 0 : 0;
    }
    const inv = user?.inventory || {};
    return +((inv[ing.item] ?? inv[String(ing.item)])?.amount || 0) || 0;
}

// Materials per hour and how long the bag lasts. null when the action takes
// no materials. { hours, limitId, canStart, rows: [{ itemId, amount, perHour, have, hours }] }
export function feedInfo(D, user, ingredients, actionsPerHour) {
    if (!ingredients?.length) return null;
    const rows = [];
    let hours = Infinity, limitId = null, canStart = true;
    for (const ing of ingredients) {
        const amount = +ing.amount || 1;
        const perHour = amount * (actionsPerHour || 0);
        const have = haveAmount(D, user, ing);
        const h = perHour > 0 ? Math.floor(have / amount) * amount / perHour : Infinity;
        if (have < amount) canStart = false;
        rows.push({ itemId: ing.item, amount, perHour, have, hours: h });
        if (h < hours) { hours = h; limitId = ing.item; }
    }
    return { hours, limitId, canStart, rows };
}

const better = (x, y) => x && (!y || x.xp > y.xp);

// Ranks the unlocked candidates at `level`: the RANK_EVAL best by base rate
// (plus the action shown) go through `rate(action, level)` -> { xp, actions } | null.
export function rankActions({ candidates, level, rate, currentId = null, evalCount = RANK_EVAL }) {
    const unlocked = candidates.filter(a => a.level <= level).sort((a, b) => b.proxy - a.proxy || b.level - a.level);
    const pick = unlocked.slice(0, evalCount);
    const cur = currentId != null && unlocked.find(a => same(a.id, currentId));
    if (cur && !pick.includes(cur)) pick.push(cur);
    const out = [];
    for (const a of pick) {
        const r = rate(a, level);
        if (r && r.xp > 0) out.push({ action: a, xp: r.xp, actions: r.actions || 0 });
    }
    return out.sort((a, b) => b.xp - a.xp || b.action.level - a.action.level);
}

// Walks the levels from `level` (exp `exp`) to the highest goal, always on
// the best unlocked action. Segment boundaries: unlock levels, goals and
// every `step` levels. Time per segment = XP ÷ rate, with the rate averaged
// over the segment's start and end (1 / rate, trapezoid).
// -> { goals: [{ level, hours }], nextUnlock, switches: [{ level, action, xp }] }
export function planToGoals({ candidates, level, exp, best, rate, goals = GOAL_LEVELS, step = STEP, newEval = NEW_EVAL }) {
    const out = { goals: [], nextUnlock: null, switches: [] };
    const open = goals.filter(g => g > level).sort((a, b) => a - b);
    const unlockLevels = [...new Set(candidates.filter(a => a.level > level).map(a => a.level))];
    const end = Math.max(open.length ? open[open.length - 1] : 0, ...unlockLevels, 0);
    if (!best || !(best.xp > 0) || end <= level) {
        out.goals = open.map(g => ({ level: g, hours: null }));
        return out;
    }
    const bounds = new Set([...open, ...unlockLevels.filter(l => l <= end)]);
    for (let l = Math.ceil((level + 1) / step) * step; l < end; l += step) bounds.add(l);
    const sorted = [...bounds].filter(l => l > level).sort((a, b) => a - b);

    let cur = best.action;
    let startRate = best.xp;
    let pos = exp;
    let hours = 0;
    let broken = false;
    for (const B of sorted) {
        const target = levelToExp(B);
        let endRate = null;
        if (!broken) {
            endRate = rate(cur, B)?.xp ?? null;
            const xp = target - pos;
            if (xp > 0) {
                const r0 = startRate, r1 = endRate > 0 ? endRate : startRate;
                hours += xp * (1 / r0 + 1 / r1) / 2;
            }
        }
        pos = Math.max(pos, target);
        if (open.includes(B)) out.goals.push({ level: B, hours: broken ? null : hours });
        if (broken) continue;
        const incumbent = { action: cur, xp: endRate > 0 ? endRate : startRate };
        let top = incumbent;
        const fresh = candidates.filter(a => a.level === B).sort((a, b) => b.proxy - a.proxy).slice(0, newEval);
        for (const a of fresh) {
            const r = rate(a, B);
            if (r && r.xp > 0 && better({ xp: r.xp }, top)) top = { action: a, xp: r.xp };
        }
        if (top !== incumbent) {
            if (!out.nextUnlock) out.nextUnlock = { level: B, action: top.action, xp: top.xp, over: incumbent.action, overXp: incumbent.xp, gain: top.xp / incumbent.xp - 1 };
            out.switches.push({ level: B, action: top.action, xp: top.xp });
        }
        cur = top.action;
        startRate = top.xp;
        if (!(startRate > 0)) broken = true;
    }
    return out;
}

// "45m", "12h 05m", "3d 04h".
export function formatHours(h) {
    if (h == null || !Number.isFinite(h) || h < 0) return '—';
    const min = Math.round(h * 60);
    if (min < 60) return `${min}m`;
    const H = Math.floor(min / 60), M = min % 60;
    if (H < 24) return `${H}h ${String(M).padStart(2, '0')}m`;
    const d = Math.floor(H / 24), hh = H % 24;
    return `${d}d ${String(hh).padStart(2, '0')}h`;
}

export function formatGain(g) {
    if (!Number.isFinite(g)) return '';
    const p = g * 100;
    return `${p >= 0 ? '+' : '−'}${Math.abs(p) >= 10 ? Math.round(Math.abs(p)) : Math.abs(p).toFixed(1).replace(/\.0$/, '')} %`;
}

// ─── Formula access (memoized per player snapshot) ────────

let memo = { key: null, rates: new Map(), gate: null, calls: 0 };

function resetMemo(key) {
    memo = { key, rates: new Map(), gate: null, calls: 0 };
}

// Rate function for the game's formulas: the skill's exp patched to `L`
// unless L is the level the captured player already has.
function formulaRate(skillId, user) {
    const cur = user.skills?.[skillId] || { exp: 0 };
    const userLevel = expToLevel(+cur.exp || 0);
    return (action, L) => {
        const k = `${action.id}|${L}`;
        if (memo.rates.has(k)) return memo.rates.get(k);
        if (memo.calls >= MAX_CALLS) return null;
        memo.calls++;
        const patch = L === userLevel ? null : { skills: { [skillId]: { ...cur, exp: levelToExp(L) } } };
        const r = gameCalc.estimates(skillId, action.id, { patch });
        const v = r ? { xp: r.skillExp, actions: r.actions || 0 } : null;
        memo.rates.set(k, v);
        return v;
    };
}

// The leaf action lists of a skill page (Farming has two Outskirts lists).
export function actionLists(skill) {
    const out = [];
    const walk = groups => {
        for (const g of groups || []) {
            if (g.actions?.length) out.push(g.actions.map(a => String(a.id)));
            walk(g.actionGroups);
        }
    };
    walk(skill?.actionGroups);
    return out;
}

// Outskirts actions whose survival rate allows a start: one survival call
// per page list, as the game computes it over the list it shows.
function outskirtsGate(skill, candidates) {
    if (memo.gate) return memo.gate;
    const ok = new Set();
    const outskirts = new Set(candidates.filter(a => a.outskirts).map(a => String(a.id)));
    for (const list of actionLists(skill)) {
        const ids = list.filter(id => outskirts.has(id));
        if (!ids.length) continue;
        memo.calls++;
        const s = gameCalc.survival(skill.id, ids) || {};
        for (const id of ids) if (s[id]?.rate >= 100) ok.add(id);
    }
    memo.gate = ok;
    return ok;
}

// Fallback: base rate scaled to the estimator's numbers for the action shown.
function fallbackRate(current) {
    const est = events.last('estimation');
    let xpF = 1, actF = 1;
    const base = current ? baseXpPerHour(current) : 0;
    if (est && current && same(est.actionId, current.id) && base > 0 && est.xpPerHour > 0) {
        xpF = est.xpPerHour / base;
        const baseAct = fallbackActionsPerHour(current.speed);
        if (baseAct > 0 && est.actionsPerHour > 0) actF = est.actionsPerHour / baseAct;
    }
    return a => {
        const act = data.actions.byId[a.id];
        return act ? { xp: a.proxy * xpF, actions: fallbackActionsPerHour(act.speed) * actF } : null;
    };
}

// Current level / exp of the skill: the action page's exp row when it shows
// this skill, else the captured exp, raised to the sidebar level if the game
// levelled up locally since its last sync.
function skillProgress(skillId, user) {
    const userExp = +(user?.skills?.[skillId]?.exp || 0);
    const ax = events.last('action-exp');
    if (ax && same(ax.id, skillId) && ax.exp > 0) return { exp: Math.max(ax.exp, userExp), level: expToLevel(Math.max(ax.exp, userExp)) };
    const side = +(events.last('levels')?.[skillId]?.level || 0);
    const exp = side > expToLevel(userExp) ? levelToExp(side) : userExp;
    return { exp, level: expToLevel(exp) };
}

// Everything the card shows, or null. Falls back to the base rates when the
// game's formulas are unavailable or give nothing.
function compute(skill, action, user) {
    const sid = skill.id;
    const candidates = skillCandidates(data, sid);
    if (!candidates.length) return null;
    const useFormulas = !gameCalc.isDisabled() && gameCalc.available();
    const key = [useFormulas ? 'f' : 'b', getUserSnapshotTime(), sid].join('|');
    if (memo.key !== key) resetMemo(key);
    memo.calls = 0;
    const progress = skillProgress(sid, user);
    if (useFormulas) {
        const c = computeWith('formulas', skill, action, user, candidates, progress);
        if (c.best) return c;
    }
    return computeWith('base', skill, action, user, candidates, progress);
}

function computeWith(source, skill, action, user, candidates, { exp, level }) {
    const current = candidates.find(a => same(a.id, action.id)) || null;
    let rate, pool, outskirtsNote = null;
    const hasOutskirts = candidates.some(a => a.outskirts);
    if (source === 'formulas') {
        rate = formulaRate(skill.id, user);
        const gate = outskirtsGate(skill, candidates);
        pool = candidates.filter(a => !a.outskirts || gate.has(String(a.id)));
        if (hasOutskirts) outskirtsNote = 'gate';
    } else {
        rate = fallbackRate(data.actions.byId[action.id]);
        pool = candidates.filter(a => !a.outskirts);
        if (hasOutskirts) outskirtsNote = 'skipped';
    }
    const ranking = rankActions({ candidates: pool, level, rate, currentId: current && pool.includes(current) ? current.id : null });
    const currentGated = !!current && current.outskirts && !pool.includes(current);
    let currentRate = ranking.find(r => same(r.action.id, action.id)) || null;
    if (!currentRate && current && !currentGated && current.level <= level) {
        const r = rate(current, level);
        if (r && r.xp > 0) currentRate = { action: current, xp: r.xp, actions: r.actions || 0 };
    }
    const best = ranking[0] || null;
    const startable = ranking.find(r => !r.action.ingredients.length || feedInfo(data, user, r.action.ingredients, r.actions)?.canStart) || null;
    const plan = planToGoals({ candidates: pool, level, exp, best, rate });
    return {
        skill, action, current, currentRate, currentGated, level, exp, ranking, best, startable, plan,
        source, outskirtsNote,
        crafting: pool.some(a => a.ingredients.length),
        partial: source === 'formulas' && memo.calls >= MAX_CALLS,
    };
}

// ─── Rendering ────────────────────────────────────────────

const img = src => (src ? `<img src="/assets/${escapeHtml(src)}" alt="">` : '<span class="rs-ba-noimg"></span>');
const itemName = id => data.items?.byId?.[id]?.name || `#${id}`;
const xpH = x => `${shortNumber(x)} XP/h`;

function feedLine(user, r) {
    const f = feedInfo(data, user, r.action.ingredients, r.actions);
    if (!f) return '';
    const needs = f.rows.map(x => `${shortNumber(x.perHour)} ${escapeHtml(itemName(x.itemId))}/h`).join(', ');
    let have, cls = '';
    if (!f.canStart) { have = `not enough ${escapeHtml(itemName(f.rows.find(x => x.have < x.amount).itemId))} for one action`; cls = ' rs-ba-bad'; }
    else if (!Number.isFinite(f.hours)) have = '';
    else { have = `you have ${formatHours(f.hours)}`; if (f.hours < 1) cls = ' rs-ba-warn'; }
    return `<div class="rs-ba-sub${cls}">needs ${needs}${have ? ' · ' + have : ''}</div>`;
}

function rowHtml(user, r, i, currentId) {
    const cur = same(r.action.id, currentId);
    return `<div class="rs-ba-row${cur ? ' rs-ba-current' : ''}">
        <span class="rs-ba-rank">${i + 1}</span>${img(r.action.image)}
        <div class="rs-ba-col"><div class="rs-ba-name">${escapeHtml(r.action.name)}${r.action.outskirts ? ' <span class="rs-ba-tag">Outskirts</span>' : ''}</div>${feedLine(user, r)}</div>
        <div class="rs-ba-val">${xpH(r.xp)}<div class="rs-ba-lv">Lv ${r.action.level}</div></div>
    </div>`;
}

export function cardHtml(c, user) {
    if (!c.best) return `<div class="rs-ba-note">No unlocked action to rank.</div>`;
    let html = '';
    // Gap between the action shown and the best.
    let gap;
    if (c.current && c.current.level > c.level) gap = `This action needs Lv ${c.current.level}. Best now: <b>${escapeHtml(c.best.action.name)}</b> ${xpH(c.best.xp)}.`;
    else if (c.currentGated && c.source === 'formulas') gap = `Your gear doesn't pass this Outskirts action yet. Best: <b>${escapeHtml(c.best.action.name)}</b> ${xpH(c.best.xp)}.`;
    else if (c.currentRate && same(c.currentRate.action.id, c.best.action.id)) gap = 'This is the best action you have unlocked.';
    else if (c.currentRate) gap = `Best: <b>${escapeHtml(c.best.action.name)}</b> ${xpH(c.best.xp)}, ${formatGain(c.best.xp / c.currentRate.xp - 1)} vs this action.`;
    else gap = `Best: <b>${escapeHtml(c.best.action.name)}</b> ${xpH(c.best.xp)}.`;
    html += `<div class="rs-ba-note">${gap}</div>`;

    html += c.ranking.slice(0, TOP).map((r, i) => rowHtml(user, r, i, c.action.id)).join('');
    if (c.startable && c.startable !== c.best) {
        html += `<div class="rs-ba-note">Best you have the materials for: <b>${escapeHtml(c.startable.action.name)}</b> ${xpH(c.startable.xp)} (${formatGain(c.startable.xp / c.best.xp - 1)}).</div>`;
    } else if (!c.startable && c.crafting) {
        html += '<div class="rs-ba-note rs-ba-bad">You don\'t have the materials for any of these.</div>';
    }

    // Next unlock.
    const nu = c.plan.nextUnlock;
    html += '<div class="rs-ba-head">Next unlock</div>';
    html += nu
        ? `<div class="rs-ba-row">${img(nu.action.image)}<div class="rs-ba-col"><div class="rs-ba-name">Lv ${nu.level}: ${escapeHtml(nu.action.name)}</div>`
            + `<div class="rs-ba-sub">${formatGain(nu.gain)} XP/h over ${escapeHtml(nu.over.name)} at Lv ${nu.level}</div></div>`
            + `<div class="rs-ba-val">${xpH(nu.xp)}</div></div>`
        : `<div class="rs-ba-note">No better action unlocks above Lv ${c.level}.</div>`;

    // Time to goal.
    if (c.plan.goals.length) {
        html += '<div class="rs-ba-head">Time to level</div>';
        for (const g of c.plan.goals) {
            html += `<div class="rs-ba-row rs-ba-goal"><div class="rs-ba-col"><div class="rs-ba-name">Lv ${g.level}</div></div><div class="rs-ba-val">${formatHours(g.hours)}</div></div>`;
        }
    }

    const notes = [];
    notes.push(c.source === 'formulas'
        ? 'XP/h from the game\'s own formulas for your character; other levels are what-ifs.'
        : 'Approximate: game formulas unavailable, base speed scaled to this action\'s estimate.');
    if (c.plan.goals.length) notes.push(`Time to level: always on the best unlocked action, switching when a better one unlocks, rates re-checked every ${STEP} levels${c.crafting ? ', materials assumed' : ''}.`);
    if (c.outskirtsNote === 'gate') notes.push('Outskirts: only actions your gear passes now.');
    if (c.outskirtsNote === 'skipped') notes.push('Outskirts actions not ranked.');
    notes.push('Level potions and relic level bonuses are not counted.');
    if (c.partial) notes.push('Some levels were not checked (calculation limit).');
    html += `<div class="rs-ba-foot">${notes.map(escapeHtml).join(' ')}</div>`;
    return html;
}

// ─── DOM ──────────────────────────────────────────────────

function findStatsCard() {
    return $('skill-page .card > .tabs > button')
        .filter((_i, el) => $(el).text().trim() === 'Stats')
        .first().closest('.card');
}

const isRsNode = el => /(^|\s)rs-/.test(el.className || '') || /^rs-/.test(el.id || '');

// The card sits after the Stats card with only RiftScript cards in between
// (other RiftScript cards may sit there too; none is moved).
function placed($stats, card) {
    for (let el = $stats[0]?.nextElementSibling; el; el = el.nextElementSibling) {
        if (el === card) return true;
        if (!isRsNode(el)) return false;
    }
    return false;
}

function cleanup() {
    $(`#${CARD_ID}`).remove();
}

function resolvePage() {
    const page = events.last('page');
    if (page?.type !== 'action' || !data.ready) return null;
    const skill = data.skills.byId[page.skill] || data.skills.byTechnicalName?.[page.skillRaw];
    const action = data.actions.byId[page.action] || data.actions.byTechnicalName?.[page.actionRaw];
    if (!skill || !action) return null;
    if (skill.type === 'Combat' || skill.type === 'Misc') return null;
    return { skill, action };
}

function tick() {
    if (typeof $ === 'undefined') return;
    if (!settings.getOnDefault(SETTING_KEY)) { cleanup(); return; }
    const p = resolvePage();
    const resp = getCachedUser();
    if (!p || !resp?.user) { cleanup(); return; }
    const $stats = findStatsCard();
    if (!$stats.length) return; // still rendering; poll again

    let c;
    try { c = compute(p.skill, p.action, resp.user); } catch (e) { console.error('[RiftScript] best action', e); return; }
    if (!c) { cleanup(); return; }

    let $card = $(`#${CARD_ID}`);
    if ($card.length && !placed($stats, $card[0])) { $card.remove(); $card = $(); }
    if (!$card.length) {
        $card = $(`<div class="card rs-ba-card" id="${CARD_ID}">
            <div class="rs-ba-header"><div class="rs-ba-title">Best action</div><span class="rs-ba-src"></span></div>
            <div class="rs-ba-body"></div></div>`);
        $stats.after($card);
    }
    const src = c.source === 'formulas' ? 'game formulas' : 'approx.';
    const $src = $card.find('.rs-ba-src');
    if ($src.text() !== src) $src.text(src);
    const html = cardHtml(c, resp.user);
    const $body = $card.children('.rs-ba-body');
    if ($body.data('rsHtml') !== html) { $body.html(html); $body.data('rsHtml', html); }
}

const CSS = `
#${CARD_ID} {
    margin-top: var(--gap, 16px);
    background-color: #0d2234;
    box-shadow: 0 6px 12px -6px #0006;
    border-radius: 4px;
    overflow: hidden;
}
#${CARD_ID} .rs-ba-header { display: flex; align-items: center; gap: 8px; padding: 12px var(--gap, 16px); }
#${CARD_ID} .rs-ba-title { font-weight: 600; letter-spacing: .25px; flex: 1; }
#${CARD_ID} .rs-ba-src { color: #aaa; font-size: .8em; }
#${CARD_ID} .rs-ba-note, #${CARD_ID} .rs-ba-foot {
    padding: 10px var(--gap, 16px);
    border-top: 1px solid #263849;
    line-height: 1.4;
}
#${CARD_ID} .rs-ba-note b { font-weight: 600; }
#${CARD_ID} .rs-ba-foot { color: #aaa; font-size: .8em; }
#${CARD_ID} .rs-ba-head {
    padding: 10px var(--gap, 16px) 4px;
    border-top: 1px solid #263849;
    background-color: #061a2e;
    color: #aaa;
    font-size: .85em;
    font-weight: 600;
}
#${CARD_ID} .rs-ba-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px var(--gap, 16px);
    border-top: 1px solid #263849;
}
#${CARD_ID} .rs-ba-row.rs-ba-current { box-shadow: inset 3px 0 0 #53bd73; }
#${CARD_ID} .rs-ba-row img, #${CARD_ID} .rs-ba-noimg { width: 24px; height: 24px; flex-shrink: 0; }
#${CARD_ID} .rs-ba-rank { width: 14px; color: #aaa; font-size: .85em; text-align: center; flex-shrink: 0; }
#${CARD_ID} .rs-ba-col { flex: 1; min-width: 0; }
#${CARD_ID} .rs-ba-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${CARD_ID} .rs-ba-sub { color: #aaa; font-size: .8em; line-height: 1.35; }
#${CARD_ID} .rs-ba-val { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
#${CARD_ID} .rs-ba-lv { color: #aaa; font-size: .8em; }
#${CARD_ID} .rs-ba-tag {
    margin-left: 4px;
    padding: 0 4px;
    border-radius: 3px;
    background: #ffffff0a;
    color: #aaa;
    font-size: .75em;
}
#${CARD_ID} .rs-ba-warn { color: #e0b050; }
#${CARD_ID} .rs-ba-bad { color: #e06060; }
`;

let started = false;

export function initBestAction() {
    if (started) return;
    started = true;
    injectCssOnce(CSS_ID, CSS);
    const soon = debounce(tick, 300);
    events.on('page', () => { cleanup(); soon(); });
    events.on('user-data', soon);
    events.on('game-data', soon);
    events.on('estimation', soon);
    pollWhileVisible(tick, 1000);
}
