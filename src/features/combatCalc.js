// Combat maths for RiftScript (pure: no DOM, no game data, no clock), so it can be unit-tested in Node (test/combat.test.mjs).
//
// The formulas are verified against the game client v1.7.1a; the bracketed names are the client's (minified) functions.

// ─── constants (verified against the game client v1.7.1a) ────────────────
export const REVIVE_SECONDS = 900;      // revive timer after a death (no XP while dead)
export const AUTO_EAT_BELOW = 0.33;     // food is eaten at HP <= 33% ...
export const FOOD_COOLDOWN = 15;        // ... at most once per 15 s
export const OUTSKIRTS_WIN = 0.85;      // Outskirts "Gather" checkmark: P(win) >= 85% (rate = floor(P/0.85*100) >= 100)
export const KEY_USES = 4;              // one Elite Key lasts 4 kill loops [client n.Bw]
export const CONSUMABLE_SECONDS = 180;  // one potion / sigil / brew lasts 180 s of action time [client n.SH, n.Gz, n.F]
export const HUNGER_TICK_SECONDS = 5;   // Insatiable tome eats `hungerHeal` HP of food every 5 s of action time [client Yo]
const STEP = 0.5;                       // combat step (5 ticks)

// ─── small formulas ──────────────────────────────────────────────────────

// Style triangle [client Eo]: multiplies damage dealt AND combat XP. Ranged > TwoHanded (Forest),
// OneHanded > Ranged (Mountain), TwoHanded > OneHanded (Ocean); same style 1/1.1, weak 1/1.2.
export function styleMultiplier(att, def) {
    if (!att || !def) return 1;
    if (att === 'Ranged') return def === 'TwoHanded' ? 1 : def === 'OneHanded' ? 1 / 1.2 : 1 / 1.1;
    if (att === 'OneHanded') return def === 'Ranged' ? 1 : def === 'TwoHanded' ? 1 / 1.2 : 1 / 1.1;
    if (att === 'TwoHanded') return def === 'OneHanded' ? 1 : def === 'Ranged' ? 1 / 1.2 : 1 / 1.1;
    return 1;
}

// Accuracy in percent [client sa]: 75 at equal level, +-0.5 per level difference, bonuses inside the clamp 60..90.
export function hitChance(offLvl, defLvl, bonusAcc = 0, bonusEva = 0) {
    return Math.min(Math.max(75 + 0.5 * ((offLvl || 0) - (defLvl || 0)) + (bonusAcc || 0) - (bonusEva || 0), 60), 90);
}

// Armour damage reduction in percent [client vo]: (armour - pen - 30) / 126 * 50 + 25, capped at 75, 0 if armour <= pen.
export function armourReduction(armour, pen = 0) {
    const s = (armour || 0) - (pen || 0);
    return s <= 0 ? 0 : Math.min((s - 30) / 126 * 50 + 25, 75);
}

// A monster's attack style encodes its region (game client v1.7.1a).
export const REGION_OF_STYLE = { TwoHanded: 'forest', Ranged: 'mountain', OneHanded: 'ocean' };
// Elite fights use the region stat of the PLAYER's style [client pr/wa]: Ranged -> Forest, OneHanded -> Mountain, TwoHanded -> Ocean.
const ELITE_REGION_OF_PLAYER_STYLE = { Ranged: 'forest', OneHanded: 'mountain', TwoHanded: 'ocean' };

// Region damage (or block) percent a fighter gets against an opponent [client pr / wa]. `stats` carries
// forestDamagePercent ... eliteBlockPercent (the game's character object or the summed equipment).
export function regionPercent(stats, ownStyle, opponentStyle, opponentIsElite, kind /* 'Damage' | 'Block' */) {
    if (!stats) return 0;
    const pick = r => (r ? stats[`${r}${kind}Percent`] || 0 : 0);
    if (opponentIsElite) return (stats[`elite${kind}Percent`] || 0) + pick(ELITE_REGION_OF_PLAYER_STYLE[ownStyle]);
    return pick(REGION_OF_STYLE[opponentStyle]);
}

