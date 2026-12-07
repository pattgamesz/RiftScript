// Where the estimator takes its per-hour numbers from, the panel's what-if
// patch, and the combat sim's player object for the game's formulas.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const est = await import('../src/features/estimator.js');
const { simUserOverrides, canonical } = await import('../src/features/simUser.js');
const { expToLevel, levelToExp } = await import('../src/core/util.js');

const pine = { speed: 4, exp: 4.8 };

test('per-hour numbers: game formulas first, then the Estimates tab, then base speed', () => {
    const formulas = { xpPerHour: 4225, actionsPerHour: 880, whatIf: null };
    const tab = { xpPerHour: 4200, actionsPerHour: 875, foodPerHour: 0 };
    assert.equal(est.choosePerHour({ formulas, tab, action: pine, check: () => 'match' }).source, 'formulas');
    assert.equal(est.choosePerHour({ formulas, tab, action: pine, check: () => 'match' }).actionsPerHour, 880);
    // Tab disagrees: our copy of the player is older than the game's.
    const r = est.choosePerHour({ formulas, tab, action: pine, check: () => 'mismatch' });
    assert.equal(r.source, 'tab');
    assert.equal(r.actionsPerHour, 875);
    assert.equal(est.choosePerHour({ formulas: null, tab, action: pine }).source, 'tab');
    const s = est.choosePerHour({ formulas: null, tab: null, action: pine });
    assert.equal(s.source, 'speed');
    assert.equal(s.actionsPerHour, est.fallbackActionsPerHour(4));
});

test('per-hour numbers: what-ifs are never checked against the tab', () => {
    let checked = false;
    const formulas = { xpPerHour: 5000, actionsPerHour: 1000, whatIf: 'T5 Insatiable tome' };
    const r = est.choosePerHour({ formulas, tab: { xpPerHour: 4200, actionsPerHour: 875 }, action: pine, check: () => { checked = true; return 'mismatch'; } });
    assert.equal(checked, false);
    assert.equal(r.source, 'formulas');
    assert.equal(r.whatIf, 'T5 Insatiable tome');
});

test('per-hour numbers: combat food from the formulas, missing actions from the tab', () => {
    const formulas = { xpPerHour: 9000, foodPerHour: 12, whatIf: null };
    const r = est.choosePerHour({ formulas, tab: { actionsPerHour: 70 }, action: pine, check: () => 'skip' });
    assert.equal(r.actionsPerHour, 70);
    assert.equal(r.foodPerHour, 12);
    assert.equal(est.choosePerHour({ formulas, tab: null, action: pine }).source, 'formulas+speed');
});

test('what-if patch: a picked Insatiable tier other than the worn one', () => {
    const items = {
        byId: { 900: { id: 900, name: 'Insatiable Power Tome 3' }, 901: { id: 901, name: 'Insatiable Power Tome 5' } },
        list: [{ id: 900, name: 'Insatiable Power Tome 3' }, { id: 901, name: 'Insatiable Power Tome 5' }],
    };
    const resp = { user: { skills: { 1: { exp: levelToExp(10) } }, equipment: { 254: { id: '900' } } } };
    assert.deepEqual(est.formulaPatch(resp, { 1: { level: 10 } }, 3, items), { patch: null, whatIf: null });
    assert.deepEqual(est.formulaPatch(resp, { 1: { level: 10 } }, 5, items), { patch: { equipment: { 254: { id: '901' } } }, whatIf: 'T5 Insatiable tome' });
    assert.deepEqual(est.formulaPatch(resp, {}, 0, items), { patch: { equipment: { 254: null } }, whatIf: 'no Insatiable tome' });
    // The sidebar shows a level the game reached since its last sync.
    assert.deepEqual(est.formulaPatch(resp, { 1: { level: 11 } }, 3, items).patch, { skills: { 1: { exp: levelToExp(11) } } });
});

test('combat sim user: sim inputs replace the matching getUser fields', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    const user = {
        displayName: 'Me',
        skills: { 6: { exp: levelToExp(50) }, 8: { exp: levelToExp(40) } },
        equipment: { 1: { id: '10' }, 200: { id: '20', amount: 0 }, 51: { id: '30' }, 300: { id: 'keep' } },
        relics: { equippedMods: { 5: { tier: 2 }, 6: { tier: 8 } }, other: 1 },
        masteries: { passives: { 1: { level: 3 }, 2: { level: 1 } } },
        traits: { storage: { 100: { exp: levelToExp(20) }, 101: { exp: 5 } }, sets: { 7: 1 }, points: 9 },
        holiday: { endAt: '2025-12-01T00:00:00Z' },
    };
    const o = simUserOverrides(user, {
        slots: [1, 51, 200, 201],
        equipment: { 1: '10', 51: '31', 200: '20', 201: null },
        levels: { 6: 50, 8: 45 },
        relics: { 5: 4, 6: 0, 9: 1 },
        passives: { 1: true, 2: false, 4: true },
        traits: [{ id: 100, unlocked: true, level: 20 }, { id: 101, unlocked: false, level: 1 }, { id: 102, unlocked: true, level: 30 }],
        traitSets: { 7: true, 8: true },
        holiday: true,
    }, { expToLevel, levelToExp, now });
    assert.deepEqual(o.equipment, { 1: { id: '10' }, 200: { id: '20', amount: 1 }, 51: { id: '31' }, 201: null, 300: { id: 'keep' } });
    assert.equal(o.skills[6], user.skills[6]);
    assert.equal(o.skills[8].exp, levelToExp(45));
    assert.deepEqual(o.relics, { equippedMods: { 5: { tier: 4 }, 9: { tier: 1 } }, other: 1 });
    assert.deepEqual(o.masteries.passives, { 1: { level: 3 }, 4: { level: 1 } });
    assert.equal(o.traits.storage[100], user.traits.storage[100]);
    assert.equal(o.traits.storage[101], undefined);
    assert.equal(o.traits.storage[102].exp, levelToExp(30));
    assert.deepEqual(o.traits.sets, { 7: 1, 8: true });
    assert.equal(o.traits.points, 9);
    assert.ok(new Date(o.holiday.endAt).getTime() > now);
    // The captured object itself is never changed.
    assert.equal(user.equipment[51].id, '30');
    assert.deepEqual(user.relics.equippedMods, { 5: { tier: 2 }, 6: { tier: 8 } });
});

test('canonical form ignores key order and numeric strings', () => {
    assert.equal(canonical({ b: '2', a: [1, { y: true, x: 'n' }] }), canonical({ a: [1, { x: 'n', y: true }], b: 2 }));
    assert.notEqual(canonical({ a: 1 }), canonical({ a: 2 }));
});

test('skill levels have no maximum (client Oi): past 130 the curve keeps going', () => {
    for (const lvl of [100, 101, 129, 130, 131, 145, 160]) {
        assert.equal(expToLevel(levelToExp(lvl)), lvl, `level ${lvl}`);
        assert.equal(expToLevel(levelToExp(lvl) - 1), lvl - 1, `just below level ${lvl}`);
    }
});
