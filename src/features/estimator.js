// Estimator — turns the active skill page into a single { drops, materials,
// consumables, bottleneck, profit, level-up, … } estimation object that the
// panel UI renders.
//
// Per-hour numbers (actions, XP, combat food), in order of trust:
//   1. The game's own formulas (bridge/gameCalc.js: the client's
//      calcEstimates / calcSurvival run on the player data the game sent),
//      for the action shown, whether or not its Estimates tab is open. Also
//      used for what-ifs (the Insatiable tier picked in the panel).
//   2. The game's Estimates tab (DOM). It checks (1): the first agreement
//      verifies the formulas, disagreement before that disables them. When
//      it disagrees later our copy of the player is older than the game's
//      (the game levels / equips locally between syncs), so the tab wins.
//   3. Action base speed from the game data — when neither is available.
// Other data: game data extracted from the client (game/data.js) — NPC
// prices, per-drop chances (0–1) and expected amounts, recipe inputs; player
// inventory + equipment — stored counts per item.
//
// Item value: the lowest sell listing seen the last time the market was
// opened (≤ 24 h old), else the NPC sell price. The static minMarketPrice is
// only the floor the market allows, not a price anyone pays, so it is never
// used as a value. Each row carries `priceSource` ('market' | 'npc') so the
// panel can say where its number comes from.
//
// Profit = drop gold/hr − material gold/hr − consumable gold/hr.
// Bottleneck = whichever material or consumable runs out first.
import * as events from '../core/events.js';
import * as settings from '../core/settings.js';
import { data } from '../game/data.js';
import * as util from '../core/util.js';
import { getInsatiableHps, getInsatiableTomeLevel, findInsatiableTomeLevel, tomeItemIdForTier } from './tomeDetector.js';
import { getEquippedConsumables, BUFF_SECONDS } from './consumables.js';
import { getMarketPrice } from '../game/marketReader.js';
import { getCachedUser, getUserSnapshotTime } from '../core/userCache.js';
import { gameCalc, selfCheck, skillLevelPatch } from '../bridge/gameCalc.js';

// Game tick = 100 ms. An action of `speed` seconds takes round(speed × 10)
// ticks plus one more before the next starts (4 s base → 41 ticks = 4.1 s),
// verified against the game client v1.7.1a and measured in game.
const TICKS_PER_SEC = 10;
export function secondsPerAction(speedSeconds) {
    if (!(speedSeconds > 0)) return 0;
    return (Math.round(speedSeconds * TICKS_PER_SEC) + 1) / TICKS_PER_SEC;
}
export function fallbackActionsPerHour(speedSeconds) {
    const s = secondsPerAction(speedSeconds);
    return s > 0 ? 3600 / s : 0;
}

// Tiers run to 10 (level 130); skill levels keep going above that, without a next tier.
export const MAX_TIER_LEVEL = 130;
export function hasNextTier(level) {
    return level < MAX_TIER_LEVEL;
}

// Expected items per hour for one drop: chance per action (0–1) × expected
// amount per hit. `avg` is the expected amount ((N+1)/2 for a 1..N roll);
// `amount` is the maximum and is only used when `avg` is missing.
export function dropPerHour(drop, actionsPerHour) {
    const each = drop.avg ?? (drop.amount ? (drop.amount + 1) / 2 : 1);
    return each * (drop.chance || 0) * actionsPerHour;
}

export function initEstimator() {
    events.on('page', () => { lastSig = null; update(); });
    events.on('action-exp', update);
    events.on('action-inventory', update);
    events.on('action-loot', update);
    events.on('action-consumables', update);
    events.on('action-active', update);
    events.on('game-estimates', update);
    events.on('action-set-amount', update);
    events.on('levels', update);
    events.on('user-data', update);
}

// Dedup signature — the readers poll once per second and each of the eight
// emit events triggers update(). Without this, the panel rebuilds its Items
// tab HTML up to eight times per visible second even when nothing changed,
// which the user reads as values "constantly refreshing." We only re-emit
// when the rounded display would actually look different.
let lastSig = null;

function update() {
    const page = events.last('page');
    if (!page || page.type !== 'action' || !data.ready) return;
    // Route segments can be numeric IDs or technicalNames — resolve each via
    // both indexes. data.skills.byTechnicalName has been around; we added
    // data.actions.byTechnicalName in the same edit so Pine Tree style URLs
    // (where the data has no numeric id and the URL might use "PineTree")
    // still find the action.
    const action = data.actions.byId[page.action]
                || data.actions.byTechnicalName?.[page.actionRaw];
    const skill = data.skills.byId[page.skill]
               || data.skills.byTechnicalName?.[page.skillRaw];
    if (!action || !skill) return;
    const est = calculate(skill, action);
    if (!est) return;
    const sig = signatureOf(est);
    if (sig === lastSig) return;
    lastSig = sig;
    events.emit('estimation', est);
}

