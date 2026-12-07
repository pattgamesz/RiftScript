// Pure adapter: public/data/game.json (written by tools/extract-game-data.mjs) -> the indexed `data.*` structure every feature reads.
// No imports and no browser globals, so it runs in Node too (test/data.test.mjs).
//
// Contract (other modules rely on these fields):
//   data.items.{list, byId, byName, byImage}: {id, name, technicalName, image, tier, type, category, equipment, required,
//       upgradeData, attributes: {SELL_PRICE, MIN_MARKET_PRICE, UNTRADEABLE, TIER, HEAL, DURATION, ...STAT_NAME}, stats: {global, bySkill}}
//   data.drops.{list, byAction}: {action, item, chance (0..1, per action), amount (the game's N), avg (expected amount per hit), type}
//       chance is the real per-action probability: the game's tables are cumulative out of 1000 and nested tables are multiplied out.
//       avg: table drops roll 1..N with the ends at half weight -> (N+1)/2 (client Wi()); GUARANTEED and CONVERSION amounts are exact -> N.
//       type: null = normal table drop, 'GUARANTEED' (fight `drop`, every kill), 'FAILED' (fishing/cooking fail table, chance given a
//       failure), 'RARE' (server-side roll, chance unknown -> 0), 'UNIQUE' (server-side blueprint roll, chance estimated from the
//       1e6 threshold), 'CONVERSION' (recipes/automation, amount = manual yield = half, see adaptRecipe).
//   data.actions.{list, byId, byName, byTechnicalName}: {id, name, type: 'ACTIVITY'|'MONSTER'|'ELITE'|'OUTSKIRTS'|'CONVERSION', level,
//       exp, speed, tier, image, skill (id when the action belongs to exactly one skill), skills, group, region, monsterId, monster}
//       Fights: `monster` is the monster record; its toString() returns its id, so `data.monsters.byId[action.monster]` also works.
//   data.monsters.{list, byId}: {id, name, image, level, health, damage, attack (= damage), armour, armourPenetration, speed,
//       attackStyle, isElite, region}
//   data.pets / petPassives / expeditions / expeditionDrops: see adaptPet / adaptExpedition below.
//   data.meta = game.json _meta {mainUrl, clientVersion, extractedAt, counts}.

// Numeric-looking ids become numbers (routes give /skill/1/action/10; byId[+segment] must hit); "conv-60" stays a string.
export function parseId(v) {
    if (v == null) return null;
    if (typeof v === 'number') return v;
    const n = +v;
    return Number.isFinite(n) && String(n) === String(v).trim() ? n : v;
}

function indexBy(arr, key) {
    const out = {};
    for (const item of arr) {
        const v = item?.[key];
        if (v !== undefined && v !== null) out[v] = item;
    }
    return out;
}

function indexByImage(list) {
    const out = {};
    for (const x of list) {
        if (!x.image) continue;
        out[x.image] = x;
        const filename = String(x.image).split('/').pop();
        if (filename) out[filename] = x;
    }
    return out;
}

const round9 = x => Math.round(x * 1e9) / 1e9;
// Client Wi(): amount = round(rand * (N-1) + 1) -> 1..N with both ends at half weight -> mean (N+1)/2.
export const avgRolled = n => (n > 1 ? (n + 1) / 2 : 1);

// Cumulative-out-of-1000 table -> [{item, chance, amount, avg}] with nested tables multiplied out (client Wi(): one roll per table,
// the first entry with roll < chance wins; a nested table rolls again). Verified against the game client v1.7.1a and measured in game.
export function flattenDropTable(table, parentChance = 1, out = []) {
    let prev = 0;
    for (const d of table || []) {
        const cum = d.chance ?? 1000;
        const p = ((cum - prev) / 1000) * parentChance;
        prev = cum;
        if (p <= 0) continue;
        if (Array.isArray(d.drops)) flattenDropTable(d.drops, p, out);
        else if (d.id != null) {
            const amount = d.amount ?? 1;
            out.push({ item: parseId(d.id), chance: p, amount, avg: avgRolled(amount) });
        }
    }
    return out;
}

// ─── Items ────────────────────────────────────────────────

