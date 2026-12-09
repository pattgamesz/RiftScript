// "Why is my XP/h this?" card on the gathering / crafting skill pages, under
// the game's Stats/Estimates card (after the Best action card when present).
//
// For the selected action it shows:
//   - Base: the action's XP and actions per hour at its base speed.
//   - Now: the game's own XP/h for this player (bridge/gameCalc.js, the
//     client's calcEstimates on the captured player data).
//   - Each bonus source, leave-one-out: the same game formula on a copy of
//     the player with only that source taken away ("without X: -N XP/h").
//     Bonuses multiply, so the lines don't add up to the total.
//   - What-ifs the same formula can answer exactly: the next upgrade of an
//     equipped item (item.upgradeData), and a potion / sigil / brew from the
//     inventory that isn't active.
// Without the game's formulas only the base line is shown: no estimates of
// our own here.
//
// What calcEstimates reads for a non-combat action (game client v1.7.3):
//   XP/h = action.exp x (1 + Za()/100) x (1 + Da()/100) x 3600 / ((1 + Ar()) / 10) x (1 + It()/100), then Fs()
//   Ar()  ticks = round(speed x 10 / (1 + ha()/100)); ha() = tool skillSpeed (gathering) or
//         House +6 and +9 per level of the skill's speed structure (crafting)
//   It()  efficiency: 0.25 x effective level (hi(): level + level potion + relic Level mod), ring,
//         Insatiable tome (needs food), skill rune x relic RuneEffect, structure enchant x relic
//         EnchantEffect, guild buildings / event, mark sets, Efficiency trait, trait sets, attunement
//   Za()  XP pool: XP potion (x Potent tome), Bountiful / Opulent tome (x mastery passive),
//         bracelet, the skill's mark, XP trait (x sigil), attunement, guild trial
//   Da()  Mastery Brew
//   Fs()  relic Practice / Swift / per-action mods, adventure map passives
// Pets don't enter the non-combat formula.
import * as events from '../core/events.js';
import * as settings from '../core/settings.js';
import { pollWhileVisible, debounce, expToLevel, levelToExp } from '../core/util.js';
import { data } from '../game/data.js';
import { getCachedUser, getUserSnapshotTime } from '../core/userCache.js';
import { gameCalc, skillLevelPatch } from '../bridge/gameCalc.js';
import { fallbackActionsPerHour } from './estimator.js';
import { injectCssOnce, shortNumber, escapeHtml } from './pageOverlayKit.js';

export const SETTING_KEY = 'xp-breakdown';
const CARD_ID = 'rs-xp-breakdown';
const BEST_ACTION_ID = 'rs-best-action';
const CSS_ID = 'rs-xp-breakdown-css';
const TOP_ROWS = 5;
const MAX_WHAT_IFS = 4;
const MIN_DELTA = 0.5; // XP/h; smaller differences are rounding

// Equipment slots (client enum nr; names from game data equipmentSlots).
const FOOD_SLOT = '200';
const SIGIL_SLOT = '201';
const GATHER_POTION_SLOT = '202';
const CRAFT_POTION_SLOT = '203';
const BREW_SLOT = '207';
const SKIP_SLOTS = new Set([FOOD_SLOT, '204', '205', '250']); // food, combat potion, elite key, Savage Looting tome
const SLOT_TYPE_GEAR = 1;
const SLOT_TYPE_CONSUMABLE = 4;

// ─── Pure helpers (tested) ────────────────────────────────

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => String(a) === String(b);

// Merges patches the way the bridge applies them (one level deep), keeping
// the second level of both: { skills: {1: a} } + { skills: {2: b} } ->
// { skills: {1: a, 2: b} }. A non-object value replaces.
export function combinePatch(...patches) {
    const out = {};
    for (const p of patches) {
        if (!isObj(p)) continue;
        for (const [k, v] of Object.entries(p)) {
            out[k] = isObj(v) && isObj(out[k]) ? { ...out[k], ...v } : v;
        }
    }
    return Object.keys(out).length ? out : null;
}

export function omitKey(obj, key) {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) if (!same(k, key)) out[k] = v;
    return out;
}

