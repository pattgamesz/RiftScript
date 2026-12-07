// Pure maths for attunement slots and house automations, as the game client v1.7.1a computes them.
// No imports and no browser globals: the nav timers, the attunement panel and the node tests share it.
// Client names below are the minified v1.7.1a functions (data module 9851 and the action simulator).

// ─── Attunement ──────────────────────────────────────────────────────────
//
// Trigger chance of a slot [client At()]: 2 + sum over the slot's six attunements (five region skills + Defense) of
// upgrade level x upgrade effect (0.12 per level, Defense 0.04). Attunement passives do not change it; the mastery
// passive Attunement Effect (id 19, client v1.7.2a io()) multiplies the upgrade part by 1.5, not the 2% base.
// Every completed action, efficiency repeats included, rolls every running slot [client mo(), called once per repeat];
// on a hit the slot holds the action's XP and its duration in seconds (heldSeconds += action seconds). Each (tier + 1)
// held seconds [client Bo()] is one attuned craft: it pays the action's tribute [client C4] and materials [client fo()]
// and loots one of the action's main drop [client Kt(): drop || drops[0], amount 1, chance 1000]. The slot stops when the
// tribute or the materials for the next craft are missing. So per second of play a slot holds chance% x (1 + efficiency%)
// seconds, whatever the current action's speed.
export const BASE_CHANCE = 2;
export const ATTUNEMENT_EFFECT_PASSIVE = '19';
export const ATTUNEMENT_EFFECT_MULTIPLIER = 1.5;
export const PASSIVE_TYPES = {
    1: { name: 'XP', effect: 1, max: 12 },
    2: { name: 'Loot', effect: 1, max: 12 },
    3: { name: 'Efficiency', effect: 0.5, max: 12 },
};
// Attunement id -> skill id [client _s]; attunement ids are not skill ids.
export const SKILL_OF_ATTUNEMENT = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 11, 6: 13, 7: 12, 8: 9, 9: 10, 10: 5, 11: 16, 12: 17, 13: 6, 14: 7, 15: 14, 16: 8 };
// Item name of an action cost the player keeps as a currency field, not as an inventory item [client fo()].
export const CURRENCY_FIELD = { Charcoal: 'charcoal', Compost: 'compost', 'Metal Parts': 'metalParts', 'Arcane Powder': 'arcanePowder', 'Sigil Pieces': 'sigilPieces', 'Potion Mix': 'potionMix' };
export const CURRENCY_FIELDS = Object.values(CURRENCY_FIELD);

