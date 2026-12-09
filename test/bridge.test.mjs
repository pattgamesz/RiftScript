// Page bridge: source analysis of game methods, the synchronous RPC, capture
// parsing, player-data adoption and the formula self-check.
// Set RIFTSCRIPT_BUNDLE=/path/to/main.<hash>.js to also rebuild the game's own
// calcEstimates / calcSurvival from a client bundle and check them by hand.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const cs = await import('../src/bridge/shared/calcSource.js');
const rpc = await import('../src/bridge/shared/rpc.js');
const cap = await import('../src/bridge/shared/capture.js');
const { createEngine, actionListFor } = await import('../src/bridge/page/engine.js');
const { compareEstimates, closeEnough, selfCheck, resetSelfCheck, skillLevelPatch } = await import('../src/bridge/gameCalc.js');
const events = await import('../src/core/events.js');
const userCache = await import('../src/core/userCache.js');
const { expToLevel, levelToExp } = await import('../src/core/util.js');

const BUNDLE = process.env.RIFTSCRIPT_BUNDLE;

// ─── calcSource ───────────────────────────────────────────────────────

test('brace matcher skips braces in strings, templates, regexes and comments', () => {
    const src = 'x{a="}";b=`}${ {c:1}.c }}`;d=/[}]\\}/g.test(s);/* } */e={f:{}};return a/b}y';
    const open = src.indexOf('{');
    assert.equal(cs.matchBrace(src, open), src.length - 2);
    assert.equal(cs.matchBrace('{if(a){b}else{c}}', 0), 16);
});

test('method definitions are found, call sites are not', () => {
    const src = 'class X{run(){return this.calc(this.u,1)}calc(t,o){return t+o}other(){}}';
    const defs = cs.findMethodDefs(src, 'calc');
    assert.equal(defs.length, 1);
    assert.deepEqual(defs[0].params, ['t', 'o']);
    assert.equal(defs[0].body, 'return t+o');
});

test('require aliases: parsed from the factory, ambiguous names dropped', () => {
    const src = '(Mn,qe,v)=>{"use strict";var $=v(9471),ae=v(9851);const Jt=v(1390);function f(){var x=v(1),x2=v(2)}var x=v(3)}';
    assert.deepEqual(cs.parseFactoryParams(src), ['Mn', 'qe', 'v']);
    assert.deepEqual(cs.parseRequireAliases(src, 'v'), { $: '9471', ae: '9851', Jt: '1390', x2: '2' });
});

test('body analysis: free identifiers, members, locals, this', () => {
    const body = 'const u={},m=(0,$.fwb)((0,$.JHb)(t,o.id,a.id,!0));let he,Q=1;if(t.holiday&&(0,Jt.Z)(new Date(t.holiday.endAt),new Date)&&(Q=1.5)){const{a:k,b}=x;he=k}const Ie=Object.values(ae.SW).reduce((ye,Ye)=>ye+Ye,0);return u.n={food:m,keys:Q},u';
    const r = cs.analyseBody(body, ['t', 'o', 'a']);
    assert.deepEqual(r.free.sort(), ['$', 'Date', 'Jt', 'Object', 'ae', 'x'].sort());
    assert.deepEqual([...r.members.$].sort(), ['JHb', 'fwb']);
    assert.equal(r.usesThis, false);
    assert.equal(cs.analyseBody('return this.x', []).usesThis, true);
});

test('describeMethod refuses unresolved identifiers and `this`', () => {
    const ok = '(e,t,n)=>{var A=n(5);class C{f(x){return(0,A.g)(x)+Math.max(1,x)}}}';
    const d = cs.describeMethod(ok, 'f');
    assert.deepEqual(d.aliases, { A: '5' });
    assert.deepEqual(d.members, { A: ['g'] });
    assert.throws(() => cs.describeMethod('(e,t,n)=>{class C{f(x){return y+x}}}', 'f'), /unresolved identifiers y/);
    assert.throws(() => cs.describeMethod('(e,t,n)=>{class C{f(x){return this.y}}}', 'f'), /uses this/);
    const fn = cs.buildMethod(d, id => (id === '5' ? { g: x => x * 10 } : null));
    assert.equal(fn(3), 33);
    assert.throws(() => cs.buildMethod(d, () => ({})), /A\.g missing/);
});

