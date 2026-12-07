// node --test   (or: node --test test/data.test.mjs)
// Game data file + adapter + expedition calc. Uses public/data/game.json (written by tools/extract-game-data.mjs).
// Set RIFTSCRIPT_BUNDLE=/path/to/main.<hash>.js to also re-run the extractor against a client bundle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGameData, flattenDropTable, avgRolled } from '../src/game/gameDataAdapter.js';

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const dropsOf = (aid, type = null) => (D.drops.byAction[aid] || []).filter(d => d.type === type);
const itemByName = n => { const i = D.items.byName[n]; assert.ok(i, `item ${n} missing`); return i; };

test('extracted file: meta and table counts', () => {
    const m = raw._meta;
    assert.match(m.clientVersion, /^v\d+\.\d+\.\d+\w*$/);
    assert.ok(m.extractedAt && m.mainUrl);
    const min = { items: 1270, actions: 470, recipes: 130, monsters: 78, skills: 17, pets: 41, petPassives: 24, expeditions: 10, expeditionDrops: 10, structures: 12 };
    for (const [k, n] of Object.entries(min)) assert.ok(m.counts[k] >= n, `${k}: ${m.counts[k]} < ${n}`);
    for (const [k, n] of Object.entries(m.counts)) assert.ok(n > 0, `${k} empty`);
    assert.equal(D.meta, raw._meta);
    assert.ok(JSON.stringify(raw).length < 1.5 * 1024 * 1024, 'game.json should stay < 1.5 MB (localStorage cache)');
});

test('extractor re-run against a client bundle (RIFTSCRIPT_BUNDLE)', { skip: !process.env.RIFTSCRIPT_BUNDLE }, async () => {
    const { extractGameData } = await import('../tools/extract-game-data.mjs');
    const out = extractGameData(readFileSync(process.env.RIFTSCRIPT_BUNDLE, 'utf8'));
    assert.equal(out._meta.clientVersion, raw._meta.clientVersion);
    assert.deepEqual(out._meta.counts, raw._meta.counts);
});

test('cumulative chances become per-drop probabilities (Pine Tree: 95 % log, 5 % apple)', () => {
    const pine = D.actions.byName['Pine Tree'];
    assert.equal(pine.id, 10);
    assert.equal(pine.type, 'ACTIVITY');
    const ds = dropsOf(pine.id);
    near(ds.find(d => d.item === itemByName('Pine Log').id).chance, 0.95);
    near(ds.find(d => d.item === itemByName('Apple').id).chance, 0.05);
    near(ds.reduce((s, d) => s + d.chance, 0), 1);
});

test('amount keeps N, avg = (N+1)/2 for rolled drops', () => {
    assert.equal(avgRolled(1), 1);
    assert.equal(avgRolled(8), 4.5);
    const flat = flattenDropTable([{ id: '1', chance: 600, amount: 4 }, { id: '2', chance: 1000 }]);
    assert.deepEqual(flat.map(d => [d.item, d.chance, d.amount, d.avg]), [[1, 0.6, 4, 2.5], [2, 0.4, 1, 1]]);
});

test('nested fight tables multiply out and sum to 1', () => {
    const frog = D.actions.byId[300];
    assert.equal(frog.name, 'Red Frog');
    const ds = dropsOf(300);
    near(ds.reduce((s, d) => s + d.chance, 0), 1);
    // Coins 800/1000, then the gather group 990-800 = 19 %, inside it Pine Log 166/1000.
    near(ds.find(d => d.item === 1).chance, 0.8);
    near(ds.find(d => d.item === itemByName('Pine Log').id).chance, 0.19 * 0.166);
    // Last group (1 %) is a 50/50 table.
    const g = raw.actions.find(a => a.id === '300').drops[2].drops;
    near(ds.find(d => d.item === +g[0].id).chance, 0.005);
    assert.ok(ds.every(d => d.item != null && d.avg >= 1));
    const bone = dropsOf(300, 'GUARANTEED');
    assert.equal(bone.length, 1);
    assert.equal(bone[0].chance, 1);
    assert.equal(bone[0].avg, bone[0].amount);
    assert.ok(dropsOf(300, 'RARE').length === 0 || dropsOf(300, 'RARE').every(d => d.chance === 0));
});