// Patch for the game's formulas: sidebar levels the game reached since its
// last sync, and the Insatiable tier picked in the panel when it differs from
// the worn one (a what-if). { patch, whatIf } — patch null when nothing to
// change. Exported for tests.
export function formulaPatch(resp, levels, chosenTier, items) {
    const user = resp?.user;
    if (!user) return { patch: null, whatIf: null };
    const patch = skillLevelPatch(user, levels, util.expToLevel, util.levelToExp) || {};
    let whatIf = null;
    const worn = items?.byId ? findInsatiableTomeLevel(resp, items.byId) : null;
    if (worn !== null && chosenTier !== worn) {
        const id = tomeItemIdForTier(chosenTier, items.list);
        if (chosenTier > 0 && id != null) {
            patch.equipment = { 254: { id: String(id) } };
            whatIf = `T${chosenTier} Insatiable tome`;
        } else if (!(chosenTier > 0)) {
            patch.equipment = { 254: null };
            whatIf = 'no Insatiable tome';
        }
    }
    return { patch: Object.keys(patch).length ? patch : null, whatIf };
}

let formulaMemo = { key: null, value: null };

// The game's own per-hour numbers for this action, or null.
function formulaNumbers(skill, action) {
    if (gameCalc.isDisabled()) return null;
    const resp = getCachedUser();
    if (!resp?.user) return null;
    const { patch, whatIf } = formulaPatch(resp, events.last('levels'), getInsatiableTomeLevel(), data.items);
    const key = [skill.id, action.id, getUserSnapshotTime(), patch ? JSON.stringify(patch) : ''].join('|');
    if (formulaMemo.key === key) return formulaMemo.value;
    if (!gameCalc.available()) return null;
    const opts = { patch };
    const est = gameCalc.estimates(skill.id, action.id, opts);
    let out = null;
    if (est) {
        out = { xpPerHour: est.skillExp, totalXpPerHour: est.totalExp, whatIf };
        if (est.actions > 0) out.actionsPerHour = est.actions;
        if (action.monsterId != null) {
            const s = gameCalc.survival(skill.id, [action.id], opts)?.[action.id];
            if (s) {
                if (s.actions > 0) out.actionsPerHour = s.actions;
                out.foodPerHour = s.food || 0;
                out.keysPerHour = s.keys || 0;
            }
        }
    }
    formulaMemo = { key, value: out };
    return out;
}

// Picks each per-hour number from the formulas, the Estimates tab or the
// base speed (see the header). Exported for tests.
export function choosePerHour({ formulas, tab, action, check = null }) {
    let source = formulas ? 'formulas' : tab ? 'tab' : 'speed';
    // A what-if can't match the tab, so it's never compared.
    if (formulas && tab && !formulas.whatIf && check && check(tab, formulas) === 'mismatch') source = 'tab';
    const from = source === 'formulas' ? formulas : null;
    const pick = f => (from && from[f] > 0 ? from[f] : (tab && tab[f] > 0 ? tab[f] : 0));
    const actionsPerHour = pick('actionsPerHour') || fallbackActionsPerHour(action.speed);
    const xpPerHour = pick('xpPerHour') || actionsPerHour * (action.exp || 0);
    const foodPerHour = from && typeof from.foodPerHour === 'number' ? from.foodPerHour : (tab?.foodPerHour || 0);
    if (source === 'formulas' && !(from.actionsPerHour > 0) && !(tab?.actionsPerHour > 0)) source = 'formulas+speed';
    return { actionsPerHour, xpPerHour, foodPerHour, source, whatIf: source === 'formulas' || source === 'formulas+speed' ? formulas.whatIf : null };
}

