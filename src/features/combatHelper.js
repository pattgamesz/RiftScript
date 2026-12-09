// Combat helper card — under the Stats/Estimates card of an action page:
//
//   Fight pages (One-handed, Two-handed, Ranged, Defense; a monster of the
//   Normal or Elite list selected): the monsters of that list the player has
//   the level for, ranked by XP/h with the worn gear — XP/h, kills/h, food/h,
//   keys/h (elites) and the game's survival rating. The selected monster is
//   marked.
//   Outskirts pages (a gathering skill's Outskirts list): whether each action
//   passes the start gate and what is missing.
//   Both: the next upgrade step of every worn combat piece (slots 1-6), tried
//   one at a time, and the 1-3 steps that help most.
//
// Numbers: the game's own formulas (bridge/gameCalc.js) on the player data the
// game sent: calcSurvival → { rate, food, actions, keys } per hour for the
// list, calcEstimates → skill XP/h per action. A what-if swaps one equipment
// slot in the copy of the player object (patch). Without the formulas the
// fight ranking is hidden; the Outskirts gate falls back to RiftScript's copy
// of the game's win-chance maths (combatCalc.js).
//
// Rules (game client v1.7.3):
//   - The action list disables actions above the skill level (+ potion bonus)
//     and shows survival only for the others.
//   - Fight survival `rate`: 0..99, 99.9 (≤ 1 defeat per 4.8 h), 99.99; the
//     list colours ≥ 99.99 / ≥ 99.9. Here ≥ 99.9 counts as safe.
//   - Fights need food (slot 200) and a weapon of the skill's style (Defense:
//     any style); elites also need their Elite Key worn (slot 205).
//   - Outskirts: start only when rate ≥ 100, i.e. a ≥ 85 % chance to beat the
//     area's monster (food not counted), with a weapon of any style.
//   - Fight XP depends on the weapon (combat XP %, style) but not on armour,
//     so an armour step only changes which monster is safe, and the food.
//   - Upgrades (item.upgradeData, see upgradeCosts.js): base → Superior →
//     Exquisite → Perfect → next metal's Superior. A base piece above Copper
//     has no chain of its own: its Superior is made from the Perfect piece of
//     the metal below.
import * as events from '../core/events.js';
import { getOnDefault } from '../core/settings.js';
import { getCachedUser, getUserSnapshotTime } from '../core/userCache.js';
import { expToLevel, levelToExp, pollWhileVisible } from '../core/util.js';
import { gameCalc, skillLevelPatch } from '../bridge/gameCalc.js';
import { mergeUser } from '../bridge/shared/capture.js';
import { data } from '../game/data.js';
import { weaponStyle, winChance, outskirtsRate, regionPercent, monsterSpeedSeconds } from './combatCalc.js';
import { formatCount, escapeHtml } from './itemValue.js';
import { injectCssOnce } from './pageOverlayKit.js';

export const SETTING_KEY = 'combat-helper';
const CARD_ID = 'rs-combat-helper';
const CSS_ID = 'rs-combat-helper-css';
const TOP_N = 5;
const MAX_GAINS = 3;
const COMPUTE_DELAY_MS = 400;

export const SAFE_RATE = 99.9;          // client action list: ≥ 99.9 medium, ≥ 99.99 easy
export const OUTSKIRTS_GATE = 100;      // client jP
export const OUTSKIRTS_WIN = 0.85;      // client Qo / Ks
export const SKILL_STYLE = { 6: 'OneHanded', 7: 'TwoHanded', 14: 'Ranged', 8: null };
export const COMBAT_SKILLS = Object.keys(SKILL_STYLE).map(Number);
const STYLE_SKILL = { OneHanded: 6, TwoHanded: 7, Ranged: 14 };
const STYLE_LABEL = { OneHanded: 'One-handed', TwoHanded: 'Two-handed', Ranged: 'Ranged' };
export const GEAR_SLOTS = [
    { slot: 1, label: 'Weapon' }, { slot: 2, label: 'Shield' }, { slot: 3, label: 'Helmet' },
    { slot: 4, label: 'Body' }, { slot: 5, label: 'Gloves' }, { slot: 6, label: 'Boots' },
];
const FOOD_SLOT = 200;
const ELITE_KEY_SLOT = 205;
const ARMOUR_SLOTS = [2, 3, 4, 5, 6];
const REGION_RUNE_SLOTS = [11, 12, 13, 14, 15, 23];
const REGION_STATS = ['forestDamagePercent', 'forestBlockPercent', 'mountainDamagePercent', 'mountainBlockPercent', 'oceanDamagePercent', 'oceanBlockPercent'];

// ─── Pure helpers (tested) ────────────────────────────────

const same = (a, b) => a != null && b != null && String(a) === String(b);
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