// Features read gameplay values as item.attributes.SCREAMING_SNAKE_CASE (legacy shape), so build that from the live fields.
function adaptItem(raw) {
    const attributes = {};
    if (raw.price != null) attributes.SELL_PRICE = raw.price;
    if (raw.minMarketPrice != null) attributes.MIN_MARKET_PRICE = raw.minMarketPrice;
    if (raw.untradeable) attributes.UNTRADEABLE = true;
    if (raw.tier != null) attributes.TIER = raw.tier;
    const stats = raw.stats || {};
    if (stats.heal != null) attributes.HEAL = stats.heal;
    // Sigils, potions, brews: duration in seconds (180 today; uses = duration x 10 ticks in the client).
    if (stats.duration) attributes.DURATION = typeof stats.duration === 'number' ? stats.duration : 180;
    if (stats.traitEffect != null) attributes.TRAIT_EFFECT_PERCENT = stats.traitEffect;
    if (stats.traitExpGain != null) attributes.TRAIT_EXP_GAIN_PERCENT = stats.traitExpGain;
    if (stats.traitPointGain != null) attributes.TRAIT_POINT_GAIN_PERCENT = stats.traitPointGain;
    for (const [k, v] of Object.entries(stats)) {
        if (k === 'heal' || k === 'duration' || k.startsWith('trait')) continue;
        const key = k.replace(/([A-Z])/g, '_$1').toUpperCase();
        if (attributes[key] == null) attributes[key] = v;
    }
    return {
        id: parseId(raw.id),
        name: raw.name || raw.technicalName || '',
        technicalName: raw.technicalName,
        // What the game's market / inventory search matches against (e.g. "Ruby Gem" for Ruby); usually absent.
        searchName: raw.searchName || null,
        displayName: raw.name,
        image: raw.image,
        tier: raw.tier,
        actionLevel: raw.actionLevel || null,
        type: raw.type,
        category: raw.category ?? null,
        equipment: raw.equipment || null,
        required: raw.required || null,
        skillSource: raw.skillSource != null ? parseId(raw.skillSource) : null,
        upgradeData: raw.upgradeData || null,
        description: raw.description,
        skill: raw.skill != null ? parseId(raw.skill) : null,
        attributes,
        stats: { global: stats, bySkill: {} },
    };
}

// ─── Skills / actions / monsters ──────────────────────────

function adaptSkill(raw) {
    return {
        id: parseId(raw.id),
        name: raw.name,
        displayName: raw.name || raw.technicalName || '',
        technicalName: raw.technicalName,
        type: raw.typeName || 'Other', // 'Gathering' | 'Crafting' | 'Combat' | 'Misc'
        typeId: raw.type,
        color: raw.color || '#999',
        image: raw.image,
        actions: raw.actions || [],
        actionGroups: raw.actionGroups || [],
    };
}

function adaptMonster(raw) {
    const m = {
        id: parseId(raw.id),
        name: raw.name || raw.technicalName || '',
        technicalName: raw.technicalName,
        image: raw.image,
        level: raw.level,
        health: raw.health,
        damage: raw.damage,
        attack: raw.damage, // legacy name
        armour: raw.armour ?? 0,
        armourPenetration: raw.armourPenetration ?? 0,
        speed: raw.speed,
        attackStyle: raw.attackStyle,
        isElite: !!raw.isElite,
        region: raw.region || null,
    };
    // Lets old lookups `data.monsters.byId[action.monster]` keep working now that action.monster is the record itself.
    Object.defineProperty(m, 'toString', { value() { return String(this.id); }, enumerable: false });
    return m;
}

function adaptAction(raw, monstersById) {
    const monster = raw.monsterId != null ? monstersById[parseId(raw.monsterId)] || null : null;
    const type = raw.monsterId == null ? 'ACTIVITY'
        : raw.isOutskirts ? 'OUTSKIRTS'
        : monster?.isElite ? 'ELITE'
        : 'MONSTER';
    const skills = (raw.skills || []).map(parseId);
    return {
        id: parseId(raw.id),
        name: raw.name || raw.technicalName || '',
        technicalName: raw.technicalName,
        displayName: raw.name,
        type,
        level: +raw.level || 0,
        exp: raw.exp,
        speed: raw.speed,
        tier: raw.tier,
        image: raw.image,
        skill: skills.length === 1 ? skills[0] : null,
        skills,
        group: raw.group || null,
        region: raw.region || monster?.region || null,
        monsterId: raw.monsterId != null ? parseId(raw.monsterId) : null,
        monster,
        isOutskirts: !!raw.isOutskirts,
        isElite: type === 'ELITE',
        eliteKey: raw.eliteKey != null ? parseId(raw.eliteKey) : null,
        equipment: raw.equipment != null ? parseId(raw.equipment) : null,
        legendaryFind: raw.legendaryFind || 0,
    };
}

// Recipes (automation buildings and conversions such as log -> charcoal). The ids collide with action ids, hence "conv-<id>".
// Manual conversion = half the automation yield and half its time; market maths read the
// manual yield from `amount`, so amount = amountManual. Kept from the previous adapter.
function adaptRecipe(raw) {
    return {
        id: `conv-${raw.id}`,
        recipeId: parseId(raw.id),
        name: raw.name || raw.technicalName || '',
        technicalName: raw.technicalName,
        displayName: raw.name,
        type: 'CONVERSION',
        level: +raw.level || 0,
        exp: raw.exp,
        speed: raw.speed,
        speedAutomation: raw.speed,
        speedManual: raw.speed != null ? raw.speed / 2 : undefined,
        skill: raw.skill != null ? parseId(raw.skill) : null,
        image: raw.image,
        charcoal: raw.charcoal, metalParts: raw.metalParts, arcanePowder: raw.arcanePowder,
        sigilPieces: raw.sigilPieces, potionMix: raw.potionMix,
    };
}

