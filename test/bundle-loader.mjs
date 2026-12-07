// Loads a game client bundle (path from RIFTSCRIPT_BUNDLE) into a node:vm
// context with a minimal webpack require, like tools/extract-game-data.mjs.
// Module factories are kept as functions under req.m, exactly where the page
// bridge looks for them in the browser.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { matchBrace } from '../src/bridge/shared/calcSource.js';

export function sliceModules(js) {
    const re = /[{,](\d+):\(([\w$]+)(?:,([\w$]+))?(?:,([\w$]+))?\)=>\{/g;
    const src = {};
    let m;
    while ((m = re.exec(js))) {
        const start = m.index + 1 + m[1].length + 1;
        const end = matchBrace(js, js.indexOf('{', start));
        src[m[1]] = js.slice(start, end + 1);
        re.lastIndex = end + 1;
    }
    return src;
}

export function loadBundleRequire(path) {
    const ctx = vm.createContext({ console });
    ctx.__src = sliceModules(readFileSync(path, 'utf8'));
    return vm.runInContext(`(() => {
        const cache = {}, m = {};
        for (const id of Object.keys(__src)) m[id] = (0, eval)('(' + __src[id] + ')');
        function req(id) {
            id = String(id);
            if (cache[id]) return cache[id].exports;
            if (!m[id]) throw new Error('module not found: ' + id);
            const mod = (cache[id] = { exports: {} });
            m[id](mod, mod.exports, req);
            return mod.exports;
        }
        req.d = (t, defs) => { for (const k in defs) if (!Object.prototype.hasOwnProperty.call(t, k)) Object.defineProperty(t, k, { enumerable: true, get: defs[k] }); };
        req.r = () => {};
        req.n = x => { const g = x && x.__esModule ? () => x.default : () => x; req.d(g, { a: g }); return g; };
        req.o = (o, p) => Object.prototype.hasOwnProperty.call(o, p);
        req.m = m;
        return req;
    })()`, ctx, { timeout: 30000 });
}

// A player with nothing: level 1 everywhere, empty equipment, no relics,
// traits, masteries, marks or guild.
export function blankUser(skillIds) {
    const skills = {};
    for (const id of skillIds) skills[id] = { exp: 0 };
    return {
        displayName: 'Tester', isSolo: false, skills, equipment: {}, inventory: {},
        traits: { storage: {}, upgrades: {}, sets: {} }, relics: { equippedMods: {} }, masteries: { passives: {} },
        marks: {}, attunements: { passives: {} }, stats: {}, pets: { storage: {}, teams: {} }, guild: null,
    };
}
