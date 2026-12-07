// node --test test/progress-value.test.mjs
// Pure maths of the mastery %, trait % and inventory value overlays.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGameData } from '../src/game/gameDataAdapter.js';
import {
    itemsPerTier, masteryProgress, tierItemsFor, priceLabel, MASTERY_TIER_ITEMS, MASTERY_EXP, MASTERY_COST,
} from '../src/features/masteryProgress.js';
import { traitExpForLevel, traitLevelOfExp, traitProgress, TRAIT_MAX_LEVEL } from '../src/features/traitProgress.js';
import { inventoryValue, sellHint } from '../src/features/inventoryValue.js';
import { shortNumber, formatAge, floorPercent, bestKnownPrice } from '../src/features/pageOverlayKit.js';

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// ─── Mastery ──────────────────────────────────────────────

test('mastery: items per tier by skill type (client calcMasteryItems)', () => {
    assert.equal(itemsPerTier('Gathering', 1, 1), 30_000);
    assert.equal(itemsPerTier('Gathering', 1, 8), 240_000);
    assert.equal(itemsPerTier('Crafting', 3, 4), 60_000);
    assert.equal(itemsPerTier('Combat', 6, 2), 50_000);
    assert.equal(itemsPerTier('Misc', 15, 3), 75_000); // Taming
    const total = type => [1, 2, 3, 4, 5, 6, 7, 8].reduce((s, t) => s + itemsPerTier(type, 1, t), 0);
    assert.equal(total('Gathering'), 1_080_000);
    assert.equal(total('Crafting'), 540_000);
    assert.equal(total('Combat'), 900_000);
});

test('mastery: tier table covers all 17 skills, items exist with matching tiers', () => {
    assert.equal(Object.keys(MASTERY_TIER_ITEMS).length, 17);
    for (const s of D.skills.list) {
        const items = tierItemsFor(s.id, D);
        assert.equal(items.length, 8, s.name);
        items.forEach((x, i) => {
            assert.ok(D.items.byId[x.id], `${s.name} item ${x.id}`);
            assert.equal(x.tier, i + 1, `${s.name} ${D.items.byId[x.id].name}`);
        });
    }
    assert.equal(D.items.byId[MASTERY_TIER_ITEMS[1][0]].name, 'Pine Log');
});

test('mastery: complete skill and zero progress', () => {
    const tierItems = tierItemsFor(1, D);
    const done = masteryProgress({ skillId: 1, skillType: 'Gathering', tierItems, user: { masteries: { skills: { 1: { complete: true } } } } });
    assert.equal(done.complete, true);
    const zero = masteryProgress({ skillId: 1, skillType: 'Gathering', tierItems, user: {}, itemsById: D.items.byId });
    assert.equal(zero.complete, false);
    assert.equal(zero.percent, 0);
    assert.equal(zero.parts.length, 10);
    assert.equal(zero.missing.length, 8);
});

test('mastery: percent is the mean of 10 capped fractions', () => {
    const tierItems = tierItemsFor(1, D);
    const user = {
        skills: { 1: { exp: MASTERY_EXP * 2 } },          // capped at 1
        coins: MASTERY_COST / 2,                          // 0.5
        masteries: { skills: { 1: { items: { 10: 30_000, 11: 30_000 } } } }, // tier 1 full, tier 2 half
    };
    const r = masteryProgress({ skillId: 1, skillType: 'Gathering', tierItems, user, itemsById: D.items.byId });
    near(r.percent, 100 * (1 + 0.5 + 1 + 0.5) / 10);
    assert.equal(r.missing.find(x => x.id === 10), undefined);
    assert.equal(r.missing.find(x => x.id === 11).left, 30_000);
});