// Per-action currencies the game keeps as inventory items but stores as a top-level number on the action. Spliced in as synthetic
// ingredients so bottleneck and gold cost count them (charcoal was always handled this way; the others are the same mechanism).
const ACTION_COSTS = { charcoal: 'Charcoal', arcanePowder: 'Arcane Powder', metalParts: 'Metal Parts', potionMix: 'Potion Mix', sigilPieces: 'Sigil Pieces', compost: 'Compost' };

// ─── Pets / expeditions ───────────────────────────────────

const ABILITY_KEYS = ['wood', 'ore', 'flowers', 'veges', 'fish', 'bones', 'crystals', 'logbooks'];

function adaptPet(raw, nameById) {
    const ab = Object.entries(raw.abilities || {});
    return {
        id: parseId(raw.id),
        name: raw.name || '',
        technicalName: raw.technicalName,
        displayName: raw.name,
        species: parseId(raw.species),
        family: nameById[raw.species] || raw.name, // evolution line = the line's first pet
        image: raw.image,
        tier: raw.tier,
        stats: raw.stats || {},
        power: raw.stats?.health ?? 0,
        abilities: raw.abilities || {},
        evolve: raw.evolve || null,
        abilityName1: ab[0]?.[0] || null,
        abilityValue1: ab[0]?.[1] || 0,
        abilityName2: ab[1]?.[0] || null,
        abilityValue2: ab[1]?.[1] || 0,
    };
}

function adaptPetPassive(raw) {
    const [statName, statValue] = Object.entries(raw.stats || {})[0] || [null, 0];
    return {
        id: parseId(raw.id),
        name: raw.name || '',
        technicalName: raw.technicalName,
        group: raw.group,
        tier: raw.tier,
        stats: raw.stats || {},
        statName,
        statValue,
    };
}

// Expedition record: power = each of health/attack/defense (all equal); exp/food per hour; lootFactor = loot per success hour per
// ability point (client sC); abilityCap = max useful pet tier for ability points (client: round(ability * min(cap / petTier, 1)));
// eggItemId = the egg it drops (client Xu).
function adaptExpedition(raw) {
    return {
        id: parseId(raw.id),
        name: raw.name || '',
        technicalName: raw.technicalName,
        image: raw.image,
        tier: raw.tier,
        level: raw.level,
        trait: raw.trait,
        stats: raw.stats || {},
        power: raw.stats?.health ?? 0,
        exp: raw.hourlyExp,
        food: raw.hourlyFood,
        hourlyExp: raw.hourlyExp,
        hourlyFood: raw.hourlyFood,
        lootFactor: raw.lootFactor,
        abilityCap: raw.abilityCap,
        eggItemId: raw.eggItemId != null ? parseId(raw.eggItemId) : null,
    };
}

// ─── Build ────────────────────────────────────────────────

const listIndex = (list, ...keys) => {
    const out = { list };
    for (const k of keys) out['by' + k[0].toUpperCase() + k.slice(1)] = indexBy(list, k);
    return out;
};

