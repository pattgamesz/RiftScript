// Pure estimator maths.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const est = await import('../src/features/estimator.js');
const { BUFF_SECONDS } = await import('../src/features/consumables.js');

test('fallback action time includes the extra 100 ms tick', () => {
    assert.equal(est.secondsPerAction(4), 4.1);
    assert.equal(est.secondsPerAction(6), 6.1);
    assert.ok(Math.abs(est.fallbackActionsPerHour(4) - 3600 / 4.1) < 1e-9);
    assert.equal(est.fallbackActionsPerHour(0), 0);
});

test('tier countdown runs to 130', () => {
    assert.equal(est.hasNextTier(99), true);
    assert.equal(est.hasNextTier(100), true);
    assert.equal(est.hasNextTier(129), true);
    assert.equal(est.hasNextTier(130), false);
});

test('drops per hour use the expected amount', () => {
    // 5 % chance, roll 1..3 → 2 per hit; 1000 actions/h → 100/h.
    assert.equal(est.dropPerHour({ chance: 0.05, amount: 3, avg: 2 }, 1000), 100);
    // Without avg the (N+1)/2 mean is used, never the max.
    assert.equal(est.dropPerHour({ chance: 1, amount: 3 }, 10), 20);
    assert.equal(est.dropPerHour({ chance: 1, amount: 1, avg: 1 }, 10), 10);
});

test('which drop types count as produced', () => {
    assert.equal(est.isCountedDrop({ type: null }), true);
    assert.equal(est.isCountedDrop({ type: 'GUARANTEED' }), true);
    assert.equal(est.isCountedDrop({ type: 'CONVERSION' }), true);
    for (const t of ['FAILED', 'RARE', 'UNIQUE', 'MONSTER']) {
        assert.equal(est.isCountedDrop({ type: t }), false, t);
    }
});

test('item value: market lowest, else NPC price, never the min-price floor', () => {
    const item = { id: 7, attributes: { SELL_PRICE: 10, MIN_MARKET_PRICE: 40 } };
    assert.deepEqual(est.valueOf(item, () => null), { price: 10, source: 'npc' });
    assert.deepEqual(est.valueOf(item, () => ({ price: 55, time: 1 })), { price: 55, source: 'market' });
    const untradeable = { id: 8, attributes: { SELL_PRICE: 3, UNTRADEABLE: true } };
    assert.deepEqual(est.valueOf(untradeable, () => ({ price: 99 })), { price: 3, source: 'npc' });
    assert.deepEqual(est.valueOf({ id: 9, attributes: {} }, () => null), { price: 0, source: 'none' });
});

test('potions, sigils and brews: 180 s each → 20 per hour', () => {
    assert.equal(BUFF_SECONDS, 180);
    assert.equal(3600 / BUFF_SECONDS, 20);
});
