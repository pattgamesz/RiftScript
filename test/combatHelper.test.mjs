// Combat helper card: list ranking, Outskirts gate, gear what-ifs (game client v1.7.3).
// Uses public/data/game.json for the tables; the game's formulas are replaced by a fake calc.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGameData } from '../src/game/gameDataAdapter.js';
import { levelToExp } from '../src/core/util.js';
import { mergeUser } from '../src/bridge/shared/capture.js';

const H = await import('../src/features/combatHelper.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const item = n => { const i = D.items.byName[n]; assert.ok(i, `item ${n} missing`); return i; };
const id = n => String(item(n).id);
const skills = lv => Object.fromEntries(Object.entries(lv).map(([k, l]) => [k, { exp: levelToExp(l) }]));

function userWith({ equipment = {}, levels = {} } = {}) {
    const base = { 1: 1, 2: 1, 5: 1, 6: 1, 7: 1, 8: 1, 9: 1, 13: 1, 14: 1, 17: 1 };
    return { skills: skills({ ...base, ...levels }), equipment, inventory: {} };
}

const kit = (metal, weapon) => ({
    1: { id: id(`${metal} ${weapon}`) }, 2: { id: id(`${metal} Shield`) }, 3: { id: id(`${metal} Helmet`) },
    4: { id: id(`${metal} Body`) }, 5: { id: id(`${metal} Gloves`) }, 6: { id: id(`${metal} Boots`) },
});

test('page context: fight lists by region and Normal / Elite, Outskirts lists, nothing elsewhere', () => {
    const c = H.pageContext(D, 6, 308); // One-handed, Snail (Forest, Normal)
    assert.equal(c.kind, 'combat');
    assert.equal(c.group, 'Forest · Normal');
    assert.deepEqual(c.actions.map(a => String(a.id)), ['308', '300', '309', '312', '301', '305', '310', '327', '2100', '2300']);
    assert.ok(c.actions.every((a, i, l) => !i || l[i - 1].level <= a.level));
    const e = H.pageContext(D, 14, 410);
    assert.equal(e.group, 'Forest · Elite');
    assert.ok(e.actions.every(a => a.type === 'ELITE'));
    const o = H.pageContext(D, 1, 1000); // Woodcutting, Birch Tree (Outskirts)
    assert.equal(o.kind, 'outskirts');
    assert.equal(o.group, 'Outskirts');
    assert.ok(o.actions.every(a => a.type === 'OUTSKIRTS'));
    assert.equal(H.pageContext(D, 1, 10), null);  // village action
    assert.equal(H.pageContext(D, 4, 50), null);  // Smithing
});

test('next upgrade step from upgradeData; base pieces above Copper upgrade a lower Perfect piece', () => {
    const c = H.nextUpgrade(D, id('Copper Helmet'));
    assert.equal(String(c.toId), id('Superior Copper Helmet'));
    assert.deepEqual(c.needs, [{ itemId: item('Copper Helmet').upgradeData.materials[0].id, amount: 50 }]);
    assert.equal(c.via, null);
    const s = H.nextUpgrade(D, id('Superior Copper Helmet'));
    assert.equal(String(s.toId), id('Exquisite Copper Helmet'));
    assert.deepEqual(s.needs.map(n => [String(n.itemId), n.amount]), [[id('Copper Helmet'), 50]]); // the piece itself is not listed
    const p = H.nextUpgrade(D, id('Perfect Copper Helmet'));
    assert.equal(String(p.toId), id('Superior Iron Helmet'));
    assert.deepEqual(p.needs.map(n => [String(n.itemId), n.amount]), [[id('Iron Helmet'), 250]]);
    assert.equal(p.via, null);
    const i = H.nextUpgrade(D, id('Iron Helmet'));
    assert.equal(String(i.toId), id('Superior Iron Helmet'));
    assert.equal(String(i.via), id('Perfect Copper Helmet'));
    assert.ok(i.needs.some(n => String(n.itemId) === id('Perfect Copper Helmet') && n.amount === 1));
    assert.equal(H.nextUpgrade(D, id('Cooked Shrimp')), null);
});

test('fight blockers: food, weapon style (Defense takes any), elite key', () => {
    const bow = { 1: { id: id('Copper Bow') } };
    const food = { 200: { id: id('Cooked Shrimp'), amount: 10 } };
    const snail = D.actions.byId[308];
    assert.deepEqual(H.fightBlockers(D, userWith({ equipment: { ...bow, ...food } }), 14, snail), []);
    assert.deepEqual(H.fightBlockers(D, userWith({ equipment: bow }), 14, snail).map(b => b.kind), ['food']);
    assert.deepEqual(H.fightBlockers(D, userWith({ equipment: { ...bow, ...food } }), 6, snail).map(b => b.kind), ['weapon']);
    assert.deepEqual(H.fightBlockers(D, userWith({ equipment: { ...bow, ...food } }), 8, snail), []);
    assert.deepEqual(H.fightBlockers(D, userWith({ equipment: food }), 8, snail).map(b => b.kind), ['weapon']);
    const elite = D.actions.byId[410];
    assert.ok(elite.eliteKey != null);
    assert.deepEqual(H.fightBlockers(D, userWith({ equipment: { ...bow, ...food } }), 14, elite).map(b => b.kind), ['key']);
    const key = { 205: { id: String(elite.eliteKey), uses: 3 } };
    assert.deepEqual(H.fightBlockers(D, userWith({ equipment: { ...bow, ...food, ...key } }), 14, elite), []);
});

test('Outskirts gate fallback: Perfect Iron kit + Bow at Ranged / Defense 10 just passes Birch Tree', () => {
    const eq = {};
    for (const [slot, piece] of Object.entries({ 1: 'Bow', 2: 'Shield', 3: 'Helmet', 4: 'Body', 5: 'Gloves', 6: 'Boots' })) eq[slot] = { id: id(`Perfect Iron ${piece}`) };
    const user = userWith({ equipment: eq, levels: { 14: 10, 8: 10 } });
    const birch = D.actions.byId[1000];
    const f = H.outskirtsFighters(D, user, birch.monster, s => H.skillLevel(user, s, null));
    assert.equal(f.player.maxHealth, 154);
    assert.equal(f.player.armour, 48);
    assert.equal(f.player.damage, 96);
    assert.equal(H.fallbackOutskirtsRate(D, user, birch, s => H.skillLevel(user, s, null)), 100);
    // Base Copper with no levels: far from the gate; no weapon: 0.
    const weak = userWith({ equipment: kit('Copper', 'Bow') });
    assert.ok(H.fallbackOutskirtsRate(D, weak, birch, s => H.skillLevel(weak, s, null)) < 100);
    const bare = userWith({});
    assert.equal(H.fallbackOutskirtsRate(D, bare, birch, s => H.skillLevel(bare, s, null)), 0);
    // The fallback calc keeps the shape of calcSurvival and only answers Outskirts actions.
    const calc = H.fallbackCalc(D, user, null);
    const r = calc.survival(1, [1000, 1001, 10], null);
    assert.equal(r[1000].rate, 100);
    assert.ok(!(10 in r));
    assert.equal(calc.estimates(1, 1000, null), null);
});

test('outskirts blockers name the level, the weapon and the survival gap', () => {
    const teak = D.actions.byId[1001];
    const user = userWith({ levels: { 1: 30 } });
    const b = H.outskirtsBlockers(D, user, teak, 30, 82, 'Woodcutting');
    assert.deepEqual(b.map(x => x.kind), ['level', 'weapon', 'rate']);
    assert.match(b[0].text, /Woodcutting level 40 \(you have 30\)/);
    assert.match(b[2].text, /82% → 100%/);
    assert.match(b[2].text, /about 69%/);
    assert.deepEqual(H.outskirtsBlockers(D, userWith({ equipment: { 1: { id: id('Copper Sword') } } }), teak, 40, 100), []);
});

// Fake game formulas: survival rate falls with the monster level and rises with worn armour; XP/s x 3600 x (1 + weapon
// combatExp). Counts its calls.
function fakeCalc({ safeArmour = 0 } = {}) {
    const calls = { survival: 0, estimates: 0 };
    const armourOf = u => [2, 3, 4, 5, 6].reduce((s, k) => s + (D.items.byId[u.equipment?.[k]?.id]?.stats?.global?.armour || 0), 0);
    return {
        calls,
        make(user) {
            return {
                survival(skillId, ids, patch) {
                    calls.survival++;
                    const u = mergeUser(user, null, patch);
                    const armour = armourOf(u) + safeArmour;
                    const out = {};
                    for (const i of ids) {
                        const a = D.actions.byId[i];
                        out[i] = { rate: a.level <= armour ? 99.99 : 90, actions: 100 - a.level / 2, food: Math.max(0, a.level - armour), keys: a.eliteKey ? 5 : 0 };
                    }
                    return out;
                },
                estimates(skillId, i, patch) {
                    calls.estimates++;
                    const u = mergeUser(user, null, patch);
                    const w = D.items.byId[u.equipment?.[1]?.id];
                    return { skillExp: D.actions.byId[i].exp * 3600 * (1 + (w?.stats?.global?.combatExp || 0) / 100), totalExp: 0 };
                },
            };
        },
    };
}

test('ranking: open monsters by XP/h, safe ones first; selected one kept in view', () => {
    const ctx = H.pageContext(D, 14, 308);
    const user = userWith({ equipment: { ...kit('Copper', 'Bow'), 200: { id: id('Cooked Shrimp'), amount: 9 } }, levels: { 14: 30, 8: 30 } });
    const f = fakeCalc();
    // Copper kit: armour 12 -> monsters up to level 12 are "safe".
    const base = H.evaluateGroup(D, ctx, { user, levels: null, calc: f.make(user) });
    assert.equal(base.level, 30);
    assert.deepEqual(base.rows.map(r => r.level), [10, 1, 25]); // safe by XP, then the risky level-25 one
    assert.equal(base.best.level, 10);
    assert.equal(base.locked.level, 40);
    assert.equal(f.calls.survival, 1);
    assert.equal(f.calls.estimates, 3);
    assert.equal(base.calls, 4);
    // Sidebar levels win over the player data.
    const lv = H.evaluateGroup(D, ctx, { user, levels: { 14: { level: 55 } }, calc: fakeCalc().make(user) });
    assert.equal(lv.level, 55);
    assert.equal(lv.rows.length, 5);
    const rows = Array.from({ length: 8 }, (_, i) => ({ id: i }));
    assert.deepEqual(H.shownRows(rows, 7).map(r => r.id), [0, 1, 2, 3, 4, 7]);
    assert.deepEqual(H.shownRows(rows, 2).map(r => r.id), [0, 1, 2, 3, 4]);
});

test('gear what-ifs: armour step that makes a higher monster safe, weapon step raising XP; at most 2 calls each', () => {
    const ctx = H.pageContext(D, 14, 308);
    const eq = { ...kit('Copper', 'Bow'), 200: { id: id('Cooked Shrimp'), amount: 9 } };
    const user = userWith({ equipment: eq, levels: { 14: 30, 8: 30 } });
    // Copper kit armour 12 (Body 4); 12 extra -> 24, one Superior step (+1) -> 25 makes the level-25 monster safe.
    const armour = [2, 3, 4, 5, 6].reduce((s, k) => s + D.items.byId[eq[k].id].stats.global.armour, 0);
    assert.equal(armour, 12);
    const f = fakeCalc({ safeArmour: 24 - armour });
    const calc = f.make(user);
    const base = H.evaluateGroup(D, ctx, { user, levels: null, calc });
    assert.equal(base.best.level, 10);
    const before = { ...f.calls };
    const list = H.GEAR_SLOTS.map(gs => H.whatIf(D, ctx, base, { user, levels: null, calc }, gs)).filter(Boolean);
    assert.equal(list.length, 6);
    assert.ok(list.every(w => w.calls <= 2));
    assert.equal(f.calls.survival - before.survival, 6);
    assert.equal(f.calls.estimates - before.estimates, 1); // only the weapon re-asks for XP
    const helm = list.find(w => w.slot === 3);
    assert.equal(helm.toName, 'Superior Copper Helmet');
    assert.equal(D.actions.byId[helm.unlocks].level, 25);
    assert.ok(helm.gainPct > 10);
    const weapon = list.find(w => w.slot === 1);
    assert.equal(weapon.toName, 'Superior Copper Bow');
    assert.ok(weapon.gainPct > 2 && weapon.gainPct < 10, String(weapon.gainPct)); // combatExp 6 -> 9 %
    const top = H.topGains(list);
    assert.ok(top.length <= 3);
    assert.equal(top[0].unlocks != null, true);
    // An empty slot or an item without upgrade data gives nothing.
    assert.equal(H.whatIf(D, ctx, base, { user: userWith({ equipment: {} }), levels: null, calc }, H.GEAR_SLOTS[0]), null);
});

test('what-if on an Outskirts list: rate of the first failing action and opening it', () => {
    const ctx = H.pageContext(D, 1, 1000);
    // Superior Iron kit at Ranged / Defense 40: Birch Tree about 69 %, short of the gate.
    const user = userWith({ equipment: kit('Superior Iron', 'Bow'), levels: { 1: 30, 14: 40, 8: 40 } });
    const calc = H.fallbackCalc(D, user, null);
    const base = H.evaluateGroup(D, ctx, { user, levels: null, calc });
    assert.equal(base.rows.length, 1); // only Birch Tree open at level 30
    assert.equal(base.best, null);
    assert.equal(H.gateTarget(ctx, base), base.rows[0].id);
    const list = H.GEAR_SLOTS.map(gs => H.whatIf(D, ctx, base, { user, levels: null, calc }, gs)).filter(Boolean);
    assert.equal(list.length, 6);
    assert.ok(base.rows[0].rate > 50 && base.rows[0].rate < 100, String(base.rows[0].rate));
    for (const w of list) {
        assert.equal(w.step.via, null);
        assert.match(w.toName, /^Exquisite Iron /);
        assert.equal(w.target, base.rows[0].id);
        assert.ok(w.rateTo >= w.rateFrom);
    }
    assert.ok(list.some(w => w.rateTo > w.rateFrom));
    // Base Iron pieces: the step goes through the Perfect Copper piece.
    const baseIron = userWith({ equipment: kit('Iron', 'Bow'), levels: { 1: 30, 14: 40, 8: 40 } });
    const b2 = H.evaluateGroup(D, ctx, { user: baseIron, levels: null, calc: H.fallbackCalc(D, baseIron, null) });
    const w2 = H.whatIf(D, ctx, b2, { user: baseIron, levels: null, calc: H.fallbackCalc(D, baseIron, null) }, H.GEAR_SLOTS[2]);
    assert.equal(w2.toName, 'Superior Iron Helmet');
    assert.equal(String(w2.step.via), id('Perfect Copper Helmet'));
});

test('gain score: opening beats XP, XP beats gate progress, then food', () => {
    const open = { unlocks: 1, gainPct: 5 };
    const xp = { unlocks: null, gainPct: 8 };
    const gate = { unlocks: null, gainPct: null, rateFrom: 60, rateTo: 80 };
    const food = { unlocks: null, gainPct: 0, foodDelta: -12 };
    const none = { unlocks: null, gainPct: 0, foodDelta: 0 };
    assert.deepEqual(H.topGains([food, gate, none, xp, open]), [open, xp, gate]);
    assert.deepEqual(H.topGains([none, food], 3), [food]);
});

test('no gear gain on Outskirts: explains that gear only gates, or what the next action needs', () => {
    const ctx = { kind: 'outskirts' };
    const passing = { base: { rows: [{ id: '1', level: 1, startable: true, rate: 100 }], locked: { id: '2', name: 'Next Tree', level: 50, rate: 100 }, rates: { 1: 100, 2: 100 } } };
    const t = H.noGainText(passing, ctx);
    assert.match(t, /already passes the survival check for every Outskirts action here/);
    assert.match(t, /Next Tree, only needs level 50/);
    const failing = { base: { rows: [{ id: '1', level: 1, startable: false, rate: 82 }], locked: null, rates: { 1: 82 } } };
    assert.match(H.noGainText(failing, ctx), /now 82%.*needs 100%/);
    assert.match(H.noGainText({ base: null }, { kind: 'combat' }), /raises your XP\/h/);
});