// A tiny stand-in for the game bundle: one component module with the two
// methods and the route-param table reads, a util module and a data module.
const fakeComponent = (Mn, qe, v) => {
    'use strict';
    var U = v(1), T = v(2);
    class C {
        ngOnInit() { this.route.params.subscribe(() => { this.skillData = T.sk[this.skillId]; this.actionData = T.ac[this.actionId]; }); }
        calcEstimates(t, o, a) { const u = {}; u.actions = Math.floor(3600 / a.speed * (0, U.mult)(t)); u.skillExp = u.actions * a.exp; u.totalExp = u.skillExp + o.bonus; return u; }
        calcSurvival(t, o, a) { const u = {}; let m = 0; for (const A of a) { u[A.id] = { rate: 100 - A.level - m, food: A.level, actions: 2, keys: 0 }; m++; } return u; }
    }
    qe.C = C;
};
function fakeRequire() {
    const mods = {
        1: { mult: u => 1 + (u.bonus || 0) / 100 },
        2: {
            sk: { 6: { id: '6', bonus: 7, actions: [{ id: '20' }, { id: '21' }], actionGroups: [{ name: 'A', actions: [{ id: '20' }, { id: '21' }] }, { name: 'B', actions: [{ id: '22' }] }] } },
            ac: { 20: { id: '20', speed: 4, exp: 2, level: 1 }, 21: { id: '21', speed: 4, exp: 2, level: 5, monsterId: '2' }, 22: { id: '22', speed: 2, exp: 1, level: 9, monsterId: '3' } },
        },
    };
    const req = id => mods[id];
    req.m = { 1: () => {}, 2: () => {}, 9: fakeComponent };
    return req;
}

test('engine: rebuilt methods + tables from a stand-in bundle', () => {
    const eng = createEngine(fakeRequire());
    assert.deepEqual(eng.modules, { estimates: '9', survival: '9' });
    assert.deepEqual(eng.estimates({ bonus: 50 }, 6, 20), { actions: 1350, skillExp: 2700, totalExp: 2707 });
    // Survival runs over the action's own group, highest level first.
    assert.deepEqual(eng.survival({}, 6, ['20']), { 20: { rate: 98, food: 1, actions: 2, keys: 0 } });
    assert.deepEqual(eng.survival({}, 6, ['22']), { 22: { rate: 91, food: 9, actions: 2, keys: 0 } });
    assert.equal(actionListFor({ actions: [{ id: 1 }] }, 1).length, 1);
    assert.throws(() => eng.estimates({}, 6, 99), /unknown action/);
});

// ─── RPC ──────────────────────────────────────────────────────────────

const makeEvent = (type, detail) => new CustomEvent(type, { detail });

test('rpc: encode / decode', () => {
    assert.deepEqual(rpc.decodeRequest(rpc.encodeRequest(3, 'm', { a: 1 })), { id: 3, method: 'm', args: { a: 1 } });
    assert.deepEqual(rpc.decodeResponse(rpc.encodeResponse(3, true, { x: 2 })), { id: 3, ok: true, value: { x: 2 } });
    assert.deepEqual(rpc.decodeResponse(rpc.encodeResponse(4, false, 'boom')), { id: 4, ok: false, error: 'boom' });
    assert.equal(rpc.decodeRequest('nope'), null);
    assert.equal(rpc.decodeRequest(JSON.stringify({ id: 'x', method: 'm' })), null);
});

test('rpc: synchronous round trip through dispatchEvent', () => {
    const target = new EventTarget();
    rpc.serveRpc(target, { add: ({ a, b }) => a + b, fail: () => { throw new Error('nope'); } }, makeEvent);
    const call = rpc.createRpcClient(target, makeEvent);
    assert.deepEqual(call('add', { a: 2, b: 3 }), { id: 1, ok: true, value: 5 });
    assert.deepEqual(call('fail'), { id: 2, ok: false, error: 'nope' });
    assert.deepEqual(call('missing'), { id: 3, ok: false, error: 'unknown method missing' });
    const lonely = rpc.createRpcClient(new EventTarget(), makeEvent);
    assert.deepEqual(lonely('add', {}), { ok: false, error: 'no bridge' });
});

// ─── captures ─────────────────────────────────────────────────────────

const U = (over = {}) => ({ displayName: 'Me', isSolo: false, skills: { 1: { exp: 0 } }, equipment: {}, inventory: {}, ...over });