// Tribute per attuned craft by action technicalName [client C4]. Grouped by cost to keep it short.
const TRIBUTE_GROUPS = {
    1: 'PineTree CopperRock Shrimp Snake Snail SeaJelly Peony Potato RubyCrystal Logbook1',
    2: 'SpruceTree IronRock CopperBar Cod CookedShrimp ShrimpPie RubyEssence RedFrog Skeleton HermitCrab Tulip Radish BasicHealthPotion TopazCrystal BasicPowerSigil Logbook10',
    3: 'BirchTree SilverRock Salmon Goblin GreenSlime BlueSlime Rose Onion EmeraldCrystal Logbook25',
    4: 'TeakTree GoldRock IronBar Bass CookedCod CodPie TopazEssence CopperHelmet CopperBoots CopperGloves CopperShield CopperHammer CopperHatchet CopperSword CopperRod CopperPickaxe CopperSpade CopperBow CopperSpear CopperScythe CopperBoomerang CopperLantern LadyBeetle GoblinChief IceFairy Daisy Carrot BasicGatherLevelPotion BasicCraftLevelPotion AmethystCrystal BasicDiscoverySigil Logbook40 CopperCompass',
    5: 'MahoganyTree CobaltRock Lobster LeafHopper Ogre CoralSnail Lilac Tomato CitrineCrystal Logbook55',
    6: 'IronbarkTree ObsidianRock SilverBar Swordfish CookedSalmon SalmonPie EmeraldEssence CopperBody TreeStump GreyWolf Jellyfish Hyacinth Corn BasicCombatLootPotion BasicGatherYieldPotion BasicMultiCraftPotion DiamondCrystal BasicWisdomSigil Logbook70',
    7: 'RedwoodTree AstralRock Shark VenusFlytrap RockDweller Griffin Nemesia Pumpkin MoonstoneCrystal Logbook85',
    8: 'AncientTree InfernalRock GoldBar KingCrab CookedBass BassPie AmethystEssence IronHelmet IronBoots IronGloves IronShield IronHammer IronHatchet IronSword IronRod IronPickaxe IronSpade IronBow IronSpear IronScythe IronBoomerang IronLantern Efreet FrostWolf Treant Snapdragon Chilli BasicCombatExpPotion BasicGatherExpPotion BasicCraftExpPotion HealthPotion GatherLevelPotion CraftLevelPotion OnyxCrystal RegularPowerSigil Logbook100 IronCompass',
    9: 'ShadowbarkTree SylvanRock Marlin Verbena Parsnip CelestineCrystal Logbook115 Golem Cyclops IceSerpent',
    10: 'CobaltBar CookedLobster LobsterPie CitrineEssence CombatLootPotion GatherYieldPotion MultiCraftPotion RegularDiscoverySigil ElderwoodTree GlacialRock Dragonfish Cosmos Silverbeet FaestoneCrystal Logbook130 Wizard Cerberus GiantNautilus',
    12: 'ObsidianBar CookedSwordfish SwordfishPie DiamondEssence IronBody SilverHelmet SilverBoots SilverGloves SilverShield SilverHammer SilverHatchet SilverSword SilverRod SilverPickaxe SilverSpade SilverBow SilverSpear SilverScythe SilverBoomerang SilverLantern CombatExpPotion GatherExpPotion CraftExpPotion SuperHealthPotion SuperGatherLevelPotion SuperCraftLevelPotion RegularWisdomSigil SilverCompass',
    14: 'AstralBar CookedShark SharkPie MoonstoneEssence SuperCombatLootPotion SuperGatherYieldPotion SuperMultiCraftPotion SuperPowerSigil',
    16: 'InfernalBar CookedKingCrab KingCrabPie OnyxEssence GoldHelmet GoldBoots GoldGloves GoldShield GoldHammer GoldHatchet GoldSword GoldRod GoldPickaxe GoldSpade GoldBow GoldSpear GoldScythe GoldBoomerang GoldLantern SuperCombatExpPotion SuperGatherExpPotion SuperCraftExpPotion SuperDiscoverySigil SuperWisdomSigil GoldCompass',
    18: 'SilverBody SylvanBar CookedMarlin MarlinPie CelestineEssence MegaCombatLootPotion MegaGatherYieldPotion MegaMultiCraftPotion MegaPowerSigil',
    20: 'CobaltBoots CobaltHelmet CobaltGloves CobaltShield CobaltHammer CobaltHatchet CobaltSword CobaltRod CobaltPickaxe CobaltSpade CobaltBow CobaltSpear CobaltScythe CobaltBoomerang CobaltLantern CobaltCompass GlacialBar CookedDragonfish DragonfishPie FaestoneEssence MegaCombatExpPotion MegaGatherExpPotion MegaCraftExpPotion MegaDiscoverySigil MegaWisdomSigil',
    24: 'GoldBody ObsidianBoots ObsidianHelmet ObsidianGloves ObsidianShield ObsidianHammer ObsidianHatchet ObsidianSword ObsidianRod ObsidianPickaxe ObsidianSpade ObsidianBow ObsidianSpear ObsidianScythe ObsidianBoomerang ObsidianLantern ObsidianCompass',
    28: 'AstralBoots AstralHelmet AstralGloves AstralShield AstralHammer AstralHatchet AstralSword AstralRod AstralPickaxe AstralSpade AstralBow AstralSpear AstralScythe AstralBoomerang AstralLantern AstralCompass',
    30: 'CobaltBody',
    32: 'InfernalBoots InfernalHelmet InfernalGloves InfernalShield InfernalHammer InfernalHatchet InfernalSword InfernalRod InfernalPickaxe InfernalSpade InfernalBow InfernalSpear InfernalScythe InfernalBoomerang InfernalLantern InfernalCompass',
    36: 'ObsidianBody SylvanSword SylvanHammer SylvanScythe SylvanSpear SylvanBow SylvanBoomerang SylvanRod SylvanSpade SylvanHatchet SylvanPickaxe SylvanLantern SylvanCompass SylvanBoots SylvanGloves SylvanHelmet SylvanShield',
    40: 'GlacialSword GlacialHammer GlacialScythe GlacialSpear GlacialBow GlacialBoomerang GlacialRod GlacialSpade GlacialHatchet GlacialPickaxe GlacialLantern GlacialCompass GlacialBoots GlacialGloves GlacialHelmet GlacialShield',
    42: 'AstralBody',
    48: 'InfernalBody',
    54: 'SylvanBody',
    60: 'GlacialBody',
};
export const TRIBUTE_COST = (() => {
    const out = {};
    for (const [cost, names] of Object.entries(TRIBUTE_GROUPS)) for (const n of names.split(' ')) out[n] = +cost;
    return out;
})();

const num = x => (Number.isFinite(+x) ? +x : 0);

// slotAttunements: the attunement ids of the slot (keys of attunementSlots[slot].attunements);
// effectOf(id): upgrade effect per level (attunements[id].effect); multiplier: 1.5 with the Attunement Effect passive.
export function triggerChance(upgrades, slotAttunements, effectOf, multiplier = 1) {
    let up = 0;
    for (const id of slotAttunements || []) up += num(upgrades?.[id]) * num(effectOf(id));
    return BASE_CHANCE + up * (num(multiplier) || 1);
}

// Held seconds per second of play.
export const heldPerSecond = (chance, efficiency = 0) => (num(chance) / 100) * (1 + Math.max(0, num(efficiency)) / 100);
// Held seconds one attuned craft takes [client Bo()].
export const secondsPerAttunedCraft = tier => num(tier) + 1;
export function attunedCraftsPerHour(chance, tier, efficiency = 0) {
    const per = secondsPerAttunedCraft(tier);
    return per > 0 ? 3600 * heldPerSecond(chance, efficiency) / per : 0;
}

