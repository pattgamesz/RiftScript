// Weekly reminders for the game's left menu: unused weekly adventures and challenge entries before the weekly reset.
// Pure logic only (the menu badges are drawn by navTimers.js). Everything is read from the cached player data.
//
// Weekly reset (client v1.7.1a, utility module export Bxt = hn()):
//   hn() = subMinutes(endOfWeek(addMinutes(now, tzOffset), { weekStartsOn: 1 }), tzOffset)
//   i.e. the end of the Monday-based week on the UTC clock: Sunday 23:59:59.999 UTC, so the week turns over at
//   Monday 00:00 UTC. The Adventure page's "Weekly Limit Reset" countdown (weeklyReset$) counts down to hn().
//   (Daily reset FJk = Ue() is the same trick with endOfDay: midnight UTC.)
//
// Adventures (adventure page component, weeklyLimit$ / maxWeeklyAdventures$, template "Weekly Adventure Limit x / y"):
//   max  = rt(user, WeeklyAdventures) ? 2 : 1   rt(u, id) = !!u.masteries.passives[id].level, WeeklyAdventures = "6"
//                                                (mastery perk "Weekly Adventure", "+1 Adventure Per Week")
//   used = now < user.adventure.eventResetAt ? (user.adventure.masteryEvent ? 2 : 1) : 0
//   oa() (the "on cooldown" check) agrees: with the perk only masteryEvent blocks a new map until eventResetAt.
//
// Challenge entries (challenges page, "Challenge Entry" buy modal: "This cost increases after each purchase and resets
// weekly."; firebaseSvc.buyChallenge(challengeId, regionId) posts buyChallenge):
//   bought = xa(user) (export Okv, calcChallengeBuyAmount) = now < user.challenges.resetAt ? user.challenges.buyAmount || 0 : 0
//   cost   = Xn(user) (export xu5, calcChallengeCost)       = CHALLENGE_BUY_COST (1e4) x 2^bought
//   There is no weekly maximum in the client: the price doubles with every entry. Starting with a Challenge Scroll
//   (startChallenge) does not count here.
import { formatCountdown } from './attunementMath.js';

export const WEEK_MS = 7 * 86400_000;
const DAY_MS = 86400_000;
export const WEEKLY_ADVENTURES_PERK = '6';
export const CHALLENGE_BUY_COST = 1e4;
// Player data older than this is not trusted for a reminder (the game resyncs every 15 min while active).
export const MAX_DATA_AGE_MS = 12 * 3600_000;

// Next weekly reset after `now`: Monday 00:00 UTC (client hn() + 1 ms).
export function nextWeeklyReset(now = Date.now()) {
    const d = new Date(now);
    const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const daysToMonday = ((8 - d.getUTCDay()) % 7) || 7;
    return midnight + daysToMonday * DAY_MS;
}

// The reset that ends the current week: the server's own reset stamp when it is still ahead and plausible
// (within a week), else the client's computed one.
export function resetFor(stamp, now = Date.now()) {
    const t = Date.parse(stamp);
    if (Number.isFinite(t) && t > now && t <= now + WEEK_MS + 3600_000) return t;
    return nextWeeklyReset(now);
}

// Player data usable for this week's counts: taken this week (after the last reset) and not too old.
export function freshForWeek(snap, reset, now = Date.now()) {
    if (!Number.isFinite(snap) || snap <= 0) return false;
    if (snap > now + 5 * 60_000) return false;
    if (now - snap > MAX_DATA_AGE_MS) return false;
    return snap >= reset - WEEK_MS;
}

const before = (now, stamp) => {
    const t = Date.parse(stamp);
    return Number.isFinite(t) && now < t;
};

export function hasWeeklyAdventurePerk(user) {
    return !!user?.masteries?.passives?.[WEEKLY_ADVENTURES_PERK]?.level;
}

// This week's adventures as the game counts them: { used, max, remaining }.
export function weeklyAdventures(user, now = Date.now()) {
    const max = hasWeeklyAdventurePerk(user) ? 2 : 1;
    const a = user?.adventure;
    const used = a && before(now, a.eventResetAt) ? (a.masteryEvent ? 2 : 1) : 0;
    return { used, max, remaining: Math.max(0, max - used) };
}

export function challengesBought(user, now = Date.now()) {
    const c = user?.challenges;
    return c && before(now, c.resetAt) ? Math.max(0, Number(c.buyAmount) || 0) : 0;
}

export const challengeCost = bought => CHALLENGE_BUY_COST * Math.pow(2, bought);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fmtInt = n => Math.round(n).toLocaleString('en-US');
const resetsIn = (reset, now) => `resets in ${formatCountdown((reset - now) / 1000)}`;

// Adventure reminder: weekly adventures remain AND (last day before the reset, OR last two days with none used).
// Hidden while a running map ends at/after the reset (nothing more can be started this week).
// snap: when the player data was taken. Returns { remaining, used, max, reset, text, title } or null.
export function adventureReminder(user, snap, now = Date.now()) {
    if (!user?.skills) return null; // not a full player object
    const reset = resetFor(user?.adventure?.eventResetAt, now);
    if (!freshForWeek(snap, reset, now)) return null;
    const w = weeklyAdventures(user, now);
    if (w.remaining <= 0) return null;
    const left = reset - now;
    if (!(left <= DAY_MS || (left <= 2 * DAY_MS && w.used === 0))) return null;
    const runEnd = Date.parse(user?.adventure?.event?.endAt);
    if (Number.isFinite(runEnd) && runEnd > now && runEnd >= reset) return null;
    const running = Number.isFinite(runEnd) && runEnd > now ? ' (after the running map)' : '';
    return {
        ...w, reset,
        text: `${w.remaining} left`,
        title: `${w.remaining} of ${plural(w.max, 'weekly adventure')} unused${running} — ${resetsIn(reset, now)}`,
    };
}

// Challenge reminder: fewer entries bought this week than the player's target, during the last day before the reset.
// target <= 0 = off. Returns { bought, target, remaining, reset, text, title } or null.
export function challengeReminder(user, snap, target, now = Date.now()) {
    target = Math.floor(Number(target) || 0);
    if (target <= 0 || !user?.skills) return null;
    const reset = resetFor(user?.challenges?.resetAt, now);
    if (!freshForWeek(snap, reset, now)) return null;
    if (reset - now > DAY_MS) return null;
    const bought = challengesBought(user, now);
    if (bought >= target) return null;
    const remaining = target - bought;
    const active = user.challenge && !user.challenge.complete ? ' A challenge is still running.' : '';
    return {
        bought, target, remaining, reset,
        text: `${remaining} left`,
        title: `${bought} of ${target} planned challenge ${target === 1 ? 'entry' : 'entries'} bought this week — next costs ${fmtInt(challengeCost(bought))} coins — ${resetsIn(reset, now)}.${active}`,
    };
}

export function challengeTargetSetting(getSetting) {
    const v = Math.floor(Number(getSetting('nav-reminder-challenges-target', 1)));
    return Number.isFinite(v) && v > 0 ? Math.min(v, 99) : 0;
}
