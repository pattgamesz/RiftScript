// node test/combat.test.mjs — combat sim maths. Expected numbers were checked against the game client v1.7.1a formulas.
import assert from "node:assert/strict";
import * as C from "../src/features/combatCalc.js";
import * as M from "../src/features/modifiers.js";

let passed = 0;
const t = (name, fn) => { try { fn(); passed++; console.log("ok  ", name); } catch (e) { console.error("FAIL", name, "\n   ", e.message); process.exitCode = 1; } };
const near = (a, b, tol, msg = "") => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (±${tol})`);

// Copper kit (sword + 5 armour pieces): damage 24, armour 12, health 10 + 36, +15% mountain damage, +6% combat XP.
const copper = (monster) => ({
  maxHealth: 46, damage: 24, speed: 2.5, armour: 12, attackStyle: "OneHanded", offenseLevel: 1, defenseLevel: 1,
  damagePercent: C.regionPercent({ mountainDamagePercent: 15 }, "OneHanded", monster.attackStyle, false, "Damage"),
});
const SNAKE = { maxHealth: 300, damage: 5, speed: 3, armour: 0, attackStyle: "Ranged", offenseLevel: 1, defenseLevel: 1 };
const SEA_JELLY = { maxHealth: 300, damage: 5, speed: 3, armour: 0, attackStyle: "OneHanded", offenseLevel: 1, defenseLevel: 1 };
const GOBLIN = { maxHealth: 750, damage: 15, speed: 2, armour: 0, attackStyle: "Ranged", offenseLevel: 25, defenseLevel: 25 };

t("accuracy: 75 at equal level, +-0.5 per level, clamped 60..90 (bonuses inside the clamp)", () => {
  assert.equal(C.hitChance(10, 10), 75);
  assert.equal(C.hitChance(30, 10), 85);
  assert.equal(C.hitChance(100, 1), 90);
  assert.equal(C.hitChance(1, 100), 60);
  assert.equal(C.hitChance(50, 50, 8), 83);
  assert.equal(C.hitChance(1, 100, 8), 60);
  assert.equal(C.hitChance(50, 50, 0, 8), 67);
});

t("armour: (armour - pen - 30) / 126 x 50 + 25, cap 75, 0 at or below the penetration", () => {
  assert.equal(C.armourReduction(30), 25);
  near(C.armourReduction(12), 17.857, 0.001);
  assert.equal(C.armourReduction(156), 75);
  assert.equal(C.armourReduction(500), 75);
  assert.equal(C.armourReduction(10, 18), 0);
  near(C.armourReduction(66, 36), 25, 1e-9);
});

t("style triangle: x1 strong, 1/1.1 same, 1/1.2 weak", () => {
  assert.equal(C.styleMultiplier("Ranged", "TwoHanded"), 1);
  assert.equal(C.styleMultiplier("OneHanded", "Ranged"), 1);
  assert.equal(C.styleMultiplier("TwoHanded", "OneHanded"), 1);
  near(C.styleMultiplier("OneHanded", "OneHanded"), 1 / 1.1, 1e-12);
  near(C.styleMultiplier("Ranged", "OneHanded"), 1 / 1.2, 1e-12);
  assert.equal(C.styleMultiplier(null, "Ranged"), 1);
});

t("fight: Copper kit vs Snake, Cooked Shrimp (20 HP), seed 1000 -> 80 kills, 127 food, 4,560 XP/h", () => {
  const r = C.simulate({ player: copper(SNAKE), monster: SNAKE, foodHp: 20, simHours: 1, seed: 1000 });
  assert.equal(r.monstersDefeated, 80);
  assert.equal(r.playerDefeats, 0);
  assert.equal(r.healsUsed, 127);
  const style = C.styleMultiplier("OneHanded", "Ranged");
  near(r.xpSecondsPerHour * style * 1.06, 3800.1, 1e-6);
  // Snake action: 1.2 XP per second fought. Time based: not exp x kills.
  near(C.combatXpPerHour({ expPerSecond: 1.2, xpSecondsPerHour: r.xpSecondsPerHour, styleMult: style, combatExp: 6 }), 4560.12, 1e-6);
});

t("fight: same style (Sea Jelly) is slower; a too-strong monster kills and costs the revive time", () => {
  const r = C.simulate({ player: copper(SEA_JELLY), monster: SEA_JELLY, foodHp: 20, simHours: 1, seed: 1000 });
  assert.equal(r.monstersDefeated, 64);
  assert.equal(r.healsUsed, 139);
  near(r.xpSecondsPerHour * (1 / 1.1) * 1.06, 3458.4909, 1e-3);
  const g = C.simulate({ player: copper(GOBLIN), monster: GOBLIN, foodHp: 20, simHours: 1, seed: 1000 });
  assert.equal(g.monstersDefeated, 0);
  assert.equal(g.playerDefeats, 4);
  assert.equal(g.canSurvive, false);
});

t("efficiency repeats kill loops", () => {
  const r = C.simulate({ player: copper(SNAKE), monster: SNAKE, foodHp: 20, simHours: 1, seed: 1000, efficiency: 25 });
  near(r.finalKPH, 100, 1e-9);
});

t("Outskirts gate: win chance without food, checkmark at >= 85%", () => {
  near(C.winChance(copper(SNAKE), SNAKE), 0.98289, 1e-5);
  near(C.winChance(copper(SEA_JELLY), SEA_JELLY), 0.64682, 1e-5);
  assert.equal(C.winChance(copper(GOBLIN), GOBLIN), 0);
  assert.equal(C.outskirtsRate(0.85), 100);
  assert.equal(C.outskirtsRate(0.80), 94);
  assert.equal(C.outskirtsRate(0.98), 100);
});

t("Outskirts XP: gather action time and exp per action (tier-3 Woodcutting, 15.36 XP, 8 s)", () => {
  assert.equal(C.secondsPerAction(8), 8.1);
  near(C.outskirtsXpPerHour({ expPerAction: 15.36, secondsPerAction: 8.1 }), 6826.67, 0.01);
});

t("Elite Keys per hour: kill loops x (1 + extra loot roll) x (1 - preserve) / 4", () => {
  near(C.keysPerHour(100), 25, 1e-9);
  near(C.keysPerHour(100, { combatLoot: 5, preservePercent: 4 }), 25.2, 1e-9);
  const m = M.combatModifiers({ skill: 6, stats: { amulet: 5, preserve: 4 } });
  near(M.consumableUse(m, { killsPerHour: 80, isElite: true }).keys, 80 * 1.05 * 0.96 / 4, 1e-9);
  const m2 = M.combatModifiers({ skill: 6, stats: { preserve: 4 }, passives: { [M.PASSIVE.EliteRuneEffect]: true } });
  assert.equal(m2.keyPreserve, 8);
});

t("potions, brews, sigils: one per 180 s = 20 per hour, faster with the Potent / Runic tome", () => {
  assert.equal(C.consumablesPerHour(), 20);
  const m = M.combatModifiers({ skill: 6, tomes: { potent: { potionEffect: 6, potionDuration: 6 } } });
  near(M.consumableUse(m).potions, 21.2, 1e-9);
  assert.equal(M.consumableUse(m).brews, 20);
  near(M.consumableUse(m, { activeSeconds: 1800 }).sigils, 10, 1e-9);
});

t("relic mods: value = max x tier / 8", () => {
  const max = { 2: 8, 17: 100, 60: 8 };
  assert.equal(M.relicValue({ 2: 4 }, max, 2), 4);
  assert.equal(M.relicValue({ 17: 8 }, max, 17), 100);
  assert.equal(M.relicValue({ 17: 2 }, max, 17), 25);
  assert.equal(M.relicValue({ 60: 10 }, max, 60), 10); // tier 10 with the region's Relic Tiers passive
  assert.equal(M.relicValue({}, max, 2), 0);
  const m = M.combatModifiers({ skill: 6, stats: { skillRune: 6 }, relics: { 17: 4, 2: 4, 73: 3, 60: 2, 82: 8, 25: 8 }, relicMax: { 17: 100 },
    levels: { 6: 50, 8: 40 }, styleSkill: 6, actionRegion: "mountain", actionLevel: 25 });
  near(m.eff.skillRune, 9, 1e-9);            // rune 6 x (1 + 50%)
  assert.equal(m.bonusAccuracy, 4);           // Mountain Accuracy on a level-25 Mountain monster
  assert.equal(m.offenseLevel, 53);           // One-handed Level relic +3
  assert.equal(m.defenseLevel, 40);
  near(m.eff.level, 53 * 0.25, 1e-9);
  assert.equal(m.practice, 2); assert.equal(m.coinRelic, 8); assert.equal(m.eliteRelic, 8);
  const low = M.combatModifiers({ skill: 6, relics: { 2: 4, 25: 8 }, actionRegion: "mountain", actionLevel: 10 });
  assert.equal(low.bonusAccuracy, 0); assert.equal(low.eliteRelic, 0);   // the tables start at level 25
});

t("traits and trait sets: (amount x level + base) x (1 + sigil); 3 region + 3 All sets, +1 each", () => {
  near(M.traitValue("xp", { unlocked: true, level: 40 }), 4.4, 1e-9);
  near(M.traitValue("eff", { unlocked: true, level: 100 }), 4, 1e-9);
  near(M.traitValue("xp", { unlocked: true, level: 200 }), 0.06 * 130 + 2, 1e-9);
  assert.equal(M.traitValue("xp", { unlocked: false, level: 40 }), 0);
  near(M.traitValue("xp", { unlocked: true, level: 40 }, 50), 6.6, 1e-9);
  assert.equal(M.runicScale(50, 6), 53);
  assert.equal(M.runicScale(100, 48, true), 196);
  const sets = { 10: true, 20: true, 30: true, 13: true, 23: true, 33: true, 11: true };
  assert.equal(M.combatModifiers({ skill: 14, region: "forest", traitSets: sets }).eff.traitSets, 6);
  assert.equal(M.combatModifiers({ skill: 6, region: "mountain", traitSets: sets }).eff.traitSets, 4);
  assert.equal(M.combatModifiers({ skill: 8, region: null, traitSets: { 12: true, 13: true } }).eff.traitSets, 2); // no region: Ocean sets
  assert.equal(M.skillRegion(8, "Bow"), "forest"); assert.equal(M.skillRegion(8, null), null); assert.equal(M.skillRegion(7), "ocean");
});

t("adventure map: amount x min(tier, 10) x (1 + Map Effect)", () => {
  assert.equal(M.mapPassiveChance(2, 5, 60, 0), 10);
  assert.equal(M.mapPassiveChance(2, 9, 1, 0), 18);       // game v1.7.3: no Exploring soft cap (was 5 at Exploring 1)
  assert.equal(M.mapPassiveChance(2, 12, 1, 0), 20);      // old T12 passives count as T10
  assert.equal(M.mapPassiveChance(2, 12, 130, 100), 40);  // cap 10, Map Effect 100% doubles
  assert.equal(M.mapPassiveChance(3, 4, 60, 50), 18);
  assert.equal(M.mapEffectOf(10, 60), 20); assert.equal(M.mapEffectOf(80, 130), 100); assert.equal(M.mapEffectOf(80, 30), 30);
  const passives = [{ amount: 2, type: "1", skillId: "6", tier: 5, name: "Chance to gain additional One-handed XP" },
    { amount: 3, type: "5", skillId: "1", tier: 2, name: "Chance to transfer XP gained to the Woodcutting Skill" },
    { amount: 2, type: "2", skillId: null, tier: 3, name: "Chance to loot an additional same tier Bone" }];
  const m = M.combatModifiers({ skill: 6, map: { uptime: 1, exploringLevel: 60, effect: 0, passives } });
  assert.equal(m.mapXp, 10 - 6); assert.equal(m.mapSameBone, 6);
  assert.equal(M.combatModifiers({ skill: 6, map: { uptime: 0, passives } }).mapXp, 0);
});

t("Insatiable Power tome: +n efficiency (x2 with its passive), only with food; drains n x 720 HP/h", () => {
  const tome = (n) => ({ insatiable: { allEfficiency: n, hungerHeal: n } });
  assert.equal(M.combatModifiers({ tomes: tome(1), foodHeal: 20 }).eff.insatiable, 1);
  assert.equal(M.combatModifiers({ tomes: tome(10), foodHeal: 20 }).eff.insatiable, 10);
  assert.equal(M.combatModifiers({ tomes: tome(1), foodHeal: 20, passives: { [M.PASSIVE.InsatiablePower]: true } }).eff.insatiable, 2);
  assert.equal(M.combatModifiers({ tomes: tome(8), foodHeal: 0 }).eff.insatiable, 0);
  const m = M.combatModifiers({ tomes: tome(8), foodHeal: 240 });
  assert.equal(C.hungerHpPerHour(8), 5760);
  near(M.consumableUse(m, { foodHeal: 240 }).hungerFood, 24, 1e-9);
});

t("XP: potions (Mega/Ultimate only at level 115+), Potent rounding, tome x2, brew and combatExp outside the pool", () => {
  const m = (o) => M.combatModifiers({ skill: 6, ...o });
  assert.equal(m({ potion: { doubleCombatExp: 24 } }).pool.potion, 24);
  assert.equal(m({ potion: { doubleCombatExp: 30, actionLevel: { min: 115 } }, actionLevel: 100 }).pool.potion, 0);
  assert.equal(m({ potion: { doubleCombatExp: 30, actionLevel: { min: 115 } }, actionLevel: 130 }).pool.potion, 30);
  assert.equal(m({ potion: { doubleCombatExp: 12 }, tomes: { potent: { potionEffect: 48 } } }).pool.potion, 17.76);
  assert.equal(m({ tomes: { savage: { doubleCombatExp: 3 } }, passives: { [M.PASSIVE.SavageLooting]: true } }).pool.tome, 6);
  const x = m({ potion: { doubleCombatExp: 24 }, brew: 12, stats: { combatExp: 6, bracelet: 2 }, marks: { skill: 1 }, holiday: true });
  near(x.xpPool, 24 + 2 + 4, 1e-9);
  near(x.xpMultiplier, 1.06 * 1.30 * 1.12 * 1.5, 1e-12);
  const g = M.combatModifiers({ skill: 1, isOutskirts: true, potion: { doubleCombatExp: 24 }, gatherPotion: { doubleGatherExp: 12 }, stats: { combatExp: 6 } });
  assert.equal(g.pool.potion, 12); assert.equal(g.combatExp, 0);
});

t("efficiency: guild building + event, mark sets, attunement", () => {
  const m = M.combatModifiers({ skill: 6, guild: { building: 5, eventEfficiency: 1 }, marks: { regionSet: true, all: true },
    attunement: { eff: { own: 12, regionMin: 6, allMin: 4 }, xp: { own: 12, regionMin: 12, allMin: 12 }, loot: { own: 3 } } });
  assert.equal(m.eff.guild, 6); assert.equal(m.eff.marks, 4);
  near(m.eff.attunement, 6 + 1.5 + 1, 1e-9); near(m.pool.attunement, 24, 1e-9); near(m.loot.attunement, 3, 1e-9);
});

t("kill: efficiency loops, elite relic x1.5, practice double XP; loot with extra roll, carve and practice on the bone", () => {
  const m = { efficiency: 20, eliteRelic: 8, practice: 2, mapXp: 0, lootRoll: 10, coinRelic: 8, carve: 6, mapSameBone: 0, mapLowerBone: 0 };
  near(M.killXpFactor(m), 1.2 * 1.04 * 1.02, 1e-12);
  const drops = [{ item: 1, chance: 0.8, avg: 75.5, amount: 150 }, { item: 406, chance: 1, avg: 1, type: "GUARANTEED" }];
  const out = M.lootPerKill(m, { drops, coinItem: 1, boneTech: "MediumBone", bones: { Bone: 400, Fang: 405, MediumBone: 406 } });
  near(out[1], (0.8 * 75.5 + 0.08 * 75.5) * 1.2 * 1.1, 1e-9);
  near(out[406], 0.98 * 0.94 * 1.2 * 1.1, 1e-9);
  near(out[400], 0.98 * 0.06 * 1.2 * 1.1, 1e-9);      // 2 bones of one of the two lower tiers
  assert.deepEqual(M.carveOptions("Bone"), []); assert.deepEqual(M.carveOptions("Fang"), ["Bone"]);
});

t("health potion: max HP and food heal, not in Outskirts", () => {
  const p = { healthPercent: 9, foodEffect: 9 };
  assert.equal(M.combatModifiers({ potion: p }).healthPercent, 9);
  assert.equal(M.combatModifiers({ potion: p, isOutskirts: true, skill: 1 }).healthPercent, 0);
});

console.log(`${passed} passed`);
