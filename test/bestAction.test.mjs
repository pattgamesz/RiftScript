// Best action card: candidates, ranking, materials and the level walk, against public/data/game.json (game client v1.7.3).
// The game's formulas are replaced by a stub rate: base XP/h x (1 + 0.25 % efficiency per level).
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGameData } from '../src/game/gameDataAdapter.js';
import { levelToExp } from '../src/core/util.js';

const B = await import('../src/features/bestAction.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const sid = n => D.skills.byName[n].id;

// Counts calls like the formula bridge would see them.
function stubRate() {
    const f = (a, L) => { f.calls++; return { xp: a.proxy * (1 + 0.0025 * L), actions: 1000 }; };
    f.calls = 0;
    return f;
}

test('candidates: village + Outskirts actions of the skill, tome crafts left out', () => {
    const wc = B.skillCandidates(D, sid('Woodcutting'));
    assert.equal(wc.length, 18);
    assert.equal(wc.filter(a => a.outskirts).length, 8);
    assert.ok(wc.find(a => a.name === 'Elderwood Tree' && !a.outskirts && a.level === 130));
    const ench = B.skillCandidates(D, sid('Enchanting'));
    assert.ok(!ench.some(a => /Tome/.test(a.name)), 'one-time tome crafts are not ranked');
    assert.equal(ench.length, 24 - 6);
    for (const id of [80, 81, 82, 83, 84, 85]) assert.equal(B.isUniqueCraft(D, D.actions.byId[id]), true, `action ${id}`);
    assert.equal(B.isUniqueCraft(D, D.actions.byId[30]), false, 'Copper Bar');
    // Smelting recipes carry their ore and the charcoal currency.
    const bar = B.skillCandidates(D, sid('Smelting')).find(a => a.name === 'Iron Bar');
    assert.ok(bar.ingredients.some(i => i.synthetic && D.items.byId[i.item].name === 'Charcoal'));
});

test('base XP/h: exp x actions per hour from the base speed (+1 tick)', () => {
    const pine = D.actions.byName['Pine Tree'];
    assert.ok(Math.abs(B.baseXpPerHour(pine) - pine.exp * 3600 / 4.1) < 1e-9);
    assert.equal(B.baseXpPerHour({ exp: 5, speed: 0 }), 0);
});

test('materials: per hour, hours covered, currencies read from the user', () => {
    const bar = B.skillCandidates(D, sid('Smelting')).find(a => a.name === 'Iron Bar');
    const ore = bar.ingredients.find(i => !i.synthetic);
    const user = { inventory: { [ore.item]: { amount: 300 } }, charcoal: 50 };
    const f = B.feedInfo(D, user, bar.ingredients, 100);
    const oreRow = f.rows.find(r => r.itemId === ore.item);
    assert.equal(oreRow.perHour, ore.amount * 100);
    assert.equal(oreRow.have, 300);
    const coal = bar.ingredients.find(i => i.synthetic);
    assert.equal(B.haveAmount(D, user, coal), 50);
    assert.equal(f.canStart, true);
    assert.equal(f.hours, Math.min(Math.floor(300 / ore.amount) * ore.amount / (ore.amount * 100), Math.floor(50 / coal.amount) * coal.amount / (coal.amount * 100)));
    assert.equal(B.feedInfo(D, {}, bar.ingredients, 100).canStart, false);
    assert.equal(B.feedInfo(D, user, [], 100), null);
});

test('ranking: unlocked only, best first, the action shown always checked', () => {
    const cands = B.skillCandidates(D, sid('Woodcutting')).filter(a => !a.outskirts);
    const rate = stubRate();
    const r = B.rankActions({ candidates: cands, level: 87, rate, currentId: 10 });
    assert.equal(r[0].action.name, 'Redwood Tree');
    assert.ok(r.every(x => x.action.level <= 87));
    assert.ok(r.some(x => x.action.id === 10), 'Pine Tree (shown) is ranked');
    for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].xp >= r[i].xp);
    assert.ok(rate.calls <= 13);
});

