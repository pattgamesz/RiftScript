// Weekly menu reminders (adventures / challenge entries) against the client v1.7.1a rules.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const W = await import('../src/features/weeklyReminders.js');
const N = await import('../src/features/navTimers.js');

const T = s => Date.parse(s);
const H = 3600_000;
// Week of Mon 2026-11-16 .. Sun 2026-11-22, reset Mon 2026-11-23 00:00 UTC.
const RESET = T('2026-11-23T00:00:00Z');
const THU = T('2026-11-19T12:00:00Z');
const SAT = T('2026-11-21T12:00:00Z');
const SUN = T('2026-11-22T11:00:00Z');

const perk = { masteries: { passives: { 6: { level: 1 } } } };
const player = (extra = {}) => ({ skills: { 1: { exp: 0 } }, ...extra });
const usedOne = { adventure: { eventResetAt: '2026-11-23T00:00:00.000Z' } };
const usedTwo = { adventure: { eventResetAt: '2026-11-23T00:00:00.000Z', masteryEvent: true } };

test('weekly reset: Monday 00:00 UTC (client hn(): end of the Monday-based week on the UTC clock)', () => {
    assert.equal(W.nextWeeklyReset(THU), RESET);
    assert.equal(W.nextWeeklyReset(T('2026-11-22T23:59:59.999Z')), RESET);
    assert.equal(W.nextWeeklyReset(RESET), RESET + W.WEEK_MS);
    assert.equal(W.nextWeeklyReset(T('2026-11-16T00:00:00Z')), RESET);
    assert.equal(W.nextWeeklyReset(T('2026-11-16T00:00:00.001Z')), RESET);
    // across a month / year end
    assert.equal(W.nextWeeklyReset(T('2026-12-31T08:00:00Z')), T('2027-01-04T00:00:00Z'));
});

test('reset stamp: the server value when ahead and plausible, else the computed one', () => {
    assert.equal(W.resetFor('2026-11-23T00:00:00.000Z', SUN), RESET);
    assert.equal(W.resetFor('2026-11-22T23:00:00.000Z', SUN), T('2026-11-22T23:00:00Z'));
    assert.equal(W.resetFor('2026-11-16T00:00:00.000Z', SUN), RESET); // last week's
    assert.equal(W.resetFor('2027-03-01T00:00:00.000Z', SUN), RESET); // implausible
    assert.equal(W.resetFor(undefined, SUN), RESET);
});

test('weekly adventures: max 1, +1 with the Weekly Adventure perk; used from eventResetAt + masteryEvent', () => {
    assert.deepEqual(W.weeklyAdventures(player(), SUN), { used: 0, max: 1, remaining: 1 });
    assert.deepEqual(W.weeklyAdventures(player(perk), SUN), { used: 0, max: 2, remaining: 2 });
    assert.deepEqual(W.weeklyAdventures(player({ ...perk, ...usedOne }), SUN), { used: 1, max: 2, remaining: 1 });
    assert.deepEqual(W.weeklyAdventures(player({ ...perk, ...usedTwo }), SUN), { used: 2, max: 2, remaining: 0 });
    assert.deepEqual(W.weeklyAdventures(player(usedOne), SUN), { used: 1, max: 1, remaining: 0 });
    // perk level 0 = not owned
    assert.equal(W.weeklyAdventures(player({ masteries: { passives: { 6: { level: 0 } } } }), SUN).max, 1);
    // last week's stamp counts nothing
    assert.equal(W.weeklyAdventures(player({ adventure: { eventResetAt: '2026-11-16T00:00:00.000Z', masteryEvent: true } }), SUN).used, 0);
});

test('adventure reminder: Sunday with one of two left', () => {
    const r = W.adventureReminder(player({ ...perk, ...usedOne }), SUN - 60_000, SUN);
    assert.equal(r.text, '1 left');
    assert.equal(r.reset, RESET);
    assert.equal(r.title, '1 of 2 weekly adventures unused — resets in 13h 00m');
    // not before the last day
    assert.equal(W.adventureReminder(player({ ...perk, ...usedOne }), SAT - 60_000, SAT), null);
    assert.equal(W.adventureReminder(player({ ...perk, ...usedOne }), THU - 60_000, THU), null);
});

test('adventure reminder: already on Saturday when none was used', () => {
    const sat = W.adventureReminder(player(perk), SAT - 60_000, SAT);
    assert.equal(sat.text, '2 left');
    assert.match(sat.title, /^2 of 2 weekly adventures unused — resets in 1d 12h$/);
    // the last 48 h exactly, not earlier
    assert.ok(W.adventureReminder(player(perk), RESET - 48 * H, RESET - 48 * H));
    assert.equal(W.adventureReminder(player(perk), RESET - 48 * H - 1000, RESET - 48 * H - 1), null);
    assert.equal(W.adventureReminder(player(perk), THU, THU), null);
    // without the perk: 0 / 1 also counts as "none used"
    const one = W.adventureReminder(player(), SAT - 60_000, SAT);
    assert.equal(one.text, '1 left');
    assert.match(one.title, /^1 of 1 weekly adventure unused/);
});