// Weapon style from an item: the weapon's required skill (6/7/14) or its weaponType.
const STYLE_OF_SKILL = { 6: 'OneHanded', 7: 'TwoHanded', 14: 'Ranged' };
const STYLE_OF_WEAPON = { Sword: 'OneHanded', Hammer: 'OneHanded', Spear: 'TwoHanded', Scythe: 'TwoHanded', Bow: 'Ranged', Boomerang: 'Ranged' };
export function weaponStyle(required, weaponType) {
    return STYLE_OF_SKILL[Number(required?.skill)] || STYLE_OF_WEAPON[weaponType] || null;
}

// Monster attack speed in seconds; the game data may give a number or the enum name.
export function monsterSpeedSeconds(speed) {
    if (typeof speed === 'number' && speed > 0) return speed;
    const name = typeof speed === 'object' ? speed?.name : speed;
    return { Slow: 3, Normal: 2.5, Fast: 2, VeryFast: 1.5 }[name] ?? 2.5;
}

// Seconds one gather action takes [client la()]: round(speed * 10 / (1 + speed bonus)) ticks, plus one tick.
export function secondsPerAction(speed, speedBonusPct = 0) {
    return (Math.round((speed || 0) * 10 / (1 + (speedBonusPct || 0) / 100)) + 1) / 10;
}

// ─── fight model ─────────────────────────────────────────────────────────

// A fighter for simulate()/winChance(): { maxHealth, damage, speed, armour, armourPenetration, attackStyle,
// offenseLevel, defenseLevel, bonusAccuracy, bonusEvasion, damagePercent, blockPercent, isElite }.
// damagePercent / blockPercent are the region (or elite) percents that apply in THIS matchup (regionPercent()).
function fighter(f) {
    const speed = f.speed || 2.5;
    return {
        maxHealth: Math.max(1, Math.floor(f.maxHealth || 0)),
        damage: f.damage || 0,
        interval: speed - 0.5,
        armour: f.armour || 0,
        armourPenetration: f.armourPenetration || 0,
        attackStyle: f.attackStyle || null,
        offenseLevel: f.offenseLevel || 1,
        defenseLevel: f.defenseLevel || 1,
        bonusAccuracy: f.bonusAccuracy || 0,
        bonusEvasion: f.bonusEvasion || 0,
        damagePercent: f.damagePercent || 0,
        blockPercent: f.blockPercent || 0,
        isElite: !!f.isElite,
    };
}

// Max hit before the roll [client tr]: damage x style x (1 + region damage), x (1 - armour reduction), x (1 - region block).
function maxHit(att, def) {
    let d = att.damage * styleMultiplier(att.attackStyle, def.attackStyle) * (1 + att.damagePercent / 100);
    const red = armourReduction(def.armour, att.armourPenetration);
    if (red > 0) d *= 1 - red / 100;
    if (def.blockPercent) d *= 1 - def.blockPercent / 100;
    return d;
}

// One swing [client tr]: miss -> 0, else round(maxHit x (0.75 + 0.25 r)), at least 1.
function strike(att, def, rand) {
    if (100 * rand() > hitChance(att.offenseLevel, def.defenseLevel, att.bonusAccuracy, def.bonusEvasion)) return 0;
    let dmg = att.damage * (0.25 * rand() + 0.75) * styleMultiplier(att.attackStyle, def.attackStyle) * (1 + att.damagePercent / 100);
    const red = armourReduction(def.armour, att.armourPenetration);
    if (red > 0) dmg *= 1 - red / 100;
    if (def.blockPercent) dmg *= 1 - def.blockPercent / 100;
    return Math.max(Math.round(dmg), 1);
}

// ─── Outskirts survival indicator [client vr / si / Er] ─────────────────