// The innermost action group of the skill page that lists `actionId`
// (combat: region → Normal / Elite; gathering: Village / Outskirts).
// → { name, ids } or null.
export function actionGroupOf(skill, actionId) {
    const walk = (groups, path) => {
        for (const g of groups || []) {
            const p = [...path, g.name].filter(Boolean);
            const inner = walk(g.actionGroups, p);
            if (inner) return inner;
            if ((g.actions || []).some(a => same(a.id ?? a, actionId))) return { name: p.join(' · '), ids: g.actions.map(a => a.id ?? a) };
        }
        return null;
    };
    const hit = walk(skill?.actionGroups, []);
    if (hit) return hit;
    const all = (skill?.actions || []).map(a => a.id ?? a);
    return all.some(id => same(id, actionId)) ? { name: '', ids: all } : null;
}

// What the card shows for this page: { kind: 'combat' | 'outskirts', skillId, actionId, group, actions } or null.
export function pageContext(D, skillId, actionId) {
    const skill = D?.skills?.byId?.[skillId];
    const action = D?.actions?.byId?.[actionId];
    if (!skill || !action) return null;
    let kind = null;
    if (action.type === 'OUTSKIRTS') kind = 'outskirts';
    else if ((action.type === 'MONSTER' || action.type === 'ELITE') && COMBAT_SKILLS.includes(Number(skill.id))) kind = 'combat';
    if (!kind) return null;
    const group = actionGroupOf(skill, action.id);
    if (!group) return null;
    const actions = group.ids.map(id => D.actions.byId[id])
        .filter(a => a && (kind === 'outskirts' ? a.type === 'OUTSKIRTS' : a.monsterId != null && a.type !== 'OUTSKIRTS'))
        .sort((a, b) => (a.level || 0) - (b.level || 0));
    return actions.length ? { kind, skillId: skill.id, actionId: action.id, group: group.name, actions } : null;
}

// Level of a skill: the sidebar's (it can be ahead of the player data between syncs), else from the exp.
export function skillLevel(user, skillId, levels) {
    const l = levels?.[skillId]?.level ?? levels?.[skillId];
    if (+l > 0) return +l;
    return expToLevel(user?.skills?.[skillId]?.exp || 0);
}

// Next upgrade step of an item from item.upgradeData:
// { fromId, toId, needs: [{ itemId, amount }], via } or null. `via` = the
// lower-metal Perfect piece the step really upgrades (a base piece above
// Copper), else null. One copy of the item itself (the piece being upgraded)
// is not listed.
export function nextUpgrade(D, itemId) {
    const byId = D?.items?.byId || {};
    const cur = byId[itemId];
    const ud = cur?.upgradeData;
    const next = byId[ud?.item?.id];
    if (!cur || !next) return null;
    const mats = ud.materials || [];
    // The piece being upgraded is the single copy that leads to the next item:
    // the item itself, or (base piece above Copper) the Perfect piece below.
    const selfOne = mats.some(m => same(m.id, cur.id) && m.amount === 1);
    const viaMat = selfOne ? null : mats.find(m => !same(m.id, cur.id) && m.amount === 1 && same(byId[m.id]?.upgradeData?.item?.id, next.id));
    const needs = [];
    for (const m of mats) {
        const amount = m.amount || 0;
        if (same(m.id, cur.id) && amount === 1) continue;
        needs.push({ itemId: m.id, amount });
    }
    return { fromId: cur.id, toId: next.id, needs, via: viaMat ? viaMat.id : null };
}

// Attack style of the worn weapon (by its required skill, like the client's Kt()).
export function wornStyle(D, user) {
    const w = D?.items?.byId?.[user?.equipment?.[1]?.id];
    if (!w) return null;
    return weaponStyle(w.required, w.stats?.global?.weaponType);
}

const hasStack = e => !!e && (e.amount > 0 || e.uses > 0);

// Why the player can't start a fight with `action` on `skillId` (client canFight$ / canStart$). [] = nothing missing.
export function fightBlockers(D, user, skillId, action) {
    const out = [];
    const eq = user?.equipment || {};
    if (!(eq[FOOD_SLOT]?.amount > 0)) out.push({ kind: 'food', text: 'equip food (fights need it)' });
    const style = wornStyle(D, user);
    const need = SKILL_STYLE[skillId];
    if (!style) out.push({ kind: 'weapon', text: need ? `equip a ${STYLE_LABEL[need]} weapon` : 'equip a weapon' });
    else if (need && style !== need) out.push({ kind: 'weapon', text: `equip a ${STYLE_LABEL[need]} weapon (you wear ${STYLE_LABEL[style]})` });
    if (action?.eliteKey != null && !(same(eq[ELITE_KEY_SLOT]?.id, action.eliteKey) && hasStack(eq[ELITE_KEY_SLOT]))) {
        out.push({ kind: 'key', text: `equip a ${D?.items?.byId?.[action.eliteKey]?.name || 'Elite Key'}` });
    }
    return out;
}

