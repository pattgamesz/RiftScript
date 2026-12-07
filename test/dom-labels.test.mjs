// Label / selector logic checked against the texts the game client v1.7.1a renders.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { modeFromNavText } = await import('../src/game/mode.js');
const { classifyEstimateRow, isTotalSkillXpRow } = await import('../src/game/reader.js');
const { parseListingTotal, lowestSellPrices, isOwnRow, isPerUnitCost } = await import('../src/game/marketReader.js');
const { MIN_LABELS } = await import('../src/features/marketPriceButtons.js');
const { findInsatiableTomeLevel, MAX_LEVEL } = await import('../src/features/tomeDetector.js');
const { pickToken, needsReread } = await import('../src/core/auth.js');
const { isRetryable } = await import('../src/core/request.js');
const { isTributeItem } = await import('../src/features/marketFilter.js');

test('mode from the nav character row', () => {
    assert.equal(modeFromNavText('Single-player'), 'singleplayer');
    assert.equal(modeFromNavText(' Multiplayer '), 'multiplayer');
    // No solo character: the row offers "Add Character" → multiplayer.
    assert.equal(modeFromNavText(' Add Character '), 'multiplayer');
    // Both flags render both texts; isSolo (single) names the active one.
    assert.equal(modeFromNavText('Single-playerMultiplayer'), 'singleplayer');
    assert.equal(modeFromNavText('Singleplayer'), 'singleplayer');
    assert.equal(modeFromNavText(''), null);
    assert.equal(modeFromNavText('Inventory'), null);
});

test('Estimates rows map to fields', () => {
    assert.equal(classifyEstimateRow('XP', '12,345 / hour'), 'xpPerHour');
    assert.equal(classifyEstimateRow('Woodcutting XP', '12,345 / hour'), 'xpPerHour');
    assert.equal(classifyEstimateRow('One-handed XP', '1.2K / hour'), 'xpPerHour');
    assert.equal(classifyEstimateRow('Total XP', '13,000 / hour'), 'totalXpPerHour');
    assert.equal(classifyEstimateRow('Actions', '878 / hour'), 'actionsPerHour');
    assert.equal(classifyEstimateRow('Monsters', '120 / hour'), 'actionsPerHour');
    assert.equal(classifyEstimateRow('Food', '45 / hour'), 'foodPerHour');
    assert.equal(classifyEstimateRow('Keys', '3 / hour'), 'keysPerHour');
    assert.equal(classifyEstimateRow('Revive Counter', '2'), null);
    assert.equal(classifyEstimateRow('Mastery', '1,000 / 24M'), null);
    // Stats tab rows never count as per-hour figures.
    assert.equal(classifyEstimateRow('Woodcutting XP', '+12%'), null);
});

test('Stats "Total <Skill> XP" vs Estimates "Total XP"', () => {
    assert.equal(isTotalSkillXpRow('Total Woodcutting XP', '1,234,567 XP'), true);
    assert.equal(isTotalSkillXpRow('Total One-handed XP', '12,000,000 XP'), true);
    assert.equal(isTotalSkillXpRow('Total XP', '13,000 / hour'), false);
    assert.equal(isTotalSkillXpRow('Total Woodcutting XP', '13,000 / hour'), false);
});

test('market listing total from the .count line', () => {
    assert.equal(parseListingTotal('1,234 Listings'), 1234);
    assert.equal(parseListingTotal('250 Listings'), 250);
    assert.equal(parseListingTotal('1.2K Listings'), 1200);
    assert.equal(parseListingTotal(''), null);
});

test('own rows: .name.primary on Buy/Orders, every row on Listings', () => {
    const row = primary => ({ find: sel => ({ length: sel === '.name.primary' && primary ? 1 : 0 }) });
    assert.equal(isOwnRow(row(true), 'SELL'), true);
    assert.equal(isOwnRow(row(false), 'SELL'), false);
    assert.equal(isOwnRow(row(false), 'BUY'), false);
    assert.equal(isOwnRow(row(false), 'OWN'), true);
});