const live = slot => !!slot && (slot.amount > 0 || slot.uses > 0);
const isOutskirts = a => a?.type === 'OUTSKIRTS' || !!a?.isOutskirts;

// Items with an action-level range (Mega / Ultimate potions and sigils: "Lv. 115 or higher Actions") only work on
// actions inside it (client v1.7.3 sr(): !actionLevel || min <= action.level <= max).
export function worksOn(item, action) {
    const r = item?.actionLevel;
    if (!r) return true;
    const lvl = +action?.level || 0;
    return lvl >= (r.min ?? 0) && lvl <= (r.max ?? Infinity);
}
export function actionLevelText(item) {
    const r = item?.actionLevel || {};
    if (r.min != null && r.max != null) return `Lv. ${r.min} to ${r.max} actions`;
    return r.min != null ? `Lv. ${r.min} or higher actions` : `Lv. ${r.max} or lower actions`;
}

// Worn items that do nothing on this action because of their action-level range: [{ slotId, id, name, text }].
export function inactiveItems(D, user, skill, action) {
    const out = [];
    if (!user || !skill || !action) return out;
    for (const [slotId, slot] of Object.entries(user.equipment || {})) {
        if (slot?.id == null || !live(slot) || !relevantSlot(D, slotId, String(skill.id))) continue;
        const item = itemOf(D, slot.id);
        if (item && !worksOn(item, action)) out.push({ slotId, id: String(slot.id), name: item.name, text: actionLevelText(item) });
    }
    return out;
}
const itemOf = (D, id) => D.items?.byId?.[id] || null;
const nameOf = (D, id) => itemOf(D, id)?.name || `#${id}`;

// 'gather' | 'craft' | null (combat, taming, unknown).
export function skillKind(skill) {
    if (skill?.type === 'Gathering') return 'gather';
    if (skill?.type === 'Crafting') return 'craft';
    return null;
}

// Equipment slots that can change a non-combat XP/h: not gear, food or
// combat slots, and tool / rune slots only of this skill.
function relevantSlot(D, slotId, skillId) {
    if (SKIP_SLOTS.has(String(slotId))) return null;
    const s = D.equipmentSlots?.byId?.[slotId];
    if (s?.type === SLOT_TYPE_GEAR) return null;
    if (s?.skill != null && !same(s.skill, skillId)) return null;
    return s || { id: slotId, name: `Slot ${slotId}` };
}