// Why an Outskirts action can't be started (client canOutskirts$ / canStart$). [] = it can.
export function outskirtsBlockers(D, user, action, level, rate, skillName = 'skill') {
    const out = [];
    if ((action?.level || 0) > level) out.push({ kind: 'level', text: `${skillName} level ${action.level} (you have ${level})` });
    if (!wornStyle(D, user)) out.push({ kind: 'weapon', text: 'a weapon of any style' });
    if (rate != null && rate < OUTSKIRTS_GATE) {
        const win = Math.floor(rate * OUTSKIRTS_WIN);
        out.push({ kind: 'rate', text: `survival ${rate}% → 100%: a 85% chance to beat the ${action?.monster?.name || 'monster'} (now about ${win}%, food not counted)` });
    }
    return out;
}

// RiftScript's copy of the game's Outskirts gate (client ts() with Te()/Vi()):
// fighters for combatCalc.winChance from the worn gear and the levels. Relic
// accuracy / evasion mods are not counted (they only make it easier).
export function outskirtsFighters(D, user, monster, levelOf) {
    const eq = user?.equipment || {};
    const stats = it => it?.stats?.global || {};
    const item = slot => D.items.byId[eq[slot]?.id] || null;
    const weapon = item(1);
    const ws = stats(weapon);
    const style = weapon ? weaponStyle(weapon.required, ws.weaponType) : null;
    const region = {};
    for (const it of [weapon, ...REGION_RUNE_SLOTS.map(item)]) {
        for (const k of REGION_STATS) region[k] = (region[k] || 0) + (stats(it)[k] || 0);
    }
    let health = 0, armour = 0;
    for (const s of ARMOUR_SLOTS) { health += stats(item(s)).health || 0; armour += stats(item(s)).armour || 0; }
    const player = {
        maxHealth: Math.floor(10 + health), damage: ws.damage || 0, speed: ws.speed || 2.5, armour,
        attackStyle: style, offenseLevel: style ? levelOf(STYLE_SKILL[style]) : 1, defenseLevel: levelOf(8),
        damagePercent: regionPercent(region, style, monster.attackStyle, false, 'Damage'),
        blockPercent: regionPercent(region, style, monster.attackStyle, false, 'Block'),
    };
    const mon = {
        maxHealth: monster.health || 0, damage: monster.damage || monster.attack || 0, speed: monsterSpeedSeconds(monster.speed),
        armour: monster.armour || 0, armourPenetration: monster.armourPenetration || 0, attackStyle: monster.attackStyle,
        offenseLevel: monster.level || 1, defenseLevel: monster.level || 1,
    };
    return { player, monster: mon };
}

export function fallbackOutskirtsRate(D, user, action, levelOf) {
    const monster = action?.monster || D.monsters?.byId?.[action?.monsterId];
    if (!monster) return null;
    const { player, monster: mon } = outskirtsFighters(D, user, monster, levelOf);
    return player.damage > 0 ? outskirtsRate(winChance(player, mon)) : 0;
}

// A calc ({ survival(skillId, ids, patch), estimates(skillId, id, patch) }) on RiftScript's own maths:
// the Outskirts gate only, no XP.
export function fallbackCalc(D, user, levels) {
    return {
        survival(skillId, ids, patch) {
            const u = mergeUser(user, null, patch);
            // Sidebar levels win unless the patch set the skills itself.
            const lv = isObj(patch?.skills) ? null : levels;
            const levelOf = id => skillLevel(u, id, lv);
            const out = {};
            for (const id of ids) {
                const a = D.actions.byId[id];
                if (a?.type !== 'OUTSKIRTS') continue;
                out[id] = { rate: fallbackOutskirtsRate(D, u, a, levelOf), food: 0, actions: 0, keys: 0 };
            }
            return out;
        },
        estimates: () => null,
    };
}

function withEquipment(patch, slot, entry) {
    return { ...(patch || {}), equipment: { ...(patch?.equipment || {}), [slot]: entry } };
}

// Outskirts rows show the gathering action's picture, fights the monster's.
const imageOf = (ctx, a) => (ctx.kind === 'outskirts' ? a.image || a.monster?.image : a.monster?.image || a.image) || null;

const byXp = (a, b) => (b.startable - a.startable) || ((b.xp ?? -1) - (a.xp ?? -1)) || ((b.level || 0) - (a.level || 0));

function rowsFrom(ctx, open, surv, xpOf, canStart) {
    return open.map(a => {
        const s = surv?.[a.id] ?? surv?.[String(a.id)] ?? null;
        const rate = s && Number.isFinite(s.rate) ? s.rate : null;
        const startable = ctx.kind === 'outskirts' ? rate != null && rate >= OUTSKIRTS_GATE && canStart : rate != null && rate >= SAFE_RATE;
        return {
            id: a.id, name: a.name, image: imageOf(ctx, a), level: a.level || 0, elite: a.type === 'ELITE',
            xp: xpOf(a.id), rate, startable,
            kills: s?.actions ?? null, food: s?.food ?? null, keys: s?.keys ?? null,
        };
    }).sort(byXp);
}

const bestOf = rows => rows.find(r => r.startable) || null;

