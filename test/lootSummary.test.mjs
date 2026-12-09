// Loot summary + item value maths.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const ls = await import('../src/features/lootSummary.js');
const iv = await import('../src/features/itemValue.js');

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const items = {
    1: { id: 1, name: 'Pine Log', image: 'items/tree-pine.png', attributes: { SELL_PRICE: 2 } },
    2: { id: 2, name: 'Apple', image: 'items/apple.png', attributes: { SELL_PRICE: 10 } },
    3: { id: 3, name: 'Bound Thing', attributes: { SELL_PRICE: 50, UNTRADEABLE: true } },
    4: { id: 4, name: 'Junk', attributes: {} },
};
const index = {
    byId: items,
    byName: Object.fromEntries(Object.values(items).map(i => [i.name, i])),
    byImage: { 'tree-pine.png': items[1], 'apple.png': items[2] },
};
const T0 = 1_700_000_000_000;
const market = { 1: { price: 5, time: T0 - 3 * 3600_000 }, 3: { price: 999, time: T0 } };
const lookup = id => market[id] || null;

test('item value: market price, NPC fallback, untradeable is NPC only', () => {
    assert.deepEqual(iv.itemValue(items[1], lookup), { price: 5, source: 'market', time: T0 - 3 * 3600_000 });
    assert.deepEqual(iv.itemValue(items[2], lookup), { price: 10, source: 'npc', time: null });
    assert.deepEqual(iv.itemValue(items[3], lookup), { price: 50, source: 'npc', time: null });
    assert.deepEqual(iv.itemValue(items[4], lookup), { price: 0, source: 'none', time: null });
});

test('value of lines and its label', () => {
    const v = iv.valueOfLines([{ itemId: 1, amount: 10 }, { itemId: 2, amount: 3 }, { itemId: 1, amount: 0 }], items, lookup);
    assert.equal(v.total, 10 * 5 + 3 * 10);
    assert.equal(v.market, 1);
    assert.equal(v.npc, 1);
    assert.equal(v.oldest, T0 - 3 * 3600_000);
    assert.equal(iv.sourceLabel(v, T0), 'market + NPC · 3h old');
    assert.equal(iv.sourceLabel(iv.valueOfLines([{ itemId: 2, amount: 1 }], items, lookup), T0), 'NPC');
    assert.equal(iv.sourceLabel(iv.valueOfLines([{ itemId: 1, amount: 1 }], items, lookup), T0 + 60_000 * 5 - 3 * 3600_000), 'market · 5m old');
    assert.equal(iv.sourceLabel(iv.valueOfLines([{ itemId: 4, amount: 1 }], items, lookup), T0), 'no price');
});

test('gold and age formatting', () => {
    assert.equal(iv.formatGold(950), '950');
    assert.equal(iv.formatGold(12345), '12,345');
    assert.equal(iv.formatGold(123456), '123K');
    assert.equal(iv.formatGold(1_234_567), '1.23M');
    assert.equal(iv.formatGold(12_345_678), '12.3M');
    assert.equal(iv.formatGold(2_000_000), '2M');
    assert.equal(iv.formatGold(4.5e9), '4.5B');
    // Integer zeros are kept.
    assert.equal(iv.formatGold(300_000), '300K');
    assert.equal(iv.formatGold(840_000), '840K');
    assert.equal(iv.formatGold(10_000_000), '10M');
    assert.equal(iv.formatGold(200_000_000), '200M');
    assert.equal(iv.formatAge(30_000), 'just now');
    assert.equal(iv.formatAge(2 * 3600_000), '2h old');
});

test('running action from the getUser payload', () => {
    const resp = { version: 'v1.7.1a', time: T0, user: { action: { actionId: 10, skillId: 1, startDate: new Date(T0 - 3723_000).toISOString() } } };
    const r = ls.runningActionOf(resp);
    assert.deepEqual(r, { actionId: '10', skillId: '1', startMs: T0 - 3723_000 });
    assert.equal(ls.matchesAction(r, 1, 10), true);
    assert.equal(ls.matchesAction(r, '1', '10'), true);
    assert.equal(ls.matchesAction(r, 1, 11), false);
    assert.equal(ls.runningActionOf({ user: { action: null } }), null);
    assert.equal(ls.runningActionOf(null), null);
    assert.equal(ls.runningActionOf({ user: { action: { actionId: 1, skillId: 2, startDate: 'x' } } }).startMs, null);
});