test('captures: game API urls and endpoints', () => {
    assert.equal(cap.isGameApiUrl('https://api-2.ironwoodrpg.com/getUser'), true);
    assert.equal(cap.isGameApiUrl('https://api.ironwoodrpg.com/x'), true);
    assert.equal(cap.isGameApiUrl('https://ironwoodrpg.com/main.js'), false);
    assert.equal(cap.isGameApiUrl('https://identitytoolkit.googleapis.com/v1/x'), false);
    assert.equal(cap.endpointOf('https://api-2.ironwoodrpg.com/getProfile?displayName=a&mode=1'), 'getProfile');
});

test('captures: which answers carry the own player', () => {
    const u = U();
    assert.deepEqual(cap.userPayloadFrom({ endpoint: 'getUser', method: 'GET', body: { version: '1.7.1a', user: u, time: 5 } }),
        { user: u, version: '1.7.1a', time: 5, fromGetUser: true });
    assert.equal(cap.userPayloadFrom({ endpoint: 'claimMastery', method: 'POST', body: u }).user, u);
    assert.equal(cap.userPayloadFrom({ endpoint: 'stopAction', method: 'POST', status: 400, body: { message: 'Sync', user: u, time: 1 } }).user, u);
    assert.equal(cap.userPayloadFrom({ endpoint: 'getGuildEvent', method: 'GET', body: { user: u, guild: {} } }).user, u);
    // Other players' data and partial objects are never adopted.
    assert.equal(cap.userPayloadFrom({ endpoint: 'getProfile', method: 'GET', body: { user: u } }), null);
    assert.equal(cap.userPayloadFrom({ endpoint: 'getProfile', method: 'GET', body: u }), null);
    assert.equal(cap.userPayloadFrom({ endpoint: 'startAction', method: 'POST', body: { action: {}, challenge: null } }), null);
    assert.equal(cap.sameCharacter(U(), U({ isSolo: true })), false);
    assert.equal(cap.sameCharacter(U(), U({ displayName: 'Other' })), false);
    assert.equal(cap.modeOf({ solo: true }, U()), 'multiplayer');
    assert.equal(cap.modeOf({ solo: true }, {}), 'singleplayer');
});

test('captures: guild and market answers', () => {
    const guild = { name: 'Rift', quests: { actions: {} } };
    assert.equal(cap.guildFrom({ endpoint: 'getGuild', method: 'GET', status: 200, body: { guild } }), guild);
    assert.equal(cap.guildFrom({ endpoint: 'giveGuildQuestItems', method: 'POST', status: 200, body: { contribution: 3, guild } }), guild);
    assert.equal(cap.guildFrom({ endpoint: 'getGuilds', method: 'GET', status: 200, body: { guild } }), null);
    assert.equal(cap.guildFrom({ endpoint: 'getGuild', method: 'GET', status: 500, body: { guild } }), null);
    const body = { listings: [] };
    assert.equal(cap.marketFrom({ endpoint: 'getMarketItems', status: 200, body }), body);
    assert.equal(cap.marketFrom({ endpoint: 'getMarketItems', status: 429, body }), null);
    assert.equal(cap.decodeCapture('{"endpoint":"getUser","body":1}').endpoint, 'getUser');
    assert.equal(cap.decodeCapture('{'), null);
});

test('captures: user overrides and patches', () => {
    const base = { a: 1, equipment: { 1: { id: 'x' }, 254: { id: 't' } } };
    const u = cap.mergeUser(base, { a: 2 }, { equipment: { 254: null, 2: { id: 'y' } } });
    assert.deepEqual(u, { a: 2, equipment: { 1: { id: 'x' }, 254: null, 2: { id: 'y' } } });
    assert.deepEqual(base.equipment[254], { id: 't' }); // the original stays untouched
});

// ─── player-data adoption ─────────────────────────────────────────────