// Ranks the list. `calc` = { survival, estimates } (see fallbackCalc); `patch` = the skill-level patch.
// → { kind, level, rows (ranked), best, locked (next action above the level, with its rate), rates, xp, calls } or null.
export function evaluateGroup(D, ctx, { user, levels, calc, patch = null }) {
    const level = skillLevel(user, ctx.skillId, levels);
    const open = ctx.actions.filter(a => (a.level || 0) <= level);
    const lockedAction = ctx.actions.find(a => (a.level || 0) > level) || null;
    const ids = ctx.actions.map(a => a.id);
    let calls = 1;
    const surv = calc.survival(ctx.skillId, ids, patch);
    if (!surv) return null;
    const xp = {};
    for (const a of open) {
        const e = calc.estimates(ctx.skillId, a.id, patch);
        if (e) calls++;
        xp[a.id] = e && Number.isFinite(e.skillExp) ? e.skillExp : null;
    }
    const canStart = ctx.kind !== 'outskirts' || !!wornStyle(D, user);
    const rows = rowsFrom(ctx, open, surv, id => xp[id] ?? null, canStart);
    const rates = {};
    for (const a of ctx.actions) {
        const s = surv[a.id] ?? surv[String(a.id)];
        if (s && Number.isFinite(s.rate)) rates[a.id] = s.rate;
    }
    const locked = lockedAction ? { id: lockedAction.id, name: lockedAction.name, image: imageOf(ctx, lockedAction), level: lockedAction.level, rate: rates[lockedAction.id] ?? null } : null;
    return { kind: ctx.kind, level, rows, best: bestOf(rows), locked, rates, xp, canStart, calls };
}

// The first action the what-ifs try to open: Outskirts → the lowest one in
// level reach that fails the gate, else the next locked one; fights → none.
export function gateTarget(ctx, base) {
    if (ctx.kind !== 'outskirts') return null;
    const failing = [...base.rows].sort((a, b) => a.level - b.level).find(r => !r.startable && r.rate != null);
    if (failing) return failing.id;
    return base.locked?.rate != null && base.locked.rate < OUTSKIRTS_GATE ? base.locked.id : null;
}

// One what-if: the worn piece in `slot` replaced by its next upgrade step.
// At most 2 calc calls (survival for the list, estimates for the weapon).
export function whatIf(D, ctx, base, { user, levels, calc, patch = null }, gs) {
    const entry = user?.equipment?.[gs.slot];
    if (!entry?.id) return null;
    const step = nextUpgrade(D, entry.id);
    if (!step) return null;
    const p = withEquipment(patch, gs.slot, { ...(isObj(entry) ? entry : {}), id: String(step.toId) });
    const surv = calc.survival(ctx.skillId, ctx.actions.map(a => a.id), p);
    if (!surv) return null;
    const open = ctx.actions.filter(a => (a.level || 0) <= base.level);
    const rows = rowsFrom(ctx, open, surv, id => base.xp[id] ?? null, base.canStart);
    let best = bestOf(rows);
    let xp = best?.xp ?? null;
    let calls = 1;
    // Only the weapon changes the fight XP (combat XP %, style); the list order stays (one region, one style).
    if (best && gs.slot === 1 && ctx.kind === 'combat') {
        const e = calc.estimates(ctx.skillId, best.id, p);
        calls++;
        if (e && Number.isFinite(e.skillExp)) xp = e.skillExp;
    }
    const baseXp = base.best?.xp ?? null;
    const gainPct = baseXp > 0 && xp != null ? (xp / baseXp - 1) * 100 : null;
    const unlocks = best && (!base.best || !same(best.id, base.best.id)) && (!base.best || best.level > base.best.level) ? best.id : null;
    const foodDelta = best && base.best && same(best.id, base.best.id) && best.food != null && base.best.food != null ? best.food - base.best.food : null;
    const target = gateTarget(ctx, base);
    const rateFrom = target != null ? base.rates[target] ?? null : null;
    const rs = target != null ? (surv[target] ?? surv[String(target)]) : null;
    const rateTo = rs && Number.isFinite(rs.rate) ? rs.rate : null;
    const next = D.items.byId[step.toId];
    const req = next?.required;
    const reqLevel = req?.skill != null && +req.level > 0 && skillLevel(user, req.skill, levels) < +req.level ? { skill: req.skill, level: +req.level } : null;
    return {
        slot: gs.slot, label: gs.label, step, fromName: D.items.byId[entry.id]?.name || '', toName: next?.name || `#${step.toId}`,
        toImage: next?.image || null, best: best ? { id: best.id, name: best.name, xp } : null,
        gainPct, unlocks, foodDelta, target, rateFrom, rateTo, reqLevel, calls,
    };
}

// Score for ordering the what-ifs: unlocking > XP gain > gate progress > food saved.
export function gainScore(w) {
    if (!w) return 0;
    let s = 0;
    if (w.unlocks != null) s += 1e6 + (w.gainPct ?? 0) * 100;
    else if (w.gainPct > 0.05) s += 1e4 + w.gainPct * 100;
    if (w.rateFrom != null && w.rateTo != null && w.rateTo > w.rateFrom) s += 1e2 + (w.rateTo - w.rateFrom);
    if (w.foodDelta != null && w.foodDelta < -0.5) s += Math.min(99, -w.foodDelta);
    return s;
}

