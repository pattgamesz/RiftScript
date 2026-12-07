// Market filters against public/data/game.json (game client v1.7.3).
// The game's listing search keeps only the first 250 rows, matching each listing with
// (item.searchName || item.name).match(new RegExp(search, "gi")). So every filter's search
// pattern must reach every item of the filter, or those items can never show up.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { buildGameData } = await import('../src/game/gameDataAdapter.js');
const { data } = await import('../src/game/data.js');
const mf = await import('../src/features/marketFilter.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
Object.assign(data, buildGameData(raw));
data.ready = true;

const tradeable = data.items.list.filter(i => !raw.items[i.id]?.untradeable);
const gameSearch = (pattern) => new Set(tradeable
    .filter(i => { try { return (i.searchName || i.name).match(new RegExp(pattern, 'gi')); } catch { return false; } })
    .map(i => i.id));
const byTech = (t) => data.items.list.find(i => i.technicalName === t);

test('search names come through the game data', () => {
    assert.equal(byTech('Ruby').searchName, 'Ruby Gem');
    assert.equal(byTech('Peony').searchName, 'Peony Flower');
});

test('Food and the tributes type the game\'s own sort command (v1.7.3), quests the exact name', () => {
    assert.equal(mf.searchPatternFor({ type: 'Food' }), '/health');
    assert.equal(mf.searchPatternFor({ tribute: 'Forest' }), '/forest');
    assert.equal(mf.searchPatternFor({ tribute: 'Mountain' }), '/mountain');
    assert.equal(mf.searchPatternFor({ tribute: 'Ocean' }), '/ocean');
    assert.equal(mf.searchPatternFor({ type: 'None' }), null);
    const apple = byTech('Apple');
    assert.equal(mf.searchPatternFor({ quest: { itemId: apple.id } }), '^Apple Fruit$');
});

test('the tribute lists match the game: 98 Forest, 210 Mountain, 76 Ocean items', () => {
    const count = region => data.items.list.filter(i => mf.isTributeItem(region, i)).length;
    assert.deepEqual([count('Forest'), count('Mountain'), count('Ocean')], [98, 210, 76]);
});

test('newest tiers are in the filters', () => {
    assert.ok(mf.isTributeItem('Mountain', byTech('GlacialBody')));
    assert.ok(mf.isTributeItem('Forest', byTech('ElderwoodLog')));
    assert.ok(mf.isTributeItem('Ocean', byTech('EliteKey130')));
    assert.ok(mf.isTributeItem('Ocean', byTech('FaestoneEssence')));
});

test('fruit is searched as "<name> Fruit" since v1.7.2a, and quest searches still find it', () => {
    assert.equal(byTech('Apple').searchName, 'Apple Fruit');
    const apple = byTech('Apple');
    assert.deepEqual([...gameSearch(mf.exactNamesPattern([apple]))], [apple.id]);
});

test('the types the game sorts itself are left to it; saved ones become its commands', () => {
    assert.deepEqual(mf.FILTER_TYPES, ['Food']);
    assert.equal(mf.filterValuator({ type: 'Charcoal' }), null);
    assert.ok(mf.filterValuator({ type: 'Food' }), 'Food keeps its whole-market best list');
    const out = mf.migrateSavedFilters([
        { key: 'type:Charcoal:0', type: 'Charcoal', amount: 0 },
        { key: 'type:Charcoal:5', type: 'Charcoal', amount: 5 },
        { key: 'type:Metal Parts:0', type: 'Metal Parts', amount: 0 },
        { key: 'type:Food:3', type: 'Food', amount: 3 },
        { key: 'tribute:Forest:0', tribute: 'Forest', amount: 0 },
        { key: 'tribute:Ocean:10', tribute: 'Ocean', amount: 10 },
        { key: 'search:ruby', search: 'ruby' },
    ]);
    assert.deepEqual(out.map(f => f.key), ['search:/charcoal', 'search:/parts', 'search:/health', 'search:/forest', 'search:/ocean', 'search:ruby']);
    assert.deepEqual(mf.migrateSavedFilters(null), []);
});