test('userCache adopts captured player data and emits user-data', () => {
    const seen = [];
    events.on('user-data', d => seen.push(d));
    const before = seen.length;
    const u1 = U({ coins: 1 });
    assert.equal(userCache.adoptCapture({ endpoint: 'getUser', method: 'GET', status: 200, body: { version: '1.7.1a', user: u1, time: 10 }, at: 1000, solo: false }), true);
    assert.equal(userCache.getCachedUser().user, u1);
    assert.equal(userCache.getCachedUser().version, '1.7.1a');
    assert.equal(userCache.getUserSnapshotTime(), 1000);
    assert.equal(userCache.hasLiveUser(), true);
    // A POST answering with the user replaces it and keeps the game version.
    const u2 = U({ coins: 2 });
    assert.equal(userCache.adoptCapture({ endpoint: 'claimQuest', method: 'POST', status: 200, body: u2, at: 2000 }), true);
    assert.equal(userCache.getCachedUser().user, u2);
    assert.equal(userCache.getCachedUser().version, '1.7.1a');
    // Another player's profile, another character via a non-getUser answer,
    // and answers without a user are ignored.
    assert.equal(userCache.adoptCapture({ endpoint: 'getProfile', method: 'GET', status: 200, body: { user: U({ displayName: 'Other' }) }, at: 3000 }), false);
    assert.equal(userCache.adoptCapture({ endpoint: 'claimQuest', method: 'POST', status: 200, body: U({ isSolo: true }), at: 3000 }), false);
    assert.equal(userCache.adoptCapture({ endpoint: 'getMarketItems', method: 'GET', status: 200, body: { listings: [] }, at: 3000 }), false);
    assert.equal(userCache.getCachedUser().user, u2);
    // getUser may switch character (the game's own swap).
    const solo = U({ isSolo: true, coins: 3 });
    assert.equal(userCache.adoptCapture({ endpoint: 'getUser', method: 'GET', status: 200, body: { version: '1.7.1a', user: solo, time: 11 }, at: 4000, solo: true }), true);
    assert.equal(userCache.getCachedUser().user, solo);
    assert.equal(seen.length - before, 3);
});

test('userCache.getUser resolves at once with live data (no request)', async () => {
    const r = await userCache.getUser();
    assert.equal(r.user.coins, 3);
});

// ─── self-check ───────────────────────────────────────────────────────

test('self-check: rounding tolerance and field comparison', () => {
    assert.equal(closeEnough(12300, 12345), true);    // "12.3K"
    assert.equal(closeEnough(880, 881), true);
    assert.equal(closeEnough(880, 900), false);
    assert.deepEqual(compareEstimates({ xpPerHour: 4225, actionsPerHour: 880 }, { xpPerHour: 4225.4, actionsPerHour: 880, totalXpPerHour: 4300 }), { match: true, diffs: [] });
    assert.equal(compareEstimates({ xpPerHour: 4225 }, { xpPerHour: 5000 }).match, false);
    assert.equal(compareEstimates({}, { xpPerHour: 1 }), null);
});

test('self-check: verifies once, disables only after two snapshots disagree', () => {
    const fake = () => { const c = { disabled: null, disable(r) { c.disabled = r; } }; return c; };
    resetSelfCheck();
    let calc = fake();
    assert.equal(selfCheck({ xpPerHour: 100 }, { xpPerHour: 200 }, 1, calc), 'mismatch');
    assert.equal(selfCheck({ xpPerHour: 100 }, { xpPerHour: 200 }, 1, calc), 'mismatch');
    assert.equal(calc.disabled, null); // same snapshot twice: could be stale data
    assert.equal(selfCheck({ xpPerHour: 100 }, { xpPerHour: 200 }, 2, calc), 'mismatch');
    assert.ok(calc.disabled);
    resetSelfCheck();
    calc = fake();
    assert.equal(selfCheck({ xpPerHour: 100 }, { xpPerHour: 100 }, 1, calc), 'match');
    selfCheck({ xpPerHour: 100 }, { xpPerHour: 300 }, 2, calc);
    selfCheck({ xpPerHour: 100 }, { xpPerHour: 300 }, 3, calc);
    assert.equal(calc.disabled, null); // verified: later disagreement = stale copy
    resetSelfCheck();
});

test('skill-level patch follows the sidebar levels', () => {
    const user = { skills: { 1: { exp: levelToExp(10) + 5 }, 2: { exp: levelToExp(20) } } };
    assert.equal(skillLevelPatch(user, { 1: { level: 10 }, 2: { level: 20 } }, expToLevel, levelToExp), null);
    assert.deepEqual(skillLevelPatch(user, { 1: { level: 11 } }, expToLevel, levelToExp), { skills: { 1: { exp: levelToExp(11) } } });
});

// ─── the page bridge, end to end ──────────────────────────────────────