export function topGains(list, n = MAX_GAINS) {
    return list.filter(w => gainScore(w) > 0).sort((a, b) => gainScore(b) - gainScore(a)).slice(0, n);
}

// Rows to show: the top N plus the selected action when it is not among them.
export function shownRows(rows, selectedId, n = TOP_N) {
    const top = rows.slice(0, n);
    const sel = rows.find(r => same(r.id, selectedId));
    if (sel && !top.includes(sel)) top.push(sel);
    return top;
}

// ─── Live computation (cached per player snapshot + list) ─

const liveCalc = {
    survival: (skillId, ids, patch) => gameCalc.survival(skillId, ids, { patch }),
    estimates: (skillId, id, patch) => gameCalc.estimates(skillId, id, { patch }),
};

let state = { key: null, result: null, running: null };
const done = new Map(); // key -> finished result (the last few lists)
const DONE_MAX = 6;
let computeTimer = null;
let started = false;

function levelsSig(levels, ids) {
    return ids.map(id => `${id}:${levels?.[id]?.level ?? levels?.[id] ?? ''}`).join(',');
}

function currentContext() {
    const page = events.last('page');
    if (page?.type !== 'action' || !data.ready) return null;
    const skill = data.skills.byId[page.skill] || data.skills.byTechnicalName?.[page.skillRaw];
    const action = data.actions.byId[page.action] || data.actions.byTechnicalName?.[page.actionRaw];
    if (!skill || !action) return null;
    return pageContext(data, skill.id, action.id);
}

function keyOf(ctx, live) {
    const levels = events.last('levels');
    return [ctx.skillId, ctx.group, ctx.kind, getUserSnapshotTime(), live ? 'game' : 'own',
        levelsSig(levels, [ctx.skillId, ...COMBAT_SKILLS]), data.items?.list?.length || 0].join('|');
}

// Runs the base ranking at once, then one what-if per timer tick so a long
// list never blocks the page for long. Abandoned when the key changes.
function startCompute(key, ctx, live) {
    const resp = getCachedUser();
    if (!resp?.user) return;
    const user = resp.user;
    const levels = events.last('levels');
    const patch = skillLevelPatch(user, levels, expToLevel, levelToExp);
    const calc = live ? liveCalc : fallbackCalc(data, user, levels);
    const opts = { user, levels, calc, patch };
    let base = null;
    try { base = evaluateGroup(data, ctx, opts); } catch (e) { console.warn('[RiftScript] combat helper:', e.message); }
    if (!base) { state = { key, result: { ctx, base: null, live }, running: null }; tick(); return; }
    const result = { ctx, base, live, gains: [], pending: true };
    state = { key, result, running: key };
    tick();
    const queue = GEAR_SLOTS.slice();
    const whatIfs = [];
    const step = () => {
        if (state.running !== key) return;
        const gs = queue.shift();
        if (gs) {
            try { const w = whatIf(data, ctx, base, opts, gs); if (w) whatIfs.push(w); } catch (e) { /* skip this slot */ }
            setTimeout(step, 0);
            return;
        }
        result.gains = topGains(whatIfs);
        result.pending = false;
        state.running = null;
        done.set(key, result);
        while (done.size > DONE_MAX) done.delete(done.keys().next().value);
        tick();
    };
    setTimeout(step, 0);
}

function scheduleCompute() {
    if (computeTimer) clearTimeout(computeTimer);
    computeTimer = setTimeout(() => {
        computeTimer = null;
        const ctx = currentContext();
        if (!ctx) return;
        const live = gameCalc.available();
        if (!live && ctx.kind !== 'outskirts') return;
        const key = keyOf(ctx, live);
        if (state.key === key) return;
        if (done.has(key)) { state = { key, result: done.get(key), running: null }; tick(); return; }
        startCompute(key, ctx, live);
    }, COMPUTE_DELAY_MS);
}

// ─── Rendering ────────────────────────────────────────────

const img = src => (src ? `<img src="/assets/${escapeHtml(src)}" alt="">` : '');
const itemName = id => data.items?.byId?.[id]?.name || `#${id}`;
const skillName = id => data.skills?.byId?.[id]?.displayName || data.skills?.byId?.[id]?.name || `Skill ${id}`;

function fmtRate(rate) {
    if (rate == null) return '—';
    return `${Math.round(rate * 100) / 100}%`;
}
function rateClass(kind, rate) {
    if (rate == null) return '';
    if (kind === 'outskirts') return rate >= OUTSKIRTS_GATE ? 'rs-ch-ok' : 'rs-ch-bad';
    return rate >= 99.99 ? 'rs-ch-ok' : rate >= SAFE_RATE ? 'rs-ch-mid' : 'rs-ch-bad';
}
function fmtSmall(n) {
    if (n == null || !Number.isFinite(n)) return '—';
    return n < 10 ? String(Math.round(n * 10) / 10) : formatCount(n);
}
const pct = n => `${n >= 0 ? '+' : '−'}${Math.abs(Math.round(n * 10) / 10)}%`;

