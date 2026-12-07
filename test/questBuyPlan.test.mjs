// Guild quest buy plan: cheapest listings first until the quest amount is covered.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { buyPlan, stepKey } = await import('../src/features/questBuyPlan.js');

const L = (item, price, amount, seller, type = 'SELL', extra = {}) => ({ item, price, amount, seller, type, ...extra });

test('buys the cheapest listings first until the need is covered', () => {
    const p = buyPlan([
        L(10, 30, 500, 'C'), L(10, 25, 200, 'A'), L(10, 26, 400, 'B'), L(11, 1, 9999, 'X'),
    ], { itemId: 10, needed: 500 });
    assert.deepEqual(p.steps.map(s => [s.seller, s.take, s.price]), [['A', 200, 25], ['B', 300, 26]]);
    assert.equal(p.bought, 500);
    assert.equal(p.cost, 200 * 25 + 300 * 26);
    assert.equal(p.short, 0);
    assert.equal(p.cheapest, 25);
    assert.equal(p.sellers, 3);
});

test('orders, own listings and empty rows are left out; ties take the bigger listing first', () => {
    const p = buyPlan([
        L(10, 20, 100, 'Me'), L(10, 21, 100, 'x', 'SELL', { isOwn: true }), L(10, 22, 100, 'O', 'BUY'),
        L(10, 0, 100, 'Free'), L(10, 23, 0, 'Empty'), L(10, 24, 50, 'Small'), L(10, 24, 80, 'Big'),
    ], { itemId: '10', needed: 100, ownName: 'me' });
    assert.deepEqual(p.steps.map(s => [s.seller, s.take]), [['Big', 80], ['Small', 20]]);
});

test('reports what the market cannot cover', () => {
    const p = buyPlan([L(10, 5, 30, 'A')], { itemId: 10, needed: 100 });
    assert.equal(p.bought, 30);
    assert.equal(p.short, 70);
    const none = buyPlan([], { itemId: 10, needed: 5 });
    assert.equal(none.steps.length, 0);
    assert.equal(none.cheapest, null);
    assert.equal(buyPlan([L(10, 5, 30, 'A')], { itemId: 10, needed: 0 }).steps.length, 0);
});

test('step keys match rows regardless of seller case, and rows without a seller', () => {
    assert.equal(stepKey('Renchons', 118, 11572), stepKey('renchons', 118, 11572));
    assert.equal(stepKey(null, 5, 1), stepKey(undefined, 5, 1));
});
