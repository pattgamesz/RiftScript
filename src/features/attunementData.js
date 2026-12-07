// Joins the player data (getUser shape) with the game data tables for attunement slots and house automations.
// Pure: every function takes the indexed game data `D` (the data.* object of game/data.js) and the user object, so the
// nav timers, the attunement panel and the node tests share it. Mechanics: see attunementMath.js (game client v1.7.1a).
import { expToLevel } from '../core/util.js';
import {
    TRIBUTE_COST, CURRENCY_FIELD, SKILL_OF_ATTUNEMENT, triggerChance, ATTUNEMENT_EFFECT_PASSIVE, ATTUNEMENT_EFFECT_MULTIPLIER, attunedCraftsPerHour, affordableCrafts,
    runoutSeconds, shardsOf, affordablePassive, baseEfficiency, automationSecondsPerCraft, automationBatch, automationEnd,
} from './attunementMath.js';

const RING_SLOT = '51';                  // equipment slot id of the ring [client nr.Ring]
const AUTOMATION_SPEED_PASSIVE = '7';    // mastery passive "Automation Speed" [client u7.AutomationSpeed]

// getUser response ({ version, user, time }) or a bare user object -> the user object.
export function userOf(resp) {
    if (!resp || typeof resp !== 'object') return null;
    if (resp.user && typeof resp.user === 'object') return resp.user;
    return resp.skills ? resp : null;
}

// When the player data was taken (server time of the response), so estimates that count down from it can age.
// Falls back to `fallback` (first time the script saw it) for a missing or future time.
export function snapshotTime(resp, now = Date.now(), fallback = now) {
    const t = Date.parse(resp?.time);
    return Number.isFinite(t) && t <= now + 5 * 60_000 ? t : fallback;
}

const num = x => (Number.isFinite(+x) ? +x : 0);
const skillLevel = (user, skillId) => expToLevel(num(user?.skills?.[skillId]?.exp));

// ─── attunement ───────────────────────────────────────────────────────────

export function slotDefs(D) {
    return (D?.attunementSlots?.list || []).map(s => ({
        id: String(s.id),
        name: s.name || `Slot ${s.id}`,
        image: s.image,
        regionId: String(s.regionId ?? s.id),
        tributeId: String(s.tributeId ?? s.id),
        attunements: Object.keys(s.attunements || {}),
    }));
}

export function attunementSkill(D, attId) {
    const a = D?.attunements?.byId?.[attId];
    const byName = a?.name ? D?.skills?.byName?.[a.name.replace(/ Attunement$/, '')] : null;
    return byName?.id ?? SKILL_OF_ATTUNEMENT[attId] ?? null;
}

const effectOf = D => id => D?.attunements?.byId?.[id]?.effect ?? (String(id) === '16' ? 0.04 : 0.12);

const hasAttunementEffect = user => (user?.masteries?.passives?.[ATTUNEMENT_EFFECT_PASSIVE]?.level || 0) > 0;

export function slotChance(D, user, slot) {
    return triggerChance(user?.attunements?.upgrades, slot.attunements, effectOf(D),
        hasAttunementEffect(user) ? ATTUNEMENT_EFFECT_MULTIPLIER : 1);
}

// The main drop an attuned craft loots [client Kt(): action.drop || action.drops[0]].
export function attunedYield(D, actionId) {
    const drops = D?.drops?.byAction?.[actionId] || [];
    const d = drops.find(x => x.type === 'GUARANTEED') || drops.find(x => x.type == null);
    return d ? d.item : null;
}

// What one attuned craft of actionId costs: tribute [client C4] + materials and currencies [client fo()].
export function attunedCost(D, actionId) {
    const action = D?.actions?.byId?.[actionId];
    if (!action || action.type === 'CONVERSION') return null;
    const tribute = TRIBUTE_COST[action.technicalName];
    const needs = [];
    for (const ing of D?.ingredients?.byAction?.[actionId] || []) {
        const item = D.items?.byId?.[ing.item];
        const field = ing.synthetic ? CURRENCY_FIELD[item?.name] || null : null;
        needs.push({ key: field || `item-${ing.item}`, itemId: ing.item, field, amount: ing.amount });
    }
    return { action, tier: num(action.tier), tribute: tribute ?? null, needs, yieldItem: attunedYield(D, actionId) };
}

