// Combat modifiers for the Combat Sim, as the game client v1.7.1a computes them. Pure (no DOM, no game data access):
// the page passes plain numbers and the small tables it read from the game data. Every term names the client function
// it mirrors (minified names, v1.7.1a). Unit convention: percentages (12 = +12 %).
import { keysPerHour, consumablesPerHour, hungerHpPerHour, KEY_USES } from './combatCalc.js';

// ─── ids of the live client ─────────────────────────────────────────────

export const SKILL = { OneHanded: 6, TwoHanded: 7, Defense: 8, Ranged: 14 };
export const STYLE_SKILL = { OneHanded: 6, TwoHanded: 7, Ranged: 14 };
// Region of a skill [client n.wy]; Defense takes the region of the weapon worn [client is()].
const SKILL_REGION = { 1: 'forest', 13: 'forest', 12: 'forest', 17: 'forest', 14: 'forest', 2: 'mountain', 3: 'mountain', 4: 'mountain', 5: 'mountain', 6: 'mountain', 9: 'ocean', 10: 'ocean', 11: 'ocean', 16: 'ocean', 7: 'ocean' };
const WEAPON_REGION = { Bow: 'forest', Boomerang: 'forest', Sword: 'mountain', Hammer: 'mountain', Spear: 'ocean', Scythe: 'ocean' };
export function skillRegion(skillId, weaponType) {
    if (Number(skillId) === 8) return WEAPON_REGION[weaponType] || null;
    return SKILL_REGION[Number(skillId)] || null;
}

// Mastery passives that change combat numbers [client u7 / masteryPassives].
export const PASSIVE = { EliteRuneEffect: 5, BountifulHarvest: 10, SavageLooting: 12, InsatiablePower: 13, PotentConcoction: 14, ForestRelicTiers: 15, MountainRelicTiers: 16, OceanRelicTiers: 17, RunicWisdom: 18 };

// Relic mods that change a combat number (ids of the client enum kt, max from the relic mod table; value = max x tier / 8).
export const RELIC = {
    accuracy: { forest: 1, mountain: 2, ocean: 3 },
    evasion: { forest: 4, mountain: 5, ocean: 6 },
    runeEffect: { 14: 16, 6: 17, 7: 18, 8: 19, 1: 35, 2: 36, 13: 37, 9: 38, 5: 89, 17: 95 },
    eliteMonster: { forest: 24, mountain: 25, ocean: 26 },
    coins: { 14: 31, 8: 32, 7: 33, 6: 82 },
    practice: { 6: 60, 7: 61, 14: 62, 8: 63, 1: 51, 2: 52, 13: 56, 9: 58, 5: 86, 17: 94 },
    level: { 6: 73, 7: 74, 8: 75, 14: 81, 1: 69, 2: 70, 13: 80, 9: 76, 5: 83, 17: 93 },
    outskirtsCombatXp: { 1: 20, 2: 21, 13: 22, 9: 23, 5: 91, 17: 96 },
};
export const COMBAT_RELIC_MODS = [1, 2, 3, 4, 5, 6, 16, 17, 18, 19, 24, 25, 26, 31, 32, 33, 82, 60, 61, 62, 63, 73, 74, 75, 81];
// Extra mods that change Outskirts numbers (the gather skill's rune effect, level and practice).
export const OUTSKIRTS_RELIC_MODS = [35, 36, 37, 38, 89, 95, 69, 70, 80, 76, 83, 93, 51, 52, 56, 58, 86, 94];
// Value of an equipped relic mod [client ci()]: max x tier / 8. `relics` = { modId: tier }, `relicMax` = { modId: max }.
export function relicValue(relics, relicMax, modId) {
    const tier = Number(relics?.[modId]) || 0;
    if (!tier) return 0;
    const max = relicMax?.[modId] ?? 8;
    return max * tier / 8;
}