function combatTable(res, selectedId) {
    const { base } = res;
    const elite = base.rows.some(r => r.elite);
    const cols = elite ? 'rs-ch-c6' : 'rs-ch-c5';
    let html = `<div class="rs-ch-line rs-ch-head ${cols}"><div>Monster</div><div>XP/h</div><div>Kills/h</div><div>Food/h</div>${elite ? '<div>Keys/h</div>' : ''}<div>Survival</div></div>`;
    for (const r of shownRows(base.rows, selectedId)) {
        const cls = [same(r.id, selectedId) ? 'rs-ch-current' : '', base.best && same(r.id, base.best.id) ? 'rs-ch-best' : ''].join(' ');
        html += `<div class="rs-ch-line ${cols} ${cls}" title="${escapeHtml(`${r.name} · level ${r.level}`)}">
            <div class="rs-ch-item">${img(r.image)}<span>${escapeHtml(r.name)}</span></div>
            <div>${r.xp != null ? formatCount(r.xp) : '—'}</div>
            <div>${fmtSmall(r.kills)}</div>
            <div>${fmtSmall(r.food)}</div>
            ${elite ? `<div>${fmtSmall(r.keys)}</div>` : ''}
            <div class="${rateClass('combat', r.rate)}">${fmtRate(r.rate)}</div>
        </div>`;
    }
    if (!base.rows.length) html += '<div class="rs-ch-note">No monster of this list is open at your level yet.</div>';
    return html;
}

function outskirtsTable(res, selectedId) {
    const { base } = res;
    let html = '<div class="rs-ch-line rs-ch-head rs-ch-c4"><div>Outskirts</div><div>XP/h</div><div>Level</div><div>Survival</div></div>';
    const rows = [...base.rows].sort((a, b) => b.level - a.level);
    const list = shownRows(rows, selectedId);
    for (const r of list) {
        const cls = [same(r.id, selectedId) ? 'rs-ch-current' : '', base.best && same(r.id, base.best.id) ? 'rs-ch-best' : ''].join(' ');
        html += `<div class="rs-ch-line rs-ch-c4 ${cls}">
            <div class="rs-ch-item">${img(r.image)}<span>${escapeHtml(r.name)}</span></div>
            <div class="${r.startable ? '' : 'rs-ch-dim'}">${r.xp != null ? formatCount(r.xp) : '—'}</div>
            <div>${r.level}</div>
            <div class="${rateClass('outskirts', r.rate)}">${r.rate >= OUTSKIRTS_GATE ? '✓ 100%' : fmtRate(r.rate)}</div>
        </div>`;
    }
    if (base.locked) {
        html += `<div class="rs-ch-line rs-ch-c4 rs-ch-locked${same(base.locked.id, selectedId) ? ' rs-ch-current' : ''}">
            <div class="rs-ch-item">${img(base.locked.image)}<span>${escapeHtml(base.locked.name)}</span></div>
            <div>—</div><div>${base.locked.level}</div>
            <div class="${rateClass('outskirts', base.locked.rate)}">${base.locked.rate >= OUTSKIRTS_GATE ? '✓ 100%' : fmtRate(base.locked.rate)}</div>
        </div>`;
    }
    return html;
}

function statusLine(res, ctx, selectedId) {
    const resp = getCachedUser();
    const user = resp?.user;
    const action = data.actions.byId[selectedId];
    if (!user || !action) return '';
    let list;
    if (ctx.kind === 'combat') {
        list = fightBlockers(data, user, ctx.skillId, action);
        const r = res.base.rows.find(x => same(x.id, selectedId));
        if (r && r.rate != null && r.rate < SAFE_RATE) list.push({ kind: 'rate', text: `survival ${fmtRate(r.rate)}: expect defeats (15 min without XP each)` });
        if (!list.length) return '';
        return `<div class="rs-ch-note rs-ch-warn">To fight ${escapeHtml(action.name)}: ${list.map(b => escapeHtml(b.text)).join(' · ')}</div>`;
    }
    const rate = action.id in res.base.rates ? res.base.rates[action.id] : null;
    list = outskirtsBlockers(data, user, action, res.base.level, rate, skillName(ctx.skillId));
    if (!list.length) return `<div class="rs-ch-note rs-ch-good">✓ You can gather ${escapeHtml(action.name)} here (survival 100%, 85% win chance reached).</div>`;
    return `<div class="rs-ch-note rs-ch-warn">${escapeHtml(action.name)} needs: ${list.map(b => escapeHtml(b.text)).join(' · ')}</div>`;
}