function calculate(skill, action) {
    const skillId = skill.id;
    const actionId = action.id;

    // The Estimates tab's numbers, when it shows this action.
    const page = events.last('page');
    const gameEst = events.last('game-estimates');
    const tab = gameEst && gameEst.skill === skillId && gameEst.action === page?.action ? gameEst : null;
    const formulas = formulaNumbers(skill, action);
    const snapshot = getUserSnapshotTime();
    const perHour = choosePerHour({
        formulas, tab, action,
        check: (shown, ours) => selfCheck(shown, ours, snapshot),
    });
    const { actionsPerHour, xpPerHour } = perHour;
    if (!actionsPerHour) return null;

    // Drops, materials, consumables — three independent buckets that all
    // contribute to bottleneck + profit.
    const drops = computeDrops(actionId, actionsPerHour);
    const materials = computeMaterials(actionId, actionsPerHour);
    const consumables = computeConsumables(skill, actionsPerHour, perHour.foodPerHour);

    // Profit
    const dropGoldPerHour = sumGold(drops);
    const materialGoldPerHour = sumGold(materials);
    const consumableGoldPerHour = sumGold(consumables);
    const profitPerHour = dropGoldPerHour - materialGoldPerHour - consumableGoldPerHour;

    // Bottleneck = shortest runway across materials + consumables, with the
    // set-amount remaining quota considered too. We only emit a bottleneck
    // for actual items so the panel can label "X runs out first"; the set-
    // amount case is signalled by finishedSeconds < Infinity + bottleneck=null.
    const setAmount = events.last('action-set-amount');
    let finishedSeconds = Infinity;
    let bottleneck = null;
    if (setAmount && setAmount.skill === skillId && setAmount.remaining > 0) {
        finishedSeconds = (setAmount.remaining / actionsPerHour) * 3600;
    }
    for (const row of [...materials, ...consumables]) {
        if (row.stored > 0 && row.secondsLeft < finishedSeconds) {
            finishedSeconds = row.secondsLeft;
            bottleneck = { itemId: row.itemId, secondsLeft: row.secondsLeft };
        }
    }

    // Skill exp state for level / tier countdowns.
    const actionExp = events.last('action-exp');
    const levels = events.last('levels');
    let currentExp = 0;
    let currentLevel = 1;
    if (actionExp && actionExp.id === skillId) {
        currentExp = actionExp.exp;
        currentLevel = actionExp.level;
    } else if (levels && levels[skillId]) {
        currentLevel = levels[skillId].level;
        currentExp = util.levelToExp(currentLevel);
    }
    // Skill levels have no maximum; tiers stop at 10 (level 130).
    const levelUpExp = util.expToNextLevel(currentExp);
    const tierUpExp = hasNextTier(currentLevel) ? util.expToNextTier(currentExp) : 0;
    const levelUpSeconds = levelUpExp <= 0 ? 0
        : xpPerHour > 0 ? (levelUpExp / xpPerHour) * 3600 : Infinity;
    const tierUpSeconds = tierUpExp > 0 && xpPerHour > 0 ? (tierUpExp / xpPerHour) * 3600 : 0;

    return {
        skillId, actionId,
        skillName: skill.displayName,
        actionName: action.name,
        actionsPerHour, xpPerHour,
        // Where the per-hour numbers come from: 'formulas' (the game's own),
        // 'tab' (its Estimates tab), 'speed' (base speed) or 'formulas+speed'.
        numbersSource: perHour.source,
        whatIf: perHour.whatIf,
        currentExp, currentLevel,
        levelUpSeconds,
        levelUpActions: Math.ceil(levelUpSeconds / 3600 * actionsPerHour),
        tierUpSeconds,
        tierUpActions: tierUpSeconds > 0 ? Math.ceil(tierUpSeconds / 3600 * actionsPerHour) : 0,
        isActive: !!events.last('action-active'),
        finishedSeconds,
        bottleneck,
        drops,
        // The panel renders both materials and consumables out of `ingredients`
        // — combining them here keeps the existing UI working unchanged.
        ingredients: [...materials, ...consumables],
        loot: events.last('action-loot') || {},
        dropGoldPerHour,
        ingredientGoldPerHour: materialGoldPerHour + consumableGoldPerHour,
        profitPerHour,
    };
}

// Produced loot. `chance` is the per-drop probability per action (0–1) and
// `avg` the expected amount per hit, so per-hour is avg × chance × actions/hr.
// Counted: normal table drops (type null), GUARANTEED and CONVERSION output.
// Skipped: FAILED (only on a failed action — failures aren't modelled), RARE
// (chance unknown), UNIQUE (only an estimated chance) and MONSTER tags.
const COUNTED_DROP_TYPES = new Set([null, undefined, 'GUARANTEED', 'CONVERSION']);
export function isCountedDrop(d) {
    return COUNTED_DROP_TYPES.has(d?.type);
}
function computeDrops(actionId, actionsPerHour) {
    const list = data.drops.byAction[actionId] || [];
    const out = [];
    for (const d of list) {
        if (!isCountedDrop(d)) continue;
        if (d.item == null) continue;
        const item = data.items.byId[d.item];
        if (!item) continue;
        const perHour = dropPerHour(d, actionsPerHour);
        const { price: sellPrice, source: priceSource } = valueOf(item);
        out.push({
            itemId: d.item, perHour, sellPrice, priceSource,
            goldPerHour: perHour * sellPrice,
        });
    }
    return out;
}

