// Pet manager "worse" marker: pure comparison on fake pets.
import test from 'node:test';
import assert from 'node:assert/strict';

const { petQuality, dominates, findWorsePets, worseTooltip } = await import('../src/game/petCompare.js');

const P = (name, level) => ({ name: name.replace(/\s+\d+$/, ''), level: level ?? +name.match(/(\d+)$/)[1] });
const pet = (key, stats, extra = {}) => ({ key, family: 'Caterpillow', name: key, level: 10, location: 'collection', stats, ...extra });
const st = (h, a, d, passives = []) => ({ health: h, attack: a, defense: d, passives });

test('quality: rounds H/A/D, sums same passive, Hunger kept apart', () => {
    const q = petQuality(st(91.6, 80, 70.2, [P('Loot Find 2'), P('Loot Find 1'), P('Hunger 3')]));
    assert.equal(q.health, 92);
    assert.equal(q.defense, 70);
    assert.deepEqual(q.passives, { 'loot find': 3 });
    assert.equal(q.hunger, 3);
    assert.equal(petQuality(st(null, 1, 1)), null);
    assert.equal(petQuality(null), null);
    // Tier baked into the name (modal style) works too.
    assert.deepEqual(petQuality(st(1, 1, 1, [{ name: 'Melee Block 4' }])).passives, { 'melee block': 4 });
});

test('dominates: >= everywhere and > somewhere', () => {
    const a = petQuality(st(90, 80, 70, [P('Loot Find 3')]));
    const b = petQuality(st(90, 80, 70, [P('Loot Find 2')]));
    assert.equal(dominates(a, b).better, true);
    assert.deepEqual(dominates(a, b).reasons, ['Loot Find 3 vs 2']);
    assert.equal(dominates(b, a).better, false);
    // Equal = duplicate, never worse.
    assert.equal(dominates(a, a).better, false);
    // Higher stat but lower passive tier: not comparable either way.
    const c = petQuality(st(100, 80, 70, [P('Loot Find 1')]));
    assert.equal(dominates(c, a).better, false);
    assert.equal(dominates(a, c).better, false);
});

test('different passives are not comparable; an extra passive only helps', () => {
    const loot = petQuality(st(90, 90, 90, [P('Loot Find 2')]));
    const egg = petQuality(st(95, 95, 95, [P('Egg Find 2')]));
    assert.equal(dominates(egg, loot).better, false);
    const lootEgg = petQuality(st(90, 90, 90, [P('Loot Find 2'), P('Egg Find 1')]));
    const r = dominates(lootEgg, loot);
    assert.equal(r.better, true);
    assert.deepEqual(r.reasons, ['+Egg Find 1']);
});

test('Hunger is a downside: less or none is better', () => {
    const hungry = petQuality(st(90, 90, 90, [P('Hunger 2')]));
    const clean = petQuality(st(90, 90, 90));
    assert.equal(dominates(clean, hungry).better, true);
    assert.deepEqual(dominates(clean, hungry).reasons, ['no Hunger (vs 2)']);
    assert.equal(dominates(hungry, clean).better, false);
    // Better stats but more Hunger: not comparable.
    const strongHungry = petQuality(st(100, 100, 100, [P('Hunger 1')]));
    assert.equal(dominates(strongHungry, clean).better, false);
});

test('findWorsePets: same line only, strongest better pet named, level ignored', () => {
    const pets = [
        pet('low', st(70, 70, 70), { level: 120 }),
        pet('mid', st(80, 80, 80), { level: 5, location: 'ranch' }),
        pet('top', st(90, 90, 90), { level: 1, location: 'team' }),
        pet('other-line', st(10, 10, 10), { family: 'Darkwing' }),
        pet('dupA', st(85, 85, 85)),
        pet('dupB', st(85, 85, 85)),
        pet('unknown', null),
    ];
    const worse = findWorsePets(pets, { markable: p => p.location === 'collection' });
    assert.equal(worse.get('low').better.key, 'top');
    assert.ok(!worse.has('mid'), 'ranch pet is not marked');
    assert.ok(!worse.has('top'));
    assert.ok(!worse.has('other-line'), 'nothing to compare in its line');
    assert.equal(worse.get('dupA').better.key, 'top', 'duplicates can still be worse (the manager shows the duplicate mark instead)');
    assert.ok(!worse.has('unknown'));
});

test('findWorsePets: incomparable pets stay unmarked', () => {
    const pets = [
        pet('a', st(100, 50, 50)),
        pet('b', st(50, 100, 50)),
        pet('c', st(50, 50, 100)),
    ];
    assert.equal(findWorsePets(pets).size, 0);
});

test('tooltip names the better pet and notes a level gap', () => {
    const better = pet('Cotton', st(90, 90, 90), { level: 12, location: 'ranch' });
    const t = worseTooltip({ level: 80 }, { better, reasons: ['Health 90% vs 80%'] });
    assert.match(t, /^Worse than Cotton \(Lv\. 12, ranch\) — Health 90% vs 80%/);
    assert.match(t, /this pet is Lv\. 80, the better one Lv\. 12/);
    assert.doesNotMatch(worseTooltip({ level: 5 }, { better, reasons: [] }), /full potential/);
});