// Traits of the combat skills [client n.hQ (XP), n.G6 (Loot), n.Sj (Efficiency)]: (amount x level + base) x (1 + sigil).
export const TRAIT = {
    6: { xp: 34, loot: 35, eff: 36 }, 7: { xp: 37, loot: 38, eff: 39 }, 14: { xp: 40, loot: 41, eff: 42 }, 8: { xp: 43, loot: 44, eff: 45 },
};
export const TRAIT_KIND = { xp: { amount: 0.06, base: 2 }, loot: { amount: 0.06, base: 2 }, eff: { amount: 0.03, base: 1 } };
// Trait sets [client uD, Na()]: Lv. 100 / 115 / 130 set of the skill's region and of "All", +1 efficiency each.
export const TRAIT_SETS = { forest: [10, 20, 30], mountain: [11, 21, 31], ocean: [12, 22, 32], all: [13, 23, 33] };
// Attunement passives [client _o / li()]: effect per level, max 12. own x effect + region min x effect/2 + all min x effect/2.
export const ATTUNEMENT_EFFECT = { xp: 1, loot: 1, eff: 0.5 };
export const MARK_SET_BONUS = 2;          // [client n.Pc] each complete mark set (region, all 17)
export const MARK_XP = 4;                 // mark stats.doubleSkillExp x active
export const MAP_RARITY_PASSIVES = 4;     // Legendary maps carry up to 4 passives [client It]
// Bones by tier (tier 1..10) and the Savage Looting carve table [client fi]: a carved bone gives 2 of one of these.
export const BONES = ['Bone', 'Fang', 'MediumBone', 'MediumFang', 'LargeBone', 'LargeFang', 'GiantBone', 'GiantFang', 'MassiveBone', 'MassiveFang'];
export const carveOptions = (boneTech) => { const i = BONES.indexOf(boneTech); return i <= 0 ? [] : BONES.slice(Math.max(0, i - 2), i); };

const an = (p) => 1 + (p || 0) / 100;
const num = (x) => (Number.isFinite(+x) ? +x : 0);

// Potion stat strengthened by the Potent Concoction tome [client ho()]: round(v x (1 + potionEffect x (2 if passive)/100) x 100) / 100.
export function potentScale(v, potionEffect = 0, passive = false) {
    if (!v) return 0;
    if (!potionEffect) return v;
    return Math.round(v * an(potionEffect * (passive ? 2 : 1)) * 100) / 100;
}
// Sigil trait effect strengthened by the Runic Wisdom tome [client fr()]: round(te x (1 + sigilEffect x (2 if passive)/100) x 10) / 10.
export function runicScale(te, sigilEffect = 0, passive = false) {
    if (!te) return 0;
    if (!sigilEffect) return te;
    return Math.round(te * an(sigilEffect * (passive ? 2 : 1)) * 10) / 10;
}
// A consumable with actionLevel { min, max } only works on actions in that range [client Vn()].
export const usableOnLevel = (actionLevel, level) =>
    !actionLevel || !(level > 0) || (level >= (actionLevel.min ?? 0) && level <= (actionLevel.max ?? Infinity));
// One trait [client dt()]: 0 unless unlocked; level capped at 130.
export function traitValue(kind, trait, sigilTraitEffect = 0) {
    if (!trait?.unlocked) return 0;
    const k = TRAIT_KIND[kind];
    return (k.amount * Math.min(num(trait.level), 130) + k.base) * an(sigilTraitEffect);
}
export function attunementValue(kind, a) {
    const e = ATTUNEMENT_EFFECT[kind];
    return num(a?.own) * e + num(a?.regionMin) * e / 2 + num(a?.allMin) * e / 2;
}
// Map passive chance [client v1.7.3 Ni()]: amount x min(tier, 10) x (1 + Map Effect/100). Game v1.7.3 removed the Exploring
// soft cap on passive tiers; old tier 11/12 passives count as tier 10 [client Lt(), rB = 10].
export const MAP_TIER_CAP = 10;
export function mapPassiveChance(amount, tier, _exploringLevel = 1, mapEffect = 0) {
    return num(amount) * Math.min(num(tier), MAP_TIER_CAP) * an(Math.min(Math.max(num(mapEffect), 0), 100));
}
// Map Effect [client gi()]: min(2 x adventure events claimed, Exploring level, 100).
export const mapEffectOf = (eventsClaimed, exploringLevel) => Math.min(2 * num(eventsClaimed), num(exploringLevel), 100);

