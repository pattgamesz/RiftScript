#!/usr/bin/env node
// Extracts RiftScript's game data from the Ironwood RPG web client bundle.
//
//   node tools/extract-game-data.mjs                       # download https://ironwoodrpg.com/ -> main.<hash>.js
//   node tools/extract-game-data.mjs path/to/main.js       # use a local copy of the bundle
//   node tools/extract-game-data.mjs <bundle> --out <file> # default out: public/data/game.json
//
// How it works: the client is one webpack chunk. Its data tables live in one module (items, actions, monsters, pets, ...) and the
// technical names in an enum module the data module requires. Both are evaluated in a fresh `node:vm` context with a minimal webpack
// `require`. Module ids and minified export names change on every
// release, so nothing here uses them: the data module is found by content ("hourlyFood:" + name:"Coins"), every table by its shape
// (e.g. items = the table holding "Coins" with > 1000 entries) and technical names by matching enum values against table keys.
//
// Output: one compact JSON file the userscript downloads once and caches in localStorage (keep it < ~1.5 MB). Raw game shapes are
// kept (drop chances stay cumulative out of 1000, nested tables stay nested); src/game/gameDataAdapter.js turns them into the
// `data.*` structure the features read. Fails loudly when a table is missing or empty.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const GAME_ROOT = 'https://ironwoodrpg.com/';
const SIZE_WARN_BYTES = 1.5 * 1024 * 1024;

// ─── Bundle → module exports ──────────────────────────────────────────────