// Leave-one-out candidates: { key, label, detail, patch?, overrides? }.
// Each removes one source from a copy of the player.
export function sourceCandidates(D, user, skill, action) {
    const out = [];
    if (!user || !skill || !action) return out;
    const sid = String(skill.id);
    const kind = skillKind(skill);

    // Equipment: tool, runes, jewelry, tomes, live potion / sigil / brew.
    for (const [slotId, slot] of Object.entries(user.equipment || {})) {
        if (slot?.id == null) continue;
        const s = relevantSlot(D, slotId, sid);
        if (!s) continue;
        if (s.type === SLOT_TYPE_CONSUMABLE && !live(slot)) continue;
        out.push({ key: `eq-${slotId}`, label: nameOf(D, slot.id), detail: s.name, patch: { equipment: { [slotId]: null } } });
    }

    // Skill level: 0.25 % efficiency per level (compared with level 1).
    const sk = user.skills?.[sid];
    if (sk && sk.exp > 0) {
        out.push({ key: 'level', label: `Level ${expToLevel(sk.exp)}`, detail: 'efficiency, vs level 1', patch: { skills: { [sid]: { ...sk, exp: 0 } } } });
    }

    // Traits of this skill (XP, Efficiency, Yield / Multi Craft).
    const storage = user.traits?.storage;
    if (isObj(storage)) {
        const prefix = `${skill.displayName || skill.name} `;
        for (const t of D.traits?.list || []) {
            if (!String(t.name || '').startsWith(prefix) || !storage[t.id]) continue;
            const lvl = Math.min(expToLevel(Math.floor(storage[t.id].exp || 0)), 130);
            out.push({ key: `trait-${t.id}`, label: `${t.name} trait`, detail: `level ${lvl}`, patch: { traits: { storage: omitKey(storage, t.id) } } });
        }
    }
    const sets = Object.entries(user.traits?.sets || {}).filter(([, v]) => v);
    if (sets.length) out.push({ key: 'trait-sets', label: 'Trait sets', detail: `${sets.length} claimed`, patch: { traits: { sets: {} } } });

    // Attunement passives (own skill, region minimum, all-skills minimum).
    if (Object.values(user.attunements?.passives || {}).some(p => isObj(p) && Object.values(p).some(v => v > 0))) {
        out.push({ key: 'attunement', label: 'Attunement passives', detail: 'XP and efficiency', patch: { attunements: { passives: {} } } });
    }

    // Marks: the skill's own mark (+XP) and the mark sets (+efficiency).
    const marks = user.marks;
    if (isObj(marks)) {
        const mark = (D.marks?.list || []).find(m => same(m.skillId, sid));
        const own = mark ? marks[mark.id] : null;
        if (own?.active > 0) {
            out.push({ key: 'mark', label: mark.name, detail: 'mark', patch: { marks: { [mark.id]: { ...own, active: 0 } } } });
        }
        if (Object.keys(marks).length >= 6) {
            out.push({ key: 'mark-sets', label: 'Mark sets', detail: 'region set and all 17', overrides: { marks: own ? { [mark.id]: own } : {} } });
        }
    }

    // Relic mods, one by one.
    const mods = user.relics?.equippedMods;
    if (isObj(mods)) {
        for (const [modId, m] of Object.entries(mods)) {
            const def = D.relicMods?.byId?.[modId];
            out.push({
                key: `relic-${modId}`, label: def?.description || `Relic mod ${modId}`,
                detail: `relic${m?.tier ? `, tier ${m.tier}` : ''}`,
                patch: { relics: { equippedMods: omitKey(mods, modId) } },
            });
        }
    }

    // Mastery passives (double tome effects, ...).
    const passives = user.masteries?.passives;
    if (isObj(passives)) {
        for (const [pid, p] of Object.entries(passives)) {
            if (!(p?.level > 0)) continue;
            out.push({
                key: `mastery-${pid}`, label: D.masteryPassives?.byId?.[pid]?.name || `Mastery passive ${pid}`,
                detail: 'mastery passive', patch: { masteries: { passives: omitKey(passives, pid) } },
            });
        }
    }

    // House (crafting): speed structure level, its enchant, the House itself.
    if (kind === 'craft' && user.home) {
        const st = (D.structures?.list || []).find(s => s.type === 'Speed' && same(s.skill, sid));
        const cur = st ? user.home[st.id] : null;
        if (cur?.level > 0) out.push({ key: 'structure', label: `${st.name} level ${cur.level}`, detail: 'speed', patch: { home: { [st.id]: { ...cur, level: 0 } } } });
        if (cur?.enchantLevel > 0) out.push({ key: 'enchant', label: `${st.name} enchant ${cur.enchantLevel}`, detail: 'efficiency', patch: { home: { [st.id]: { ...cur, enchantLevel: 0 } } } });
        out.push({ key: 'house', label: 'House', detail: 'speed; its structures go with it', patch: { home: null } });
    }

    // Guild.
    const g = user.guild;
    if (isObj(g)) {
        if (isObj(g.structures) && Object.keys(g.structures).length) out.push({ key: 'guild-structures', label: 'Guild buildings', detail: 'efficiency', patch: { guild: { structures: {} } } });
        if (g.event) out.push({ key: 'guild-event', label: 'Guild event', detail: 'efficiency', patch: { guild: { event: null } } });
        if (g.trial) out.push({ key: 'guild-trial', label: 'Guild trial', detail: 'XP', patch: { guild: { trial: null } } });
    }

    // Adventure map passives.
    if (user.adventure?.event) out.push({ key: 'adventure', label: 'Adventure map', detail: 'map passives', patch: { adventure: { event: null } } });

    return out;
}

function completedMasteries(user) {
    return Object.values(user.masteries?.skills || {}).filter(s => s?.complete).length;
}