export function buildGameData(raw) {
    const items = (raw.items || []).map(adaptItem);
    const itemByName = indexBy(items, 'name');
    const monsters = (raw.monsters || []).map(adaptMonster);
    const monstersById = indexBy(monsters, 'id');
    const skillActions = (raw.actions || []).map(a => adaptAction(a, monstersById));
    const recipes = (raw.recipes || []).map(adaptRecipe);
    const allActions = [...skillActions, ...recipes];

    const drops = [];
    const ingredients = [];
    const pushDrops = (aid, list, type, extra = {}) => {
        // Merge the same item/amount appearing twice in one table tree.
        const merged = new Map();
        for (const d of list) {
            const key = `${d.item}|${d.amount}`;
            const prev = merged.get(key);
            if (prev) prev.chance += d.chance;
            else merged.set(key, { action: aid, ...d, type, ...extra });
        }
        for (const d of merged.values()) drops.push({ ...d, chance: round9(d.chance) });
    };

    for (const a of raw.actions || []) {
        const aid = parseId(a.id);
        if (a.drop?.id != null) {
            const n = a.drop.amount ?? 1;
            pushDrops(aid, [{ item: parseId(a.drop.id), chance: 1, amount: n, avg: n }], 'GUARANTEED');
        }
        pushDrops(aid, flattenDropTable(a.drops), null);
        if (a.failDrops) pushDrops(aid, flattenDropTable(a.failDrops), 'FAILED');
        for (const id of a.rareDrops || []) {
            const rid = typeof id === 'object' ? id.id : id;
            pushDrops(aid, [{ item: parseId(rid), chance: 0, amount: 1, avg: 1 }], 'RARE', { unknownChance: true });
        }
        if (a.uniqueDrop?.id != null) {
            const c = a.uniqueDrop.chance;
            const p = c > 1000 ? Math.max(0, (1e6 - c) / 1e6) : 0;
            pushDrops(aid, [{ item: parseId(a.uniqueDrop.id), chance: p, amount: 1, avg: 1 }], 'UNIQUE', { estimated: true });
        }
        for (const m of a.materials || []) ingredients.push({ action: aid, item: parseId(m.id), amount: m.amount });
        for (const [field, name] of Object.entries(ACTION_COSTS)) {
            if (!(a[field] > 0)) continue;
            const item = itemByName[name];
            if (item) ingredients.push({ action: aid, item: item.id, amount: a[field], synthetic: true });
        }
    }

    for (const r of raw.recipes || []) {
        const aid = `conv-${r.id}`;
        let prev = 0;
        for (const d of r.drops || []) {
            const cum = d.chance ?? 1000;
            const p = (cum - prev) / 1000;
            prev = cum;
            const auto = d.amount ?? null;
            const amount = auto != null ? auto / 2 : 1;
            drops.push({
                action: aid, item: parseId(d.id), chance: round9(p),
                amount, avg: amount,
                amountAutomation: auto ?? undefined,
                amountManual: auto != null ? auto / 2 : undefined,
                type: 'CONVERSION',
            });
        }
        for (const m of r.materials || []) ingredients.push({ action: aid, item: parseId(m.id), amount: m.amount });
    }

    const groupBy = (list, key) => {
        const out = {};
        for (const x of list) (out[x[key]] ||= []).push(x);
        return out;
    };

    const petNameById = Object.fromEntries((raw.pets || []).map(p => [p.id, p.name]));
    const pets = (raw.pets || []).map(p => adaptPet(p, petNameById));
    const petPassives = (raw.petPassives || []).map(adaptPetPassive);
    const expeditions = (raw.expeditions || []).map(adaptExpedition);
    const expeditionDrops = [];
    for (const x of expeditions) {
        const table = raw.expeditionDrops?.[String(x.id)] || {};
        for (const cat of ABILITY_KEYS) {
            for (const d of table[cat] || []) {
                expeditionDrops.push({
                    expedition: x.id,
                    type: cat,
                    category: cat,
                    item: parseId(d.id),
                    ratio: d.ratio,
                    // Loot per success hour per ability point, before Loot Find.
                    amount: (x.lootFactor || 0) * d.ratio / 100,
                });
            }
        }
    }

    const structures = (raw.structures || []).map(s => ({
        id: parseId(s.id),
        name: s.name || '',
        image: s.image,
        description: s.description,
        enchantDescription: s.enchantDescription,
        type: s.type,
        skill: s.skill != null ? parseId(s.skill) : null,
        requirements: s.requirements,
        materials: s.materials,
    }));

    const out = {
        meta: raw._meta || null,
        items: { ...listIndex(items, 'id', 'name'), byImage: indexByImage(items) },
        skills: (() => {
            const list = skills(raw);
            return { list, byId: indexBy(list, 'id'), byName: indexBy(list, 'displayName'), byTechnicalName: indexBy(list, 'technicalName') };
        })(),
        actions: listIndex(allActions, 'id', 'name', 'technicalName'),
        drops: { list: drops, byAction: groupBy(drops, 'action') },
        ingredients: { list: ingredients, byAction: groupBy(ingredients, 'action') },
        monsters: listIndex(monsters, 'id', 'name'),
        structures: listIndex(structures, 'id', 'name'),
        pets: { ...listIndex(pets, 'id', 'name', 'technicalName', 'species'), byImage: indexByImage(pets) },
        petPassives: listIndex(petPassives, 'id'),
        expeditions: listIndex(expeditions, 'id', 'tier'),
        expeditionDrops: { list: expeditionDrops, byExpedition: groupBy(expeditionDrops, 'expedition') },
    };
    // Smaller tables, passed through with numeric ids where possible (guild/pet structures, relics, traits, attunement, ...).
    for (const k of ['guildStructures', 'petStructures', 'regions', 'relics', 'relicMods', 'traits', 'traitSets', 'attunements',
        'attunementSlots', 'masteryPassives', 'mapPassives', 'challenges', 'marks', 'equipmentSlots']) {
        const list = (raw[k] || []).map(x => ({ ...x, id: parseId(x.id) }));
        out[k] = listIndex(list, 'id');
    }
    return out;
}

function skills(raw) {
    return (raw.skills || []).map(adaptSkill);
}