async function pageBridgeSource() {
    const r = await esbuild.build({
        entryPoints: [fileURLToPath(new URL('../src/bridge/page/main.js', import.meta.url))],
        bundle: true, format: 'iife', target: 'es2020', write: false, logLevel: 'silent',
    });
    return r.outputFiles[0].text;
}

// A window with an XMLHttpRequest the bridge can hook and (optionally) a
// loaded webpack runtime whose chunk push hands out `req`.
function fakeWindow(req) {
    const win = new EventTarget();
    class XHR {
        open() {} send() {} setRequestHeader() {}
        addEventListener(type, fn) { (this.listeners ||= {})[type] = fn; }
        respond(status, body) { this.status = status; this.responseType = ''; this.responseText = JSON.stringify(body); this.listeners?.load?.(); }
    }
    win.XMLHttpRequest = XHR;
    win.fetch = async () => ({});
    if (req) {
        const chunks = [];
        chunks.push = chunk => { if (chunk[2]) chunk[2](req); return 0; };
        win.webpackChunkidle_game = chunks;
    }
    return win;
}

async function withPageBridge(req, fn) {
    const code = await pageBridgeSource();
    const saved = { window: globalThis.window, document: globalThis.document, XMLHttpRequest: globalThis.XMLHttpRequest };
    const win = fakeWindow(req);
    win.document = new EventTarget(); // the bridge talks through document
    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.XMLHttpRequest = win.XMLHttpRequest;
    try {
        new Function(code)();
        const call = rpc.createRpcClient(win.document, makeEvent);
        await fn(win, call);
    } finally {
        globalThis.window = saved.window;
        globalThis.document = saved.document;
        globalThis.XMLHttpRequest = saved.XMLHttpRequest;
    }
}

test('page bridge: forwards game responses read-only and serves the formulas', async () => {
    await withPageBridge(fakeRequire(), (win, call) => {
        const got = [];
        win.document.addEventListener(cap.CAPTURE_EVENT, e => got.push(cap.decodeCapture(e.detail)));
        assert.equal(call('status').value.hasUser, false);
        assert.match(call('estimates', { skillId: 6, actionId: 20 }).error, /no player data/);

        const xhr = new win.XMLHttpRequest();
        xhr.open('GET', 'https://api-2.ironwoodrpg.com/getUser');
        xhr.setRequestHeader('is-solo', 'false');
        xhr.send();
        xhr.respond(200, { version: '1.7.1a', user: U({ bonus: 50 }), time: 1 });
        const other = new win.XMLHttpRequest();
        other.open('GET', 'https://example.com/x');
        other.send();
        other.respond(200, { a: 1 });

        assert.equal(got.length, 1);
        assert.equal(got[0].endpoint, 'getUser');
        assert.equal(got[0].solo, false);
        assert.equal(got[0].body.user.bonus, 50);

        const st = call('status').value;
        assert.equal(st.available, true);
        assert.equal(st.early, false);
        assert.deepEqual(call('estimates', { skillId: 6, actionId: 20 }).value, { actions: 1350, skillExp: 2700, totalExp: 2707 });
        // Overrides apply to a copy; the kept player is unchanged.
        assert.equal(call('estimates', { skillId: 6, actionId: 20, overrides: { bonus: 0 } }).value.actions, 900);
        assert.equal(call('estimates', { skillId: 6, actionId: 20 }).value.actions, 1350);
        assert.deepEqual(call('survival', { skillId: 6, actionIds: ['21'] }).value, { 21: { rate: 95, food: 5, actions: 2, keys: 0 } });
    });
});

test('page bridge: no webpack runtime → formulas unavailable, traffic still forwarded', async () => {
    await withPageBridge(null, (win, call) => {
        let n = 0;
        win.document.addEventListener(cap.CAPTURE_EVENT, () => n++);
        const xhr = new win.XMLHttpRequest();
        xhr.open('POST', 'https://api-2.ironwoodrpg.com/claimQuest');
        xhr.send();
        xhr.respond(200, U());
        assert.equal(n, 1);
        const st = call('status').value;
        assert.equal(st.hasUser, true);
        assert.equal(st.available, false);
        assert.equal(st.early, true);
    });
});

// ─── against the real client bundle ───────────────────────────────────