// Completed masteries an item needs to be equipped (Mastery Brews). The data
// adapter doesn't keep the game's `requiredMasteries`; for the brews it equals
// the tier (Basic 1, Regular 2 in client v1.7.3), so the tier stands in.
export function requiredMasteries(item, slotId) {
    if (item?.requiredMasteries != null) return +item.requiredMasteries || 0;
    return String(slotId) === BREW_SLOT ? (+item?.tier || 1) : 0;
}

// What-if candidates: { key, group, label, detail, patch }. `group` keeps
// only the best answer per consumable slot.
export function whatIfCandidates(D, user, skill, action) {
    const out = [];
    if (!user || !skill || !action) return out;
    const sid = String(skill.id);
    const kind = skillKind(skill);

    // Next upgrade of an equipped item.
    for (const [slotId, slot] of Object.entries(user.equipment || {})) {
        if (slot?.id == null) continue;
        const s = relevantSlot(D, slotId, sid);
        if (!s || s.type === SLOT_TYPE_CONSUMABLE) continue;
        const next = itemOf(D, itemOf(D, slot.id)?.upgradeData?.item?.id);
        if (!next) continue;
        out.push({
            key: `up-${slotId}`, group: `up-${slotId}`,
            label: `${nameOf(D, slot.id)} → ${next.name}`, detail: 'upgrade',
            patch: { equipment: { [slotId]: { ...slot, id: String(next.id) } } },
        });
    }

    // Owned consumables that aren't active.
    const potionSlot = kind === 'gather' ? GATHER_POTION_SLOT : kind === 'craft' ? CRAFT_POTION_SLOT : null;
    const slots = [potionSlot, SIGIL_SLOT, BREW_SLOT].filter(Boolean);
    const masteriesDone = completedMasteries(user);
    const inv = Object.entries(user.inventory || {});
    for (const slotId of slots) {
        const cur = user.equipment?.[slotId];
        const curLive = live(cur);
        for (const [key, entry] of inv) {
            const id = entry?.id ?? key;
            const amount = entry?.amount || 0;
            if (!(amount > 0)) continue;
            const item = itemOf(D, id);
            if (!item || !(item.equipment || []).map(String).includes(slotId)) continue;
            if (curLive && same(cur.id, id)) continue;
            if (requiredMasteries(item, slotId) > masteriesDone) continue;
            if (!worksOn(item, action)) continue;
            const curItem = curLive ? itemOf(D, cur.id) : null;
            const why = curItem && !worksOn(curItem, action) ? `${curItem.name} only works on ${actionLevelText(curItem)}, this one is Lv. ${action.level} · ` : '';
            out.push({
                key: `use-${slotId}-${id}`, group: `use-${slotId}`,
                label: curLive ? `${item.name} instead of ${nameOf(D, cur.id)}` : `Use ${item.name}`,
                detail: `${why}you have ${amount.toLocaleString('en-US')}`,
                patch: { equipment: { [slotId]: { id: String(id), amount, uses: 0 } } },
            });
        }
    }
    return out;
}

// Base numbers from the game data: XP per action, actions per hour at the
// base speed (round(speed x 10) + 1 ticks of 100 ms), XP per hour.
export function baseNumbers(action) {
    const xpPerAction = +action?.exp || 0;
    const actionsPerHour = fallbackActionsPerHour(action?.speed);
    return { xpPerAction, actionsPerHour, xpPerHour: xpPerAction * actionsPerHour };
}