// Crafts the slot can still pay for: tribute (stops when cost > tribute) and every material / currency.
// needs: [{ key, amount, have }] per craft. -> { crafts, limit } (limit = 'tribute' | key | null when unlimited)
export function affordableCrafts(tribute, tributeCost, needs = []) {
    let crafts = Infinity, limit = null;
    if (tributeCost > 0) { crafts = Math.floor(Math.max(0, num(tribute)) / tributeCost); limit = 'tribute'; }
    for (const n of needs) {
        if (!(n.amount > 0)) continue;
        const c = Math.floor(Math.max(0, num(n.have)) / n.amount);
        if (c < crafts) { crafts = c; limit = n.key; }
    }
    return { crafts, limit };
}

// Seconds of play until the slot stops, from the crafts it can pay for.
export function runoutSeconds(crafts, craftsPerHour) {
    if (!(craftsPerHour > 0) || crafts === Infinity) return Infinity;
    return (crafts / craftsPerHour) * 3600;
}

// Shards [client vi()]: stats.attunements[attId].points - spentPoints. Next passive level costs level + 1 [client Bt()].
export function shardsOf(user, attId) {
    const s = user?.stats?.attunements?.[attId];
    return Math.max(0, num(s?.points) - num(s?.spentPoints));
}
export const passiveLevel = (user, attId, type) => num(user?.attunements?.passives?.[attId]?.[type]);
export const passiveCost = level => num(level) + 1;
// Cheapest passive level the shards of attId can buy now, or null.
export function affordablePassive(user, attId) {
    const shards = shardsOf(user, attId);
    let best = null;
    for (const [type, p] of Object.entries(PASSIVE_TYPES)) {
        const lv = passiveLevel(user, attId, type);
        if (lv >= p.max) continue;
        const cost = passiveCost(lv);
        if (cost <= shards && (!best || cost < best.cost)) best = { type, name: p.name, level: lv, cost, shards };
    }
    return best;
}

// Lower bound of the current action's efficiency in % [client vr()]: 0.25 per skill level + the ring's allEfficiency.
// Runes, traits, guild, marks, sets and attunement passives are not counted.
export const baseEfficiency = (level, ringEfficiency = 0) => 0.25 * num(level) + num(ringEfficiency);

// ─── House automation ────────────────────────────────────────────────────
//
// [client Ei()]: ticks = round(recipe.speed x 2 / (1 + 0.2 x (structure level - 1) x (1.5 with the Automation Speed
// mastery passive))). The automation loop runs 2 loops per second [client $u] and a craft completes every ticks + 1 loops
// [client yr()/rs()], counted from startDate. The run stops after `amount` crafts or when the loaded items / currencies
// cannot pay the next craft [client rs(): $i check on the record's items].
export const AUTOMATION_LOOPS_PER_SECOND = 2;
export function automationTicks(speedSeconds, structureLevel, fastPassive = false) {
    const gn = 0.2 * (num(structureLevel) - 1) * (fastPassive ? 1.5 : 1);
    return Math.round(num(speedSeconds) * AUTOMATION_LOOPS_PER_SECOND / (1 + gn));
}
export const automationSecondsPerCraft = (speedSeconds, structureLevel, fastPassive = false) =>
    (automationTicks(speedSeconds, structureLevel, fastPassive) + 1) / AUTOMATION_LOOPS_PER_SECOND;

// record: user.automations[structureId] ({ amount, items: {id: {id, amount}}, charcoal, metalParts, ... });
// cost: { materials: [{ id, amount }], charcoal?, metalParts?, arcanePowder?, sigilPieces?, potionMix? } per craft.
// Unknown costs do not limit (the game loads exactly amount x cost at start).
export function automationBatch(record, cost = {}) {
    let n = Math.max(0, Math.floor(num(record?.amount)));
    for (const m of cost.materials || []) {
        if (!(m.amount > 0)) continue;
        const have = num(record?.items?.[m.id]?.amount);
        n = Math.min(n, Math.floor(have / m.amount));
    }
    for (const f of CURRENCY_FIELDS) {
        if (f === 'compost' || !(cost[f] > 0)) continue;
        n = Math.min(n, Math.floor(num(record?.[f]) / cost[f]));
    }
    return Math.max(0, n);
}

// End of a run in ms since epoch: startDate + batch x (ticks + 1) loops x 500 ms.
export function automationEnd(record, secondsPerCraft, batch) {
    const start = Date.parse(record?.startDate);
    if (!Number.isFinite(start)) return null;
    return start + num(batch) * num(secondsPerCraft) * 1000;
}

// ─── formatting ───────────────────────────────────────────────────────────

// Compact countdown: "2d 4h", "3h 12m", "12:05".
export function formatCountdown(seconds) {
    if (!Number.isFinite(seconds)) return '';
    const s = Math.max(0, Math.floor(seconds));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    return `${m}:${String(sec).padStart(2, '0')}`;
}