test('game client bundle: calcEstimates / calcSurvival rebuilt and checked by hand (RIFTSCRIPT_BUNDLE)', { skip: !BUNDLE }, async () => {
    const { loadBundleRequire, blankUser } = await import('./bundle-loader.mjs');
    const { buildGameData } = await import('../src/game/gameDataAdapter.js');
    const req = loadBundleRequire(BUNDLE);

    // Every method is found by content and its aliases resolve.
    const host = Object.keys(req.m).map(id => ({ id, src: req.m[id].toString() })).filter(m => cs.findMethodDefs(m.src, 'calcEstimates').length);
    assert.equal(host.length, 1);
    for (const name of ['calcEstimates', 'calcSurvival']) {
        const d = cs.describeMethod(host[0].src, name);
        assert.deepEqual(d.params.length, 3);
        assert.ok(Object.keys(d.aliases).length >= 1);
    }

    const eng = createEngine(req);
    const D = buildGameData(JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8')));
    const user = blankUser(D.skills.list.map(s => s.id));
    const pine = D.actions.byName['Pine Tree'];
    eng.selfTest(user);
    // By hand, level 1, nothing worn: an action takes round(speed × 10) + 1
    // ticks of 100 ms; efficiency is 0.25 % per level; XP = exp × actions.
    const perHour = 3600 / ((Math.round(pine.speed * 10) + 1) / 10);
    const eff = 1 + 0.25 / 100;
    assert.deepEqual(eng.estimates(user, 1, pine.id), {
        actions: Math.floor(perHour * eff),
        skillExp: Math.floor(pine.exp * perHour * eff),
        totalExp: Math.floor(pine.exp * perHour * eff),
    });
    assert.deepEqual(eng.estimates(user, 1, pine.id), { actions: 880, skillExp: 4225, totalExp: 4225 });

    // A fight without weapon or food: the game's own answer is zero kills.
    const fight = D.actions.list.find(a => a.type === 'MONSTER' && a.skills?.includes?.(6)) || D.actions.list.find(a => a.type === 'MONSTER');
    const surv = eng.survival(user, 6, [fight.id]);
    const row = surv[fight.id];
    assert.ok(row, 'survival row for ' + fight.name);
    assert.equal(row.actions, 0);
    assert.equal(row.food, 0);
    // With a weapon and food it fights: some kills, food eaten, a win rate. Since v1.7.2a the game rates a fight by
    // its chance of dying over time (a level 1 player against a Red Frog: 0 %, it was 49 % in v1.7.1a).
    const sword = D.items.byName['Copper Sword'];
    const food = D.items.list.find(i => i.attributes?.HEAL);
    const armed = { ...user, equipment: { 1: { id: String(sword.id) }, 200: { id: String(food.id), amount: 100 } } };
    const r2 = eng.survival(armed, 6, [fight.id])[fight.id];
    assert.ok(r2.actions > 0 && r2.food > 0 && r2.rate >= 0 && r2.rate <= 100, JSON.stringify(r2));
    assert.ok(eng.estimates(armed, 6, fight.id).skillExp > 0);
});

test('game client bundle: Stats-tab loot chances (RIFTSCRIPT_BUNDLE)', { skip: !BUNDLE }, async () => {
    const { loadBundleRequire, blankUser } = await import('./bundle-loader.mjs');
    const { buildGameData } = await import('../src/game/gameDataAdapter.js');
    const eng = createEngine(loadBundleRequire(BUNDLE));
    const D = buildGameData(JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8')));
    const user = blankUser(D.skills.list.map(s => s.id));
    const fight = D.actions.list.find(a => a.type === 'MONSTER');
    const pine = D.actions.byName['Pine Tree'];
    assert.deepEqual(eng.lootChances(user, 6, fight.id), { combatLoot: 0, gatherYield: 0, multiCraft: 0 });
    // A worn amulet's Double Combat Loot Chance counts for combat, not for woodcutting.
    const statOf = i => (i.stats?.global || i.stats || {});
    const amulet = D.items.list.find(i => statOf(i).combatLoot > 0);
    assert.ok(amulet, 'an item with combatLoot');
    const worn = { ...user, equipment: { 50: { id: String(amulet.id) } } };
    assert.equal(eng.lootChances(worn, 6, fight.id).combatLoot, statOf(amulet).combatLoot);
    assert.equal(eng.lootChances(worn, 1, pine.id).combatLoot, 0);
});
