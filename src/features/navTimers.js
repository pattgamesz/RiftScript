// Menu timers: a small live countdown next to House, Attunement, Adventure and Guild in the game's left nav
// (nav-component). Read-only: everything comes from the cached player data, the clock ticks locally once per second.
//
// House      "Idle" when a built automation structure has nothing running, "Claim" when a run finished, else the running
//            automation closest to finishing (attunementData.automationReport, client Ei()/yr()).
// Attunement the running slot closest to stopping for want of tribute or materials while an action runs (client mo());
//            "Shards" when no slot is counting down but a passive level is affordable.
// Adventure  the running map: user.adventure.event.endAt (client Jo()).
// Guild      the player's guild event / trial end: user.guild.event.endDate, user.guild.trial.endDate.
// Turns red below the 'nav-timer-warn-hours' setting (0 = off).
//
// Weekly reminders (weeklyReminders.js): a small badge next to Adventure (weekly adventures left on the last day before
// the weekly reset, or the last two days when none was used) and Challenges (fewer entries bought this week than the
// player's target, last day before the reset). When the row already shows a countdown the badge shrinks to a dot;
// its tooltip has the details.
import * as events from '../core/events.js';
import { get as getSetting, getOnDefault } from '../core/settings.js';
import { getCachedUser, getUserSnapshotTime } from '../core/userCache.js';
import { data } from '../game/data.js';
import { formatCountdown, affordablePassive } from './attunementMath.js';
import { userOf, snapshotTime, slotDefs, slotReport, currentEfficiency, automationReports } from './attunementData.js';
import { adventureReminder, challengeReminder, challengeTargetSetting } from './weeklyReminders.js';

// Nav rows (client v1.7.1a nav-component template): <button routerLink…><img src="/assets/misc/X.png"><div class="name">House</div>…
export const NAV_TARGETS = [
    { key: 'house', name: 'House', image: 'home.png' },
    { key: 'attunement', name: 'Attunement', image: 'attunement.png' },
    { key: 'adventure', name: 'Adventure', image: 'adventure.png' },
    { key: 'guild', name: 'Guild', image: 'combat.png' },
];
// <button routerLink="/challenges"><img src="/assets/misc/challenges.png"><div class="name">Challenges</div>[Claim]
export const REMINDER_TARGETS = [
    NAV_TARGETS.find(t => t.key === 'adventure'),
    { key: 'challenges', name: 'Challenges', image: 'challenges.png' },
];
const TIMER_CLASS = 'rs-nav-timer';
const REMIND_CLASS = 'rs-nav-remind';
const STYLE_ID = 'rs-nav-timer-css';

// ─── pure timer maths ─────────────────────────────────────────────────────
// Each returns { end (ms) | null, ready?, text?, title } or null when there is nothing to show.

// House (client v1.7.3 house page, structures list): every built automation structure (user.home entry whose structure
// type is Automation) shows "Idle" when it has no user.automations record, "Claim" once its run has finished, else the
// recipe. Idle comes first, then finished runs to claim, then the countdown of the run closest to finishing.
export function houseTimer(D, user, now = Date.now()) {
    const runs = automationReports(D, user);
    const autos = user?.automations || {};
    const idle = Object.entries(user?.home || {})
        .filter(([sid, h]) => h && !(Number(h.level) === 0) && D?.structures?.byId?.[sid]?.type === 'Automation' && !autos[sid])
        .map(([sid]) => D.structures.byId[sid].name);
    const done = runs.filter(r => r.end <= now);
    const open = runs.filter(r => r.end > now).sort((a, b) => a.end - b.end);
    if (!idle.length && !runs.length) return null;
    const lines = [
        ...idle.map(n => `${n}: idle`),
        ...done.map(r => `${r.name}: ${r.recipe} finished, claim`),
        ...open.map(r => `${r.name}: ${r.recipe} x${r.batch}, ${formatCountdown((r.end - now) / 1000)} left`),
    ];
    const title = lines.join('\n');
    if (idle.length) return { end: null, ready: true, text: idle.length > 1 ? `${idle.length} idle` : 'Idle', title };
    if (done.length) return { end: null, ready: true, text: 'Claim', title };
    return { end: open[0].end, title };
}

export function adventureTimer(user, now = Date.now()) {
    const end = Date.parse(user?.adventure?.event?.endAt);
    if (!Number.isFinite(end) || end <= now) return null;
    return { end, title: 'Adventure map ends' };
}