// The whole breakdown. `estimate(opts)` = gameCalc.estimates for this
// action ({ skillExp, actions } or null); `basePatch` is applied to every
// call (sidebar levels). Returns { base, total, sources, whatIfs } with
// total null when the formulas gave nothing.
export function computeBreakdown({ D, user, skill, action, estimate, basePatch = null }) {
    const base = baseNumbers(action);
    const run = (patch, overrides) => {
        const opts = { patch: combinePatch(basePatch, patch) };
        if (overrides) opts.overrides = overrides;
        const r = estimate(opts);
        return r && Number.isFinite(r.skillExp) ? r : null;
    };
    const now = run(null);
    const inactive = inactiveItems(D, user, skill, action);
    if (!now || !(now.skillExp > 0)) return { base, total: null, sources: [], whatIfs: [], inactive };
    const total = {
        xpPerHour: now.skillExp,
        actionsPerHour: now.actions > 0 ? now.actions : null,
        xpPerAction: now.actions > 0 ? now.skillExp / now.actions : null,
        multiplier: base.xpPerHour > 0 ? now.skillExp / base.xpPerHour : null,
    };

    const sources = [];
    for (const c of sourceCandidates(D, user, skill, action)) {
        const r = run(c.patch, c.overrides);
        if (!r) continue;
        const delta = now.skillExp - r.skillExp;
        if (Math.abs(delta) < MIN_DELTA) continue;
        sources.push({ key: c.key, label: c.label, detail: c.detail, without: r.skillExp, delta, pct: delta / now.skillExp * 100 });
    }
    sources.sort((a, b) => b.delta - a.delta);

    const best = new Map();
    for (const c of whatIfCandidates(D, user, skill, action)) {
        const r = run(c.patch);
        if (!r) continue;
        const delta = r.skillExp - now.skillExp;
        if (!(delta >= MIN_DELTA)) continue;
        const row = { key: c.key, label: c.label, detail: c.detail, with: r.skillExp, delta, pct: delta / now.skillExp * 100 };
        const prev = best.get(c.group);
        if (!prev || row.delta > prev.delta) best.set(c.group, row);
    }
    const whatIfs = [...best.values()].sort((a, b) => b.delta - a.delta).slice(0, MAX_WHAT_IFS);
    return { base, total, sources, whatIfs, inactive };
}

// ─── Rendering (pure, tested) ─────────────────────────────

const sign = n => (n < 0 ? '−' : '+');
export function fmtDelta(n) {
    return `${sign(n)}${shortNumber(Math.abs(n))}`;
}
export function fmtPct(p) {
    const a = Math.abs(p);
    return `${sign(p)}${a >= 10 ? a.toFixed(0) : a.toFixed(1)}%`;
}

function sourceRow(r) {
    const cls = r.delta >= 0 ? 'rs-xpb-loss' : 'rs-xpb-gain';
    return `<div class="rs-xpb-row"><div class="rs-xpb-col"><div class="rs-xpb-label">${escapeHtml(r.label)}</div><div class="rs-xpb-sub">${escapeHtml(r.detail || '')}</div></div>`
        + `<div class="rs-xpb-val"><div class="${cls}">${fmtDelta(-r.delta)} XP/h</div><div class="rs-xpb-sub">${fmtPct(-r.pct)}</div></div></div>`;
}

function whatIfRow(r) {
    return `<div class="rs-xpb-row"><div class="rs-xpb-col"><div class="rs-xpb-label">${escapeHtml(r.label)}</div><div class="rs-xpb-sub">${escapeHtml(r.detail || '')}</div></div>`
        + `<div class="rs-xpb-val"><div class="rs-xpb-gain">${fmtDelta(r.delta)} XP/h</div><div class="rs-xpb-sub">${fmtPct(r.pct)}</div></div></div>`;
}

const num = n => (n >= 1000 ? shortNumber(n) : (Math.round(n * 10) / 10).toLocaleString('en-US'));

