// Page-world calculation engine: rebuilds the game's own per-hour formulas
// from the live webpack bundle (see shared/calcSource.js for how a method is
// sliced and re-bound). Read-only: it only calls pure game functions on a
// copy of the player object; it never touches the game's state or services.
import { describeMethod, buildMethod, findTableRef, findMethodDefs, parseFactoryParams, parseRequireAliases, findBoundExports } from '../shared/calcSource.js';

// The bundle's chunk array (`self.webpackChunk<name>`), found by name pattern.
export function findChunkGlobal(win) {
    for (const k of Object.keys(win)) {
        if (/^webpackChunk/.test(k) && Array.isArray(win[k])) return win[k];
    }
    return null;
}

// webpack's require, taken from a no-op chunk pushed onto the chunk array:
// the runtime calls a chunk's third element with its require function. Only
// done once the runtime has replaced the array's push (i.e. it is loaded).
export function captureRequire(win) {
    const chunks = findChunkGlobal(win);
    if (!chunks || chunks.push === Array.prototype.push) return null;
    let req = null;
    chunks.push([['riftscript-' + Math.random().toString(36).slice(2)], {}, r => { req = r; }]);
    return req && req.m ? req : null;
}

function sourceOf(fn) {
    try { return Function.prototype.toString.call(fn); } catch (e) { return ''; }
}

// The one module whose factory defines `name(…){`. Throws when 0 or > 1.
function hostOf(sources, name) {
    const hits = sources.filter(s => s.src.indexOf(name + '(') >= 0 && findMethodDefs(s.src, name).length > 0);
    if (hits.length !== 1) throw new Error(`${name}: expected 1 defining module, found ${hits.length}`);
    return hits[0];
}

function resolveTable(host, req, field, keyField) {
    const ref = findTableRef(host.src, field, keyField);
    if (!ref) throw new Error(`table ${field}: reference not found`);
    const params = parseFactoryParams(host.src);
    const id = parseRequireAliases(host.src, params && params[2])[ref.alias];
    if (!id) throw new Error(`table ${field}: alias ${ref.alias} not a module`);
    const table = req(id)?.[ref.prop];
    if (!table || typeof table !== 'object') throw new Error(`table ${field}: not an object`);
    const sample = Object.entries(table).slice(0, 20);
    if (!sample.length || !sample.every(([k, v]) => v && String(v.id) === String(k))) throw new Error(`table ${field}: unexpected shape`);
    return table;
}

// A utility function components bind as `this.<name>=Alias.prop`, resolved
// through each binding module's require aliases. Every binding must point at
// the same function; returns null when there is none or they disagree.
export function boundFunction(sources, req, name) {
    let fn = null;
    for (const s of sources) {
        if (s.src.indexOf('this.' + name + '=') < 0) continue;
        const params = parseFactoryParams(s.src);
        const aliases = parseRequireAliases(s.src, params && params[2]);
        for (const { alias, prop } of findBoundExports(s.src, name)) {
            const id = aliases[alias];
            const f = id ? req(id)?.[prop] : null;
            if (typeof f !== 'function') continue;
            if (fn && fn !== f) return null;
            fn = f;
        }
    }
    return fn;
}

// Actions of the skill page list the action belongs to (the game computes
// survival over that list, highest level first, carrying the previous rate).
export function actionListFor(skill, actionId) {
    const has = list => Array.isArray(list) && list.some(a => String(a.id) === String(actionId));
    if (!skill.actionGroups) return skill.actions || [];
    for (const g of skill.actionGroups) {
        if (has(g.actions)) return g.actions;
        for (const sg of g.actionGroups || []) if (has(sg.actions)) return sg.actions;
    }
    return skill.actions || [];
}

// Builds the engine from webpack's require. Throws with a reason on failure.
export function createEngine(req) {
    if (!req || !req.m) throw new Error('webpack require unavailable');
    const sources = Object.keys(req.m).map(id => ({ id, src: sourceOf(req.m[id]) })).filter(s => s.src);
    const estHost = hostOf(sources, 'calcEstimates');
    const survHost = hostOf(sources, 'calcSurvival');
    const calcEstimates = buildMethod(describeMethod(estHost.src, 'calcEstimates'), req);
    const calcSurvival = buildMethod(describeMethod(survHost.src, 'calcSurvival'), req);
    const skills = resolveTable(estHost, req, 'skillData', 'skillId');
    const actions = resolveTable(estHost, req, 'actionData', 'actionId');

    // Stats-tab chances (client v1.7.3): each is 0 outside its own skill kind.
    // Optional: estimates and survival work without them.
    const chanceFns = {};
    for (const [key, name] of [['combatLoot', 'calcCombatLoot'], ['gatherYield', 'calcGatherYield'], ['multiCraft', 'calcMultiCraft']]) {
        try { chanceFns[key] = boundFunction(sources, req, name); } catch (e) { chanceFns[key] = null; }
    }

    const skillOf = id => { const s = skills[id]; if (!s) throw new Error('unknown skill ' + id); return s; };
    const actionOf = id => { const a = actions[id]; if (!a) throw new Error('unknown action ' + id); return a; };

    return {
        modules: { estimates: estHost.id, survival: survHost.id },
        // { actions (per hour, non-combat only), skillExp, totalExp } per hour.
        estimates(user, skillId, actionId) {
            return calcEstimates(user, skillOf(skillId), actionOf(actionId));
        },
        // { [actionId]: { rate, food, actions, keys } } for the requested ids.
        survival(user, skillId, actionIds) {
            const skill = skillOf(skillId);
            const ids = (actionIds || []).map(String);
            if (!ids.length) return {};
            const list = actionListFor(skill, ids[0]).map(a => actions[a.id]).filter(Boolean)
                .sort((a, u) => u.level > a.level ? 1 : -1);
            const all = calcSurvival(user, skill, list);
            const out = {};
            for (const id of ids) if (all[id]) out[id] = all[id];
            return out;
        },
        // { combatLoot, gatherYield, multiCraft } in % for the action (the
        // "Double … Loot / Yield Chance" and "Multi Craft Chance" Stats rows),
        // or null when one of the functions was not found.
        lootChances(user, skillId, actionId) {
            if (!chanceFns.combatLoot || !chanceFns.gatherYield || !chanceFns.multiCraft) return null;
            const sid = Number(skillId), aid = Number(actionId);
            skillOf(sid); actionOf(aid);
            const out = {};
            for (const [k, f] of Object.entries(chanceFns)) { const v = Number(f(user, sid, aid)); out[k] = Number.isFinite(v) ? v : 0; }
            return out;
        },
        // Smoke test: a finite result for the first non-combat action found.
        selfTest(user) {
            for (const [sid, s] of Object.entries(skills)) {
                for (const a of s.actions || []) {
                    const act = actions[a.id];
                    if (!act || act.monsterId) continue;
                    const r = calcEstimates(user, s, act);
                    if (!r || !Number.isFinite(r.skillExp) || !Number.isFinite(r.totalExp)) throw new Error(`self-test: bad result for ${sid}/${a.id}`);
                    return true;
                }
            }
            throw new Error('self-test: no action to test');
        },
    };
}