export function guildTimer(user, now = Date.now()) {
    const cands = [
        { end: Date.parse(user?.guild?.event?.endDate), title: 'Guild event ends' },
        { end: Date.parse(user?.guild?.trial?.endDate), title: 'Guild trial ends' },
    ].filter(c => Number.isFinite(c.end) && c.end > now).sort((a, b) => a.end - b.end);
    return cands[0] || null;
}

// snap: when the player data was taken; stock and tribute are counted down from then.
export function attunementTimer(D, user, snap, now = Date.now()) {
    if (!user?.attunements?.slots) return null;
    const eff = currentEfficiency(D, user);
    let best = null;
    if (eff) {
        for (const slot of slotDefs(D)) {
            const r = slotReport(D, user, slot, { efficiency: eff.value });
            if (!r.running || !Number.isFinite(r.runoutSeconds)) continue;
            const end = snap + r.runoutSeconds * 1000;
            if (!best || end < best.end) {
                const need = r.needs.find(n => n.key === r.limit);
                const what = r.limit === 'tribute' ? 'tribute' : D.items?.byId?.[need?.itemId]?.name || 'materials';
                best = { end: Math.max(end, now), title: `${slot.name}: runs out of ${what} (≈, while an action runs; efficiency ≥ ${round1(eff.value)}%)` };
            }
        }
    }
    if (best) return best;
    for (const attId of Object.keys(D?.attunements?.byId || {})) {
        if (attunementPassiveReady(user, attId)) return { end: null, ready: true, text: 'Shards', title: 'Attunement shards: a passive level is affordable' };
    }
    return null;
}

const attunementPassiveReady = (user, attId) => !!affordablePassive(user, attId);
const round1 = x => Math.round(x * 10) / 10;

// Display state of one timer: { text, cls, title } (cls: '' | 'rs-warn' | 'rs-ready').
// hoursOnly: "23h" instead of "23h 03m" / "1d 4h" (whole hours, rounded down); under an hour stays "m:ss".
export function timerView(timer, now = Date.now(), warnHours = 0, hoursOnly = false) {
    if (!timer) return null;
    if (timer.ready || timer.end == null) return { text: timer.text || 'Ready', cls: 'rs-ready', title: timer.title || '' };
    const left = Math.max(0, (timer.end - now) / 1000);
    const warn = warnHours > 0 && left < warnHours * 3600;
    const text = left <= 0 ? 'Done' : hoursOnly && left >= 3600 ? `${Math.floor(left / 3600)}h` : formatCountdown(left);
    return { text, cls: left <= 0 ? 'rs-ready' : warn ? 'rs-warn' : '', title: timer.title || '' };
}

export function warnHoursSetting() {
    const v = Number(getSetting('nav-timer-warn-hours', 0));
    return Number.isFinite(v) && v > 0 ? v : 0;
}

// ─── DOM ──────────────────────────────────────────────────────────────────

const CSS = `
nav-component .${TIMER_CLASS} {
    margin-left: 8px;
    font-size: .75rem;
    font-weight: 600;
    letter-spacing: .25px;
    color: #aaa;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
}
nav-component .${TIMER_CLASS}.rs-warn { color: #db6565; }
nav-component .${TIMER_CLASS}.rs-ready { color: #53bd73; }
nav-component .${REMIND_CLASS} {
    margin-left: 6px;
    padding: 0 6px;
    border-radius: 8px;
    font-size: .7rem;
    font-weight: 700;
    line-height: 16px;
    white-space: nowrap;
    color: #1b1b1b;
    background: #e0a84a;
    cursor: help;
}
nav-component .${REMIND_CLASS}.rs-dot {
    width: 8px;
    height: 8px;
    padding: 0;
    border-radius: 50%;
    font-size: 0;
    line-height: 0;
    flex: none;
    display: inline-block;
}
`;

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
}

// The nav row of a target: an unlocked button whose .name reads the label (image as a second check).
export function findNavButton(root, target) {
    for (const btn of root.querySelectorAll('nav-component button')) {
        if (btn.classList.contains('locked')) continue;
        const name = btn.querySelector(':scope > .name');
        if (!name || name.textContent.trim() !== target.name) continue;
        const img = btn.querySelector(':scope > img');
        if (img && !String(img.getAttribute('src') || '').endsWith(target.image)) continue;
        return btn;
    }
    return null;
}