test('mastery: buy cost subtracts the bag and labels market / NPC', () => {
    const tierItems = tierItemsFor(1, D).slice(0, 2); // Pine (30k), Spruce (60k)
    const itemsById = D.items.byId;
    const user = { inventory: { 10: { id: 10, amount: 10_000 } }, masteries: { skills: { 1: { items: { 10: 5_000 } } } } };
    const T = 1_700_000_000_000;
    const priceOf = item => item.id === 10 ? { price: 3, source: 'market', time: T } : { price: 1, source: 'npc', time: 0 };
    const r = masteryProgress({ skillId: 1, skillType: 'Gathering', tierItems, user, itemsById, priceOf });
    const pine = r.missing.find(x => x.id === 10);
    assert.equal(pine.left, 25_000);
    assert.equal(pine.toBuy, 15_000);
    assert.equal(r.buyCost, 15_000 * 3 + 60_000 * 1);
    assert.deepEqual(r.sources, { market: 1, npc: 1, none: 0 });
    assert.equal(r.marketTime, T);
    assert.equal(priceLabel(r.sources, r.marketTime, T + 3 * 3600e3), 'market 3h + NPC');
    // Everything missing is in the bag: nothing to buy, nothing priced.
    const bag = { inventory: { 10: { amount: 1e6 }, 11: { amount: 1e6 } } };
    const r2 = masteryProgress({ skillId: 1, skillType: 'Gathering', tierItems, user: bag, itemsById, priceOf });
    assert.equal(r2.buyCost, 0);
    assert.deepEqual(r2.sources, { market: 0, npc: 0, none: 0 });
});

test('mastery: string keys from the API payload work', () => {
    const tierItems = tierItemsFor(4, D);
    const user = { skills: { '4': { exp: 12e6 } }, masteries: { skills: { '4': { items: { '202': 15_000 } } } } };
    const r = masteryProgress({ skillId: 4, skillType: 'Crafting', tierItems, user, itemsById: D.items.byId });
    near(r.percent, 100 * (0.5 + 0 + 1) / 10);
});

// ─── Traits ───────────────────────────────────────────────

test('traits: exp curve matches the client and is the inverse of the level function', () => {
    assert.equal(traitExpForLevel(1), 0);
    assert.equal(traitExpForLevel(100), 12_000_000);
    assert.equal(traitExpForLevel(115), 40_812_335);
    assert.equal(traitExpForLevel(130), 138_803_896);
    assert.equal(traitLevelOfExp(0), 1);
    for (let L = 2; L <= 130; L++) {
        const x = traitExpForLevel(L);
        assert.equal(traitLevelOfExp(x), L, `level ${L} at ${x}`);
        assert.equal(traitLevelOfExp(x - 1), L - 1, `below level ${L}`);
    }
});

test('traits: progress to next level (client calcLevelProgress)', () => {
    const lo = traitExpForLevel(37), hi = traitExpForLevel(38);
    const p = traitProgress(lo + (hi - lo) / 4 + 0.7);
    assert.equal(p.level, 37);
    assert.equal(p.max, false);
    assert.equal(p.percent, Math.floor((Math.floor(lo + (hi - lo) / 4 + 0.7) - lo) / (hi - lo) * 1e4) / 100);
    assert.ok(p.percent >= 25 && p.percent < 25.01);
    assert.equal(p.expToNext, hi - Math.floor(lo + (hi - lo) / 4 + 0.7));
    assert.deepEqual(traitProgress(0), { level: 1, max: false, percent: 0, expInto: 0, expSpan: traitExpForLevel(2), expToNext: traitExpForLevel(2) });
    assert.equal(traitProgress(traitExpForLevel(130) * 10).level, TRAIT_MAX_LEVEL);
    assert.equal(traitProgress(traitExpForLevel(130)).max, true);
    assert.equal(traitProgress(traitExpForLevel(130) - 1).level, 129);
});

// ─── Inventory ────────────────────────────────────────────

test('inventory: sell hint at 2x', () => {
    assert.equal(sellHint(10, 20), 'market');
    assert.equal(sellHint(10, 19.9), null);
    assert.equal(sellHint(20, 10), 'npc');
    assert.equal(sellHint(10, null), null);
    assert.equal(sellHint(null, 5), 'market');
});