test('duration format', () => {
    assert.equal(ls.formatDuration(45_000), '45s');
    assert.equal(ls.formatDuration(252_000), '4m 12s');
    assert.equal(ls.formatDuration(3723_000), '1h 02m');
    assert.equal(ls.formatDuration((2 * 86400 + 3 * 3600) * 1000), '2d 03h');
    assert.equal(ls.formatDuration(-1), '—');
});

test('Loot card rows -> item amounts (name, then image fallback)', () => {
    const loot = ls.parseLootRows([
        { name: 'Pine Log', image: '/assets/items/tree-pine.png', amountText: '1,234' },
        { name: '', image: '/assets/items/apple.png', amountText: '12' },
        { name: 'Unknown', image: '/assets/items/nope.png', amountText: '5' },
        { name: 'Pine Log', amountText: '1.5K' },
    ], index);
    assert.deepEqual(loot, { 1: 1234 + 1500, 2: 12 });
});

test('expected loot: chance x expected amount x actions/hour x hours, counted drops only', () => {
    const drops = [
        { item: 1, chance: 0.95, amount: 1, avg: 1, type: null },
        { item: 2, chance: 0.05, amount: 3, avg: 2, type: null },
        { item: 2, chance: 0.5, amount: 1, avg: 1, type: 'FAILED' },
        { item: 3, chance: 0, amount: 1, avg: 1, type: 'RARE' },
        { item: 4, chance: 1e-4, amount: 1, avg: 1, type: 'UNIQUE' },
    ];
    const out = ls.expectedLoot(drops, 1000, 1.5);
    assert.equal(out.length, 2);
    near(out.find(x => x.itemId === 1).amount, 0.95 * 1000 * 1.5);
    near(out.find(x => x.itemId === 2).amount, 0.05 * 2 * 1000 * 1.5);
    assert.deepEqual(ls.expectedLoot(drops, 0, 1), []);
    assert.deepEqual(ls.expectedLoot(drops, 1000, 0), []);
});

test('actions/hour: game Estimates, then estimator for this action, then base speed', () => {
    const action = { id: 10, speed: 4 };
    assert.deepEqual(ls.pickActionsPerHour({ stored: { aph: 900 }, estimation: { skillId: 1, actionId: 10, actionsPerHour: 800 }, action, skillId: 1, actionId: 10 }),
        { value: 900, source: 'game Estimates' });
    assert.deepEqual(ls.pickActionsPerHour({ stored: null, estimation: { skillId: 1, actionId: 10, actionsPerHour: 800 }, action, skillId: 1, actionId: 10 }),
        { value: 800, source: 'estimator' });
    // Estimator numbers for another action are ignored.
    const base = ls.pickActionsPerHour({ stored: null, estimation: { skillId: 1, actionId: 11, actionsPerHour: 800 }, action, skillId: 1, actionId: 10 });
    assert.equal(base.source, 'base speed');
    near(base.value, 3600 / 4.1);
    assert.deepEqual(ls.pickActionsPerHour({ action: {}, skillId: 1, actionId: 10 }), { value: 0, source: null });
});

test('loot summary: collected and expected values', () => {
    const drops = [{ item: 1, chance: 1, amount: 1, avg: 1, type: null }, { item: 2, chance: 0.1, amount: 1, avg: 1, type: null }];
    const s = ls.lootSummary({ loot: { 1: 100, 2: 5 }, drops, actionsPerHour: 100, hours: 2, itemsById: items, lookup });
    assert.equal(s.collected.total, 100 * 5 + 5 * 10);
    near(s.expected.total, 200 * 5 + 20 * 10);
    assert.equal(iv.sourceLabel(s.expected, T0), 'market + NPC · 3h old');
    assert.equal(ls.lootSummary({ loot: {}, drops, actionsPerHour: 100, hours: 0, itemsById: items, lookup }).expected, null);
});