// ─── the model ───────────────────────────────────────────────────────────
//
// cfg (all optional):
//   skill            trained skill id (6, 7, 14, 8; a gather skill for Outskirts)
//   region           region of the trained skill (skillRegion())
//   actionRegion     region of the action (accuracy / evasion / elite relic mods)
//   actionLevel      level of the action; isOutskirts; isElite
//   levels           { 6, 7, 14, 8, [gather skill] } base levels
//   styleSkill       skill of the weapon's style (6 / 7 / 14)
//   stats            summed item stats of ring (allEfficiency), amulet (combatLoot), bracelet (doubleSkillExp),
//                    skillRune (the trained skill's rune value), preserve (keyPreserveChance), weapon combatExp
//   tomes            { savage, insatiable, potent, runic } item stats of the worn tomes
//   passives         { [PASSIVE id]: true }
//   potion           { doubleCombatExp, combatLoot, healthPercent, foodEffect, actionLevel } of the worn combat potion
//   sigil            { traitEffect, actionLevel };  brew: doubleMasteryExp
//   foodHeal         heal of the worn food (Insatiable needs food)
//   traits           { xp: {unlocked, level}, loot: {...}, eff: {...} } of the trained skill
//   traitSets        { [set id]: true }
//   marks            { skill: active count, regionSet: bool, all: bool }
//   attunement       { xp: {own, regionMin, allMin}, loot: {...}, eff: {...} }
//   guild            { building (Armoury / Storehouse level), eventEfficiency, trialXp }
//   holiday          bool (x1.5 XP)
//   relics           { modId: tier };  relicMax { modId: max }
//   map              { uptime (0..1), exploringLevel, effect, passives: [{ amount, type, skillId, tier }] }
export function combatModifiers(cfg = {}) {
    const skill = Number(cfg.skill) || 8;
    const isCombat = [6, 7, 8, 14].includes(skill);
    const passive = (id) => !!cfg.passives?.[id];
    const levels = cfg.levels || {};
    const relic = (id) => relicValue(cfg.relics, cfg.relicMax, id);
    const s = cfg.stats || {};
    const tomes = cfg.tomes || {};
    const lvl = cfg.actionLevel || 0;

    // Effective levels [client Go()/$a()]: base level + the <Skill> Level relic mod (+tier levels).
    const relicLevel = (sk) => (RELIC.level[sk] ? relic(RELIC.level[sk]) : 0);
    const effectiveLevel = (sk) => num(levels[sk]) + relicLevel(sk);
    const offenseLevel = cfg.styleSkill ? effectiveLevel(cfg.styleSkill) : 1;
    const defenseLevel = effectiveLevel(8);

    // Consumables.
    // The combat potion (slot 204) for fights, the gathering potion (slot 202) for Outskirts [client Ai()].
    const potion = (isCombat ? cfg.potion : cfg.gatherPotion) || {};
    const potionOn = usableOnLevel(potion.actionLevel, lvl);
    const potentEffect = num(tomes.potent?.potionEffect);
    const potionStat = (k) => (potionOn ? potentScale(num(potion[k]), potentEffect, passive(PASSIVE.PotentConcoction)) : 0);
    const sigil = cfg.sigil || {};
    const sigilTrait = usableOnLevel(sigil.actionLevel, lvl)
        ? runicScale(num(sigil.traitEffect), num(tomes.runic?.sigilEffect), passive(PASSIVE.RunicWisdom)) : 0;
    const brew = num(cfg.brew);

    // ── efficiency [client vr()] ──
    const eff = {};
    eff.level = 0.25 * effectiveLevel(skill);
    eff.ring = num(s.ring);
    eff.insatiable = (cfg.foodHeal > 0) ? num(tomes.insatiable?.allEfficiency) * (passive(PASSIVE.InsatiablePower) ? 2 : 1) : 0;
    const runeEffect = RELIC.runeEffect[skill] ? relic(RELIC.runeEffect[skill]) : 0;
    eff.skillRune = num(s.skillRune) * an(runeEffect);
    // Guild [client qi()]: Armoury level for combat skills (Storehouse for gathering, i.e. Outskirts) + the running event's bonus.
    eff.guild = num(cfg.guild?.building) + num(cfg.guild?.eventEfficiency);
    eff.marks = (cfg.marks?.regionSet ? MARK_SET_BONUS : 0) + (cfg.marks?.all ? MARK_SET_BONUS : 0);
    eff.trait = traitValue('eff', cfg.traits?.eff, sigilTrait);
    // Region sets of the skill's region (no region: the Ocean sets, as the client does) plus the three "All" sets.
    const setIds = [...TRAIT_SETS[cfg.region || 'ocean'], ...TRAIT_SETS.all];
    eff.traitSets = setIds.filter((id) => cfg.traitSets?.[id]).length;
    eff.attunement = attunementValue('eff', cfg.attunement?.eff);
    const efficiency = Object.values(eff).reduce((a, b) => a + b, 0);

    // ── XP pool K [client ts()] ──
    const pool = {};
    pool.potion = potionStat(isCombat ? 'doubleCombatExp' : 'doubleGatherExp');
    pool.tome = isCombat ? num(tomes.savage?.doubleCombatExp) * (passive(PASSIVE.SavageLooting) ? 2 : 1)
        : num(tomes.bountiful?.doubleGatherExp) * (passive(PASSIVE.BountifulHarvest) ? 2 : 1);
    pool.bracelet = num(s.bracelet);
    pool.mark = MARK_XP * num(cfg.marks?.skill);
    pool.trait = traitValue('xp', cfg.traits?.xp, sigilTrait);
    pool.attunement = attunementValue('xp', cfg.attunement?.xp);
    pool.trial = num(cfg.guild?.trialXp);
    const xpPool = Object.values(pool).reduce((a, b) => a + b, 0);

    // XP per loop [client gn()]: expLoop x exp x style x (1 + combatExp) x (1 + K) x (1 + brew) x (elite 1.5) x (holiday 1.5).
    const combatExp = isCombat && !cfg.isOutskirts ? num(s.combatExp) : 0;
    const xpMultiplier = an(combatExp) * an(xpPool) * an(brew) * (cfg.holiday ? 1.5 : 1);

    // ── extra loot roll [client Ga()]: combat potion + amulet + Loot trait + Loot attunement ──
    const loot = {};
    loot.potion = isCombat ? potionStat('combatLoot') : 0;
    loot.amulet = isCombat ? num(s.amulet) : 0;
    loot.trait = isCombat ? traitValue('loot', cfg.traits?.loot, sigilTrait) : 0;
    loot.attunement = isCombat ? attunementValue('loot', cfg.attunement?.loot) : 0;
    const lootRoll = Object.values(loot).reduce((a, b) => a + b, 0);

    // ── relic mods on a kill [client Ti(): An (practice), zt (coins), Po/Jn (elite monster), ei (accuracy / evasion)] ──
    const regionMods = lvl >= 25; // the accuracy / evasion / elite tables only list actions of level 25+
    const bonusAccuracy = regionMods && cfg.actionRegion ? relic(RELIC.accuracy[cfg.actionRegion]) : 0;
    const bonusEvasion = regionMods && cfg.actionRegion ? relic(RELIC.evasion[cfg.actionRegion]) : 0;
    const eliteRelic = regionMods && !cfg.isElite && !cfg.isOutskirts && cfg.actionRegion ? relic(RELIC.eliteMonster[cfg.actionRegion]) : 0;
    // Practice: combat = double XP instead of the bone drop; gathering = double XP instead of the (non-legendary) loot.
    const practice = RELIC.practice[skill] ? relic(RELIC.practice[skill]) : 0;
    const coinRelic = isCombat && RELIC.coins[skill] ? relic(RELIC.coins[skill]) : 0;
    const carve = isCombat ? num(tomes.savage?.carveChance) * (passive(PASSIVE.SavageLooting) ? 2 : 1) : 0;

    // Elite runes x2 with the Elite Rune Effect passive [client Li()], key preserve too [client ir()].
    const eliteRuneMult = passive(PASSIVE.EliteRuneEffect) ? 2 : 1;
    const keyPreserve = num(s.preserve) * eliteRuneMult;

    // ── adventure map [client bi()]: per kill loop, while the map's event runs for this skill ──
    const map = cfg.map || {};
    const uptime = map.uptime ?? 0;
    let mapXp = 0, mapSameBone = 0, mapLowerBone = 0;
    for (const p of map.passives || []) {
        if (!p || !p.tier) continue;
        const chance = mapPassiveChance(p.amount, p.tier, map.exploringLevel, map.effect) * uptime;
        const t = String(p.type);
        if ((t === '1' || t === '3') && Number(p.skillId) === skill) mapXp += chance;            // Exp / Action: +the loop's XP
        if (t === '5' && Number(p.skillId) !== skill) mapXp -= chance;                         // ShareExp: XP moves to another skill
        if ((t === '2' || t === '3') && /Bone/.test(p.name || '')) mapSameBone += chance;     // one same-tier bone
        if (t === '4' && /Bone/.test(p.name || '')) mapLowerBone += chance;                    // one bone of tier 1..action tier
    }

    // Health potion (not in Outskirts) [client Li()]: max HP x (1 + healthPercent), food heal x (1 + foodEffect).
    const healthPercent = cfg.isOutskirts ? 0 : potionStat('healthPercent');
    const foodEffect = cfg.isOutskirts ? 0 : potionStat('foodEffect');

    return {
        efficiency, eff, xpPool, pool, brew, combatExp, holiday: !!cfg.holiday, xpMultiplier,
        lootRoll, loot, practice, coinRelic, eliteRelic, carve, bonusAccuracy, bonusEvasion, runeEffect,
        offenseLevel, defenseLevel, effectiveLevel: effectiveLevel(skill), eliteRuneMult, keyPreserve,
        mapXp, mapSameBone, mapLowerBone, healthPercent, foodEffect, sigilTrait,
        potionDuration: num(tomes.potent?.potionDuration) * (passive(PASSIVE.PotentConcoction) ? 2 : 1),
        sigilDuration: num(tomes.runic?.sigilDuration) * (passive(PASSIVE.RunicWisdom) ? 2 : 1),
        hungerHeal: eff.insatiable > 0 ? num(tomes.insatiable?.hungerHeal) * (passive(PASSIVE.InsatiablePower) ? 2 : 1) : 0,
    };
}

