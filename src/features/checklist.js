// Daily / weekly checklist: one panel (RiftScript menu → Checklist) with what the player still has open today and this
// week, what is ready to claim and what is running, each with a status and a countdown. Read-only: everything comes
// from the cached player data (the game's own getUser / POST answers, userCache.js), the game data and the guild
// answers the game itself loads (Guild page, quest contributions). No requests of its own.
//
// Rules (game client v1.7.3):
//   Daily reset  = midnight UTC (utility De() / export FJk, the Adventure page's "Daily Limit Reset").
//   Weekly reset = Monday 00:00 UTC (nn() / Bxt, see weeklyReminders.js).
//   Daily quests     user.quests = { reset, complete, actions: { skillId: { complete, amount: { current, required } } } }.
//                    5 per day (MAX_DAILY_QUESTS = Z1 = 5). A quest is claimable while quests.complete < 5 and
//                    !q.complete && current >= required (nav claimQuest$). No quests, or now > quests.reset, means a
//                    new day's list is waiting (nav newQuests$).
//   Guild quests     guild.quests = { reset, actions: { skillId: { current, required } } } from the game's guild answers.
//   Map creation     used = adventure.createAmount (shown as "Daily Map Limit x / max"), max = 3 + floor(Exploring
//                    level / 20) (Uac() = LE + ...). Valid while now < adventure.createResetAt (the page and nav
//                    newAdventure$ treat a passed createResetAt as a new day).
//   Free tier-up     adventure.upgradeAmount, "Daily Upgrade Limit x / 1" (same daily window).
//   Weekly adventures weeklyReminders.weeklyAdventures().
//   Adventure map    adventure.event: running while now < event.endAt (ki()), ready to claim after (nav claimAdventure$).
//   RP tier-up       nr(): adventure.weeklyCraftAmount while now < adventure.weeklyCraftResetAt; map craft 9 costs
//                    100,000 Research Points, weeklyLimit 1.
//   Tier Points      po(): stats.adventure.tierPoints − stats.adventure.spentTierPoints; map craft 8 costs 10.
//   Challenge entries weeklyReminders.challengesBought() against the player's weekly target setting.
//   Challenge reward user.challenge.complete (nav claimChallenge$).
//   Attunement       a slot with attunements.slots[id].stop has stopped (nav claimAttunement$); run-out timer from
//                    navTimers.attunementTimer().
//   House            navTimers.houseTimer() (automation finished / closest end).
//   Hatchery         pets.hatchery[incubator].endDate passed = egg ready (taming calcIncubators / nav tamingNotification).
//   Ranch            pets.ranchAt passed = ranch eggs to collect (readyToRanch$).
//   Guild event/trial navTimers.guildTimer().
// Unlocks (nav lockState$): Adventure at total XP >= XP of level 25, Challenges at a skill level >= 25.
import * as events from '../core/events.js';
import { get as getSetting, getOnDefault } from '../core/settings.js';
import { getCachedUser, getUserSnapshotTime } from '../core/userCache.js';
import { expToLevel, levelToExp } from '../core/util.js';
import { data } from '../game/data.js';
import { onGameResponse } from '../bridge/captures.js';
import { guildFrom } from '../bridge/shared/capture.js';
import { formatCountdown } from './attunementMath.js';
import { userOf, snapshotTime } from './attunementData.js';
import { houseTimer, guildTimer, attunementTimer } from './navTimers.js';
import { isBeforeReset, lastDailyReset } from './guildQuests.js';
import {
    MAX_DATA_AGE_MS, nextWeeklyReset, resetFor, weeklyAdventures, challengesBought, challengeCost, challengeTargetSetting,
} from './weeklyReminders.js';
import { injectCssOnce, escapeHtml, formatAge } from './pageOverlayKit.js';

export const BADGE_KEY = 'checklist-badge';
export const MAX_DAILY_QUESTS = 5;
export const MAP_CREATE_BASE = 3;
export const RP_TIER_UP_COST = 1e5;
export const TP_TIER_UP_COST = 10;
const EXPLORING = '17';
const DAY_MS = 86400_000;
const PANEL_ID = 'rs-checklist';
const BADGE_CLASS = 'rs-checklist-badge';
const STYLE_ID = 'rs-checklist-css';
const MENU_BTN_ID = 'riftscript-menu-btn';

