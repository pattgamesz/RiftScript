// Daily / weekly checklist rows against the game client v1.7.3 rules.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { levelToExp } from '../src/core/util.js';

const C = await import('../src/features/checklist.js');

const T = s => Date.parse(s);
const H = 3600_000;
// Thursday 2026-11-19 12:00 UTC: daily reset 2026-11-20 00:00, weekly reset Mon 2026-11-23 00:00.
const NOW = T('2026-11-19T12:00:00Z');
const DAILY = T('2026-11-20T00:00:00Z');
const WEEKLY = T('2026-11-23T00:00:00Z');
const iso = ms => new Date(ms).toISOString();

// A player past every unlock (Adventure: total XP of level 25, Challenges: one skill at 25), Exploring 45.
const player = (extra = {}) => ({ skills: { 1: { exp: levelToExp(30) }, 17: { exp: levelToExp(45) } }, ...extra });
const fresh = { now: NOW, captured: NOW - 10 * 60_000 };
const keys = rows => rows.map(r => r.key);

test('daily reset: midnight UTC; server stamp used when ahead and plausible', () => {
    assert.equal(C.nextDailyReset(NOW), DAILY);
    assert.equal(C.nextDailyReset(T('2026-11-19T00:00:00Z')), DAILY);
    assert.equal(C.nextDailyReset(T('2026-12-31T23:59:59Z')), T('2027-01-01T00:00:00Z'));
    assert.equal(C.dailyResetFor('2026-11-19T23:59:59.999Z', NOW), T('2026-11-19T23:59:59.999Z'));
    assert.equal(C.dailyResetFor('2026-11-18T23:59:59.999Z', NOW), DAILY); // yesterday's
    assert.equal(C.dailyResetFor('2026-11-25T00:00:00.000Z', NOW), DAILY); // implausible
    assert.equal(C.dailyResetFor(undefined, NOW), DAILY);
});

test('stale: older than 12 h or unknown capture time', () => {
    assert.equal(C.isStale(NOW - 11 * H, NOW), false);
    assert.equal(C.isStale(NOW - 13 * H, NOW), true);
    assert.equal(C.isStale(0, NOW), true);
    assert.equal(C.isStale(undefined, NOW), true);
    assert.equal(C.buildChecklist(player(), { now: NOW, captured: NOW - 13 * H }).stale, true);
    assert.equal(C.buildChecklist(player(), fresh).stale, false);
});

test('daily quests: 5 per day, claimable while fewer than 5 claimed, new list after quests.reset', () => {
    const reset = '2026-11-19T23:59:59.999Z';
    const q = (complete, actions) => ({ quests: { reset, complete, actions } });
    const open = { 1: { complete: false, amount: { current: 3, required: 10 } } };
    const done = { 2: { complete: false, amount: { current: 10, required: 10 } } };
    const claimed = { 3: { complete: true, amount: { current: 10, required: 10 } } };

    let r = C.dailyQuestRow(player(q(2, { ...open, ...claimed })), NOW);
    assert.equal(r.status, 'open');
    assert.equal(r.text, '2 / 5');
    assert.equal(r.reset, T(reset));

    r = C.dailyQuestRow(player(q(2, { ...open, ...done })), NOW);
    assert.equal(r.status, 'ready');
    assert.equal(r.text, '1 to claim');

    // 5 claimed: nothing more can be claimed today
    r = C.dailyQuestRow(player(q(5, { ...done })), NOW);
    assert.equal(r.status, 'done');
    assert.equal(r.text, '5 / 5');

    // no quests yet, or yesterday's list
    assert.equal(C.dailyQuestRow(player(), NOW).text, 'New quests');
    assert.equal(C.dailyQuestRow(player({ quests: { reset: '2026-11-18T23:59:59.999Z', complete: 5, actions: {} } }), NOW).text, 'New quests');
});