test('every action drop table sums to <= 1', () => {
    for (const [aid, list] of Object.entries(D.drops.byAction)) {
        const sum = list.filter(d => d.type === null).reduce((s, d) => s + d.chance, 0);
        assert.ok(sum <= 1 + 1e-9, `action ${aid}: ${sum}`);
    }
});

test('fight actions link to monsters with live stats', () => {
    const fights = D.actions.list.filter(a => a.monsterId != null);
    assert.ok(fights.length > 100);
    for (const a of fights) {
        assert.ok(a.monster, `action ${a.id} has no monster`);
        assert.equal(a.monster.id, a.monsterId);
        assert.equal(D.monsters.byId[a.monster], a.monster, 'byId[action.monster] still resolves');
        assert.equal(typeof a.level, 'number');
        assert.ok(a.name);
    }
    const types = t => fights.filter(a => a.type === t).length;
    assert.equal(types('ELITE'), D.monsters.list.filter(m => m.isElite).length);
    assert.ok(types('MONSTER') >= 30 && types('OUTSKIRTS') >= 50);
    const golem = D.actions.list.find(a => a.type === 'ELITE' && a.name === 'Golem');
    assert.equal(golem.level, 115);
    assert.equal(golem.region, 'forest');
    assert.ok(golem.monster.isElite && golem.monster.health > 0 && golem.monster.damage > 0 && golem.monster.armourPenetration > 0);
    assert.equal(golem.monster.attack, golem.monster.damage);
    for (const r of ['forest', 'mountain', 'ocean']) assert.ok(fights.some(a => a.type === 'MONSTER' && a.region === r));
    assert.ok(D.actions.list.filter(a => a.type === 'ACTIVITY').every(a => !a.monster));
});

test('tier 9-10 content present', () => {
    for (const n of ['Shadowbark Log', 'Elderwood Log', 'Sylvan Bar', 'Glacial Bar', 'Raw Marlin', 'Raw Dragonfish',
        'Insatiable Power Tome 9', 'Insatiable Power Tome 10', 'Mega Gather XP Potion', 'Ultimate Gather XP Potion',
        'Mega Power Sigil', 'Ultimate Power Sigil']) itemByName(n);
    assert.ok(D.actions.byName['Shadowbark Tree'] && D.actions.byName['Elderwood Tree']);
    const glacial = itemByName('Glacial Bar');
    assert.ok(D.drops.list.some(d => d.item === glacial.id && typeof d.action === 'number'), 'a smelting action makes Glacial Bar');
    assert.ok(itemByName('Insatiable Power Tome 10').attributes.SELL_PRICE >= 0);
});

test('items: prices, market floor, durations', () => {
    const shrimp = itemByName('Cooked Shrimp');
    assert.equal(shrimp.attributes.HEAL, 20);
    assert.equal(shrimp.attributes.MIN_MARKET_PRICE, Math.round(0.8 * 20));
    assert.equal(itemByName('Basic Power Sigil').attributes.DURATION, 180);
    assert.equal(itemByName('Pine Log').attributes.MIN_MARKET_PRICE, Math.ceil(2 * itemByName('Pine Log').attributes.SELL_PRICE));
    assert.equal(itemByName('Coins').technicalName, 'Coin');
});

test('ingredients: charcoal stays a synthetic per-action ingredient', () => {
    const copper = D.actions.list.find(a => a.name === 'Copper Bar' && a.type === 'ACTIVITY');
    const ings = D.ingredients.byAction[copper.id];
    assert.ok(ings.some(i => i.item === itemByName('Charcoal').id && i.amount === 1));
    assert.ok(ings.some(i => i.item === itemByName('Copper Ore').id));
});

test('conversions keep the manual yield in amount', () => {
    const pineConv = D.actions.list.find(a => a.type === 'CONVERSION' && a.name === 'Pine Log');
    const d = D.drops.byAction[pineConv.id][0];
    assert.equal(d.item, itemByName('Charcoal').id);
    assert.equal(d.amountAutomation, 2);
    assert.equal(d.amount, 1);
    assert.equal(D.ingredients.byAction[pineConv.id][0].item, itemByName('Pine Log').id);
});

test('skills keep string types', () => {
    assert.equal(D.skills.byId[1].type, 'Gathering');
    assert.equal(D.skills.byId[6].type, 'Combat');
    assert.equal(D.skills.byName['Smelting'].type, 'Crafting');
});

