// Pure calculation module for expedition success chances, loot, eggs and food.
// UI lives in petFilter as a tab. Formulas verified against the game client
// v1.7.1a expedition simulator; tables (expeditions 1..130, loot factor,
// ability cap, egg per expedition) come from the game data file.
import { data } from '../game/data.js';
import { getPetStats } from '../core/petStats.js';
import { expToLevel } from '../core/util.js';

const ROTATION_NAMES = ['melee', 'ranged', 'magic'];
// tier -> 'melee' | 'ranged' | 'magic', scraped from the expeditions sub-tab
// when the player visits it. Trusted over the formula.
const scrapedRotations = {};

// Call from anywhere that sees the taming-page DOM. Reads visible expedition
// rows and extracts the rotation per tier. Cached for the session.
export function scrapeRotationsFromDOM() {
    if (!data.expeditions?.list) return;
    $('taming-page button.row').each((_, el) => {
        const text = $(el).text();
        let rotation = null;
        if (/\bMelee\b/i.test(text)) rotation = 'melee';
        else if (/\bRanged\b/i.test(text)) rotation = 'ranged';
        else if (/\bMagic\b/i.test(text)) rotation = 'magic';
        if (!rotation) return;
        for (const exp of data.expeditions.list) {
            if (text.includes(exp.name)) {
                scrapedRotations[exp.tier] = rotation;
                break;
            }
        }
    });
}

// Returns { ready, totalStats, tiers, teamPets, teamWithStats }
// ready=false when team is empty or stats not cached yet.
// weekOffset shifts the rotation forward by N weeks (0 = this week).
export function getExpeditionResults(pets, weekOffset = 0) {
    const teamPets = (pets || []).filter(p => p.location === 'team');
    const teamWithStats = teamPets
        .map(p => ({ pet: p, stats: petToStats(p) }))
        .filter(x => x.stats);

    if (teamPets.length === 0) {
        return { ready: false, reason: 'empty', teamPets, teamWithStats: [] };
    }
    if (teamWithStats.length < teamPets.length) {
        return { ready: false, reason: 'cache', teamPets, teamWithStats };
    }

    const totalStats = sumStats(teamWithStats.map(x => x.stats));
    const tiers = (data.expeditions?.list || [])
        .slice()
        .sort((a, b) => a.tier - b.tier)
        .map(exp => {
            const rotation = currentRotation(exp.tier, weekOffset);
            const chance = successChance(totalStats, exp, rotation);
            const points = teamAbilityPoints(teamWithStats, exp);
            const drops = computeDrops(exp, totalStats, points, chance);
            const egg = computeEgg(exp, totalStats, chance);
            const food = computeFood(exp, totalStats);
            const exp_per_run = (exp.exp || 0) * chance / 100;
            return { tier: exp.tier, name: exp.name, rotation, chance, drops, egg, food, exp: exp_per_run, points };
        });

    return { ready: true, totalStats, tiers, teamPets, teamWithStats };
}

const ABILITY_KEYS = ['bones', 'fish', 'flowers', 'ore', 'veges', 'wood', 'crystals', 'logbooks'];

// Ability points the team brings to one expedition. Each pet's ability counts
// as round(ability * min(cap / petTier, 1)): higher-tier pets are capped on the
// low expeditions (cap 1 for expeditions 1-25, 2 for 40-55, 3 from 70).
export function teamAbilityPoints(teamWithStats, expedition) {
    const cap = expedition.abilityCap || 3;
    const out = Object.fromEntries(ABILITY_KEYS.map(k => [k, 0]));
    for (const { stats } of teamWithStats) {
        const mul = Math.min(cap / (stats.petTier || 1), 1);
        for (const k of ABILITY_KEYS) out[k] += Math.round((stats.abilities?.[k] || 0) * mul);
    }
    return out;
}

// Loot per hour: 4 attempts per hour; each success gives lootFactor * points *
// (1 + lootFind%) * 0.25 split by the drop ratios -> per hour
// drop.amount (= lootFactor * ratio) * points * lootFind * chance.
function computeDrops(expedition, team, points, chance) {
    const list = data.expeditionDrops?.byExpedition?.[expedition.id] || [];
    const itemFindMul = 1 + (team.itemFind || 0) / 100;
    const out = [];
    for (const drop of list) {
        const teamStat = points[drop.type] || 0;
        if (!teamStat) continue;
        const amount = drop.amount * teamStat * chance * itemFindMul / 100;
        if (amount <= 0) continue;
        const item = data.items?.byId?.[drop.item];
        out.push({ itemId: drop.item, name: item?.name || `#${drop.item}`, amount, type: drop.type });
    }
    out.sort((a, b) => b.amount - a.amount);
    return out;
}

// Eggs per hour: one guaranteed egg per 8 successful hours plus eggFind/1600 per
// successful 15-min attempt -> chance * (1/8 + eggFind/400). The egg item comes
// from the expedition (Small 1-25, Medium 40-55, Large 70+).
function computeEgg(expedition, team, chance) {
    const item = expedition.eggItemId != null ? data.items?.byId?.[expedition.eggItemId] : null;
    if (!item) return null;
    const perHour = (chance / 100) * (1 / 8 + (team.eggFind || 0) / 400);
    return { itemId: item.id, name: item.name, chance: perHour };
}

// Snacks per hour: floor(hourlyFood * (1 + hunger%) / 4) per attempt, 4 attempts
// per hour, paid on failures too.
function computeFood(expedition, team) {
    const baseFood = expedition.food || 0;
    if (!baseFood) return null;
    const amount = Math.floor(baseFood / 4 * (1 + (team.hunger || 0) / 100)) * 4;
    const item = data.items?.byName?.['Pet Snacks'];
    return { itemId: item?.id, name: 'Pet Snacks', amount };
}