test('walk: next unlock and time to 100 / 130, bounded calls', () => {
    const cands = B.skillCandidates(D, sid('Woodcutting')).filter(a => !a.outskirts);
    const rate = stubRate();
    const level = 87, exp = levelToExp(87);
    const best = B.rankActions({ candidates: cands, level, rate })[0];
    const plan = B.planToGoals({ candidates: cands, level, exp, best, rate });
    assert.equal(plan.nextUnlock.level, 100);
    assert.equal(plan.nextUnlock.action.name, 'Ancient Tree');
    assert.equal(plan.nextUnlock.over.name, 'Redwood Tree');
    assert.ok(plan.nextUnlock.gain > 0);
    assert.deepEqual(plan.switches.map(s => s.level), [100, 115, 130]);
    assert.deepEqual(plan.goals.map(g => g.level), [100, 130]);
    const [g100, g130] = plan.goals.map(g => g.hours);
    assert.ok(g100 > 0 && g130 > g100);
    // Upper / lower bounds: the whole way at the slowest / fastest rate seen.
    const redwood = cands.find(a => a.name === 'Redwood Tree');
    const slow = (levelToExp(100) - exp) / rate(redwood, 87).xp;
    const fast = (levelToExp(100) - exp) / rate(redwood, 100).xp;
    assert.ok(g100 <= slow + 1e-9 && g100 >= fast - 1e-9, `${fast} <= ${g100} <= ${slow}`);
    assert.ok(rate.calls < 60, `calls ${rate.calls}`);
});

test('walk from level 1 stays under the call budget, even for Smithing', () => {
    for (const name of ['Smithing', 'Alchemy', 'Farming', 'Cooking', 'Enchanting']) {
        const cands = B.skillCandidates(D, sid(name)).filter(a => !a.outskirts);
        const rate = stubRate();
        const best = B.rankActions({ candidates: cands, level: 1, rate })[0];
        const plan = B.planToGoals({ candidates: cands, level: 1, exp: 0, best, rate });
        assert.ok(rate.calls <= 90, `${name}: ${rate.calls} calls`);
        assert.equal(plan.goals.length, 2, name);
        assert.ok(plan.goals.every(g => g.hours > 0), name);
    }
});

test('walk: goals already reached are skipped, nothing past the last unlock', () => {
    const cands = B.skillCandidates(D, sid('Woodcutting')).filter(a => !a.outskirts);
    const rate = stubRate();
    const best = B.rankActions({ candidates: cands, level: 120, rate })[0];
    const p = B.planToGoals({ candidates: cands, level: 120, exp: levelToExp(120), best, rate });
    assert.deepEqual(p.goals.map(g => g.level), [130]);
    assert.equal(p.nextUnlock.action.name, 'Elderwood Tree');
    const done = B.planToGoals({ candidates: cands, level: 135, exp: levelToExp(135), best, rate });
    assert.deepEqual(done.goals, []);
    assert.equal(done.nextUnlock, null);
});

test('walk: a missing rate keeps the goals open instead of inventing a time', () => {
    const cands = B.skillCandidates(D, sid('Woodcutting')).filter(a => !a.outskirts);
    const best = { action: cands.find(a => a.name === 'Redwood Tree'), xp: 0 };
    const p = B.planToGoals({ candidates: cands, level: 87, exp: levelToExp(87), best, rate: () => null });
    assert.deepEqual(p.goals, [{ level: 100, hours: null }, { level: 130, hours: null }]);
});

test('formatting', () => {
    assert.equal(B.formatHours(0.5), '30m');
    assert.equal(B.formatHours(12 + 5 / 60), '12h 05m');
    assert.equal(B.formatHours(76), '3d 04h');
    assert.equal(B.formatHours(null), '—');
    assert.equal(B.formatGain(0.18), '+18 %');
    assert.equal(B.formatGain(0.054), '+5.4 %');
    assert.equal(B.formatGain(-0.25), '−25 %');
});

test('page lists: survival is asked per list, Farming has two Outskirts lists', () => {
    const outskirtsIn = name => {
        const out = new Set(B.skillCandidates(D, sid(name)).filter(a => a.outskirts).map(a => String(a.id)));
        return B.actionLists(D.skills.byId[sid(name)]).map(l => l.filter(id => out.has(id)).length).filter(n => n > 0);
    };
    assert.deepEqual(outskirtsIn('Woodcutting'), [8]);
    assert.equal(outskirtsIn('Farming').length, 2);
    assert.equal(outskirtsIn('Farming').reduce((a, b) => a + b, 0), B.skillCandidates(D, sid('Farming')).filter(a => a.outskirts).length);
    assert.deepEqual(outskirtsIn('Smelting'), []);
});