// Puts / updates / removes the timer span of one nav row. Never duplicates.
export function renderTimer(root, target, view) {
    const btn = findNavButton(root, target);
    const stale = root.querySelectorAll(`nav-component .${TIMER_CLASS}[data-rs-key="${target.key}"]`);
    for (const el of stale) if (!btn || el.parentElement !== btn) el.remove();
    if (!btn) return;
    let span = btn.querySelector(`:scope > .${TIMER_CLASS}`);
    if (!view) { span?.remove(); return; }
    if (!span) {
        span = document.createElement('span');
        span.className = TIMER_CLASS;
        span.dataset.rsKey = target.key;
        btn.querySelector(':scope > .name').after(span);
    }
    if (span.textContent !== view.text) span.textContent = view.text;
    const cls = `${TIMER_CLASS}${view.cls ? ' ' + view.cls : ''}`;
    if (span.className !== cls) span.className = cls;
    if (span.title !== view.title) span.title = view.title;
}

// Reminder view: { text, title } from a reminder (weeklyReminders.js); compact = the row also shows a countdown.
export function reminderView(rem, compact = false) {
    if (!rem) return null;
    return { text: compact ? '' : rem.text, title: rem.title || '', dot: !!compact };
}

// Puts / updates / removes the reminder badge of one nav row, after its timer (if any). Never duplicates.
export function renderReminder(root, target, view) {
    const btn = findNavButton(root, target);
    const stale = root.querySelectorAll(`nav-component .${REMIND_CLASS}[data-rs-key="${target.key}"]`);
    for (const el of stale) if (!btn || el.parentElement !== btn) el.remove();
    if (!btn) return;
    let span = btn.querySelector(`:scope > .${REMIND_CLASS}`);
    if (!view) { span?.remove(); return; }
    const anchor = btn.querySelector(`:scope > .${TIMER_CLASS}`) || btn.querySelector(':scope > .name');
    if (!span) {
        span = document.createElement('span');
        span.dataset.rsKey = target.key;
    }
    if (span.previousElementSibling !== anchor) anchor.after(span);
    if (span.textContent !== view.text) span.textContent = view.text;
    const cls = `${REMIND_CLASS}${view.dot ? ' rs-dot' : ''}`;
    if (span.className !== cls) span.className = cls;
    if (span.title !== view.title) span.title = view.title;
}

// Reminders of the cached player data (settings applied). snap: when the data was captured.
export function computeReminders(user, snap, now = Date.now(), settingGet = getSetting, onDefault = getOnDefault) {
    if (!user) return {};
    const safe = fn => { try { return fn(); } catch (e) { return null; } };
    return {
        adventure: onDefault('nav-reminder-adventure') ? safe(() => adventureReminder(user, snap, now)) : null,
        challenges: onDefault('nav-reminder-challenges') ? safe(() => challengeReminder(user, snap, challengeTargetSetting(settingGet), now)) : null,
    };
}

let firstSeen = new WeakMap();
let timer = null;

function computeAll(now) {
    const resp = getCachedUser();
    const user = userOf(resp);
    if (!user) return {};
    if (!firstSeen.has(resp)) firstSeen.set(resp, now);
    const snap = snapshotTime(resp, now, firstSeen.get(resp));
    // Reminders age from the capture time, not the server stamp: a POST answer without its own time keeps the older
    // getUser stamp. They need no game data.
    const captured = getUserSnapshotTime() || snap;
    if (!data.ready) return { user, captured };
    const safe = fn => { try { return fn(); } catch (e) { return null; } };
    return {
        user, captured,
        house: safe(() => houseTimer(data, user, now)),
        attunement: safe(() => attunementTimer(data, user, snap, now)),
        adventure: safe(() => adventureTimer(user, now)),
        guild: safe(() => guildTimer(user, now)),
    };
}

// Timers change only on new player data; recompute those then (and once a minute), tick the text every second.
let cached = {};
let cachedAt = 0;
function tick() {
    const now = Date.now();
    if (now - cachedAt > 60_000) { cached = computeAll(now); cachedAt = now; }
    if (!document.querySelector('nav-component')) return;
    const warn = warnHoursSetting();
    const hoursOnly = !!getSetting('nav-timer-hours-only', false);
    const views = {};
    for (const t of NAV_TARGETS) {
        views[t.key] = timerView(cached[t.key], now, warn, hoursOnly);
        renderTimer(document, t, views[t.key]);
    }
    const rems = computeReminders(cached.user, cached.captured, now);
    for (const t of REMINDER_TARGETS) renderReminder(document, t, reminderView(rems[t.key], !!views[t.key]));
}

export function initNavTimers() {
    if (timer) return;
    ensureStyle();
    const refresh = () => { cachedAt = 0; };
    events.on('user-data', refresh);
    events.on('game-data', refresh);
    timer = setInterval(() => { try { tick(); } catch (e) { console.warn('[RiftScript] nav timers:', e); } }, 1000);
    tick();
}
