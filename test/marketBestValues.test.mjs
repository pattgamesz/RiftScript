// Whole-market best values: ranks every captured sell listing by the same
// per-unit measure the market filters use, against public/data/game.json.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { buildGameData } = await import('../src/game/gameDataAdapter.js');
const { data } = await import('../src/game/data.js');
const mf = await import('../src/features/marketFilter.js');
const bv = await import('../src/features/marketBestValues.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
Object.assign(data, buildGameData(raw));
data.ready = true;

const byTech = (t) => data.items.list.find(i => i.technicalName === t);
const sell = (tech, price, amount = 100, seller = 'Someone') => ({ item: byTech(tech).id, price, amount, type: 'SELL', seller });
const order = (tech, price, amount = 100, seller = 'Buyer') => ({ item: byTech(tech).id, price, amount, type: 'BUY', seller });
const rank = (filter, listings, opts = {}) =>
    bv.rankBestValues(listings, { valuator: mf.filterValuator(filter), itemsById: data.items.byId, ...opts });
const names = (res) => res.rows.map(r => r.item.name);

test('food ranks by gold per HP', () => {
    const shrimp = byTech('CookedShrimp');
    const heal = shrimp.attributes.HEAL;
    assert.ok(heal > 0);
    const res = rank({ type: 'Food' }, [sell('CookedShrimp', heal * 2), sell('PineLog', 1)]);
    assert.deepEqual(names(res), ['Cooked Shrimp']);
    assert.equal(res.rows[0].value, 2);
});

test('tribute ranking: listing price ÷ item value, only accepted items', () => {
    const ore = byTech('CopperOre');       // value 2
    const body = byTech('GlacialBody');    // value 240
    const res = rank({ tribute: 'Mountain' }, [
        sell('CopperOre', ore.attributes.SELL_PRICE * 1.5),
        sell('GlacialBody', body.attributes.SELL_PRICE * 1.25),
        sell('PineLog', 1),                // Forest, not Mountain
        sell('Ruby', 1),                   // gems are not a Mountain tribute
    ]);
    assert.deepEqual(names(res), ['Glacial Body', 'Copper Ore']);
    assert.equal(res.rows[0].value, 1.25);
    assert.equal(res.rows[1].value, 1.5);

    const forest = rank({ tribute: 'Forest' }, [sell('PineLog', 4), sell('CopperOre', 1)]);
    assert.deepEqual(names(forest), ['Pine Log']);
    assert.equal(forest.rows[0].value, 2);
});

test("the player's own listings are skipped (any case)", () => {
    const listings = [
        sell('CookedCod', 10, 100, 'Patt'),
        sell('CookedCod', 20, 100, 'patt '),
        sell('CookedShrimp', 50, 100, 'Other'),
    ];
    assert.deepEqual(names(rank({ type: 'Food' }, listings, { ownName: 'Patt' })), ['Cooked Shrimp']);
    assert.equal(rank({ type: 'Food' }, listings).rows[0].listing.seller, 'Patt');
});

test('buy orders, empty and free listings are ignored', () => {
    const res = rank({ type: 'Food' }, [
        order('CookedCod', 1),
        sell('CookedCod', 2, 0),
        sell('CookedCod', 0, 50),
        sell('CookedShrimp', 70),
    ]);
    assert.deepEqual(names(res), ['Cooked Shrimp']);
    assert.equal(res.matched, 1);
});

test('ties: larger listing first, then lower price, then name / seller', () => {
    // Cooked Shrimp heals 20, Cooked Cod 40: all rows are 4 g/HP.
    const res = rank({ type: 'Food' }, [
        sell('CookedShrimp', 80, 10, 'A'),   // small
        sell('CookedCod', 160, 50, 'B'),     // big, pricier
        sell('CookedShrimp', 80, 50, 'Z'),   // big, cheaper
        sell('CookedShrimp', 80, 50, 'C'),   // same as above, other seller
        sell('CookedCod', 160, 1, 'D'),      // tiny
    ]);
    assert.deepEqual(
        res.rows.map(r => `${r.item.name}/${r.listing.seller}`),
        ['Cooked Shrimp/C', 'Cooked Shrimp/Z', 'Cooked Cod/B', 'Cooked Shrimp/A', 'Cooked Cod/D'],
    );
});

test('top 10 only, matched counts them all', () => {
    const listings = Array.from({ length: 25 }, (_, i) => sell('CookedShrimp', 100 - i, 1, `S${i}`));
    const res = rank({ type: 'Food' }, listings);
    assert.equal(res.rows.length, 10);
    assert.equal(res.matched, 25);
    assert.equal(res.rows[0].listing.price, 76);
    assert.equal(res.rows[9].listing.price, 85);
});

test('every type and tribute has a valuator; None has none', () => {
    for (const type of mf.FILTER_TYPES) assert.ok(mf.filterValuator({ type }), type);
    for (const tribute of mf.TRIBUTE_REGIONS) assert.ok(mf.filterValuator({ tribute }), tribute);
    assert.equal(mf.filterValuator({ type: 'None' }), null);
    assert.equal(mf.filterValuator(null), null);
    assert.deepEqual(rank({ type: 'None' }, [sell('PineLog', 1)]), { rows: [], matched: 0 });
});

test('cheapest per filter in one call', () => {
    const entries = [
        { key: 'type:Food', valuator: mf.filterValuator({ type: 'Food' }) },
        { key: 'tribute:Mountain', valuator: mf.filterValuator({ tribute: 'Mountain' }) },
        { key: 'tribute:Forest', valuator: mf.filterValuator({ tribute: 'Forest' }) },
    ];
    const out = bv.cheapestPerValuator(
        [sell('CookedShrimp', 60), sell('CookedCod', 100), sell('CopperOre', 4)],
        entries, { itemsById: data.items.byId },
    );
    assert.equal(out['type:Food'].item.name, 'Cooked Cod');
    assert.equal(out['tribute:Mountain'].item.name, 'Copper Ore');
    assert.equal(out['tribute:Forest'], undefined);
});

test('a picked entry searches exactly that item (search name when it has one)', () => {
    const pattern = mf.exactNamesPattern([byTech('Ruby')]);
    assert.equal(pattern, '^Ruby Gem$');
    assert.ok(new RegExp(pattern, 'gi').test('Ruby Gem'));
    assert.ok(!new RegExp(pattern, 'gi').test('Ruby Essence'));
});

test('data age text', () => {
    const now = 1_000_000_000;
    assert.equal(bv.formatDataAge(now - 10_000, now), 'just now');
    assert.equal(bv.formatDataAge(now - 3 * 60_000, now), '3 min ago');
    assert.equal(bv.formatDataAge(now - 2 * 3600_000, now), '2 h ago');
    assert.equal(bv.formatDataAge(0, now), '');
});
