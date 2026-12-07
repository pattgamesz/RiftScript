// Builds a player object in the game's getUser shape for the combat sim, so
// the sim can run the game's own formulas (bridge/gameCalc.js) on its inputs.
//
// Start: the player's own captured user (every field the sim has no input
// for stays as the game sent it). Replaced from the sim inputs, which mirror
// getUser fields 1:1 (see combatSimPage fillFromUser):
//   equipment (by slot), skill levels, relic mods (tier), mastery passives,
//   traits (level) and trait sets, the holiday event.
// Inputs the sim derives (marks, attunement minima, guild bonuses, map) can't
// be turned back into getUser fields; the caller compares them with what the
// captured user gives (canonical) and falls back to its own formulas when
// they were edited.
//
// Pure: no DOM, no imports.

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const DAY_MS = 24 * 60 * 60 * 1000;

// sim: {
//   slots: [slot…] the sim controls, equipment: { slot: itemId | null },
//   levels: { skillId: level }, relics: { modId: tier }, passives: { id: true },
//   traits: [{ id, unlocked, level }], traitSets: { id: true }, holiday: bool }
// fns: { expToLevel, levelToExp, now }
// Returns the overrides (top-level fields to replace on the captured user).
export function simUserOverrides(user, sim, fns) {
    const { expToLevel, levelToExp } = fns;
    const now = fns.now ?? Date.now();
    const out = {};

    // Equipment: the sim's pick per slot; the game's own entry when it is the
    // same item (keeps uses / amounts). Consumable slots (200+: food, sigil,
    // potions, brew) only count with an amount or uses left, so a picked one
    // gets a stack of one; gear is read by id only.
    const eq = { ...(isObj(user.equipment) ? user.equipment : {}) };
    for (const slot of sim.slots || []) {
        const id = sim.equipment?.[slot];
        if (id == null || id === '') { eq[slot] = null; continue; }
        const cur = eq[slot];
        const consumable = Number(slot) >= 200;
        if (cur && String(cur.id) === String(id)) {
            eq[slot] = !consumable || cur.amount || cur.uses > 0 ? cur : { ...cur, amount: 1 };
        } else {
            eq[slot] = consumable ? { id: String(id), amount: 1 } : { id: String(id) };
        }
    }
    out.equipment = eq;

    // Skill levels → exp at the start of that level (only where the level differs).
    if (isObj(user.skills)) {
        const skills = { ...user.skills };
        for (const [id, level] of Object.entries(sim.levels || {})) {
            const cur = skills[id];
            if (!cur || !(level >= 1)) continue;
            if (expToLevel(cur.exp || 0) !== Number(level)) skills[id] = { ...cur, exp: levelToExp(Number(level)) };
        }
        out.skills = skills;
    }

    // Relic mods worn: { modId: { tier } } (the game's value is max × tier / 8).
    const mods = {};
    const curMods = user.relics?.equippedMods || {};
    for (const [id, tier] of Object.entries(sim.relics || {})) {
        if (!(Number(tier) > 0)) continue;
        mods[id] = { ...(isObj(curMods[id]) ? curMods[id] : {}), tier: Number(tier) };
    }
    out.relics = { ...(isObj(user.relics) ? user.relics : {}), equippedMods: mods };

    // Mastery passives: on = level ≥ 1 (the game checks `.level`).
    const curPassives = user.masteries?.passives || {};
    const passives = {};
    for (const [id, on] of Object.entries(sim.passives || {})) {
        if (!on) continue;
        const cur = curPassives[id];
        passives[id] = { ...(isObj(cur) ? cur : {}), level: cur?.level > 0 ? cur.level : 1 };
    }
    out.masteries = { ...(isObj(user.masteries) ? user.masteries : {}), passives };

    // Traits: level from exp (capped at 130), sets on / off.
    const curTraits = isObj(user.traits) ? user.traits : {};
    const storage = { ...(isObj(curTraits.storage) ? curTraits.storage : {}) };
    for (const t of sim.traits || []) {
        if (t?.id == null) continue;
        if (!t.unlocked) { delete storage[t.id]; continue; }
        const cur = storage[t.id];
        const level = Math.min(130, Number(t.level) || 1);
        if (cur && Math.min(130, expToLevel(Math.floor(cur.exp || 0))) === level) continue;
        storage[t.id] = { ...(isObj(cur) ? cur : {}), exp: levelToExp(level) };
    }
    const sets = {};
    for (const [id, on] of Object.entries(sim.traitSets || {})) if (on) sets[id] = curTraits.sets?.[id] || true;
    out.traits = { ...curTraits, storage, sets };

    // Holiday event (+50 % XP while it runs).
    const live = !!(user.holiday && new Date(user.holiday.endAt).getTime() > now);
    if (sim.holiday && !live) out.holiday = { ...(isObj(user.holiday) ? user.holiday : {}), endAt: new Date(now + DAY_MS).toISOString() };
    else if (!sim.holiday && live) out.holiday = null;

    return out;
}

// Stable comparison form: sorted keys, numeric strings as numbers.
export function canonical(v) {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (isObj(v)) return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return String(Number(v));
    if (v === undefined) return 'null';
    return JSON.stringify(v);
}