function indexModules(js) {
    const re = /[{,](\d+):\((\w+),(\w+),(\w+)\)=>\{/g;
    const starts = [];
    let m;
    while ((m = re.exec(js))) starts.push({ id: m[1], at: m.index, bodyAt: m.index + 1 + m[1].length + 1 });
    const mods = {};
    for (let i = 0; i < starts.length; i++) {
        const s = starts[i];
        // A module body runs from "(a,b,c)=>{" up to the "," that starts the next module (exclusive). The last module would need
        // brace matching; the data modules have never been last, so it is simply not indexed.
        if (i + 1 < starts.length) mods[s.id] = { id: s.id, src: js.slice(s.bodyAt, starts[i + 1].at) };
    }
    return mods;
}

// Evaluates `entryId` (and whatever it requires) in an isolated context and returns every loaded module's exports, JSON-cloned.
function evaluateModules(mods, entryId) {
    const ctx = vm.createContext({});
    ctx.__src = Object.fromEntries(Object.values(mods).map(m => [m.id, m.src]));
    const loader = `
        (() => {
            const cache = {};
            const req = id => {
                id = String(id);
                if (cache[id]) return cache[id].exports;
                if (!__src[id]) throw new Error('module not found: ' + id);
                const m = (cache[id] = { exports: {} });
                const v = x => req(x);
                v.d = (t, defs) => { for (const k in defs) Object.defineProperty(t, k, { enumerable: true, get: defs[k] }); };
                v.r = () => {};
                v.n = x => () => x;
                v.o = (o, p) => Object.prototype.hasOwnProperty.call(o, p);
                (0, eval)('(' + __src[id] + ')')(m, m.exports, v);
                return m.exports;
            };
            req(${JSON.stringify(String(entryId))});
            const out = {};
            for (const [id, m] of Object.entries(cache)) out[id] = m.exports;
            return JSON.stringify(out);
        })()`;
    return JSON.parse(vm.runInContext(loader, ctx, { timeout: 20000 }));
}

// ─── Shape helpers ────────────────────────────────────────────────────────

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const vals = t => Object.values(t);

// Exactly one table among `tables` must match `pred`; `what` names it in the error.
function findTable(tables, what, pred, { optional = false } = {}) {
    const hits = Object.entries(tables).filter(([, t]) => isObj(t) && Object.keys(t).length > 0 && pred(t));
    if (hits.length === 1) return hits[0][1];
    if (optional && hits.length === 0) { console.warn(`  ! optional table not found: ${what}`); return null; }
    throw new Error(`table "${what}": expected exactly 1 match by shape, found ${hits.length}`);
}
const allHave = (t, ...keys) => vals(t).every(v => isObj(v) && keys.every(k => k in v));
const someName = (t, name) => vals(t).some(v => isObj(v) && v.name === name);

// The enum (string values) whose value set best matches the table's keys; returns id -> technicalName or {}.
function technicalNames(enums, table, what) {
    const keys = new Set(Object.keys(table));
    let best = null, bestScore = 0;
    for (const e of Object.values(enums)) {
        if (!isObj(e)) continue;
        const entries = Object.entries(e).filter(([, v]) => typeof v === 'string');
        if (!entries.length) continue;
        const values = new Set(entries.map(([, v]) => v));
        let inter = 0;
        for (const v of values) if (keys.has(v)) inter++;
        const score = inter / (values.size + keys.size - inter);
        if (score > bestScore) { bestScore = score; best = entries; }
    }
    if (!best || bestScore < 0.9) { console.warn(`  ! no enum matches ${what} (best Jaccard ${bestScore.toFixed(2)}); technicalName left out`); return {}; }
    return Object.fromEntries(best.map(([k, v]) => [v, k]));
}

const findEnum = (enums, ...keys) => Object.values(enums).find(e => isObj(e) && keys.every(k => k in e)) || null;

// ─── Extraction ───────────────────────────────────────────────────────────

export function extractGameData(js, { mainUrl = null } = {}) {
    const mods = indexModules(js);
    const dataMods = Object.values(mods).filter(m => m.src.includes('hourlyFood:') && m.src.includes('name:"Coins"'));
    if (dataMods.length !== 1) throw new Error(`data module: expected 1 module with "hourlyFood:" and name:"Coins", found ${dataMods.length}`);
    const loaded = evaluateModules(mods, dataMods[0].id);
    const D = loaded[dataMods[0].id];
    // The enum module is the data module's dependency that holds the item enum (Coin = "1").
    const enumEntry = Object.entries(loaded).find(([id, ex]) => id !== dataMods[0].id && Object.values(ex).some(e => isObj(e) && e.Coin === '1'));
    if (!enumEntry) throw new Error('enum module (with Coin = "1") not found among the data module dependencies');
    const E = enumEntry[1];

    // Core tables, by shape.
    const items = findTable(D, 'items', t => Object.keys(t).length > 1000 && someName(t, 'Coins'));
    const actions = findTable(D, 'actions', t => someName(t, 'Pine Tree') && vals(t).some(a => a?.monsterId));
    const recipes = findTable(D, 'recipes', t => t !== actions && someName(t, 'Copper Bar') && allHave(t, 'materials', 'drops', 'speed'));
    const monsters = findTable(D, 'monsters', t => allHave(t, 'health', 'damage', 'attackStyle'));
    const skills = findTable(D, 'skills', t => allHave(t, 'color', 'type') && someName(t, 'Woodcutting'));
    const pets = findTable(D, 'pets', t => allHave(t, 'abilities', 'species', 'tier'));
    const petPassives = findTable(D, 'petPassives', t => allHave(t, 'group', 'stats', 'tier') && someName(t, 'Melee Block 1'));
    const expeditions = findTable(D, 'expeditions', t => allHave(t, 'hourlyExp', 'hourlyFood', 'stats'));
    const expIds = new Set(Object.keys(expeditions));
    const sameKeys = t => Object.keys(t).length === expIds.size && Object.keys(t).every(k => expIds.has(k));
    const expeditionDrops = findTable(D, 'expeditionDrops', t => sameKeys(t) && vals(t).every(v => isObj(v) && Array.isArray(v.wood)));
    // Loot per success hour and ability point per expedition (client: sC[expedition] * points * itemFind * 0.25 per 15-min attempt).
    const lootFactor = findTable(D, 'expeditionLootFactor', t => sameKeys(t) && vals(t).every(v => typeof v === 'number') && vals(t).some(v => !Number.isInteger(v)));
    // Egg item per expedition (client: Xu[expedition]).
    const eggByExpedition = findTable(D, 'expeditionEgg', t => sameKeys(t) && vals(t).every(v => typeof v === 'string' && /Egg/.test(items[v]?.name || '')));
    const structures = findTable(D, 'structures', t => allHave(t, 'requirements', 'materials') && someName(t, 'Cooking Pot'));
    const guildStructures = findTable(D, 'guildStructures', t => allHave(t, 'requirements', 'materials') && someName(t, 'Guild Hall'));
    const petStructures = findTable(D, 'petStructures', t => allHave(t, 'requirements', 'materials') && someName(t, 'Barn'));

    // Smaller tables other features may read (optional: a warning when missing).
    const opt = (what, pred) => findTable(D, what, pred, { optional: true });
    const extras = {
        regions: opt('regions', t => allHave(t, 'skills', 'relicId') && someName(t, 'Forest')),
        relics: opt('relics', t => allHave(t, 'materials', 'description') && someName(t, 'Forest Relic')),
        relicMods: opt('relicMods', t => allHave(t, 'relicIds', 'max')),
        mapPassives: opt('mapPassives', t => allHave(t, 'amount', 'type') && vals(t).some(v => /^Chance to/.test(v.name))),
        traitSets: opt('traitSets', t => allHave(t, 'traitIds', 'exp')),
        attunements: opt('attunements', t => allHave(t, 'attunementId', 'effect', 'max')),
        attunementSlots: opt('attunementSlots', t => allHave(t, 'attunements', 'regionId')),
        masteryPassives: opt('masteryPassives', t => someName(t, 'Quest Rewards') && allHave(t, 'description')),
        traits: opt('traits', t => allHave(t, 'amount', 'base')),
        challenges: opt('challenges', t => allHave(t, 'reward', 'rank', 'tier')),
        marks: opt('marks', t => allHave(t, 'skillId', 'stats') && vals(t).some(v => /Mark$/.test(v.name || ''))),
        equipmentSlots: opt('equipmentSlots', t => someName(t, 'Weapon') && allHave(t, 'type', 'image') && Object.keys(t).length > 20),
    };

    // Per-expedition ability point cap per pet: a local constant of the expedition simulator, not a data-module export.
    // Client: `ls(pets, cap)`: points += round(ability * min(cap / petTier, 1)), cap = {Expedition1: 1, ..., Expedition130: 3}.
    const expEnum = technicalNames(E, expeditions, 'expeditions'); // id -> "Expedition1"
    const capMatch = js.match(/\{(?:\[\w+\.\w+\.Expedition\d+\]:\d+,?){3,}\}/);
    if (!capMatch) throw new Error('expedition ability cap table ({[x.y.Expedition1]:1,...}) not found in the bundle');
    const capByName = Object.fromEntries([...capMatch[0].matchAll(/\.(Expedition\d+)\]:(\d+)/g)].map(m => [m[1], +m[2]]));

    // Client version ("v1.7.1a"): a string export of the data module; getUser().version reports the same format.
    const clientVersion = vals(D).find(v => typeof v === 'string' && /^v\d+\.\d+\.\d+\w*$/.test(v))
        || (js.match(/"(v\d+\.\d+\.\d+[a-z]?)"/) || [])[1] || null;
    if (!clientVersion) throw new Error('client version string not found');

    // Market floor (client calcMarketPrice). Checked against the bundle so a formula change is noticed.
    if (!/category===\w+\.\w+\.Gem\?1\.2\*\w+\.price:\w+\.category===\w+\.\w+\.Food\?Math\.round\(\.8\*\w+\.stats\.heal\)/.test(js)) {
        console.warn('  ! calcMarketPrice formula changed in the bundle: minMarketPrice may be wrong');
    }
    const CAT = findEnum(E, 'Gem', 'Food', 'Egg', 'Rune', 'Legendary') || {};
    const minMarketPrice = it => {
        if (typeof it.price !== 'number') return null;
        if (it.category === CAT.Gem) return 1.2 * it.price;
        if (it.category === CAT.Food && it.stats?.heal != null) return Math.round(0.8 * it.stats.heal);
        if (it.category === CAT.Egg) return 20 * it.price;
        if (it.category === CAT.Rune || it.category === CAT.Legendary) return 50 * it.price;
        return Math.ceil(2 * it.price);
    };

    const SKILL_TYPE = findEnum(E, 'Gathering', 'Crafting', 'Combat') || {};
    const tn = (table, what) => technicalNames(E, table, what);
    const withTn = (table, what, extra = () => ({})) => {
        const names = tn(table, what);
        return vals(table).map(r => ({ ...r, ...(names[r.id] ? { technicalName: names[r.id] } : {}), ...extra(r) }));
    };

    // Action -> skills, region and group from the skills' action trees (combat: Forest/Mountain/Ocean > Normal/Elite;
    // gathering: Village/Outskirts). Region of a non-combat action = the region whose skill list holds its skill.
    const actionInfo = {};
    const regionNames = new Set(['Forest', 'Mountain', 'Ocean']);
    for (const s of vals(skills)) {
        const walk = (node, path) => {
            for (const a of node.actions || []) {
                const info = (actionInfo[a.id] ||= { skills: [], path: [] });
                if (!info.skills.includes(s.id)) info.skills.push(s.id);
                if (!info.path.length) info.path = path;
            }
            for (const g of node.actionGroups || []) walk(g, [...path, g.name]);
        };
        walk(s, []);
    }
    const regionBySkill = {};
    for (const r of vals(extras.regions || {})) for (const sid of r.skills || []) if (!regionBySkill[sid]) regionBySkill[sid] = r.name.toLowerCase();
    const regionOf = id => {
        const info = actionInfo[id];
        if (!info) return null;
        const named = info.path.find(p => regionNames.has(p));
        if (named) return named.toLowerCase();
        return info.skills.length === 1 ? regionBySkill[info.skills[0]] || null : null;
    };

    const outActions = withTn(actions, 'actions', a => {
        const info = actionInfo[a.id];
        return info ? { skills: info.skills, group: info.path[info.path.length - 1] || null, region: regionOf(a.id) } : { skills: [] };
    });
    const monsterRegion = {};
    for (const a of outActions) if (a.monsterId && a.region && !monsterRegion[a.monsterId]) monsterRegion[a.monsterId] = a.region;

    const out = {
        _meta: {
            source: 'RiftScript tools/extract-game-data.mjs',
            mainUrl,
            clientVersion,
            extractedAt: new Date().toISOString(),
            counts: {},
        },
        items: withTn(items, 'items', it => {
            const r = { minMarketPrice: minMarketPrice(it) };
            return r;
        }),
        actions: outActions,
        recipes: withTn(recipes, 'recipes'),
        monsters: withTn(monsters, 'monsters', m => (monsterRegion[m.id] ? { region: monsterRegion[m.id] } : {})),
        skills: withTn(skills, 'skills', s => ({ typeName: SKILL_TYPE[s.type] || null })),
        pets: withTn(pets, 'pets'),
        petPassives: withTn(petPassives, 'petPassives'),
        expeditions: withTn(expeditions, 'expeditions', x => ({
            lootFactor: lootFactor[x.id],
            eggItemId: eggByExpedition[x.id],
            abilityCap: capByName[expEnum[x.id]],
        })),
        expeditionDrops,
        structures: vals(structures),
        guildStructures: vals(guildStructures),
        petStructures: vals(petStructures),
    };
    for (const [k, t] of Object.entries(extras)) if (t) out[k] = vals(t);

    // Sanity: every table filled, cross references resolve.
    const MIN = { items: 1000, actions: 300, recipes: 50, monsters: 50, skills: 15, pets: 30, petPassives: 10, expeditions: 8, structures: 5, guildStructures: 3, petStructures: 1 };
    for (const [k, v] of Object.entries(out)) {
        if (k === '_meta') continue;
        const n = Array.isArray(v) ? v.length : Object.keys(v).length;
        out._meta.counts[k] = n;
        if (n === 0) throw new Error(`table "${k}" is empty`);
        if (MIN[k] && n < MIN[k]) throw new Error(`table "${k}" has ${n} entries, expected >= ${MIN[k]}`);
    }
    for (const x of out.expeditions) {
        if (!(x.lootFactor > 0) || !x.eggItemId || !(x.abilityCap > 0)) throw new Error(`expedition ${x.id} (${x.name}) lacks lootFactor/eggItemId/abilityCap`);
        if (!out.expeditionDrops[x.id]) throw new Error(`expedition ${x.id} has no drop table`);
    }
    const monsterIds = new Set(out.monsters.map(m => m.id));
    const unlinked = out.actions.filter(a => a.monsterId && !monsterIds.has(a.monsterId));
    if (unlinked.length) throw new Error(`${unlinked.length} fight actions point at unknown monsters: ${unlinked.slice(0, 5).map(a => a.id).join(', ')}`);
    const itemIds = new Set(out.items.map(i => i.id));
    const missingDrops = [];
    const walkDrops = (list, aid) => { for (const d of list || []) { if (d.drops) walkDrops(d.drops, aid); else if (d.id && !itemIds.has(d.id)) missingDrops.push(`${aid}:${d.id}`); } };
    for (const a of out.actions) walkDrops(a.drops, a.id);
    if (missingDrops.length) throw new Error(`drops point at unknown items: ${missingDrops.slice(0, 5).join(', ')}`);
    return out;
}

// ─── CLI ──────────────────────────────────────────────────────────────────

async function loadBundle(arg) {
    if (arg && !/^https?:/.test(arg)) return { js: readFileSync(arg, 'utf8'), mainUrl: arg.split('/').pop() };
    const html = await (await fetch(arg || GAME_ROOT)).text();
    const name = (html.match(/main\.[a-f0-9]+\.js/) || [])[0];
    if (!name) throw new Error(`no main.<hash>.js referenced by ${arg || GAME_ROOT}`);
    const res = await fetch(new URL(name, arg || GAME_ROOT));
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${name}`);
    return { js: await res.text(), mainUrl: name };
}

async function main() {
    const args = process.argv.slice(2);
    const outIdx = args.indexOf('--out');
    const here = dirname(fileURLToPath(import.meta.url));
    const outPath = outIdx >= 0 ? resolve(args[outIdx + 1]) : resolve(here, '../public/data/game.json');
    const src = args.find((a, i) => !a.startsWith('--') && i !== outIdx + 1);

    const { js, mainUrl } = await loadBundle(src);
    console.log(`bundle: ${mainUrl} (${(js.length / 1024 / 1024).toFixed(2)} MB)`);
    const out = extractGameData(js, { mainUrl });
    const text = JSON.stringify(out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, text);

    console.log(`client version: ${out._meta.clientVersion}`);
    for (const [k, n] of Object.entries(out._meta.counts)) console.log(`  ${k.padEnd(18)} ${n}`);
    console.log(`fights: ${out.actions.filter(a => a.monsterId && !a.isOutskirts).length}, outskirts: ${out.actions.filter(a => a.isOutskirts).length}, elite monsters: ${out.monsters.filter(m => m.isElite).length}`);
    console.log(`wrote ${outPath} (${(text.length / 1024).toFixed(0)} KB)`);
    if (text.length > SIZE_WARN_BYTES) console.warn(`  ! output is larger than ${(SIZE_WARN_BYTES / 1024 / 1024).toFixed(1)} MB: it is cached in localStorage (~5 MB quota)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch(e => { console.error(`extract-game-data FAILED: ${e.message}`); process.exit(1); });
}