function damageDistribution(maxDmg) {
    const lo = 0.75 * maxDmg, first = Math.max(1, Math.round(lo)), last = Math.max(1, Math.round(maxDmg));
    const ch = new Float64Array(last + 1);
    let sum = 0;
    for (let d = first; d <= last; d++) {
        ch[d] = maxDmg > lo ? Math.max(Math.min(maxDmg, d + 0.5) - Math.max(lo, d - 0.5), 0) / (maxDmg - lo) : 1;
        sum += ch[d];
    }
    if (1 - sum > 1e-9) ch[first] += 1 - sum;
    return { first, last, ch };
}

// P(target with `hp` dies exactly on attempt k), k = 0.. (index 0 is 0).
export function attemptsToKill(hp, maxDmg, hitP) {
    hitP = Math.min(1, Math.max(0, hitP));
    hp = Math.max(1, Math.floor(hp));
    const { first, last, ch } = damageDistribution(Math.max(maxDmg, 1e-9));
    const tail = new Float64Array(last + 2);
    for (let l = last; l >= 1; l--) tail[l] = tail[l + 1] + ch[l];
    let q = new Float64Array(hp + 1); q[hp] = 1;
    const out = [0];
    let remaining = 1;
    for (let k = 1; remaining > 1e-12 && k < 1e4; k++) {
        const next = new Float64Array(hp + 1);
        let fin = 0;
        for (let t = 1; t <= hp; t++) {
            const b = q[t];
            if (b) fin += b * hitP * (t <= last ? tail[t] : 0);
            let w = 0;
            for (let x = first; x <= last && t + x <= hp; x++) w += ch[x] * q[t + x];
            next[t] = (1 - hitP) * b + hitP * w;
        }
        out.push(fin); remaining -= fin; q = next;
        if (hitP === 0) break;
    }
    return out;
}

// P(player kills the monster before dying), food ignored [client vr]. Inputs in the fighter() shape.
export function winChance(playerIn, monsterIn) {
    const player = fighter(playerIn), monster = fighter(monsterIn);
    if (!player.damage) return 0;
    const ps = Math.round(player.interval / STEP) + 1, ms = Math.round(monster.interval / STEP) + 1;
    const kill = attemptsToKill(monster.maxHealth, maxHit(player, monster), hitChance(player.offenseLevel, monster.defenseLevel, player.bonusAccuracy, monster.bonusEvasion) / 100);
    const die = attemptsToKill(player.maxHealth, maxHit(monster, player), hitChance(monster.offenseLevel, player.defenseLevel, monster.bonusAccuracy, player.bonusEvasion) / 100);
    const alive = new Float64Array(die.length);
    let s = 1;
    for (let i = 0; i < die.length; i++) { s -= die[i]; alive[i] = Math.max(0, s); }
    let win = 0;
    for (let k = 1; k < kill.length; k++) {
        const idx = Math.floor(k * ps / ms);
        win += kill[k] * (idx < alive.length ? alive[idx] : 0);
    }
    return win;
}

// The game's Outskirts indicator 0..100; 100 = the checkmark (P(win) >= 85%).
export const outskirtsRate = win => Math.min(100, Math.floor(win / OUTSKIRTS_WIN * 100));

// ─── fight simulation (port of the client's combat step, 0.5 s per step) ─