test('lowest sell price per item ignores orders', () => {
    const p = lowestSellPrices([
        { item: 1, type: 'SELL', price: 50, amount: 3 },
        { item: 1, type: 'SELL', price: 40, amount: 1 },
        { item: 1, type: 'BUY', price: 10, amount: 9 },
        { item: 2, type: 'BUY', price: 99, amount: 1 },
    ]);
    assert.deepEqual(p, { 1: 40 });
});

test('price-button labels cover sell and order modals', () => {
    assert.ok(MIN_LABELS.includes('Current Min Price'));
    assert.ok(MIN_LABELS.includes('Min & Current Max Price'));
});

test('Insatiable tome tier from equipment slot 254, up to 10', () => {
    const items = {
        900: { id: 900, name: 'Insatiable Power Tome 10' },
        901: { id: 901, name: 'Insatiable Power Tome 9' },
        5: { id: 5, name: 'Bountiful Harvest Tome 8' },
    };
    assert.equal(MAX_LEVEL, 10);
    assert.equal(findInsatiableTomeLevel({ user: { equipment: { 254: { id: 900 } } } }, items), 10);
    assert.equal(findInsatiableTomeLevel({ user: { equipment: { 254: { id: '901' } } } }, items), 9);
    assert.equal(findInsatiableTomeLevel({ user: { equipment: { 251: { id: 5 } } } }, items), 0);
    assert.equal(findInsatiableTomeLevel({ user: {} }, items), null);
});

test('auth token: freshest entry, re-read near expiry', () => {
    const best = pickToken([
        { value: { stsTokenManager: { accessToken: 'old', expirationTime: 1000 } } },
        { value: { stsTokenManager: { accessToken: 'new', expirationTime: 5000 } } },
        { value: {} },
    ]);
    assert.deepEqual(best, { token: 'new', exp: 5000 });
    const now = 1_000_000;
    assert.equal(needsReread(now + 60 * 60_000, now), false);
    assert.equal(needsReread(now + 60_000, now), true);
    assert.equal(needsReread(now - 1, now), true);
    assert.equal(needsReread(0, now), false);
});

test('no retries on final 4xx answers', () => {
    assert.equal(isRetryable({ status: 401 }), false);
    assert.equal(isRetryable({ status: 404 }), false);
    assert.equal(isRetryable({ status: 429 }), true);
    assert.equal(isRetryable({ status: 503 }), true);
    assert.equal(isRetryable(new Error('network')), true);
});

test('tribute regions include tier 9–10 items', () => {
    assert.equal(isTributeItem('Forest', { technicalName: 'ElderwoodLog', name: 'Elderwood Log' }), true);
    assert.equal(isTributeItem('Forest', { technicalName: 'PotionMix', name: 'Potion Mix' }), false);
    assert.equal(isTributeItem('Mountain', { technicalName: 'GlacialBody', name: 'Glacial Body' }), true);
    assert.equal(isTributeItem('Ocean', { technicalName: 'RawDragonfish', name: 'Raw Dragonfish' }), true);
    assert.equal(isTributeItem('Ocean', { technicalName: 'EliteKey130', name: 'Elite Key 130' }), true);
    // Name fallback when the data has no technicalName.
    assert.equal(isTributeItem('Forest', { name: 'Cosmos' }), true);
    assert.equal(isTributeItem('Forest', { name: 'Potion Mix' }), false);
    assert.equal(isTributeItem('Mountain', { name: 'Sylvan Bar' }), true);
});

test('market cost cell: per-unit views (game /charcoal, /health, /forest) are not read as a price', () => {
    assert.equal(isPerUnitCost('12.5 / Use'), true);
    assert.equal(isPerUnitCost(' 0.85  / HP'), true);
    assert.equal(isPerUnitCost('3.1 / Trib'), true);
    assert.equal(isPerUnitCost('1,234'), false);
    assert.equal(isPerUnitCost(''), false);
});