test('adventure reminder: nothing left, running map, stale data', () => {
    assert.equal(W.adventureReminder(player({ ...perk, ...usedTwo }), SUN, SUN), null);
    assert.equal(W.adventureReminder(player(usedOne), SUN, SUN), null);
    // a running map that ends after the reset: nothing more can be started this week
    const late = { ...perk, adventure: { eventResetAt: '2026-11-23T00:00:00.000Z', event: { endAt: '2026-11-23T02:00:00.000Z' } } };
    assert.equal(W.adventureReminder(player(late), SUN, SUN), null);
    const early = { ...perk, adventure: { eventResetAt: '2026-11-23T00:00:00.000Z', event: { endAt: '2026-11-22T15:00:00.000Z' } } };
    assert.match(W.adventureReminder(player(early), SUN, SUN).title, /after the running map/);
    // data from last week, too old, missing, from the future, or not a full player
    assert.equal(W.adventureReminder(player(perk), T('2026-11-15T22:00:00Z'), T('2026-11-16T06:00:00Z')), null);
    assert.equal(W.adventureReminder(player(perk), SUN - 13 * H, SUN), null);
    assert.ok(W.adventureReminder(player(perk), SUN - 11 * H, SUN));
    assert.equal(W.adventureReminder(player(perk), 0, SUN), null);
    assert.equal(W.adventureReminder(player(perk), NaN, SUN), null);
    assert.equal(W.adventureReminder(player(perk), SUN + 10 * 60_000, SUN), null);
    assert.equal(W.adventureReminder({ masteries: perk.masteries }, SUN, SUN), null);
    assert.equal(W.adventureReminder(null, SUN, SUN), null);
});

test('data freshness: this week and recent', () => {
    assert.equal(W.freshForWeek(SUN - H, RESET, SUN), true);
    assert.equal(W.freshForWeek(RESET - W.WEEK_MS, RESET, RESET - W.WEEK_MS + 1000), true);
    assert.equal(W.freshForWeek(RESET - W.WEEK_MS - 1, RESET, RESET - W.WEEK_MS + 1000), false);
    assert.equal(W.freshForWeek(SUN - W.MAX_DATA_AGE_MS - 1, RESET, SUN), false);
});

test('challenge entries: bought from buyAmount while resetAt is ahead; cost 10k x 2^bought', () => {
    const c = (buyAmount, resetAt = '2026-11-23T00:00:00.000Z') => player({ challenges: { buyAmount, resetAt } });
    assert.equal(W.challengesBought(c(2), SUN), 2);
    assert.equal(W.challengesBought(c(2, '2026-11-16T00:00:00.000Z'), SUN), 0);
    assert.equal(W.challengesBought(c(undefined), SUN), 0);
    assert.equal(W.challengesBought(player(), SUN), 0);
    assert.equal(W.challengeCost(0), 10000);
    assert.equal(W.challengeCost(3), 80000);
});

test('challenge reminder: below the target on the last day before the reset', () => {
    const c = buyAmount => player({ challenges: { buyAmount, resetAt: '2026-11-23T00:00:00.000Z' } });
    const r = W.challengeReminder(c(1), SUN - 60_000, 3, SUN);
    assert.equal(r.text, '2 left');
    assert.equal(r.title, '1 of 3 planned challenge entries bought this week — next costs 20,000 coins — resets in 13h 00m.');
    assert.equal(W.challengeReminder(c(1), SAT, 3, SAT), null);      // not the last day yet
    assert.equal(W.challengeReminder(c(3), SUN, 3, SUN), null);      // target reached
    assert.equal(W.challengeReminder(c(5), SUN, 3, SUN), null);
    assert.equal(W.challengeReminder(c(0), SUN, 0, SUN), null);      // 0 = off
    assert.equal(W.challengeReminder(c(0), SUN - 13 * H, 1, SUN), null); // stale
    // never bought (no resetAt yet): the computed reset
    const none = W.challengeReminder(player(), SUN, 1, SUN);
    assert.equal(none.title.startsWith('0 of 1 planned challenge entry bought this week — next costs 10,000 coins'), true);
    // last week's purchases do not count
    const old = W.challengeReminder(player({ challenges: { buyAmount: 4, resetAt: '2026-11-16T00:00:00.000Z' } }), SUN, 2, SUN);
    assert.equal(old.bought, 0);
    // an unfinished challenge is mentioned
    assert.match(W.challengeReminder(player({ challenge: { id: '1' } }), SUN, 1, SUN).title, /still running/);
});

test('challenge target setting: default 1, 0 = off, clamped', () => {
    assert.equal(W.challengeTargetSetting((k, f) => f), 1);
    assert.equal(W.challengeTargetSetting(() => 0), 0);
    assert.equal(W.challengeTargetSetting(() => 4), 4);
    assert.equal(W.challengeTargetSetting(() => '2.7'), 2);
    assert.equal(W.challengeTargetSetting(() => -3), 0);
    assert.equal(W.challengeTargetSetting(() => 'x'), 0);
    assert.equal(W.challengeTargetSetting(() => 500), 99);
});

test('menu reminders: toggles and compact view next to a countdown', () => {
    const user = player({ ...perk, ...usedOne, challenges: { buyAmount: 0, resetAt: '2026-11-23T00:00:00.000Z' } });
    const on = () => true;
    const all = N.computeReminders(user, SUN, SUN, (k, f) => (k === 'nav-reminder-challenges-target' ? 2 : f), on);
    assert.equal(all.adventure.text, '1 left');
    assert.equal(all.challenges.text, '2 left');
    const off = N.computeReminders(user, SUN, SUN, (k, f) => f, k => k !== 'nav-reminder-adventure');
    assert.equal(off.adventure, null);
    assert.equal(off.challenges.text, '1 left');
    assert.deepEqual(N.computeReminders(null, SUN, SUN), {});
    assert.deepEqual(N.reminderView(all.adventure, false), { text: '1 left', title: all.adventure.title, dot: false });
    assert.deepEqual(N.reminderView(all.adventure, true), { text: '', title: all.adventure.title, dot: true });
    assert.equal(N.reminderView(null), null);
    assert.ok(N.REMINDER_TARGETS.some(t => t.key === 'challenges' && t.image === 'challenges.png'));
});