const ITEMS = {
    1: { id: 1, name: 'Coins', type: 4, attributes: { SELL_PRICE: 1, UNTRADEABLE: true } },
    10: { id: 10, name: 'Pine Log', type: 1, attributes: { SELL_PRICE: 1 } },
    20: { id: 20, name: 'Copper Ore', type: 1, attributes: { SELL_PRICE: 2 } },
    100: { id: 100, name: 'Sword', type: 2, attributes: { SELL_PRICE: 500 } },
    1041: { id: 1041, name: 'Contract', type: 1, attributes: { SELL_PRICE: 2, UNTRADEABLE: true } },
};
const USER = {
    coins: 1_000,
    inventory: {
        10: { id: 10, amount: 100 },
        20: { id: 20, amount: 50 },
        100: { id: 100, amount: 1 },
        1041: { id: 1041, amount: 10 },
        999: { id: 999, amount: 5 },
        1: { id: 1, amount: 77 },
    },
};
const MARKET = { 10: { price: 5, time: 111 }, 100: { price: 100, time: 222 }, 1041: { price: 99, time: 1 } };

test('inventory: NPC-only totals, groups and sort', () => {
    const v = inventoryValue(USER, { itemsById: ITEMS, marketPriceOf: id => MARKET[id] || null, useMarket: false });
    assert.equal(v.coins, 1_000); // coins field wins; the Coins stack is not counted twice
    assert.equal(v.npcTotal, 100 + 100 + 500 + 20);
    assert.equal(v.marketTotal, v.npcTotal);
    assert.equal(v.bestTotal, v.npcTotal);
    assert.equal(v.unknown, 1);
    assert.deepEqual(v.groups.map(g => g.name), ['Equipment', 'Materials']);
    const mats = v.groups[1];
    assert.deepEqual(mats.items.map(i => i.id), [20, 10, 1041]); // 100 / 100 (tie: by name) / 20
    assert.ok(mats.items.every(i => i.hint === null && i.marketUnit === null));
});

test('inventory: market values, hints and best-of totals', () => {
    const v = inventoryValue(USER, { itemsById: ITEMS, marketPriceOf: id => MARKET[id] || null, useMarket: true });
    const byId = Object.fromEntries(v.groups.flatMap(g => g.items).map(i => [i.id, i]));
    assert.equal(byId[10].marketValue, 500);
    assert.equal(byId[10].hint, 'market');
    assert.equal(byId[100].hint, 'npc');
    assert.equal(byId[20].marketUnit, null);           // no listing: NPC fallback
    assert.equal(byId[1041].marketUnit, null);         // untradeable: never a market price
    assert.equal(v.marketTotal, 500 + 100 + 100 + 20); // pine@market, ore@npc, sword@market, contract@npc
    assert.equal(v.bestTotal, 500 + 100 + 500 + 20);
    assert.equal(v.marketPriced, 2);
    assert.equal(v.marketTime, 111);
    assert.equal(v.groups[0].name, 'Materials');        // sorted by best total now (620 > 500)
    assert.equal(v.groups[0].items[0].id, 10);
});

test('inventory: coins from the bag when the payload has no coins field', () => {
    const v = inventoryValue({ inventory: { 1: { id: 1, amount: 77 } } }, { itemsById: ITEMS });
    assert.equal(v.coins, 77);
    assert.equal(v.groups.length, 0);
});

// ─── Shared helpers ───────────────────────────────────────

test('helpers: short numbers, ages, floored percent, price choice', () => {
    assert.equal(shortNumber(999), '999');
    assert.equal(shortNumber(1234), '1.23K');
    assert.equal(shortNumber(12_345_678), '12.3M');
    assert.equal(shortNumber(150_000_000), '150M');
    assert.equal(shortNumber(2e9), '2B');
    assert.equal(formatAge(1000, 1000 + 30e3), 'just now');
    assert.equal(formatAge(1000, 1000 + 5 * 60e3), '5m');
    assert.equal(formatAge(1000, 1000 + 26 * 3600e3), '1d');
    assert.equal(floorPercent(99.96, 1), 99.9);
    const item = { id: 5, attributes: { SELL_PRICE: 4 } };
    assert.deepEqual(bestKnownPrice(item, () => ({ price: 9, time: 3 })), { price: 9, source: 'market', time: 3 });
    assert.deepEqual(bestKnownPrice(item, () => null), { price: 4, source: 'npc', time: 0 });
    assert.deepEqual(bestKnownPrice({ ...item, attributes: { SELL_PRICE: 4, UNTRADEABLE: true } }, () => ({ price: 9 })), { price: 4, source: 'npc', time: 0 });
    assert.equal(bestKnownPrice({ id: 6, attributes: {} }, () => null), null);
});
