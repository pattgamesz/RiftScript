// Attunement panel maths: per-slot day report and its coin value (game client v1.7.1a). Uses public/data/game.json.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGameData } from '../src/game/gameDataAdapter.js';

const A = await import('../src/features/attunementData.js');
const P = await import('../src/features/attunementPanel.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const mountain = A.slotDefs(D).find(s => s.id === '2');

const user = {
    tributes: { 2: 1000 },
    charcoal: 30,
    inventory: { 20: { id: '20', amount: 50 } },
    attunements: { slots: { 2: { id: '3', actionId: '30' } }, upgrades: { 3: 10 } },
};

test('slot report: chance, crafts per day, needs, first limit and yield', () => {
    const r = A.slotReport(D, user, mountain, { efficiency: 0, hours: 24 });
    near(r.chance, 2 + 10 * 0.12);
    assert.equal(r.running, true);
    assert.equal(r.skillId, 3); // Smelting Attunement
    assert.equal(r.tier, 1);
    near(r.craftsPerHour, 3600 * 0.032 / 2);
    near(r.craftsPerDay, r.craftsPerHour * 24);
    near(r.tributePerDay, 2 * r.craftsPerDay);
    const ore = r.needs.find(n => n.itemId === 20);
    near(ore.perDay, r.craftsPerDay);
    assert.equal(ore.have, 50);
    // 1000 tribute / 2 = 500 crafts, 50 ore, 30 charcoal -> charcoal stops it first.
    assert.equal(r.crafts, 30);
    assert.equal(r.limit, 'charcoal');
    near(r.runoutSeconds, 30 / r.craftsPerHour * 3600);
    assert.equal(r.yieldItem, 40);
    near(r.yieldPerDay, r.craftsPerDay);
});

test('locked, empty and stopped slots', () => {
    const forest = A.slotDefs(D).find(s => s.id === '1');
    assert.equal(A.slotReport(D, user, forest).unlocked, false);
    const empty = A.slotReport(D, { attunements: { slots: { 1: {} } } }, forest);
    assert.equal(empty.unlocked, true);
    assert.equal(empty.empty, true);
    const stopped = A.slotReport(D, { attunements: { slots: { 2: { id: '3', actionId: '30', stop: true } } } }, mountain);
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.running, false);
});

test('item value: market price first, NPC price as fallback', () => {
    const items = { byId: { 40: { attributes: { SELL_PRICE: 7 } } } };
    assert.deepEqual(P.itemValue(40, { market: () => ({ price: 12, time: 5 }), items }), { price: 12, source: 'market', time: 5 });
    assert.deepEqual(P.itemValue(40, { market: () => null, items }), { price: 7, source: 'npc', time: null });
    assert.deepEqual(P.itemValue(41, { market: () => null, items }), { price: 0, source: null, time: null });
    assert.equal(P.ageLabel(Date.now() - 3 * 3600_000), '3h ago');
    assert.equal(P.ageLabel(Date.now() - 5 * 60_000), '5m ago');
});

test('day value: loot - materials - tribute (1 tribute = 1 coin)', () => {
    const r = A.slotReport(D, user, mountain, { efficiency: 0, hours: 24 });
    const prices = { 40: 10, 20: 3, [D.items.byName.Charcoal.id]: 1 };
    const v = P.slotDayValue(r, id => ({ price: prices[id] || 0 }));
    near(v.yield, 10 * r.craftsPerDay);
    near(v.materials, 4 * r.craftsPerDay);
    near(v.tribute, 2 * r.craftsPerDay);
    near(v.net, 4 * r.craftsPerDay);
    assert.equal(P.slotDayValue({}, () => ({ price: 0 })), null);
});

test('number format', () => {
    assert.equal(P.fmt(1234567), '1.23M');
    assert.equal(P.fmt(12345), '12.3K');
    assert.equal(P.fmt(345.6), '346');
    assert.equal(P.fmt(1.5), '1.5');
    assert.equal(P.fmt(0), '0');
});