export function cardHtml(b, { open = false, reason = '' } = {}) {
    const { base, total } = b;
    let html = `<div class="rs-xpb-header"><div class="rs-xpb-title">XP/h breakdown</div>`
        + `<div class="rs-xpb-total">${total ? `${shortNumber(total.xpPerHour)} XP/h` : ''}</div></div>`;
    html += `<div class="rs-xpb-row"><div class="rs-xpb-col"><div class="rs-xpb-label">Base</div>`
        + `<div class="rs-xpb-sub">${num(base.xpPerAction)} XP × ${num(base.actionsPerHour)} actions/h, no bonuses</div></div>`
        + `<div class="rs-xpb-val">${shortNumber(base.xpPerHour)} XP/h</div></div>`;
    if (!total) {
        return html + `<div class="rs-xpb-note">${escapeHtml(reason || 'Bonus breakdown needs the game\'s own formulas, which aren\'t available yet.')}</div>`;
    }
    const nowSub = total.actionsPerHour
        ? `${num(total.actionsPerHour)} actions/h × ${num(total.xpPerAction)} XP (repeats from efficiency included)`
        : 'with all your bonuses';
    html += `<div class="rs-xpb-row"><div class="rs-xpb-col"><div class="rs-xpb-label">Now</div><div class="rs-xpb-sub">${escapeHtml(nowSub)}</div></div>`
        + `<div class="rs-xpb-val">${shortNumber(total.xpPerHour)} XP/h${total.multiplier ? `<div class="rs-xpb-sub">×${total.multiplier.toFixed(2)} base</div>` : ''}</div></div>`;

    for (const it of b.inactive || []) {
        html += `<div class="rs-xpb-warn">⚠ Your ${escapeHtml(it.name)} does nothing here: it only works on ${escapeHtml(it.text)}.</div>`;
    }
    if (b.sources.length) {
        html += `<div class="rs-xpb-section">Without each source</div>`;
        html += b.sources.slice(0, TOP_ROWS).map(sourceRow).join('');
        const rest = b.sources.slice(TOP_ROWS);
        if (rest.length) {
            html += `<details class="rs-xpb-more"${open ? ' open' : ''}><summary>${rest.length} more</summary>${rest.map(sourceRow).join('')}</details>`;
        }
    } else {
        html += `<div class="rs-xpb-note">No bonus sources found for this action.</div>`;
    }
    if (b.whatIfs.length) {
        html += `<div class="rs-xpb-section">What if</div>` + b.whatIfs.map(whatIfRow).join('');
    }
    html += `<div class="rs-xpb-note">The game's own formula, each line with only that one source taken away (or added). Bonuses multiply, so the lines don't add up to the total.</div>`;
    return html;
}

// ─── DOM ──────────────────────────────────────────────────

let started = false;
let memo = { key: null, value: null };
let detailsOpen = false;

// The game's Stats/Estimates card (client v1.7.3 skill-page: .card > .tabs > button "Stats" / "Estimates").
export function findStatsCard(root = document) {
    for (const btn of root.querySelectorAll('skill-page .card > .tabs > button')) {
        if (btn.textContent.trim() === 'Stats') return btn.closest('.card');
    }
    return null;
}

const isOwnCard = el => !!el && el.nodeType === 1 && (/^rs-/.test(el.id || '') || el.classList?.contains('rs-uc-card'));

// The card is in place when, walking back over RiftScript cards only, the
// Stats card is reached, passing the Best action card if there is one. So
// cards that insist on sitting right after the Stats card can go between
// without the two moving each other every tick.
export function placedOk(card, stats, best) {
    let passedBest = !best;
    for (let el = card.previousElementSibling; el; el = el.previousElementSibling) {
        if (el === stats) return passedBest;
        if (el === best) { passedBest = true; continue; }
        if (!isOwnCard(el)) return false;
    }
    return false;
}

function currentAction() {
    const page = events.last('page');
    if (page?.type !== 'action' || !data.ready) return null;
    const skill = data.skills.byId[page.skill] || data.skills.byTechnicalName?.[page.skillRaw];
    const action = data.actions.byId[page.action] || data.actions.byTechnicalName?.[page.actionRaw];
    if (!skill || !action || !skillKind(skill) || (action.monsterId != null && !isOutskirts(action)) || !(action.exp > 0)) return null;
    return { skill, action };
}

function cleanup() {
    document.getElementById(CARD_ID)?.remove();
}

function breakdownFor(skill, action) {
    const resp = getCachedUser();
    const user = resp?.user;
    const basePatch = user ? skillLevelPatch(user, events.last('levels'), expToLevel, levelToExp) : null;
    const disabled = gameCalc.isDisabled();
    const key = [skill.id, action.id, getUserSnapshotTime(), basePatch ? JSON.stringify(basePatch) : '', disabled ? 'off' : 'on'].join('|');
    if (memo.key === key && memo.value) return memo.value;
    let value;
    if (!user) {
        value = { result: computeBreakdown({ D: data, user: null, skill, action, estimate: () => null }), reason: 'No player data yet.' };
    } else if (disabled || !gameCalc.available()) {
        // Not cached: retried on the next tick until the formulas are there.
        return { result: computeBreakdown({ D: data, user, skill, action, estimate: () => null }), reason: '' };
    } else {
        const result = computeBreakdown({
            D: data, user, skill, action, basePatch,
            estimate: opts => gameCalc.estimates(skill.id, action.id, opts),
        });
        value = { result, reason: '' };
    }
    memo = { key, value };
    return value;
}