// Recipe inputs — what the action consumes from the player's bag. Counted
// against the bag stock the DOM Materials card surfaces.
function computeMaterials(actionId, actionsPerHour) {
    const ings = data.ingredients.byAction[actionId] || [];
    const inv = events.last('action-inventory') || {};
    const out = [];
    for (const ing of ings) {
        const item = data.items.byId[ing.item];
        if (!item) continue;
        const perHour = (ing.amount || 1) * actionsPerHour;
        const stored = +(inv[ing.item] || 0);
        const { price: sellPrice, source: priceSource } = valueOf(item);
        out.push({
            itemId: ing.item, stored, perHour, sellPrice, priceSource,
            secondsLeft: perHour > 0 ? (stored / perHour) * 3600 : Infinity,
            goldPerHour: perHour * sellPrice,
        });
    }
    return out;
}

// Equipped consumables — food, sigil, potion, brew. Mastery Contract is
// intentionally excluded by consumables.js (see file header).
function computeConsumables(skill, actionsPerHour, foodPerHour) {
    const insatiableHps = settings.getOnDefault('insatiable-tome-active') ? getInsatiableHps() : 0;
    // Combat: the game's own Food / hour figure is used as-is (v1.7.1a has no
    // damage-per-hour row any more). Outside combat the only HP drain is the
    // Insatiable tome.
    const effectiveHpPerHour = insatiableHps * 3600;

    const out = [];
    for (const c of getEquippedConsumables()) {
        const { itemId, item, role, count } = c;
        const { price: sellPrice, source: priceSource } = valueOf(item);
        let perHour = 0;
        if (role === 'buff') {
            // Potions, sigils and brews each last 180 s of action time
            // (game client v1.7.1a) → 20 per hour.
            perHour = 3600 / BUFF_SECONDS;
        } else if (role === 'food') {
            // Game's foodPerHour wins when reported (matches the in-game UI);
            // otherwise derive from HP drain ÷ heal value. Result is 0 when
            // nothing is draining HP — food never runs out on a non-combat
            // skill without the Insatiable tome, which is correct.
            const heal = item.attributes?.HEAL || 0;
            perHour = foodPerHour > 0
                ? foodPerHour
                : (effectiveHpPerHour > 0 && heal > 0 ? effectiveHpPerHour / heal : 0);
        }
        const secondsLeft = perHour > 0 && count > 0 ? (count / perHour) * 3600 : Infinity;
        out.push({
            itemId, stored: count, perHour, sellPrice, priceSource, secondsLeft,
            goldPerHour: perHour * sellPrice,
        });
    }
    return out;
}

// Value of one item: { price, source }. Untradeable items only have the NPC
// price. See the header note on why minMarketPrice is not used.
export function valueOf(item, marketLookup = getMarketPrice) {
    const npc = item?.attributes?.SELL_PRICE || 0;
    if (item && !item.attributes?.UNTRADEABLE) {
        const m = marketLookup(item.id);
        if (m?.price > 0) return { price: m.price, source: 'market' };
    }
    return { price: npc, source: npc > 0 ? 'npc' : 'none' };
}

function sumGold(rows) {
    let s = 0;
    for (const r of rows) s += r.goldPerHour || 0;
    return s;
}

function signatureOf(est) {
    return [
        Math.round(est.xpPerHour),
        Math.round(est.actionsPerHour),
        est.numbersSource,
        est.whatIf || '',
        Math.round(est.profitPerHour),
        Math.round(est.dropGoldPerHour),
        Math.round(est.ingredientGoldPerHour),
        Number.isFinite(est.finishedSeconds) ? Math.floor(est.finishedSeconds / 60) : 'inf',
        Number.isFinite(est.levelUpSeconds) ? Math.floor(est.levelUpSeconds / 60) : 'inf',
        est.currentExp,
        est.currentLevel,
        est.isActive ? 1 : 0,
        est.bottleneck?.itemId ?? '',
        est.drops.map(d => `${d.itemId}:${Math.round(d.perHour)}:${Math.round(d.goldPerHour)}`).join('|'),
        est.ingredients.map(i =>
            `${i.itemId}:${Math.round(i.perHour)}:${i.stored}:${Math.round(i.goldPerHour)}`
        ).join('|'),
        Object.entries(est.loot).map(([k, v]) => `${k}:${v}`).join('|'),
    ].join('#');
}

export function calcGoalTime(goalLevel) {
    const est = events.last('estimation');
    if (!est || !est.xpPerHour) return null;
    const goalExp = util.expToGoalLevel(est.currentExp, goalLevel);
    if (goalExp <= 0) return { seconds: 0, actions: 0 };
    const seconds = (goalExp / est.xpPerHour) * 3600;
    return { seconds, actions: Math.ceil(seconds / 3600 * est.actionsPerHour) };
}
