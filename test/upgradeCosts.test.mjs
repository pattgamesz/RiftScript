// Upgrade-cost maths against public/data/game.json (game client v1.7.1a).
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { buildGameData } = await import('../src/game/gameDataAdapter.js');
const uc = await import('../src/features/upgradeCosts.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const gear = uc.gearChains(D);
const tomes = uc.tomeChains(D);
const byName = n => { const i = D.items.byName[n]; assert.ok(i, `item ${n} missing`); return i; };
const skillId = n => String(D.skills.byName[n].id);

test('gear chains: 10 tiers for every piece kind, Body included', () => {
    const kinds = uc.gearKinds(gear);
    for (const k of ['Helmet', 'Boots', 'Body', 'Gloves', 'Shield', 'Pickaxe', 'Hatchet', 'Sword']) assert.ok(kinds.includes(k), k);
    for (const k of kinds) {
        const rows = uc.gearTable(gear, k);
        assert.equal(rows.length, 10, k);
        assert.deepEqual(rows.map(r => r.tier), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], k);
        for (const r of rows) {
            assert.equal(r.stepCount, 3, `${k} T${r.tier}: Superior, Exquisite, Perfect`);
            assert.equal(r.uniform, true);
            assert.equal(r.all.pieces, 3 * r.one.pieces);
        }
    }
    assert.deepEqual(uc.gearTable(gear, 'Helmet').map(r => r.metal),
        ['Copper', 'Iron', 'Silver', 'Gold', 'Cobalt', 'Obsidian', 'Astral', 'Infernal', 'Sylvan', 'Glacial']);
});

test('pieces per step come from upgradeData, bars from the Smithing recipe', () => {
    const helm = uc.gearTable(gear, 'Helmet');
    const body = uc.gearTable(gear, 'Body');
    for (let i = 0; i < 10; i++) {
        const base = D.items.byId[helm[i].baseId];
        const own = base.upgradeData.materials.find(m => String(m.id) === String(base.id));
        assert.equal(helm[i].one.pieces, own.amount, base.name);
        // Same piece count for Body; its recipe decides the bars.
        assert.equal(body[i].one.pieces, helm[i].one.pieces);
        const helmRecipe = D.ingredients.byAction[D.actions.byName[base.name].id];
        const bodyBase = D.items.byId[body[i].baseId];
        const bodyRecipe = D.ingredients.byAction[D.actions.byName[bodyBase.name].id];
        assert.deepEqual(helm[i].one.mats, helmRecipe.map(g => ({ itemId: g.item, amount: g.amount * helm[i].one.pieces })));
        assert.deepEqual(body[i].one.mats, bodyRecipe.map(g => ({ itemId: g.item, amount: g.amount * body[i].one.pieces })));
    }
    // Copper: 50 helmets = 50 Copper Bars; a Copper Body takes 2 bars in its recipe -> 100 bars per step.
    assert.equal(helm[0].one.pieces, 50);
    assert.deepEqual(helm[0].one.mats, [{ itemId: byName('Copper Bar').id, amount: 50 }]);
    assert.deepEqual(body[0].one.mats, [{ itemId: byName('Copper Bar').id, amount: 100 }]);
    assert.deepEqual(body[0].all.mats, [{ itemId: byName('Copper Bar').id, amount: 300 }]);
    assert.equal(helm[9].one.pieces, 15000);
});

test('only Copper base pieces start a chain; higher tiers need the Perfect piece below', () => {
    for (const c of gear) {
        if (c.tier === 1) {
            assert.equal(c.startsChain, true, c.kind);
            assert.deepEqual(c.needs, []);
        } else {
            assert.equal(c.startsChain, false, `${c.metal} ${c.kind}`);
            assert.equal(c.needs.length, 1);
            const need = D.items.byId[c.needs[0].itemId];
            const below = gear.find(x => x.kind === c.kind && x.tier === c.tier - 1);
            assert.equal(need.name, `Perfect ${below.metal} ${c.kind}`);
            assert.equal(c.needs[0].amount, 1);
            // The Perfect piece of the tier below upgrades into this tier's Superior.
            assert.deepEqual(need.upgradeData, D.items.byId[c.baseId].upgradeData);
        }
    }
    // Perfect Glacial is the end of every chain.
    assert.equal(byName('Perfect Glacial Helmet').upgradeData, null);
});

test('chain steps walk Base -> Superior -> Exquisite -> Perfect', () => {
    const c = gear.find(x => x.kind === 'Helmet' && x.tier === 2);
    assert.deepEqual(c.steps.map(s => D.items.byId[s.toId].name),
        ['Superior Iron Helmet', 'Exquisite Iron Helmet', 'Perfect Iron Helmet']);
    assert.deepEqual(c.steps.map(s => s.basePieces), [250, 250, 250]);
    // The item being upgraded (Superior / Exquisite) is not counted as a requirement.
    assert.deepEqual(c.steps[1].needs, []);
});

test('walkGearChain rejects items that are not gear base pieces', () => {
    assert.equal(uc.walkGearChain(D, byName('Savage Looting Tome 1')), null);
    // Synthetic: a step that does not consume the base piece.
    const fake = { items: { byId: { 1: { id: 1, tier: 1, upgradeData: { materials: [{ id: 9, amount: 3 }], item: { id: 2 } } }, 2: { id: 2, tier: 1 } } } };
    assert.equal(uc.walkGearChain(fake, fake.items.byId[1]), null);
});

test('card skills: gear on Smithing and Smelting, tomes on Enchanting', () => {
    const { gearSkills, tomeSkills } = uc.cardSkills(D, gear, tomes);
    assert.deepEqual([...gearSkills].sort(), [skillId('Smithing'), skillId('Smelting')].sort());
    assert.deepEqual([...tomeSkills], [skillId('Enchanting')]);
});

test('tome upgrades: essence per tier, same for every tome', () => {
    assert.equal(tomes.length, 6);
    for (const t of tomes) assert.equal(t.steps.length, 9, t.name);
    const steps = uc.tomeSteps(tomes);
    assert.equal(steps.length, 9);
    assert.deepEqual(steps.map(s => [s.fromTier, s.toTier]), [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10]]);
    for (const s of steps) {
        assert.equal(s.lines.length, 6);
        assert.equal(s.cost.length, 1);
        const ess = D.items.byId[s.cost[0].itemId];
        assert.match(ess.name, /Essence$/);
        // Matches the raw data of one tome line.
        const tome = byName(`Insatiable Power Tome ${s.fromTier}`);
        const m = tome.upgradeData.materials.find(x => String(x.id) !== String(tome.id));
        assert.equal(s.cost[0].amount, m.amount);
        assert.equal(String(s.cost[0].itemId), String(m.id));
    }
    assert.equal(D.items.byId[steps[0].cost[0].itemId].name, 'Topaz Essence');
    assert.equal(steps[0].cost[0].amount, 750);
});

test('current action highlight: piece kind and tier, or the tiers a bar feeds', () => {
    const body = uc.currentHighlight(D, gear, D.actions.byName['Iron Body'].id);
    assert.equal(body.kind, 'Body');
    assert.deepEqual([...body.tiers], [2]);
    const bar = D.actions.list.find(a => a.name === 'Silver Bar' && String(a.skill) === skillId('Smelting'));
    const hl = uc.currentHighlight(D, gear, bar.id);
    assert.equal(hl.kind, null);
    assert.deepEqual([...hl.tiers], [3]);
});