test('pets, passives and expeditions (incl. tiers 9-10)', () => {
    const pet = D.pets.byId[10];
    assert.equal(pet.name, 'Ghostab');
    assert.equal(pet.power, 150);
    assert.deepEqual([pet.abilityName1, pet.abilityValue1], ['ore', 2]);
    assert.equal(D.pets.byId[50].family, 'Darkwing'); // Blancor evolves from Darkwing
    assert.ok(D.pets.byImage['ghostab.gif']);
    const p = D.petPassives.byId[10];
    assert.deepEqual([p.name, p.statName, p.statValue], ['Melee Block 1', 'meleeDefense', 2]);

    assert.equal(D.expeditions.list.length, 10);
    const e9 = D.expeditions.byTier[9], e10 = D.expeditions.byTier[10];
    assert.equal(e9.name, 'Emberveil Thicket');
    assert.equal(e10.name, 'Skyreach Pinnacle');
    assert.deepEqual([e10.id, e10.power, e10.exp, e10.food, e10.abilityCap], [130, 1197, 4205, 184, 3]);
    assert.deepEqual(D.expeditions.list.map(x => x.abilityCap), [1, 1, 1, 2, 2, 3, 3, 3, 3, 3]);
    assert.equal(D.items.byId[D.expeditions.byTier[1].eggItemId].name, 'Small Egg');
    assert.equal(D.items.byId[e10.eggItemId].name, 'Large Egg');
    const wood1 = D.expeditionDrops.byExpedition[1].filter(d => d.type === 'wood');
    near(wood1.reduce((s, d) => s + d.amount, 0), 33.75);
    assert.ok(D.expeditionDrops.byExpedition[130].length >= 8);
});

test('expedition calc: ability cap, loot, eggs, rotation week', async () => {
    const { data } = await import('../src/game/data.js');
    const calc = await import('../src/features/expeditionCalc.js');
    Object.assign(data, D, { ready: true });

    // A tier-3 pet with 3 fish counts round(3 * 1/3) = 1 point on expedition 1 and full 3 points from expedition 70.
    const team = [{ stats: { abilities: { fish: 3 }, petTier: 3 } }, { stats: { abilities: { fish: 1, wood: 1 }, petTier: 1 } }];
    assert.equal(calc.teamAbilityPoints(team, D.expeditions.byId[1]).fish, 2);
    assert.equal(calc.teamAbilityPoints(team, D.expeditions.byId[40]).fish, 3);
    assert.equal(calc.teamAbilityPoints(team, D.expeditions.byId[70]).fish, 4);

    // Three tier-3 level-100 pets with perfect bonuses (stat = (200 - 10 + 50) / 100 * 100 + 10 = 250).
    const pets = [119, 120, 121].map((species, i) => ({
        location: 'team', species, exp: 12_000_000, name: `p${i}`,
        apiStats: { health: 100, attack: 100, defense: 100, passives: [] },
    }));
    const r = calc.getExpeditionResults(pets);
    assert.equal(r.ready, true);
    assert.equal(r.totalStats.health, 750);
    assert.equal(r.tiers.length, 10);
    const t1 = r.tiers[0];
    assert.equal(t1.chance, 100);
    assert.equal(t1.exp, 957);
    near(t1.egg.chance, 1 / 8);
    assert.equal(t1.food.amount, 48);
    const t10 = r.tiers[9];
    near(t10.chance, 100 * 2250 / (3 * 1197), 1e-6);
    // Loot = lootFactor * ratio * points * chance.
    const pts = t10.points;
    for (const d of t10.drops) {
        const src = D.expeditionDrops.byExpedition[130].find(x => x.item === d.itemId && x.type === d.type);
        near(d.amount, src.amount * pts[d.type] * t10.chance / 100, 1e-9);
    }

    // date-fns getWeek(weekStartsOn: 1): 1 Jan 2026 (Thu) is week 1, 29 Dec 2025 too, 5 Jan 2026 is week 2.
    assert.equal(calc.gameWeek(new Date(Date.UTC(2026, 0, 1))), 1);
    assert.equal(calc.gameWeek(new Date(Date.UTC(2025, 11, 29))), 1);
    assert.equal(calc.gameWeek(new Date(Date.UTC(2026, 0, 5))), 2);
});