test('guild quests: only in a guild, from a guild answer of today', () => {
    const user = player({ guild: { displayName: 'G' } });
    const guild = {
        quests: {
            reset: '2026-11-19T23:59:59.999Z',
            actions: { 1: { current: 5, required: 5 }, 2: { current: 1, required: 5 }, 3: { current: 0, required: 9 } },
        },
    };
    assert.equal(C.guildQuestRow(player(), guild, NOW - H, NOW), null);
    assert.equal(C.guildQuestRow({ ...user, isSolo: true }, guild, NOW - H, NOW), null);
    let r = C.guildQuestRow(user, guild, NOW - H, NOW);
    assert.equal(r.status, 'open');
    assert.equal(r.text, '2 open');
    // captured before today's reset (yesterday 20:00) -> not trusted
    r = C.guildQuestRow(user, guild, T('2026-11-18T20:00:00Z'), NOW);
    assert.equal(r.status, 'info');
    // nothing captured
    assert.equal(C.guildQuestRow(user, null, 0, NOW).status, 'info');
    // all complete
    const all = { quests: { reset: guild.quests.reset, actions: { 1: { current: 5, required: 5 } } } };
    assert.equal(C.guildQuestRow(user, all, NOW - H, NOW).status, 'done');
});

test('map creation: 3 + Exploring level / 20 per day, counted while now < createResetAt', () => {
    const reset = iso(DAILY);
    assert.deepEqual(C.mapCreations(player({ adventure: { createResetAt: reset, createAmount: 2 } }), NOW), { used: 2, max: 5, left: 3 });
    assert.deepEqual(C.mapCreations(player({ adventure: { createResetAt: '2026-11-19T00:00:00Z', createAmount: 5 } }), NOW), { used: 0, max: 5, left: 5 });
    const r = C.mapCreateRow(player({ adventure: { createResetAt: reset, createAmount: 5 } }), NOW);
    assert.equal(r.status, 'done');
    assert.equal(r.text, '5 / 5');
});

test('free tier upgrade: adventure.upgradeAmount, once per day', () => {
    assert.equal(C.freeTierUpRow(player({ adventure: { createResetAt: iso(DAILY), upgradeAmount: 1 } }), NOW).status, 'done');
    assert.equal(C.freeTierUpRow(player({ adventure: { createResetAt: iso(DAILY), upgradeAmount: 0 } }), NOW).status, 'open');
    assert.equal(C.freeTierUpRow(player({ adventure: { createResetAt: '2026-11-19T00:00:00Z', upgradeAmount: 1 } }), NOW).status, 'open');
});

test('weekly: adventures, Research Point tier upgrade (nr()), challenge entries vs target', () => {
    const adv = C.weeklyAdventureRow(player({ adventure: { eventResetAt: iso(WEEKLY) } }), NOW);
    assert.equal(adv.status, 'done');
    assert.equal(adv.text, '1 / 1');
    assert.equal(C.weeklyAdventureRow(player({ masteries: { passives: { 6: { level: 1 } } }, adventure: { eventResetAt: iso(WEEKLY) } }), NOW).status, 'open');

    const rich = { researchPoints: 250_000 };
    assert.equal(C.weeklyRpCrafts(player({ adventure: { weeklyCraftAmount: 1, weeklyCraftResetAt: iso(WEEKLY) } }), NOW), 1);
    assert.equal(C.weeklyRpCrafts(player({ adventure: { weeklyCraftAmount: 1, weeklyCraftResetAt: '2026-11-16T00:00:00Z' } }), NOW), 0);
    assert.equal(C.rpTierUpRow(player({ ...rich, adventure: { weeklyCraftAmount: 1, weeklyCraftResetAt: iso(WEEKLY) } }), NOW).status, 'done');
    assert.equal(C.rpTierUpRow(player({ ...rich, adventure: {} }), NOW).status, 'open');
    assert.equal(C.rpTierUpRow(player({ researchPoints: 5_000, adventure: {} }), NOW).status, 'info'); // can't afford

    const ch = n => player({ challenges: { resetAt: iso(WEEKLY), buyAmount: n } });
    assert.equal(C.challengeEntryRow(ch(1), 2, NOW).status, 'open');
    assert.equal(C.challengeEntryRow(ch(1), 2, NOW).text, '1 / 2');
    assert.equal(C.challengeEntryRow(ch(2), 2, NOW).status, 'done');
    assert.equal(C.challengeEntryRow(ch(3), 0, NOW).status, 'info');
    assert.match(C.challengeEntryRow(ch(3), 0, NOW).title, /80,000 coins/);
});