// XP multiplier of one kill beyond the loop XP [client Ti()]: efficiency loops, the elite-monster relic (x1.5 for the
// whole kill), the practice relic (a second XP payout instead of the bone) and map XP passives.
export function killXpFactor(m) {
    return an(m.efficiency) * (1 + 0.5 * m.eliteRelic / 100) * (1 + m.practice / 100 + m.mapXp / 100);
}

// Expected loot per KILL [client Ti() cn()/wn()/bi()]. `drops` = drop list of the normal action, `eliteDrops` = of the elite
// action the relic swaps in; drops carry { item, chance, avg, type } ('GUARANTEED' = the bone). Returns { itemId: amount }.
// coinItem = the Coin item id; bones = { tech: itemId } map for the carve / map bone items; tier = action tier.
export function lootPerKill(m, { drops = [], eliteDrops = null, coinItem = null, boneTech = null, bones = {}, tier = 1 } = {}) {
    const out = {};
    const add = (id, n) => { if (id != null && n) out[id] = (out[id] || 0) + n; };
    const loops = an(m.efficiency);
    const roll = an(m.lootRoll);                              // the extra loot roll repeats the whole loot step
    const pElite = eliteDrops ? m.eliteRelic / 100 : 0;
    const table = (list, w) => {
        for (const d of list) {
            if (d.type === 'GUARANTEED') continue;
            add(d.item, (d.chance ?? 0) * (d.avg ?? 1) * w);
        }
        // Coin relic: one more coin drop, 1..N of the table's Coin drop.
        const coin = list.find((d) => d.item === coinItem && d.type !== 'GUARANTEED');
        if (coin && m.coinRelic) add(coinItem, m.coinRelic / 100 * ((coin.amount || 1) + 1) / 2 * w);
    };
    table(drops, loops * roll * (1 - pElite));
    if (pElite) table(eliteDrops, loops * roll * pElite);
    // The bone: practice relic takes its place (XP), else the Savage carve (2 bones up to 2 tiers lower), else the bone.
    const bone = drops.find((d) => d.type === 'GUARANTEED');
    if (bone) {
        const noPractice = 1 - m.practice / 100;
        const options = carveOptions(boneTech).map((t) => bones[t]).filter((x) => x != null);
        const carve = options.length ? m.carve / 100 : 0;
        add(bone.item, (bone.avg ?? 1) * noPractice * (1 - carve) * loops * roll);
        for (const id of options) add(id, 2 / options.length * noPractice * carve * loops * roll);
    }
    // Map passives: one same-tier bone, or one bone of tier 1..tier.
    if (m.mapSameBone && bones[BONES[tier - 1]] != null) add(bones[BONES[tier - 1]], m.mapSameBone / 100 * loops);
    if (m.mapLowerBone) {
        const lower = BONES.slice(0, Math.max(1, tier)).map((t) => bones[t]).filter((x) => x != null);
        for (const id of lower) add(id, m.mapLowerBone / 100 * loops / lower.length);
    }
    return out;
}

// Consumables per hour of fighting [client aa/ra/Oo/Io; Ti() we()]. `killsPerHour` = kills before efficiency.
export function consumableUse(m, { killsPerHour = 0, activeSeconds = 3600, foodHeal = 0, isElite = false, keyUses = KEY_USES } = {}) {
    return {
        potions: consumablesPerHour(m.potionDuration, activeSeconds),
        sigils: consumablesPerHour(m.sigilDuration, activeSeconds),
        brews: consumablesPerHour(0, activeSeconds),
        keys: isElite ? keysPerHour(killsPerHour * an(m.efficiency), { combatLoot: m.lootRoll, preservePercent: m.keyPreserve }) * KEY_USES / (keyUses || KEY_USES) : 0,
        hungerFood: m.hungerHeal && foodHeal > 0 ? hungerHpPerHour(m.hungerHeal, false, activeSeconds) / foodHeal : 0,
    };
}