function gainText(w, ctx, res) {
    const parts = [];
    if (w.unlocks != null) {
        const name = w.best?.name || '';
        parts.push(ctx.kind === 'outskirts' ? `opens ${name}` : `${name} becomes safe`);
        if (w.gainPct != null && w.gainPct > 0.05) parts.push(`${pct(w.gainPct)} XP/h`);
    } else if (w.gainPct != null && w.gainPct > 0.05) {
        parts.push(`${pct(w.gainPct)} XP/h${w.best ? ` (${w.best.name})` : ''}`);
    }
    if (w.rateFrom != null && w.rateTo != null && w.rateTo > w.rateFrom && !(w.unlocks != null && same(w.unlocks, w.target))) {
        parts.push(`${data.actions.byId[w.target]?.name || ''} ${fmtRate(w.rateFrom)} → ${fmtRate(w.rateTo)}`);
    }
    if (w.foodDelta != null && w.foodDelta < -0.5) parts.push(`${fmtSmall(w.foodDelta)} food/h`);
    return parts.join(' · ');
}

function needsText(w) {
    const s = w.step;
    const list = s.needs.map(n => `${n.amount > 1 ? formatCount(n.amount) + ' × ' : ''}${itemName(n.itemId)}`).join(' + ');
    let txt = list ? `costs ${list}` : '';
    if (s.via != null) txt += `${txt ? '. ' : ''}Your ${w.fromName} can't be upgraded by itself: ${w.toName} is made from a ${itemName(s.via)}`;
    if (w.reqLevel) txt += `${txt ? '. ' : ''}Needs ${skillName(w.reqLevel.skill)} ${w.reqLevel.level} to wear`;
    return txt;
}

// Why no upgrade is listed. On Outskirts gear only decides whether an action can be started (survival 100); it
// doesn't change the XP/h, so once every action in reach passes there is nothing an upgrade can add here.
export function noGainText(res, ctx) {
    if (ctx.kind !== 'outskirts') return 'No single upgrade step of your worn combat gear raises your XP/h or cuts your food here.';
    const target = res.base ? gateTarget(ctx, res.base) : null;
    if (target == null) {
        const locked = res.base?.locked;
        const next = locked ? ` The next one, ${locked.name}, only needs level ${locked.level}.` : '';
        return `Your gear already passes the survival check for every Outskirts action here, and gear doesn't change Outskirts XP/h, so an upgrade adds nothing on this page.${next} For gear upgrades that raise XP/h, open a monster page.`;
    }
    const name = data.actions?.byId?.[target]?.name || 'the next Outskirts action';
    const rate = res.base.rates?.[target];
    return `No single upgrade step of your worn combat gear raises your survival for ${name}${rate != null ? ` (now ${fmtRate(rate)}, needs 100%)` : ''}: it needs several upgrades together, or higher combat levels.`;
}

function gainsBlock(res, ctx) {
    if (res.pending) return '<div class="rs-ch-sub-head">Next gear upgrade</div><div class="rs-ch-note">Trying the next upgrade of each worn piece…</div>';
    let html = '<div class="rs-ch-sub-head">Next gear upgrade</div>';
    if (!res.gains.length) return html + `<div class="rs-ch-note">${escapeHtml(noGainText(res, ctx))}</div>`;
    for (const w of res.gains) {
        const needs = needsText(w);
        html += `<div class="rs-ch-gain">
            <div class="rs-ch-item">${img(w.toImage)}<span>${escapeHtml(w.toName)}</span><span class="rs-ch-slot">${escapeHtml(w.label)}</span></div>
            <div class="rs-ch-gain-val">${escapeHtml(gainText(w, ctx, res))}</div>
            ${needs ? `<div class="rs-ch-needs">${escapeHtml(needs)}</div>` : ''}
        </div>`;
    }
    return html;
}

function footer(res, ctx) {
    if (!res.live) return '<div class="rs-ch-foot">The game\'s formulas aren\'t loaded yet: survival is RiftScript\'s copy of the game\'s Outskirts maths (relic accuracy / evasion not counted), no XP/h.</div>';
    return `<div class="rs-ch-foot">${ctx.kind === 'combat'
        ? 'The game\'s own formulas with your worn gear, levels and bonuses. Monsters open at your level; survival ≥ 99.9% counts as safe. Armour doesn\'t change fight XP, only which monster is safe and the food.'
        : 'The game\'s own formulas with your worn gear and levels. Outskirts start at 100% survival (an 85% chance to win the fight, food not counted).'}</div>`;
}

function bodyHtml(res, ctx, selectedId) {
    return (ctx.kind === 'combat' ? combatTable(res, selectedId) : outskirtsTable(res, selectedId))
        + statusLine(res, ctx, selectedId) + gainsBlock(res, ctx) + footer(res, ctx);
}

function findStatsCard() {
    return $('skill-page .card > .tabs > button')
        .filter((_i, el) => $(el).text().trim() === 'Stats')
        .first().closest('.card');
}

function cleanup() {
    $(`#${CARD_ID}`).remove();
}