test('ready & running: adventure map, challenge, Tier Points, attunement, hatchery, ranch', () => {
    assert.equal(C.adventureMapRow(player({ adventure: { event: { endAt: iso(NOW + H) } } }), NOW).status, 'timer');
    assert.equal(C.adventureMapRow(player({ adventure: { event: { endAt: iso(NOW - H) } } }), NOW).status, 'ready');
    assert.equal(C.adventureMapRow(player({ adventure: {} }), NOW), null);

    assert.equal(C.challengeRewardRow(player({ challenge: { complete: true } })).status, 'ready');
    assert.equal(C.challengeRewardRow(player({ challenge: { complete: false } })).status, 'info');
    assert.equal(C.challengeRewardRow(player()), null);

    const tp = (a, b) => player({ stats: { adventure: { tierPoints: a, spentTierPoints: b } } });
    assert.equal(C.tierPointsLeft(tp(24, 10)), 14);
    assert.equal(C.tierPointsRow(tp(24, 10)).status, 'open');
    assert.equal(C.tierPointsRow(tp(14, 10)).status, 'info');
    assert.equal(C.tierPointsRow(tp(10, 10)), null);

    const att = C.attunementStoppedRow(player({ attunements: { slots: { 1: { actionId: 5, stop: true }, 2: { actionId: 6 } } } }));
    assert.equal(att.status, 'ready');
    assert.equal(att.text, '1 stopped');
    assert.equal(C.attunementStoppedRow(player({ attunements: { slots: { 2: { actionId: 6 } } } })), null);
    assert.equal(C.attunementTimerRow({ end: NOW + H, title: 'x' }, NOW).status, 'timer');
    assert.equal(C.attunementTimerRow({ end: NOW, title: 'x' }, NOW).status, 'open');
    assert.equal(C.attunementTimerRow({ end: null, ready: true, text: 'Shards' }, NOW).text, 'Shards');

    const hatch = player({ pets: { hatchery: { 1: { id: 1, endDate: iso(NOW - 60_000) }, 2: { id: 1, endDate: iso(NOW + H) }, 3: null } } });
    assert.equal(C.hatcheryRow(hatch, NOW).text, '1 ready');
    const busy = player({ pets: { hatchery: { 1: { endDate: iso(NOW + 2 * H) }, 2: { endDate: iso(NOW + H) } } } });
    assert.deepEqual([C.hatcheryRow(busy, NOW).status, C.hatcheryRow(busy, NOW).end], ['timer', NOW + H]);
    assert.equal(C.hatcheryRow(player({ pets: { hatchery: { 1: null } } }), NOW), null);

    assert.equal(C.ranchRow(player({ pets: { ranchAt: iso(NOW - 1) } }), NOW).status, 'ready');
    assert.equal(C.ranchRow(player({ pets: { ranchAt: iso(NOW + H) } }), NOW).status, 'timer');
    assert.equal(C.ranchRow(player({ pets: {} }), NOW), null);

    assert.equal(C.timerRow('house', 'House', { end: null, ready: true, text: 'Done' }, NOW).status, 'ready');
    assert.equal(C.timerRow('guild-event', 'Guild', { end: NOW + H, title: 'Guild event ends' }, NOW).status, 'timer');
});

test('checklist: sections, unlock gating, ready count (none while stale)', () => {
    const user = player({
        quests: { reset: '2026-11-19T23:59:59.999Z', complete: 1, actions: { 2: { complete: false, amount: { current: 10, required: 10 } } } },
        adventure: { createResetAt: iso(DAILY), createAmount: 1, event: { endAt: iso(NOW - H) } },
        challenge: { complete: true },
    });
    const list = C.buildChecklist(user, { ...fresh, challengeTarget: 1 });
    assert.equal(list.daily.reset, DAILY);
    assert.equal(list.weekly.reset, WEEKLY);
    assert.deepEqual(keys(list.daily.rows), ['quests', 'map-create', 'free-tier-up']);
    assert.deepEqual(keys(list.weekly.rows), ['adventures', 'rp-tier-up', 'challenge-entries']);
    assert.deepEqual(keys(list.live.rows), ['adventure-map', 'challenge']);
    assert.deepEqual(keys(C.readyRows(list)), ['quests', 'adventure-map', 'challenge']);
    assert.deepEqual(C.readyRows(C.buildChecklist(user, { now: NOW, captured: NOW - 20 * H })), []);

    // A new player: no adventure / challenge rows before their unlocks.
    const fresh0 = C.buildChecklist({ skills: { 1: { exp: 0 } } }, fresh);
    assert.deepEqual(keys(fresh0.daily.rows), ['quests']);
    assert.deepEqual(keys(fresh0.weekly.rows), []);
    assert.equal(C.buildChecklist(null, fresh), null);
});