test('running action from the game\'s startAction / stopAction answers', () => {
    const start = new Date(T0 - 60_000).toISOString();
    const cap = { endpoint: 'startAction', method: 'POST', status: 200, at: T0, body: { action: { actionId: 10, skillId: 1, startDate: start }, challenge: null } };
    assert.deepEqual(ls.actionFromCapture(cap), { actionId: '10', skillId: '1', startMs: T0 - 60_000, at: T0 });
    assert.equal(ls.actionFromCapture({ endpoint: 'stopAction', method: 'POST', status: 200, body: {} }), null);
    assert.equal(ls.actionFromCapture({ ...cap, status: 400 }), undefined);
    assert.equal(ls.actionFromCapture({ ...cap, method: 'GET' }), undefined);
    assert.equal(ls.actionFromCapture({ endpoint: 'getMarketItems', method: 'POST', status: 200, body: {} }), undefined);
});

test('newest of startAction answer and cached player data wins', () => {
    const live = { actionId: '10', skillId: '1', startMs: T0 - 1000, at: T0 };
    const cached = { user: { action: { actionId: 20, skillId: 2, startDate: T0 - 9999 } } };
    assert.equal(ls.pickRunning(live, cached, T0 - 5000), live);
    assert.equal(ls.pickRunning(live, cached, T0 + 5000).actionId, '20');
    assert.equal(ls.pickRunning(null, cached, 0).actionId, '20');
    assert.equal(ls.pickRunning(live, null, 0), live);
    assert.equal(ls.pickRunning(null, null, 0), null);
});

test('loot-roll chance: double loot / yield / multi craft, Bountiful Harvest for gathering only', () => {
    // Ranged with +49.28 % Double Ranged Loot Chance: drops x 1.4928.
    const drops = [{ item: 1, chance: 0.5, amount: 1, avg: 2, type: null }];
    near(ls.expectedLoot(drops, 100, 1, 49.28)[0].amount, 0.5 * 2 * 100 * 1.4928);
    near(ls.expectedLoot(drops, 100, 1)[0].amount, 100);
    // Above 100 % the step runs twice for sure plus the rest: still 1 + x/100.
    near(ls.expectedLoot(drops, 100, 1, 125)[0].amount, 225);
    const s = ls.lootSummary({ loot: {}, drops: [{ item: 1, chance: 1, amount: 1, avg: 1, type: null }], actionsPerHour: 100, hours: 1, lootChance: 50, itemsById: items, lookup });
    near(s.expected.total, 150 * 5);

    assert.equal(ls.lootRollChance({ chances: null, skillId: 14 }), null);
    assert.equal(ls.lootRollChance({ chances: { combatLoot: 49.28, gatherYield: 0, multiCraft: 0 }, skillId: 14, harvest: 6 }), 49.28);
    assert.equal(ls.lootRollChance({ chances: { combatLoot: 0, gatherYield: 20, multiCraft: 0 }, skillId: 1, harvest: 6 }), 26);
    assert.equal(ls.lootRollChance({ chances: { combatLoot: 0, gatherYield: 0, multiCraft: 15 }, skillId: 3, harvest: 6 }), 15);

    const tomes = { 9: { id: 9, stats: { harvestChance: 3 } } };
    assert.equal(ls.harvestChance({ equipment: { 251: { id: 9 } } }, tomes), 3);
    assert.equal(ls.harvestChance({ equipment: { 251: { id: 9 } }, masteries: { passives: { 10: { level: 1 } } } }, tomes), 6);
    assert.equal(ls.harvestChance({ equipment: {} }, tomes), 0);

    assert.equal(ls.parseStatsChance([{ name: 'Accuracy', value: '90%' }, { name: 'Double Ranged Loot Chance', value: '+49.28%' }]), 49.28);
    assert.equal(ls.parseStatsChance([{ name: 'Double Mining Yield Chance', value: '+12%' }]), 12);
    assert.equal(ls.parseStatsChance([{ name: 'Smithing Multi Craft Chance', value: '+7.5%' }]), 7.5);
    assert.equal(ls.parseStatsChance([{ name: 'Ranged XP', value: '+170.68%' }]), null);
});