const haveOf = (user, need) => (need.field ? num(user?.[need.field]) : num(user?.inventory?.[need.itemId]?.amount));

// Lower bound of the running action's efficiency: { value, level, ring, skillId } or null when no action runs.
export function currentEfficiency(D, user) {
    const skillId = user?.action?.skillId;
    if (skillId == null) return null;
    const level = skillLevel(user, skillId);
    const ringId = user?.equipment?.[RING_SLOT]?.id;
    const ring = num(D?.items?.byId?.[ringId]?.stats?.global?.allEfficiency);
    return { value: baseEfficiency(level, ring), level, ring, skillId };
}

// Everything the panel and the nav timer show for one slot.
// efficiency: % of the running action (each repeat rolls too); hours: length of the "day".
export function slotReport(D, user, slot, { efficiency = 0, hours = 24 } = {}) {
    const state = user?.attunements?.slots?.[slot.id];
    const chance = slotChance(D, user, slot);
    const out = {
        slot, chance, unlocked: !!state, running: false, stopped: !!state?.stop, empty: !!state && state.actionId == null,
        tributeHave: num(user?.tributes?.[slot.tributeId]),
    };
    if (!state || state.actionId == null) return out;
    const attId = state.id != null ? String(state.id) : null;
    const cost = attunedCost(D, state.actionId);
    out.attId = attId;
    out.skillId = attId ? attunementSkill(D, attId) : null;
    out.actionId = state.actionId;
    out.running = !state.stop;
    out.heldSeconds = num(state.heldSeconds);
    out.pendingExp = num(state.exp);
    if (attId) { out.shards = shardsOf(user, attId); out.passive = affordablePassive(user, attId); }
    if (!cost) return out;
    const perHour = attunedCraftsPerHour(chance, cost.tier, efficiency);
    const perDay = perHour * hours;
    const needs = cost.needs.map(n => ({ ...n, have: haveOf(user, n), perDay: n.amount * perDay }));
    const afford = affordableCrafts(out.tributeHave, cost.tribute ?? 0, needs);
    Object.assign(out, {
        action: cost.action, tier: cost.tier, tributePerCraft: cost.tribute, tributeKnown: cost.tribute != null,
        craftsPerHour: perHour, craftsPerDay: perDay, tributePerDay: (cost.tribute ?? 0) * perDay,
        needs, crafts: afford.crafts, limit: afford.limit, runoutSeconds: runoutSeconds(afford.crafts, perHour),
        yieldItem: cost.yieldItem, yieldPerDay: cost.yieldItem != null ? perDay : 0,
    });
    return out;
}

// ─── house automation ─────────────────────────────────────────────────────

// Per-craft cost of an automation recipe. Currencies are read from the recipe record when the game data carries them.
export function automationCost(D, automationId) {
    const recipe = D?.actions?.byId?.[`conv-${automationId}`];
    if (!recipe) return null;
    const materials = (D.ingredients?.byAction?.[`conv-${automationId}`] || [])
        .filter(i => !i.synthetic).map(i => ({ id: String(i.item), amount: i.amount }));
    const cost = { recipe, speed: recipe.speedAutomation ?? recipe.speed, materials };
    for (const f of ['charcoal', 'metalParts', 'arcanePowder', 'sigilPieces', 'potionMix']) if (recipe[f] > 0) cost[f] = recipe[f];
    return cost;
}

// One running automation: { structureId, name, end (ms), secondsPerCraft, batch } or null when unknown.
export function automationReport(D, user, record) {
    const cost = automationCost(D, record?.automationId);
    if (!cost || !(cost.speed > 0)) return null;
    const sid = String(record.structureId);
    const level = num(user?.home?.[sid]?.level);
    const fast = !!user?.masteries?.passives?.[AUTOMATION_SPEED_PASSIVE]?.level;
    const secondsPerCraft = automationSecondsPerCraft(cost.speed, level, fast);
    const batch = automationBatch(record, cost);
    const end = automationEnd(record, secondsPerCraft, batch);
    if (end == null) return null;
    const structure = D?.structures?.byId?.[sid];
    return { structureId: sid, name: structure?.name || cost.recipe.name, recipe: cost.recipe.name, level, fast, secondsPerCraft, batch, end };
}

export function automationReports(D, user) {
    return Object.values(user?.automations || {}).map(r => automationReport(D, user, r)).filter(Boolean);
}