function cyrb128(str) {
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    for (let i = 0, k; i < str.length; i++) {
        k = str.charCodeAt(i);
        h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
        h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
        h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
        h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    return (h1 ^ h2 ^ h3 ^ h4) >>> 0;
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Map the old flat config (combatPanel) onto fighters, so old callers keep working.
function legacyFighters(c) {
    return {
        player: {
            maxHealth: c.playerHealth || 100, damage: c.playerAttack || 0, speed: c.playerSpeed || 2.5,
            armour: c.playerArmour ?? c.blockPercent ?? 0, damagePercent: c.damagePercent || 0,
            bonusAccuracy: c.bonusAccuracy || 0, bonusEvasion: c.evasion || 0,
            offenseLevel: c.offenseLevel || 1, defenseLevel: c.defenseLevel || 1, attackStyle: c.playerStyle || null,
        },
        monster: {
            maxHealth: c.monsterHealth || 100, damage: c.monsterAttack || 0, speed: c.monsterSpeed || 2,
            armour: c.monsterArmour || 0, damagePercent: c.monsterDamage || 0, blockPercent: c.monsterBlock || 0,
            offenseLevel: c.monsterLevel || 1, defenseLevel: c.monsterLevel || 1, attackStyle: c.monsterStyle || null,
        },
    };
}

// Simulate `simHours` of fighting one monster type, the way the client steps a fight [client `no`]:
// both sides swing on their own timers, food is eaten at <= 33% HP (15 s cooldown) and at revive, a death costs the 900 s
// revive timer and the XP of the monster being fought. XP is time based: each kill pays the seconds spent on that monster.
//
// config: { player, monster (fighter shape), foodHp, simHours, seed (string or number), reviveSpeed, efficiency }
// (or the legacy flat fields). Returns kills, deaths, food, and `xpSeconds` = seconds of fighting paid out as XP.
export function simulate(config) {
    const seconds = (config.simHours || 1) * 3600;
    const seed = typeof config.seed === 'number' ? config.seed : cyrb128(String(config.seed ?? Date.now()));
    const rand = mulberry32(seed);
    const legacy = config.player ? null : legacyFighters(config);
    const player = fighter(config.player || legacy.player);
    const proto = fighter(config.monster || legacy.monster);
    const heal = Math.max(0, Math.round(config.foodHp || 0));
    const reviveSeconds = config.reviveSpeed || REVIVE_SECONDS;

    let hp = player.maxHealth, foodLoop = 0, revive = 0, expLoop = 0, charLoop = 0;
    let monster = null, kills = 0, deaths = 0, eaten = 0, xpSeconds = 0, deadSeconds = 0;
    if (player.damage > 0) {
        for (let t = 0; t < seconds; t += STEP) {
            if (revive) {
                revive -= STEP; deadSeconds += STEP;
                if (revive < STEP) { hp = 1; revive = 0; if (heal > 0) { hp = Math.min(hp + heal, player.maxHealth); eaten++; } }
                continue;
            }
            if (!hp) { revive = reviveSeconds; deaths++; foodLoop = 0; charLoop = 0; monster = null; expLoop = 0; continue; }
            expLoop += STEP;
            if (!monster) { monster = { ...proto, health: proto.maxHealth, loop: 0 }; continue; }
            if (monster.health <= 0) { kills++; xpSeconds += expLoop; expLoop = 0; monster = null; continue; }
            if (!foodLoop && hp / player.maxHealth <= AUTO_EAT_BELOW && heal > 0) { hp = Math.min(hp + heal, player.maxHealth); eaten++; foodLoop = FOOD_COOLDOWN; }
            if (foodLoop) foodLoop -= STEP;
            if (monster.loop >= monster.interval) { hp = Math.max(hp - strike(monster, player, rand), 0); monster.loop = 0; } else monster.loop += STEP;
            if (charLoop >= player.interval) { if (monster.health > 0) monster.health = Math.max(monster.health - strike(player, monster, rand), 0); charLoop = 0; } else charLoop += STEP;
        }
    }

    const hours = seconds / 3600;
    const baseKPH = kills / hours;
    // Efficiency repeats the kill loop (XP, loot and Elite Key use) [client Sa()].
    const finalKPH = baseKPH * (1 + (config.efficiency || 0) / 100);
    return {
        monstersDefeated: kills,
        playerDefeats: deaths,
        healsUsed: eaten,
        baseKPH,
        finalKPH,
        foodPerHour: eaten / hours,
        xpSecondsPerHour: xpSeconds / hours,
        deadSecondsPerHour: deadSeconds / hours,
        canSurvive: deaths === 0,
    };
}

// ─── XP, loot and consumables per hour ──────────────────────────────────

// Combat XP per hour [client ji / gn]:
//   expLoop x action.exp x styleMult x (1 + weapon combatExp) x (1 + K) x (1 + brew), repeated 1 + efficiency times.
// action.exp is XP per SECOND of fighting (elite actions already carry x1.5), so kill speed does not change XP.
export function combatXpPerHour({ expPerSecond = 0, xpSecondsPerHour = 3600, styleMult = 1, combatExp = 0, xpPool = 0, brew = 0, efficiency = 0 }) {
    return expPerSecond * xpSecondsPerHour * styleMult * (1 + combatExp / 100) * (1 + xpPool / 100) * (1 + brew / 100) * (1 + efficiency / 100);
}

// Outskirts XP per hour: a normal gather action (its exp already carries the x1.2), action time from the tool speed,
// efficiency, the XP pool and the brew (game client v1.7.1a).
export function outskirtsXpPerHour({ expPerAction = 0, secondsPerAction: spa = 0, xpPool = 0, brew = 0, efficiency = 0 }) {
    if (!(spa > 0)) return 0;
    return expPerAction * 3600 / spa * (1 + xpPool / 100) * (1 + brew / 100) * (1 + efficiency / 100);
}

// Elite Keys per hour [client cs(), Se()]: every kill LOOP uses one key use unless preserved, the
// Loot Amulet's extra roll (combatLoot %) runs the step again, 4 uses per key. `killLoopsPerHour` already includes efficiency.
export function keysPerHour(killLoopsPerHour, { combatLoot = 0, preservePercent = 0 } = {}) {
    return killLoopsPerHour * (1 + combatLoot / 100) * Math.max(0, 1 - preservePercent / 100) / KEY_USES;
}

// Potions, sigils and Mastery Brews: one unit per 180 s of action time = 20 per hour. A Potent Concoction / Runic Wisdom
// tome drains them `1 + duration%/100` times faster [client Oo / sa].
export function consumablesPerHour(durationPercent = 0, activeSeconds = 3600) {
    return activeSeconds / CONSUMABLE_SECONDS * (1 + (durationPercent || 0) / 100);
}

// Insatiable Power tome hunger: `hungerHeal` HP (x2 with its mastery passive) of food every 5 s of action time [client Yo].
export function hungerHpPerHour(hungerHeal = 0, doubled = false, activeSeconds = 3600) {
    return activeSeconds / HUNGER_TICK_SECONDS * (hungerHeal || 0) * (doubled ? 2 : 1);
}

// Results for the panel. With `expPerSecond` the XP is time based (above); the legacy `baseXpPerKill` path is kept for
// old callers only. `xpBonus` is the combined XP bonus in percent (pool, brew and weapon multiplied together).
export function calculateResults(config, simResult) {
    const lootMod = (config.lootBonus || 0) / 100;
    const xpMod = (config.xpBonus || 0) / 100;
    const lootPerKill = config.lootValuePerKill || 0;
    const foodCost = config.foodCost || 0;
    const otherCostPerHour = config.otherCostPerHour || 0;
    const { finalKPH, foodPerHour } = simResult;

    const xpPerHour = config.expPerSecond != null
        ? combatXpPerHour({ expPerSecond: config.expPerSecond, xpSecondsPerHour: simResult.xpSecondsPerHour ?? 0, styleMult: config.styleMult ?? 1, efficiency: config.efficiency || 0 }) * (1 + xpMod)
        : (config.baseXpPerKill || 0) * (1 + xpMod) * finalKPH;
    const lootPerHour = lootPerKill * (1 + lootMod) * finalKPH;
    const foodCostPerHour = foodPerHour * foodCost;
    const totalCostPerHour = foodCostPerHour + otherCostPerHour;
    return {
        xpPerHour,
        lootPerHour,
        foodCostPerHour,
        totalCostPerHour,
        profitPerHour: lootPerHour - totalCostPerHour,
    };
}