function expeditionValue(expedition) {
    const st = expedition.stats || {};
    const sum = (st.health || 0) + (st.attack || 0) + (st.defense || 0);
    return sum > 0 ? sum : (expedition.power || 0) * 3;
}

function rawSuccessChance(team, expedition, rotation) {
    let teamValue = (team.health || 0) + (team.attack || 0) + (team.defense || 0);
    const expValue = expeditionValue(expedition);
    if (expValue <= 0) return 0;
    const rotDef = team[rotation + 'Defense'] || 0;
    teamValue *= 1 + rotDef / 100;
    return 100 * teamValue / expValue;
}

// Map passive name prefix → stat key on the team-stats object.
const STAT_KEY_BY_PREFIX = {
    'melee block': 'meleeDefense',
    'ranged evade': 'rangedDefense',
    'magic resist': 'magicDefense',
    'hunger': 'hunger',
    'egg find': 'eggFind',
    'loot find': 'itemFind',
};

function passiveStatKey(passive) {
    if (!passive?.name) return null;
    const lower = passive.name.toLowerCase();
    for (const prefix of Object.keys(STAT_KEY_BY_PREFIX)) {
        if (lower.startsWith(prefix)) return STAT_KEY_BY_PREFIX[prefix];
    }
    return null;
}

function passiveValue(passive) {
    if (passive?.effect != null) return +passive.effect || 0;
    // Fallback: look up canonical statValue by full name (with level)
    const full = `${passive?.name || ''} ${passive?.level || ''}`.trim();
    const found = data.petPassives?.list?.find(x => x.name === full);
    return found?.statValue || 0;
}

// One pet's expedition stats (client): stat = (speciesBase - 10 + bonus) / 100 *
// level + 10, rounded; bonus = the rolled bonus (cached as the displayed
// percentage = 2 x bonus). Passives add defense / hunger / find percentages.
// Abilities stay per pet (with its tier) because the cap depends on the expedition.
function petToStats(pet) {
    const species = data.pets?.byId?.[pet.species];
    if (!species) return null;
    const cached = pet.apiStats || getPetStats(pet);
    if (!cached || cached.health == null) return null;
    // Pets level to 130 like skills; prefer the exact XP when the API gave it.
    const lvl = pet.exp != null ? Math.min(expToLevel(+pet.exp || 0), 130) : (pet.level || cached.level || 1);
    const out = {};
    for (const k of ['health', 'attack', 'defense']) {
        const raw = +(cached[k] || 0);
        const base = species.stats?.[k] ?? species.power;
        out[k] = Math.round((base + raw / 2 - 10) / 100 * lvl + 10);
    }
    for (const k of ['meleeDefense', 'rangedDefense', 'magicDefense', 'meleeAttack', 'rangedAttack', 'magicAttack', 'hunger', 'itemFind', 'eggFind']) {
        out[k] = 0;
    }
    if (Array.isArray(cached.passives)) {
        for (const p of cached.passives) {
            const key = passiveStatKey(p);
            if (!key || !(key in out)) continue;
            out[key] += passiveValue(p);
        }
    }
    // Not summed into the team totals (sumStats skips objects); see teamAbilityPoints.
    out.abilities = { ...(species.abilities || {}) };
    out.petTier = species.tier || 1;
    return out;
}

function sumStats(list) {
    const out = {};
    for (const s of list) {
        for (const k of Object.keys(s)) {
            if (typeof s[k] !== 'number' || k === 'petTier') continue;
            out[k] = (out[k] || 0) + s[k];
        }
    }
    return out;
}

// 0 below 1 %, capped at 100 (client).
function successChance(team, expedition, rotation) {
    const chance = rawSuccessChance(team, expedition, rotation);
    if (chance < 1) return 0;
    return Math.min(chance, 100);
}

function currentRotation(tierOffset, weekOffset = 0) {
    // Prefer DOM-scraped rotation (always correct) over the formula.
    // For future weeks, advance from the scraped base.
    if (scrapedRotations[tierOffset]) {
        const base = ROTATION_NAMES.indexOf(scrapedRotations[tierOffset]);
        return ROTATION_NAMES[(base + weekOffset) % ROTATION_NAMES.length];
    }
    // Client: traits[(week % 3 + tier) % 3], traits = [melee, ranged, magic].
    const MS_WEEK = 7 * 24 * 60 * 60 * 1000;
    const week = gameWeek(new Date(Date.now() + weekOffset * MS_WEEK));
    return ROTATION_NAMES[(week % ROTATION_NAMES.length + tierOffset) % ROTATION_NAMES.length];
}

// Week number as the game computes it: date-fns getWeek(date, { weekStartsOn: 1 })
// (week 1 = the week holding 1 January) on the UTC calendar.
export function gameWeek(date = new Date()) {
    const DAY = 86400000, WEEK = 7 * DAY;
    const startOfWeek = t => {
        const d = new Date(t);
        const back = (d.getUTCDay() + 6) % 7;
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - back * DAY;
    };
    const t = date.getTime(), y = date.getUTCFullYear();
    const next = startOfWeek(Date.UTC(y + 1, 0, 1)), cur = startOfWeek(Date.UTC(y, 0, 1));
    const weekYear = t >= next ? y + 1 : t >= cur ? y : y - 1;
    return Math.round((startOfWeek(t) - startOfWeek(Date.UTC(weekYear, 0, 1))) / WEEK) + 1;
}