function tick() {
    if (!settings.getOnDefault(SETTING_KEY)) { cleanup(); return; }
    const cur = currentAction();
    if (!cur) { cleanup(); return; }
    const stats = findStatsCard();
    if (!stats) return; // skill page still rendering
    const best = document.getElementById(BEST_ACTION_ID);
    const bestHere = best && best.parentElement === stats.parentElement ? best : null;

    let card = document.getElementById(CARD_ID);
    if (!card) {
        card = document.createElement('div');
        card.id = CARD_ID;
        card.className = 'card';
        card.addEventListener('toggle', e => {
            if (e.target?.classList?.contains('rs-xpb-more')) detailsOpen = e.target.open;
        }, true);
    }
    if (!card.parentElement || !placedOk(card, stats, bestHere)) (bestHere || stats).after(card);

    const { result, reason } = breakdownFor(cur.skill, cur.action);
    const html = cardHtml(result, { open: detailsOpen, reason });
    if (card.dataset.rsHtml !== html) {
        card.innerHTML = html;
        card.dataset.rsHtml = html;
    }
}

const CSS = `
#${CARD_ID} {
    margin-top: var(--gap, 16px);
    background-color: #0d2234;
    box-shadow: 0 6px 12px -6px #0006;
    border-radius: 4px;
    overflow: hidden;
    color: #fff;
}
#${CARD_ID} .rs-xpb-header { display: flex; align-items: center; gap: 8px; padding: 12px var(--gap, 16px); }
#${CARD_ID} .rs-xpb-title { font-weight: 600; letter-spacing: .25px; flex: 1; }
#${CARD_ID} .rs-xpb-total { font-weight: 600; font-variant-numeric: tabular-nums; }
#${CARD_ID} .rs-xpb-row {
    display: flex;
    align-items: center;
    gap: var(--margin, 12px);
    padding: 8px var(--gap, 16px);
    border-top: 1px solid #263849;
}
#${CARD_ID} .rs-xpb-col { flex: 1; min-width: 0; }
#${CARD_ID} .rs-xpb-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${CARD_ID} .rs-xpb-sub { color: #aaa; font-size: .8em; }
#${CARD_ID} .rs-xpb-val { margin-left: auto; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
#${CARD_ID} .rs-xpb-loss { color: #db6565; }
#${CARD_ID} .rs-xpb-gain { color: #53bd73; }
#${CARD_ID} .rs-xpb-section {
    padding: 10px var(--gap, 16px) 4px;
    border-top: 1px solid #263849;
    background-color: #061a2e;
    color: #aaa;
    font-size: .85em;
    font-weight: 600;
}
#${CARD_ID} .rs-xpb-more > summary {
    cursor: pointer;
    padding: 8px var(--gap, 16px);
    border-top: 1px solid #263849;
    color: #4a9eff;
    font-size: .85em;
}
#${CARD_ID} .rs-xpb-warn {
    padding: 8px var(--gap, 16px);
    border-top: 1px solid #263849;
    color: #f0b04a;
    font-size: .9em;
}
#${CARD_ID} .rs-xpb-note {
    padding: 10px var(--gap, 16px);
    border-top: 1px solid #263849;
    color: #aaa;
    font-size: .8em;
    line-height: 1.4;
}
`;

export function initXpBreakdown() {
    if (started) return;
    started = true;
    injectCssOnce(CSS_ID, CSS);
    const soon = debounce(tick, 300);
    events.on('page', () => { cleanup(); setTimeout(tick, 0); });
    events.on('user-data', () => { memo = { key: null, value: null }; soon(); });
    events.on('game-data', () => { memo = { key: null, value: null }; });
    pollWhileVisible(tick, 1000);
}