function tick() {
    if (!getOnDefault(SETTING_KEY)) { cleanup(); return; }
    const ctx = currentContext();
    if (!ctx || !getCachedUser()?.user) { cleanup(); return; }
    const live = gameCalc.available();
    if (!live && ctx.kind !== 'outskirts') { cleanup(); return; }
    const key = keyOf(ctx, live);
    if (state.key !== key) scheduleCompute();
    const res = state.result;
    // Keep the old card while the same list recomputes; drop it for another list.
    if (!res?.base || res.ctx.skillId !== ctx.skillId || res.ctx.group !== ctx.group || res.ctx.kind !== ctx.kind) { cleanup(); return; }
    const $stats = findStatsCard();
    if (!$stats.length) return; // page still rendering
    let $card = $(`#${CARD_ID}`);
    if ($card.length && !$stats.nextAll(`#${CARD_ID}`).length) { $card.remove(); $card = $(); }
    if (!$card.length) {
        $card = $(`<div class="card rs-ch-card" id="${CARD_ID}">
            <div class="rs-ch-header"><div class="rs-ch-name"></div><div class="rs-ch-group"></div></div>
            <div class="rs-ch-body"></div></div>`);
        $stats.after($card);
    }
    $card.find('.rs-ch-name').text(ctx.kind === 'combat' ? 'Best monster for you' : 'Outskirts gate');
    $card.find('.rs-ch-group').text(ctx.group || '');
    const html = bodyHtml(res, ctx, ctx.actionId);
    const $body = $card.children('.rs-ch-body');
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
#${CARD_ID} .rs-ch-header { display: flex; align-items: baseline; gap: 8px; padding: 12px var(--gap, 16px); }
#${CARD_ID} .rs-ch-name { font-weight: 600; letter-spacing: .25px; flex: 1; }
#${CARD_ID} .rs-ch-group { color: #aaa; font-size: .85em; }
#${CARD_ID} .rs-ch-line {
    display: grid;
    gap: 8px;
    align-items: center;
    padding: 6px var(--gap, 16px);
    border-top: 1px solid #263849;
    font-variant-numeric: tabular-nums;
}
#${CARD_ID} .rs-ch-c4 { grid-template-columns: minmax(0, 1fr) 64px 40px 64px; }
#${CARD_ID} .rs-ch-c5 { grid-template-columns: minmax(0, 1fr) 56px 48px 44px 60px; }
#${CARD_ID} .rs-ch-c6 { grid-template-columns: minmax(0, 1fr) 56px 48px 44px 40px 60px; }
#${CARD_ID} .rs-ch-line > div:not(.rs-ch-item) { text-align: right; white-space: nowrap; }
#${CARD_ID} .rs-ch-head { color: #aaa; font-size: .8em; font-weight: 600; }
#${CARD_ID} .rs-ch-item { display: flex; align-items: center; gap: 8px; min-width: 0; }
#${CARD_ID} .rs-ch-item img { width: 24px; height: 24px; flex-shrink: 0; }
#${CARD_ID} .rs-ch-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${CARD_ID} .rs-ch-current { box-shadow: inset 3px 0 0 #4a9eff; background-color: #4a9eff12; }
#${CARD_ID} .rs-ch-best .rs-ch-item span:first-of-type { color: #53bd73; font-weight: 600; }
#${CARD_ID} .rs-ch-locked { opacity: .55; }
#${CARD_ID} .rs-ch-dim { opacity: .5; }
#${CARD_ID} .rs-ch-ok { color: #53bd73; }
#${CARD_ID} .rs-ch-mid { color: #e0b341; }
#${CARD_ID} .rs-ch-bad { color: #e06a5a; }
#${CARD_ID} .rs-ch-note, #${CARD_ID} .rs-ch-foot {
    padding: 10px var(--gap, 16px);
    border-top: 1px solid #263849;
    color: #aaa;
    font-size: .85em;
    line-height: 1.4;
}
#${CARD_ID} .rs-ch-warn { color: #e0b341; }
#${CARD_ID} .rs-ch-good { color: #53bd73; }
#${CARD_ID} .rs-ch-foot { font-size: .8em; }
#${CARD_ID} .rs-ch-sub-head {
    padding: 10px var(--gap, 16px) 4px;
    border-top: 1px solid #263849;
    background-color: #061a2e;
    font-weight: 600;
    letter-spacing: .25px;
}
#${CARD_ID} .rs-ch-gain { padding: 8px var(--gap, 16px); border-top: 1px solid #263849; }
#${CARD_ID} .rs-ch-slot { margin-left: auto; color: #aaa; font-size: .8em; flex-shrink: 0; }
#${CARD_ID} .rs-ch-gain-val { margin: 4px 0 0 32px; color: #53bd73; font-size: .9em; }
#${CARD_ID} .rs-ch-needs { margin: 2px 0 0 32px; color: #aaa; font-size: .8em; line-height: 1.4; }
`;

export function initCombatHelper() {
    if (started) return;
    started = true;
    injectCssOnce(CSS_ID, CSS);
    events.on('page', () => setTimeout(tick, 0));
    events.on('user-data', () => setTimeout(tick, 0));
    events.on('game-data', () => { state = { key: null, result: null, running: null }; done.clear(); });
    pollWhileVisible(tick, 1000);
}