// ─── pure ────────────────────────────────────────────────────────────────

// Next daily reset after `now`: midnight UTC.
export function nextDailyReset(now = Date.now()) {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + DAY_MS;
}

// A daily reset stamp from the server when it is ahead and plausible (within a day), else the computed one.
export function dailyResetFor(stamp, now = Date.now()) {
    const t = Date.parse(stamp);
    if (Number.isFinite(t) && t > now && t <= now + DAY_MS + 3600_000) return t;
    return nextDailyReset(now);
}

const before = (now, stamp) => {
    const t = Date.parse(stamp);
    return Number.isFinite(t) && now < t;
};
const num = x => (Number.isFinite(+x) ? +x : 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fmtInt = n => Math.round(n).toLocaleString('en-US');

// Player data too old to be shown as fact (or missing a capture time).
export function isStale(captured, now = Date.now()) {
    if (!Number.isFinite(captured) || captured <= 0) return true;
    return now - captured > MAX_DATA_AGE_MS;
}

const skillLevel = (user, id) => expToLevel(num(user?.skills?.[id]?.exp));
const totalExp = user => Object.values(user?.skills || {}).reduce((s, x) => s + num(x?.exp), 0);
export const adventureUnlocked = user => totalExp(user) >= levelToExp(25);
export const challengesUnlocked = user => Object.keys(user?.skills || {}).some(id => skillLevel(user, id) >= 25);

// Row: { key, label, status: 'done' | 'open' | 'ready' | 'timer' | 'info', text, title, end? (ms), reset? (ms) }

export function dailyQuestRow(user, now = Date.now()) {
    const q = user?.quests;
    const reset = dailyResetFor(q?.reset, now);
    if (!q || !before(now, q.reset)) {
        return { key: 'quests', label: 'Daily quests', status: 'open', text: 'New quests', reset, title: 'A new day of quests is waiting — open the Quests page.' };
    }
    const complete = Math.max(0, Math.floor(num(q.complete)));
    const actions = Object.values(q.actions || {});
    const claimable = complete < MAX_DAILY_QUESTS
        ? actions.filter(a => !a.complete && num(a.amount?.current) >= num(a.amount?.required) && num(a.amount?.required) > 0).length : 0;
    const base = { key: 'quests', label: 'Daily quests', reset };
    if (complete >= MAX_DAILY_QUESTS) return { ...base, status: 'done', text: `${MAX_DAILY_QUESTS} / ${MAX_DAILY_QUESTS}`, title: 'All daily quests claimed.' };
    if (claimable > 0) return { ...base, status: 'ready', text: `${claimable} to claim`, title: `${complete} of ${MAX_DAILY_QUESTS} claimed today; ${plural(claimable, 'quest')} ready to claim on the Quests page.` };
    return { ...base, status: 'open', text: `${complete} / ${MAX_DAILY_QUESTS}`, title: `${complete} of ${MAX_DAILY_QUESTS} daily quests claimed today.` };
}

// Guild quests from the last guild answer the game loaded. guild/guildTime: that answer and when it was captured.
export function guildQuestRow(user, guild, guildTime, now = Date.now()) {
    if (!user?.guild || user.isSolo) return null;
    const base = { key: 'guild-quests', label: 'Guild quests' };
    const resetAt = Date.parse(guild?.quests?.reset);
    const old = !guild?.quests || !Number.isFinite(guildTime) || guildTime <= 0 || now - guildTime > MAX_DATA_AGE_MS
        || (Number.isFinite(resetAt) && isBeforeReset(guildTime, resetAt, now));
    if (old) return { ...base, status: 'info', text: 'Open Guild page', title: 'No guild quest data from today yet — open the in-game Guild page once to load it.' };
    const list = Object.values(guild.quests.actions || {}).filter(a => num(a?.required ?? a?.amount?.required) > 0);
    const left = list.filter(a => num(a.current ?? a.amount?.current) < num(a.required ?? a.amount?.required)).length;
    // The server's reset is a fixed time of day; a stamp already passed moves on by whole days (guildQuests.js).
    const reset = Number.isFinite(resetAt) ? lastDailyReset(resetAt, now) + DAY_MS : nextDailyReset(now);
    const age = `Guild data from ${formatAge(guildTime, now)}${formatAge(guildTime, now) === 'just now' ? '' : ' ago'}.`;
    if (!list.length) return { ...base, status: 'info', text: 'None', reset, title: `No guild quests listed. ${age}` };
    if (left === 0) return { ...base, status: 'done', text: `${list.length} / ${list.length}`, reset, title: `All guild quests complete. ${age}` };
    return { ...base, status: 'open', text: `${left} open`, reset, title: `${left} of ${plural(list.length, 'guild quest')} still open. ${age}` };
}

// Today's map creations: { used, max, left }.
export function mapCreations(user, now = Date.now()) {
    const a = user?.adventure;
    const max = MAP_CREATE_BASE + Math.floor(skillLevel(user, EXPLORING) / 20);
    const used = a && before(now, a.createResetAt) ? Math.max(0, Math.floor(num(a.createAmount))) : 0;
    return { used, max, left: Math.max(0, max - used) };
}

export function mapCreateRow(user, now = Date.now()) {
    const m = mapCreations(user, now);
    const reset = dailyResetFor(user?.adventure?.createResetAt, now);
    const base = { key: 'map-create', label: 'Map creation', reset };
    if (m.left <= 0) return { ...base, status: 'done', text: `${m.used} / ${m.max}`, title: 'Daily map limit reached.' };
    return { ...base, status: 'open', text: `${m.used} / ${m.max}`, title: `${plural(m.left, 'map')} can still be created today (Research Points each).` };
}

export function freeTierUpRow(user, now = Date.now()) {
    const a = user?.adventure;
    const used = a && before(now, a.createResetAt) ? num(a.upgradeAmount) : 0;
    const reset = dailyResetFor(a?.createResetAt, now);
    const base = { key: 'free-tier-up', label: 'Free map tier upgrade', reset };
    if (used >= 1) return { ...base, status: 'done', text: 'Used', title: 'Today\'s free passive tier upgrade is used (more cost Map Points).' };
    return { ...base, status: 'open', text: 'Unused', title: 'Today\'s free passive tier upgrade (first locked passive below T8) is not used yet.' };
}

export function weeklyAdventureRow(user, now = Date.now()) {
    const w = weeklyAdventures(user, now);
    const reset = resetFor(user?.adventure?.eventResetAt, now);
    const base = { key: 'adventures', label: 'Weekly adventures', reset };
    if (w.remaining <= 0) return { ...base, status: 'done', text: `${w.used} / ${w.max}`, title: 'All weekly adventures started.' };
    return { ...base, status: 'open', text: `${w.used} / ${w.max}`, title: `${w.remaining} of ${plural(w.max, 'weekly adventure')} unused.` };
}

// Research Point tier upgrades this week (client nr()).
export function weeklyRpCrafts(user, now = Date.now()) {
    const a = user?.adventure;
    return a && before(now, a.weeklyCraftResetAt) ? Math.max(0, num(a.weeklyCraftAmount)) : 0;
}

export function rpTierUpRow(user, now = Date.now()) {
    const used = weeklyRpCrafts(user, now);
    const reset = resetFor(user?.adventure?.weeklyCraftResetAt, now);
    const base = { key: 'rp-tier-up', label: 'Research Point tier upgrade', reset };
    if (used >= 1) return { ...base, status: 'done', text: 'Used', title: 'This week\'s Research Point upgrade of a locked T8 / T9 passive is used.' };
    const rp = num(user?.researchPoints);
    const short = rp < RP_TIER_UP_COST ? ` You have ${fmtInt(rp)}.` : '';
    return { ...base, status: rp < RP_TIER_UP_COST ? 'info' : 'open', text: 'Unused', title: `Once a week: ${fmtInt(RP_TIER_UP_COST)} Research Points upgrade the first locked T8 or T9 passive of a map.${short}` };
}

// Unspent Adventure Tier Points (client po()).
export const tierPointsLeft = user => num(user?.stats?.adventure?.tierPoints) - num(user?.stats?.adventure?.spentTierPoints);

export function tierPointsRow(user) {
    const tp = tierPointsLeft(user);
    if (!(tp > 0)) return null;
    const base = { key: 'tier-points', label: 'Tier Points', text: `${fmtInt(tp)} TP` };
    if (tp >= TP_TIER_UP_COST) return { ...base, status: 'open', title: `${fmtInt(tp)} unspent Tier Points: ${TP_TIER_UP_COST} upgrade the first locked T8 or T9 passive of a map.` };
    return { ...base, status: 'info', title: `${fmtInt(tp)} unspent Tier Points (an upgrade costs ${TP_TIER_UP_COST}).` };
}

export function adventureMapRow(user, now = Date.now()) {
    const ev = user?.adventure?.event;
    if (!ev) return null;
    const end = Date.parse(ev.endAt);
    if (Number.isFinite(end) && end > now) return { key: 'adventure-map', label: 'Adventure map', status: 'timer', end, text: '', title: 'Adventure map running.' };
    return { key: 'adventure-map', label: 'Adventure map', status: 'ready', text: 'Claim', title: 'The adventure has finished — claim it on the Adventure page.' };
}

// target <= 0 = no target (shown as info).
export function challengeEntryRow(user, target, now = Date.now()) {
    const bought = challengesBought(user, now);
    const reset = resetFor(user?.challenges?.resetAt, now);
    const base = { key: 'challenge-entries', label: 'Challenge entries', reset };
    const next = `Next costs ${fmtInt(challengeCost(bought))} coins.`;
    if (!(target > 0)) return { ...base, status: 'info', text: `${bought} bought`, title: `${bought} ${bought === 1 ? 'entry' : 'entries'} bought this week. ${next}` };
    if (bought >= target) return { ...base, status: 'done', text: `${bought} / ${target}`, title: `Weekly target of ${target} reached. ${next}` };
    return { ...base, status: 'open', text: `${bought} / ${target}`, title: `${target - bought} more to reach your weekly target of ${target}. ${next}` };
}

export function challengeRewardRow(user) {
    const c = user?.challenge;
    if (!c) return null;
    if (c.complete) return { key: 'challenge', label: 'Challenge', status: 'ready', text: 'Claim', title: 'Challenge complete — claim the reward on the Challenges page.' };
    return { key: 'challenge', label: 'Challenge', status: 'info', text: 'Running', title: 'A challenge is in progress.' };
}

export function attunementStoppedRow(user) {
    const slots = user?.attunements?.slots;
    if (!slots || typeof slots !== 'object') return null;
    const stopped = Object.values(slots).filter(s => s && s.stop).length;
    if (!stopped) return null;
    return { key: 'attunement-stopped', label: 'Attunement', status: 'ready', text: `${stopped} stopped`, title: `${plural(stopped, 'attunement slot')} stopped — open the Attunement page.` };
}

// Attunement from navTimers.attunementTimer(): the running slot closest to running out of tribute / materials
// (estimated, counted down from the data's time), or "Shards" when a passive level is affordable.
export function attunementTimerRow(t, now = Date.now()) {
    if (!t) return null;
    if (t.ready || t.end == null) return { key: 'attunement-shards', label: 'Attunement shards', status: 'ready', text: t.text || 'Ready', title: t.title || '' };
    if (t.end <= now) return { key: 'attunement-runout', label: 'Attunement supplies', status: 'open', text: 'Out?', title: `${t.title || ''} — probably out by now.` };
    return { key: 'attunement-runout', label: 'Attunement supplies', status: 'timer', end: t.end, text: '', title: t.title || '' };
}

// A navTimers timer ({ end | null, ready, text, title }) as a row.
export function timerRow(key, label, t, now = Date.now()) {
    if (!t) return null;
    if (t.ready || t.end == null || t.end <= now) return { key, label, status: 'ready', text: t.text && t.text !== 'Ready' ? t.text : 'Done', title: t.title || '' };
    return { key, label, status: 'timer', end: t.end, text: '', title: t.title || '' };
}

export function hatcheryRow(user, now = Date.now()) {
    const h = user?.pets?.hatchery;
    if (!h || typeof h !== 'object') return null;
    const ends = Object.values(h).filter(Boolean).map(e => Date.parse(e.endDate)).filter(Number.isFinite);
    if (!ends.length) return null;
    const ready = ends.filter(t => t <= now).length;
    if (ready) return { key: 'hatchery', label: 'Hatchery', status: 'ready', text: `${ready} ready`, title: `${plural(ready, 'egg')} hatched — open Taming → Hatchery.` };
    return { key: 'hatchery', label: 'Hatchery', status: 'timer', end: Math.min(...ends), text: '', title: `Next egg hatches (${plural(ends.length, 'incubator')} busy).` };
}

export function ranchRow(user, now = Date.now()) {
    const t = Date.parse(user?.pets?.ranchAt);
    if (!Number.isFinite(t)) return null;
    if (t <= now) return { key: 'ranch', label: 'Ranch', status: 'ready', text: 'Eggs ready', title: 'Ranch eggs to collect — open Taming → Ranch.' };
    return { key: 'ranch', label: 'Ranch', status: 'timer', end: t, text: '', title: 'First ranch egg ready.' };
}

// The whole checklist. opts: { now, captured (ms the player data was captured), snap (server time of the data),
// D (game data, optional), guild, guildTime, challengeTarget }.
// Returns { stale, captured, daily: { reset, rows }, weekly: { reset, rows }, live: { rows } } or null without a player.
export function buildChecklist(user, opts = {}) {
    if (!user?.skills) return null;
    const now = opts.now ?? Date.now();
    const captured = opts.captured;
    const snap = opts.snap ?? captured;
    const D = opts.D || null;
    const safe = fn => { try { return fn(); } catch (e) { return null; } };
    const adv = adventureUnlocked(user);
    const ch = challengesUnlocked(user);
    const daily = [
        safe(() => dailyQuestRow(user, now)),
        safe(() => guildQuestRow(user, opts.guild, opts.guildTime, now)),
        adv ? safe(() => mapCreateRow(user, now)) : null,
        adv ? safe(() => freeTierUpRow(user, now)) : null,
    ];
    const weekly = [
        adv ? safe(() => weeklyAdventureRow(user, now)) : null,
        adv ? safe(() => rpTierUpRow(user, now)) : null,
        ch ? safe(() => challengeEntryRow(user, opts.challengeTarget ?? 0, now)) : null,
    ];
    const live = [
        adv ? safe(() => adventureMapRow(user, now)) : null,
        ch ? safe(() => challengeRewardRow(user)) : null,
        adv ? safe(() => tierPointsRow(user)) : null,
        safe(() => attunementStoppedRow(user)),
        D ? safe(() => attunementTimerRow(attunementTimer(D, user, snap, now), now)) : null,
        D ? safe(() => timerRow('house', 'House automation', houseTimer(D, user, now), now)) : null,
        safe(() => hatcheryRow(user, now)),
        safe(() => ranchRow(user, now)),
        safe(() => timerRow('guild-event', 'Guild', guildTimer(user, now), now)),
    ];
    return {
        stale: isStale(captured, now),
        captured,
        daily: { reset: nextDailyReset(now), rows: daily.filter(Boolean) },
        weekly: { reset: nextWeeklyReset(now), rows: weekly.filter(Boolean) },
        live: { rows: live.filter(Boolean) },
    };
}

// Rows ready to claim / collect (none when the data is stale).
export function readyRows(list) {
    if (!list || list.stale) return [];
    return [...list.daily.rows, ...list.weekly.rows, ...list.live.rows].filter(r => r.status === 'ready');
}

// ─── DOM ─────────────────────────────────────────────────────────────────

const CSS = `
#${PANEL_ID} .rs-cl-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
#${PANEL_ID} .rs-cl-reset { font-weight: 400; font-size: .85em; color: rgba(255,255,255,.5); font-variant-numeric: tabular-nums; }
#${PANEL_ID} .rs-cl-row { gap: 12px; }
#${PANEL_ID} .rs-cl-label { flex: 1; min-width: 0; color: rgba(255,255,255,.8); }
#${PANEL_ID} .rs-cl-when { font-size: .8em; color: rgba(255,255,255,.4); font-variant-numeric: tabular-nums; white-space: nowrap; }
#${PANEL_ID} .rs-cl-status {
    min-width: 84px; text-align: center; padding: 2px 8px; border-radius: 4px; font-size: .85em; font-weight: 600;
    white-space: nowrap; font-variant-numeric: tabular-nums; border: 1px solid #2a3a50; color: rgba(255,255,255,.6);
}
#${PANEL_ID} .rs-cl-done .rs-cl-status { color: #53bd73; border-color: rgba(83,189,115,.35); }
#${PANEL_ID} .rs-cl-open .rs-cl-status { color: #e0a84a; border-color: rgba(224,168,74,.45); }
#${PANEL_ID} .rs-cl-ready .rs-cl-status { color: #0e1621; background: #53bd73; border-color: #53bd73; }
#${PANEL_ID} .rs-cl-timer .rs-cl-status { color: #4a9eff; border-color: rgba(74,158,255,.4); }
#${PANEL_ID} .rs-cl-done .rs-cl-label { color: rgba(255,255,255,.45); }
#${PANEL_ID}.rs-cl-stale .rs-cl-status { color: rgba(255,255,255,.4); background: none; border-color: #2a3a50; }
#${PANEL_ID} .rs-cl-note { font-size: .8em; color: rgba(255,255,255,.5); line-height: 1.4; }
#${PANEL_ID} .rs-cl-warn { color: #e0a84a; }
#${MENU_BTN_ID} .${BADGE_CLASS} {
    margin-left: 6px; padding: 0 6px; border-radius: 8px; font-size: .7rem; font-weight: 700; line-height: 16px;
    color: #0e1621; background: #53bd73; white-space: nowrap; cursor: help;
}
`;

const countdown = (end, now) => formatCountdown(Math.max(0, (end - now) / 1000));

function rowHtml(r, sectionReset, now) {
    const status = r.status === 'timer' ? countdown(r.end, now) : r.text;
    const own = r.reset && sectionReset && Math.abs(r.reset - sectionReset) > 120_000
        ? `<span class="rs-cl-when" data-rs-cl-end="${r.reset}" data-rs-cl-prefix="resets in ">resets in ${countdown(r.reset, now)}</span>` : '';
    const endAttr = r.status === 'timer' ? ` data-rs-cl-end="${r.end}"` : '';
    return `
        <div class="rs-row rs-cl-row rs-cl-${r.status}" title="${escapeHtml(r.title || '')}">
            <span class="rs-cl-label">${escapeHtml(r.label)}</span>
            ${own}
            <span class="rs-cl-status"${endAttr}>${escapeHtml(status)}</span>
        </div>`;
}

function sectionHtml(title, section, now, emptyText) {
    const reset = section.reset
        ? `<span class="rs-cl-reset" data-rs-cl-end="${section.reset}" data-rs-cl-prefix="resets in ">resets in ${countdown(section.reset, now)}</span>` : '';
    const rows = section.rows.length
        ? section.rows.map(r => rowHtml(r, section.reset, now)).join('')
        : `<div class="rs-row"><span class="rs-cl-note">${emptyText}</span></div>`;
    return `
        <div class="rs-card">
            <div class="rs-card-header rs-cl-head"><span>${title}</span>${reset}</div>
            ${rows}
        </div>`;
}

function currentList(now = Date.now()) {
    const resp = getCachedUser();
    const user = userOf(resp);
    if (!user) return null;
    const captured = getUserSnapshotTime() || 0;
    return buildChecklist(user, {
        now, captured, snap: snapshotTime(resp, now, captured || now),
        D: data.ready ? data : null,
        guild: guildCache, guildTime: guildCacheTime,
        challengeTarget: challengeTargetSetting(getSetting),
    });
}

function bodyHtml(list, now) {
    if (!list) {
        return `<div class="rs-card"><div class="rs-card-header">Checklist</div>
            <div class="rs-row"><span class="rs-cl-note">No player data yet — it loads with the game. Open any game page and come back.</span></div></div>`;
    }
    const age = list.captured ? formatAge(list.captured, now) : '';
    const stale = list.stale ? `
        <div class="rs-card"><div class="rs-row"><span class="rs-cl-note rs-cl-warn">Player data is ${age ? `${age} old` : 'of unknown age'} — the rows below may be out of date. The game refreshes it while you play (or reload the page).</span></div></div>` : '';
    return `${stale}
        ${sectionHtml('Today', list.daily, now, 'Nothing daily to track yet.')}
        ${sectionHtml('This week', list.weekly, now, 'Nothing weekly to track yet.')}
        ${sectionHtml('Ready &amp; running', list.live, now, 'Nothing running or waiting.')}
        <div class="rs-card"><div class="rs-row"><span class="rs-cl-note">Read from your player data${age ? ` (updated ${age === 'just now' ? 'just now' : `${age} ago`})` : ''}; hover a row for details. Daily reset 00:00 UTC, weekly reset Monday 00:00 UTC. The weekly challenge target is set under Settings → Weekly Reminders.</span></div></div>`;
}

// The Checklist tab of the RiftScript menu (HTML string; the menu mounts it). Kept live by the module's tick.
export function renderChecklistPanel() {
    injectCssOnce(STYLE_ID, CSS);
    const now = Date.now();
    const list = currentList(now);
    lastSig = signature(list);
    listAt = 0;
    const checked = getOnDefault(BADGE_KEY);
    return `
        <div id="${PANEL_ID}" class="${list?.stale ? 'rs-cl-stale' : ''}">
            <div class="rs-cl-body" style="display:flex;flex-direction:column;gap:var(--gap, 24px)">${bodyHtml(list, now)}</div>
        </div>
        <div class="rs-card">
            <div class="rs-row rs-setting-row">
                <div class="rs-setting-info">
                    <span>Ready badge on the RiftScript menu button</span>
                    <span class="rs-setting-desc">Small green count next to RiftScript in the game menu when something on this list is ready to claim.</span>
                </div>
                <label class="rs-toggle">
                    <input type="checkbox" class="rs-feature-toggle" data-key="${BADGE_KEY}" ${checked ? 'checked' : ''}>
                    <span class="rs-toggle-slider"></span>
                </label>
            </div>
        </div>`;
}

// Signature of what the rows show (not the ticking countdowns), to re-render only on change.
const signature = list => JSON.stringify(list && [list.stale,
    ...[list.daily, list.weekly, list.live].map(s => s.rows.map(r => [r.key, r.status, r.text, r.title, r.end, r.reset]))]);

let lastSig = '';
function tickPanel(list, now) {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const sig = signature(list);
    if (sig !== lastSig) {
        lastSig = sig;
        panel.className = list?.stale ? 'rs-cl-stale' : '';
        const body = panel.querySelector('.rs-cl-body');
        if (body) body.innerHTML = bodyHtml(list, now);
        return;
    }
    for (const el of panel.querySelectorAll('[data-rs-cl-end]')) {
        const text = (el.dataset.rsClPrefix || '') + countdown(Number(el.dataset.rsClEnd), now);
        if (el.textContent !== text) el.textContent = text;
    }
}

function tickBadge(list) {
    const btn = document.getElementById(MENU_BTN_ID);
    if (!btn) return;
    let badge = btn.querySelector(`:scope > .${BADGE_CLASS}`);
    const ready = getOnDefault(BADGE_KEY) ? readyRows(list) : [];
    if (!ready.length) { badge?.remove(); return; }
    if (!badge) {
        badge = document.createElement('span');
        badge.className = BADGE_CLASS;
        (btn.querySelector(':scope > .name') || btn.lastElementChild)?.after(badge);
        if (!badge.parentElement) btn.appendChild(badge);
    }
    const text = String(ready.length);
    const title = `Ready: ${ready.map(r => `${r.label} (${r.text})`).join(', ')} — see RiftScript → Checklist`;
    if (badge.textContent !== text) badge.textContent = text;
    if (badge.title !== title) badge.title = title;
}

// ─── guild answers (listen only) ──────────────────────────────────────────

let guildCache = null;
let guildCacheTime = 0;

let timer = null;
let list = null;
let listAt = 0;

function tick() {
    const now = Date.now();
    const panel = document.getElementById(PANEL_ID);
    if (!panel && !(getOnDefault(BADGE_KEY) && document.getElementById(MENU_BTN_ID))) {
        document.querySelector(`#${MENU_BTN_ID} > .${BADGE_CLASS}`)?.remove();
        return;
    }
    // The rows change with new player data (listAt reset) or when a timer / reset passes; recompute every 15 s.
    if (now - listAt > 15_000) { list = currentList(now); listAt = now; }
    tickPanel(list, now);
    tickBadge(list);
}

export function initChecklist() {
    if (timer) return;
    injectCssOnce(STYLE_ID, CSS);
    onGameResponse(cap => {
        if (cap.solo === true) return; // guilds are multiplayer only
        const g = guildFrom(cap);
        if (!g) return;
        guildCache = g;
        guildCacheTime = cap.at || Date.now();
        listAt = 0;
    });
    const refresh = () => { listAt = 0; };
    events.on('user-data', refresh);
    events.on('game-data', refresh);
    timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        try { tick(); } catch (e) { console.warn('[RiftScript] checklist:', e); }
    }, 1000);
}
