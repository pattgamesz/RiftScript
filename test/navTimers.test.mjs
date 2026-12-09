// Menu timers + attunement / automation maths (game client v1.7.1a). Uses public/data/game.json for the tables.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGameData } from '../src/game/gameDataAdapter.js';
import { levelToExp } from '../src/core/util.js';

const M = await import('../src/features/attunementMath.js');
const A = await import('../src/features/attunementData.js');
const N = await import('../src/features/navTimers.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const NOW = Date.parse('2026-11-19T12:00:00Z');
const iso = ms => new Date(ms).toISOString();

test('trigger chance: 2 % + upgrade levels x effect (Defense 0.04)', () => {
    const forest = A.slotDefs(D).find(s => s.id === '1');
    assert.deepEqual(forest.attunements.sort(), ['1', '12', '15', '16', '6', '7'].sort());
    assert.equal(A.slotChance(D, {}, forest), 2);
    near(A.slotChance(D, { attunements: { upgrades: { 1: 5, 16: 3, 2: 9 } } }, forest), 2 + 5 * 0.12 + 3 * 0.04);
    // Attunement Effect mastery passive: upgrades x1.5, base stays 2 %.
    near(A.slotChance(D, { attunements: { upgrades: { 1: 5, 16: 3 } }, masteries: { passives: { 19: { level: 1 } } } }, forest), 2 + (5 * 0.12 + 3 * 0.04) * 1.5);
});

test('attuned crafts: chance x (1 + efficiency) held seconds, one craft per tier + 1 seconds', () => {
    near(M.attunedCraftsPerHour(2, 1, 0), 36);
    near(M.attunedCraftsPerHour(2, 1, 50), 54);
    near(M.attunedCraftsPerHour(3, 8, 0), 12);
    assert.equal(M.secondsPerAttunedCraft(9), 10);
    near(M.baseEfficiency(40, 3), 13);
});

test('affordable crafts and run-out time', () => {
    assert.deepEqual(M.affordableCrafts(100, 3, [{ key: 'a', amount: 2, have: 10 }]), { crafts: 5, limit: 'a' });
    assert.deepEqual(M.affordableCrafts(10, 3, [{ key: 'a', amount: 2, have: 10 }]), { crafts: 3, limit: 'tribute' });
    assert.deepEqual(M.affordableCrafts(0, 0, []), { crafts: Infinity, limit: null });
    assert.equal(M.runoutSeconds(36, 36), 3600);
    assert.equal(M.runoutSeconds(Infinity, 36), Infinity);
    assert.equal(M.runoutSeconds(5, 0), Infinity);
});

test('tribute table covers every action a slot can attune', () => {
    let n = 0;
    for (const s of raw.attunementSlots) for (const a of Object.values(s.attunements)) for (const { id } of a.actions) {
        const act = D.actions.byId[id];
        assert.ok(act, `action ${id}`);
        assert.ok(M.TRIBUTE_COST[act.technicalName] > 0, `tribute of ${act.technicalName}`);
        n++;
    }
    assert.ok(n > 300);
    assert.equal(M.TRIBUTE_COST.PineTree, 1);
    assert.equal(M.TRIBUTE_COST.CopperBar, 2);
    assert.equal(M.TRIBUTE_COST.GlacialBody, 60);
});

test('attuned craft cost and yield: main drop, materials and currencies', () => {
    const pine = A.attunedCost(D, 10);
    assert.equal(pine.tribute, 1);
    assert.equal(pine.tier, 1);
    assert.equal(pine.yieldItem, 10); // Pine Log, not the 5 % second drop
    assert.deepEqual(pine.needs, []);
    const bar = A.attunedCost(D, 30);
    assert.equal(bar.yieldItem, 40);
    const charcoal = bar.needs.find(n => n.field === 'charcoal');
    assert.ok(charcoal && charcoal.amount === 1);
    assert.ok(bar.needs.find(n => n.itemId === 20 && n.field === null));
});

test('shards: points - spentPoints, next passive level costs level + 1', () => {
    const user = { stats: { attunements: { 1: { points: 5, spentPoints: 2 } } }, attunements: { passives: { 1: { 1: 3, 2: 12, 3: 0 } } } };
    assert.equal(M.shardsOf(user, '1'), 3);
    assert.deepEqual(M.affordablePassive(user, '1'), { type: '3', name: 'Efficiency', level: 0, cost: 1, shards: 3 });
    assert.equal(M.affordablePassive({ stats: { attunements: { 1: { points: 0 } } } }, '1'), null);
});

test('automation: ticks = round(speed x 2 / (1 + 0.2 (L-1) x 1.5?)), a craft every ticks + 1 loops at 2 loops/s', () => {
    assert.equal(M.automationTicks(60, 1), 120);
    assert.equal(M.automationSecondsPerCraft(60, 1), 60.5);
    assert.equal(M.automationSecondsPerCraft(60, 6), 30.5);
    assert.equal(M.automationSecondsPerCraft(60, 6, true), 24.5);
    const rec = { amount: 10, items: { 20: { id: '20', amount: 6 } }, charcoal: 4 };
    assert.equal(M.automationBatch(rec, { materials: [{ id: '20', amount: 1 }] }), 6);
    assert.equal(M.automationBatch(rec, { materials: [{ id: '20', amount: 1 }], charcoal: 1 }), 4);
    assert.equal(M.automationBatch({ amount: 3 }, {}), 3);
    assert.equal(M.automationEnd({ startDate: iso(NOW) }, 60.5, 4), NOW + 242_000);
});

test('house timer: idle structures first, then runs to claim, then the run closest to finishing', () => {
    const run7 = { structureId: '7', automationId: '10', startDate: iso(NOW - 100_000), amount: 10, items: { 20: { id: '20', amount: 10 } }, charcoal: 10 };
    const per = M.automationSecondsPerCraft(D.actions.byId['conv-10'].speed, 1);
    // Only the Smelter is built and running -> countdown.
    const t = N.houseTimer(D, { home: { 7: { level: 1 } }, automations: { 7: run7 } }, NOW);
    assert.equal(t.end, NOW - 100_000 + 10 * per * 1000);
    assert.match(t.title, /Copper Bar x10/);
    // Kiln built but nothing running -> Idle, even while the Smelter runs; speed structures don't count.
    const idle = N.houseTimer(D, { home: { 1: { level: 3 }, 7: { level: 1 }, 10: { level: 1 } }, automations: { 7: run7 } }, NOW);
    assert.equal(idle.ready, true);
    assert.equal(idle.text, 'Idle');
    assert.match(idle.title, /Kiln.*idle/);
    assert.match(idle.title, /Copper Bar x10/);
    const two = N.houseTimer(D, { home: { 7: { level: 1 }, 10: { level: 1 } } }, NOW);
    assert.equal(two.text, '2 idle');
    // Finished run -> Claim.
    const done = N.houseTimer(D, { home: { 7: { level: 1 } }, automations: { 7: run7 } }, NOW + 1e9);
    assert.equal(done.ready, true);
    assert.equal(done.text, 'Claim');
    assert.equal(N.houseTimer(D, {}, NOW), null);
    assert.equal(N.houseTimer(D, { home: { 1: { level: 5 } } }, NOW), null);
});

test('timer view: whole hours (rounded down) when asked, minutes under an hour', () => {
    const at = s => ({ end: NOW + s * 1000 });
    assert.equal(N.timerView(at(23 * 3600 + 3 * 60), NOW).text, '23h 03m');
    assert.equal(N.timerView(at(23 * 3600 + 59 * 60), NOW, 0, true).text, '23h');
    assert.equal(N.timerView(at(28 * 3600 + 10), NOW, 0, true).text, '28h');
    assert.equal(N.timerView(at(45 * 60), NOW, 0, true).text, '45:00');
    assert.equal(N.timerView({ end: null, ready: true, text: 'Idle' }, NOW, 0, true).text, 'Idle');
});

test('attunement timer: earliest slot to run out while an action runs, else shards', () => {
    const user = {
        action: { skillId: '1', actionId: '10' },
        skills: { 1: { exp: levelToExp(40) } },
        equipment: {},
        tributes: { 1: 72 },
        attunements: { slots: { 1: { id: '1', actionId: '10' } } },
    };
    const eff = A.currentEfficiency(D, user);
    assert.equal(eff.value, 10);
    const perHour = M.attunedCraftsPerHour(2, 1, 10);
    near(perHour, 39.6);
    const t = N.attunementTimer(D, user, NOW, NOW);
    near(t.end, NOW + 72 / perHour * 3600 * 1000, 1e-3);
    assert.match(t.title, /Forest Slot: runs out of tribute/);
    // Counted down from when the data was taken.
    const later = N.attunementTimer(D, user, NOW - 600_000, NOW);
    near(later.end, t.end - 600_000, 1e-3);
    // No action -> no countdown; shards affordable -> "Shards".
    const idle = { ...user, action: null, stats: { attunements: { 3: { points: 1 } } } };
    assert.equal(N.attunementTimer(D, idle, NOW, NOW).text, 'Shards');
    assert.equal(N.attunementTimer(D, { ...user, action: null }, NOW, NOW), null);
    // A stopped slot is not counted.
    const stopped = { ...user, attunements: { slots: { 1: { id: '1', actionId: '10', stop: true } } } };
    assert.equal(N.attunementTimer(D, stopped, NOW, NOW), null);
});

test('adventure and guild timers only show future ends', () => {
    assert.equal(N.adventureTimer({ adventure: { event: { endAt: iso(NOW + 5000) } } }, NOW).end, NOW + 5000);
    assert.equal(N.adventureTimer({ adventure: { event: { endAt: iso(NOW - 5000) } } }, NOW), null);
    const g = N.guildTimer({ guild: { event: { endDate: iso(NOW + 9000) }, trial: { endDate: iso(NOW + 4000) } } }, NOW);
    assert.equal(g.end, NOW + 4000);
    assert.equal(g.title, 'Guild trial ends');
    assert.equal(N.guildTimer({}, NOW), null);
});

test('timer view: countdown text, red below the warn threshold, green when ready', () => {
    assert.deepEqual(N.timerView({ end: NOW + 3725_000, title: 'x' }, NOW, 0), { text: '1h 02m', cls: '', title: 'x' });
    assert.equal(N.timerView({ end: NOW + 3725_000 }, NOW, 2).cls, 'rs-warn');
    assert.equal(N.timerView({ end: NOW + 3725_000 }, NOW, 1).cls, '');
    assert.equal(N.timerView({ end: NOW - 1 }, NOW, 0).text, 'Done');
    assert.equal(N.timerView({ ready: true, text: 'Shards' }, NOW).cls, 'rs-ready');
    assert.equal(N.timerView(null, NOW), null);
    assert.equal(M.formatCountdown(65), '1:05');
    assert.equal(M.formatCountdown(2 * 86400 + 4 * 3600 + 5), '2d 4h');
});

test('player data shape and snapshot time', () => {
    const u = { skills: {} };
    assert.equal(A.userOf({ version: 'v', user: u, time: 'x' }), u);
    assert.equal(A.userOf(u), u);
    assert.equal(A.userOf(null), null);
    assert.equal(A.snapshotTime({ time: iso(NOW - 1000) }, NOW), NOW - 1000);
    assert.equal(A.snapshotTime({ time: iso(NOW + 3600_000) }, NOW, 7), 7);
    assert.equal(A.snapshotTime({}, NOW, 7), 7);
});
