// The game's own per-hour formulas, called synchronously in the page world
// (see shared/rpc.js and page/engine.js).
//
//   gameCalc.available()                          → true once the formulas were found and player data is in
//   gameCalc.estimates(skillId, actionId, opts?)  → { actions?, skillExp, totalExp } per hour, or null
//   gameCalc.survival(skillId, actionIds, opts?)  → { [actionId]: { rate, food, actions, keys } }, or null
//   gameCalc.lootChances(skillId, actionId)       → { combatLoot, gatherYield, multiCraft } in %, or null
//
// `opts` = { overrides, patch } applied to a copy of the last captured player
// object in the page world (overrides replace top-level fields, patch merges
// one level deep). Every caller keeps its own formulas as the fallback: a
// null answer means "use yours".
//
// Self-check: the estimator compares estimates() with the game's Estimates
// tab (selfCheck below). One agreement verifies the formulas for the
// session; disagreement on two different player snapshots before that
// disables them (logged once). After verification a disagreement means our
// copy of the player is older than the game's, so the caller prefers the tab.
import { createRpcClient } from './shared/rpc.js';

let call = null;
let disabledReason = null;
let announced = false;

function rpc(method, args) {
    if (!call) {
        if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return { ok: false, error: 'no window' };
        call = createRpcClient(document, (type, detail) => new CustomEvent(type, { detail }));
    }
    try { return call(method, args); } catch (e) { return { ok: false, error: e.message }; }
}

function status() {
    const r = rpc('status');
    return r.ok ? r.value : { available: false, error: r.error };
}

function announce() {
    if (announced) return;
    announced = true;
    console.log('[RiftScript] Using the game\'s own formulas for estimates.');
}

export const gameCalc = {
    status() {
        return { ...status(), disabled: disabledReason };
    },
    available() {
        if (disabledReason) return false;
        const ok = !!status().available;
        if (ok) announce();
        return ok;
    },
    estimates(skillId, actionId, opts = {}) {
        if (disabledReason) return null;
        const r = rpc('estimates', { skillId, actionId, overrides: opts.overrides || null, patch: opts.patch || null });
        return r.ok && r.value && Number.isFinite(r.value.skillExp) ? r.value : null;
    },
    survival(skillId, actionIds, opts = {}) {
        if (disabledReason) return null;
        const r = rpc('survival', { skillId, actionIds: (actionIds || []).map(String), overrides: opts.overrides || null, patch: opts.patch || null });
        return r.ok && r.value ? r.value : null;
    },
    lootChances(skillId, actionId, opts = {}) {
        if (disabledReason) return null;
        const r = rpc('lootChances', { skillId, actionId, overrides: opts.overrides || null, patch: opts.patch || null });
        return r.ok && r.value && typeof r.value === 'object' ? r.value : null;
    },
    disable(reason) {
        if (disabledReason) return;
        disabledReason = reason || 'disabled';
        console.warn('[RiftScript] Game formulas disabled, using RiftScript formulas:', disabledReason);
    },
    isDisabled() {
        return !!disabledReason;
    },
};

// ─── self-check against the Estimates tab ─────────────────────────────

// Display rounding: the tab shows whole numbers, or 3 significant digits
// with K / M on the small layout, so allow 1 % (and 1.5 absolute).
export function closeEnough(shown, computed) {
    if (!(shown >= 0) || !(computed >= 0)) return false;
    return Math.abs(shown - computed) <= Math.max(1.5, 0.01 * Math.max(shown, computed));
}

// Compares the tab's numbers ({ xpPerHour, totalXpPerHour, actionsPerHour,
// foodPerHour, keysPerHour }) with ours (same fields). null when nothing
// comparable, else { match, diffs: [field, shown, computed] }.
export function compareEstimates(shown, ours) {
    if (!shown || !ours) return null;
    const diffs = [];
    let compared = 0;
    for (const f of ['xpPerHour', 'totalXpPerHour', 'actionsPerHour', 'foodPerHour', 'keysPerHour']) {
        const a = shown[f], b = ours[f];
        if (!(a > 0) || typeof b !== 'number') continue;
        compared++;
        if (!closeEnough(a, b)) diffs.push([f, a, b]);
    }
    return compared ? { match: diffs.length === 0, diffs } : null;
}

const check = { verified: false, mismatchSnapshots: new Set(), logged: false };

// Returns 'match' | 'mismatch' | 'skip'. `snapshotAt` identifies the player
// snapshot `ours` was computed from.
export function selfCheck(shown, ours, snapshotAt, calc = gameCalc) {
    const res = compareEstimates(shown, ours);
    if (!res) return 'skip';
    if (res.match) {
        if (!check.verified) {
            check.verified = true;
            console.log('[RiftScript] Game formulas match the Estimates tab.');
        }
        return 'match';
    }
    if (!check.verified) {
        check.mismatchSnapshots.add(snapshotAt || 0);
        if (!check.logged) {
            check.logged = true;
            console.warn('[RiftScript] Game formulas disagree with the Estimates tab:', res.diffs.map(([f, a, b]) => `${f} shown ${a} vs ${Math.round(b * 100) / 100}`).join(', '));
        }
        if (check.mismatchSnapshots.size >= 2) calc.disable('results differ from the Estimates tab');
    }
    return 'mismatch';
}

export function resetSelfCheck() {
    check.verified = false;
    check.mismatchSnapshots.clear();
    check.logged = false;
}

// Skill-level patch: the game levels a skill locally between its syncs, so
// our copy may lag. For every skill whose level in the sidebar differs from
// the captured exp, return { skills: { id: { …, exp } } } at that level.
export function skillLevelPatch(user, levels, expToLevel, levelToExp) {
    if (!user?.skills || !levels) return null;
    const skills = {};
    let any = false;
    for (const [id, l] of Object.entries(levels)) {
        const cur = user.skills[id];
        const level = +(l?.level ?? l);
        if (!cur || !(level > 0)) continue;
        if (expToLevel(cur.exp || 0) === level) continue;
        skills[id] = { ...cur, exp: levelToExp(level) };
        any = true;
    }
    return any ? { skills } : null;
}
