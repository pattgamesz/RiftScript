// Loot summary — on the skill page of the action that is running, the game's
// Loot card header gets a live "running for" time, and the card gets two
// rows: the value of the loot collected so far and the value expected for
// that running time.
//
// Game client v1.7.1a, skill-page template: the Loot card only renders while
// the page's action is the running one (`actionActive` = user.action.actionId
// and skillId match the route), together with the `.action-stop` button:
//   div.card > div.header > div.name "Loot" [+ div.time + div.amount when a
//   craft amount is set], then per item div.row > div.image > img, div.name,
//   div.amount (layoutNumber), div.worth (NPC price x amount + coin icon).
// The card's loot is everything collected since user.action.startDate (the
// client replays the loops since startDate on load).
//
// Running time: now - user.action.startDate, from the game's own startAction
// answer ({ action: {actionId, skillId, startDate, ...}, challenge }, seen via
// the page bridge) or else from the shared player cache (getUser payload).
// Expected loot: data.drops per action (chance x expected amount; FAILED,
// RARE and UNIQUE drops are not counted, as in the estimator) x actions/hour
// x hours x the loot-roll chance. Actions/hour: the game's own Estimates tab for this action when it
// has been read (reader.js 'game-estimates'), else the estimator's number for
// this action, else the action's base speed.
//
// Loot-roll chance [client v1.7.3 Fs()/Gs(): et(chance)]: the whole loot
// step runs once more with the Stats tab's "Double <Skill> Loot Chance"
// (combat), "Double <Skill> Yield Chance" plus the Bountiful Harvest tome's
// extra-gather chance (gathering) or "<Skill> Multi Craft Chance" (crafting).
// Taken from the game's own functions (gameCalc.lootChances), else from the
// Stats tab row when it was on screen for this action.
//
// Values: market price from the last market visit (<= 24 h), else NPC price;
// each row says which and how old the market prices are.
import * as events from '../core/events.js';
import { getCachedUser, getUserSnapshotTime } from '../core/userCache.js';
import { onGameResponse } from '../bridge/captures.js';
import { parseNumber, pollWhileVisible } from '../core/util.js';
import { data } from '../game/data.js';
import { getMarketPrice } from '../game/marketReader.js';
import { isCountedDrop, dropPerHour, fallbackActionsPerHour } from './estimator.js';
import { gameCalc } from '../bridge/gameCalc.js';
import { valueOfLines, sourceLabel, formatGold, formatCount } from './itemValue.js';

const CSS_ID = 'rs-loot-summary-css';
const ELAPSED_CLASS = 'rs-ls-elapsed';
const SUMMARY_CLASS = 'rs-ls-summary';
const APH_KEY = 'riftscript_loot_summary_aph_v1';
const APH_MAX_AGE_MS = 24 * 60 * 60_000;

let started = false;
let aphStore = null;   // { [skill|action]: { aph, time } } from the game's Estimates tab
let liveAction = null; // { actionId, skillId, startMs, at } from the game's startAction answer
const statsChance = new Map(); // skill|action -> % read from the Stats tab

const GATHER_SKILLS = new Set(['1', '2', '5', '9', '13', '17']);
const BOUNTIFUL_TOME_SLOT = 251;
const BOUNTIFUL_PASSIVE = 10;

// ─── Pure helpers (tested) ────────────────────────────────

// getUser payload ({ version, user, time }) -> the running action, or null.
export function runningActionOf(resp) {
    const user = resp?.user ?? resp;
    const a = user?.action;
    if (!a || a.actionId == null || a.skillId == null) return null;
    const startMs = typeof a.startDate === 'number' ? a.startDate : Date.parse(a.startDate);
    return { actionId: String(a.actionId), skillId: String(a.skillId), startMs: Number.isFinite(startMs) ? startMs : null };
}

// The game's startAction / stopAction answers -> the running action.
// Returns the new live action, null when the action stopped, or undefined
// when the capture says nothing about it.
export function actionFromCapture(cap) {
    if (!cap || String(cap.method || '').toUpperCase() !== 'POST' || !(cap.status >= 200 && cap.status < 300)) return undefined;
    if (cap.endpoint === 'stopAction') return null;
    if (cap.endpoint !== 'startAction') return undefined;
    const r = runningActionOf({ user: { action: cap.body?.action } });
    return r ? { ...r, at: cap.at || Date.now() } : undefined;
}

// Newest source wins: the startAction answer when it is newer than the
// cached player payload, else the cached payload's action.
export function pickRunning(live, cachedResp, cachedAt) {
    const cached = runningActionOf(cachedResp);
    if (live && (!cached || !(cachedAt > live.at))) return live;
    return cached;
}

export function matchesAction(running, skillId, actionId) {
    return !!running && running.skillId === String(skillId) && running.actionId === String(actionId);
}

// "45s", "4m 12s", "1h 02m", "2d 03h".
export function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '—';
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const p2 = n => String(n).padStart(2, '0');
    if (d) return `${d}d ${p2(h)}h`;
    if (h) return `${h}h ${p2(m)}m`;
    if (m) return `${m}m ${p2(sec)}s`;
    return `${sec}s`;
}

// Loot card rows [{ name, image, amountText }] -> { [itemId]: amount }.
export function parseLootRows(rows, items) {
    const out = {};
    for (const r of rows || []) {
        const name = String(r.name || '').trim();
        let item = name ? items?.byName?.[name] : null;
        if (!item && r.image) item = items?.byImage?.[String(r.image).split('/').pop()];
        if (!item) continue;
        const amount = parseNumber(String(r.amountText || ''));
        if (!(amount > 0)) continue;
        out[item.id] = (out[item.id] || 0) + amount;
    }
    return out;
}

// Bountiful Harvest tome [client Ia()]: % chance to gather one more time,
// doubled by its mastery passive.
export function harvestChance(user, itemsById) {
    const id = user?.equipment?.[BOUNTIFUL_TOME_SLOT]?.id;
    const item = id != null ? itemsById?.[id] : null;
    const st = item?.stats?.global && typeof item.stats.global === 'object' ? item.stats.global : item?.stats;
    const v = Number(st?.harvestChance) || 0;
    return v * (user?.masteries?.passives?.[BOUNTIFUL_PASSIVE]?.level ? 2 : 1);
}

// % chance the loot step runs once more for this action. `chances` = the
// game's { combatLoot, gatherYield, multiCraft } (each 0 outside its own
// skill kind); `harvest` = harvestChance(), counted for gathering only.
export function lootRollChance({ chances, skillId, harvest = 0 }) {
    if (!chances) return null;
    const n = k => Number(chances[k]) || 0;
    const gather = GATHER_SKILLS.has(String(skillId));
    return n('combatLoot') + n('gatherYield') + n('multiCraft') + (gather ? harvest : 0);
}

// Stats tab rows [{ name, value }] -> the loot-roll %, or null when absent.
export function parseStatsChance(rows) {
    for (const r of rows || []) {
        const name = String(r.name || '').replace(/\s+/g, ' ').trim();
        if (!/^(Double .+ (Loot|Yield) Chance|.+ Multi Craft Chance)$/i.test(name)) continue;
        const m = /-?\d[\d,]*(\.\d+)?/.exec(String(r.value || ''));
        if (m) return parseFloat(m[0].replace(/,/g, ''));
    }
    return null;
}

// Expected items for `hours` of the action: [{ itemId, amount }].
// `lootChance` = % chance the loot step runs once more.
export function expectedLoot(drops, actionsPerHour, hours, lootChance = 0) {
    const out = new Map();
    if (!(actionsPerHour > 0) || !(hours > 0)) return [];
    const roll = 1 + Math.max(0, Number(lootChance) || 0) / 100;
    for (const d of drops || []) {
        if (!isCountedDrop(d) || d.item == null) continue;
        const amount = dropPerHour(d, actionsPerHour) * hours * roll;
        if (!(amount > 0)) continue;
        out.set(d.item, (out.get(d.item) || 0) + amount);
    }
    return [...out].map(([itemId, amount]) => ({ itemId, amount }));
}

// Actions/hour for this action: the game's Estimates tab value read on this
// action, else the estimator's number for it, else the base speed.
export function pickActionsPerHour({ stored, estimation, action, skillId, actionId }) {
    if (stored?.aph > 0) return { value: stored.aph, source: 'game Estimates' };
    if (estimation && String(estimation.skillId) === String(skillId) && String(estimation.actionId) === String(actionId)
        && estimation.actionsPerHour > 0) {
        return { value: estimation.actionsPerHour, source: 'estimator' };
    }
    const base = fallbackActionsPerHour(action?.speed);
    return base > 0 ? { value: base, source: 'base speed' } : { value: 0, source: null };
}

// Collected and expected values. `loot` = { [itemId]: amount }.
export function lootSummary({ loot, drops, actionsPerHour, hours, lootChance = 0, itemsById, lookup = getMarketPrice }) {
    const collectedLines = Object.entries(loot || {}).map(([itemId, amount]) => ({ itemId, amount }));
    const collected = valueOfLines(collectedLines, itemsById, lookup);
    const expected = hours > 0 && actionsPerHour > 0
        ? valueOfLines(expectedLoot(drops, actionsPerHour, hours, lootChance), itemsById, lookup)
        : null;
    return { collected, expected };
}

// ─── Actions/hour from the game's Estimates tab ───────────

function loadAph() {
    if (aphStore) return aphStore;
    try { aphStore = JSON.parse(localStorage.getItem(APH_KEY) || 'null') || {}; } catch (e) { aphStore = {}; }
    return aphStore;
}

function saveAph() {
    try { localStorage.setItem(APH_KEY, JSON.stringify(aphStore)); } catch (e) { /* quota */ }
}

// reader.js emits 'game-estimates' ({ skill, actionsPerHour, ... }) only while
// the Estimates tab is on screen, so the action shown at that moment is the
// one the numbers belong to.
function onGameEstimates(est) {
    if (!(est?.actionsPerHour > 0)) return;
    const ids = currentIds();
    if (!ids || String(est.skill) !== String(ids.skillId)) return;
    const store = loadAph();
    const key = `${ids.skillId}|${ids.actionId}`;
    const prev = store[key];
    if (prev && prev.aph === est.actionsPerHour && Date.now() - prev.time < 60_000) return;
    store[key] = { aph: est.actionsPerHour, time: Date.now() };
    saveAph();
}

function storedAph(skillId, actionId) {
    const v = loadAph()[`${skillId}|${actionId}`];
    return v && Date.now() - v.time < APH_MAX_AGE_MS ? v : null;
}

// ─── DOM ──────────────────────────────────────────────────

function currentIds() {
    const page = events.last('page');
    if (page?.type !== 'action' || !data.ready) return null;
    const action = data.actions.byId[page.action] || data.actions.byTechnicalName?.[page.actionRaw];
    const skill = data.skills.byId[page.skill] || data.skills.byTechnicalName?.[page.skillRaw];
    if (!action || !skill) return null;
    return { skillId: skill.id, actionId: action.id, action };
}

function findLootCard() {
    const $name = $('skill-page .card > .header > .name').filter((_i, el) => $(el).text().trim() === 'Loot');
    return $name.first().closest('.card');
}

function readLootCard($card) {
    const rows = [];
    $card.children('.row').each((_i, el) => {
        const $el = $(el);
        rows.push({
            name: $el.children('.name').first().text(),
            image: $el.find('img').first().attr('src') || '',
            amountText: $el.children('.amount').first().text(),
        });
    });
    return parseLootRows(rows, data.items);
}

// The Stats tab's loot-roll row, while that tab is on screen.
function readStatsChance(ids) {
    const rows = [];
    $('skill-page .card .row').each((_i, el) => {
        const $el = $(el);
        rows.push({ name: $el.children().first().text(), value: $el.children().last().text() });
    });
    const pct = parseStatsChance(rows);
    const key = `${ids.skillId}|${ids.actionId}`;
    if (pct !== null) statsChance.set(key, pct);
    return statsChance.has(key) ? statsChance.get(key) : null;
}

function currentLootChance(ids) {
    const fromDom = readStatsChance(ids);
    let chances = null;
    try { chances = gameCalc.available() ? gameCalc.lootChances(ids.skillId, ids.actionId) : null; } catch (e) { chances = null; }
    const fromGame = lootRollChance({ chances, skillId: ids.skillId, harvest: harvestChance(getCachedUser()?.user ?? getCachedUser(), data.items.byId) });
    return fromGame ?? fromDom ?? 0;
}

function cleanup() {
    $(`.${ELAPSED_CLASS}, .${SUMMARY_CLASS}`).remove();
}

const CLOCK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" width="16" height="16"><path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>';
const COIN = '<img src="/assets/misc/coin.png" alt="">';

function ensureInjected($card) {
    const $header = $card.children('.header').first();
    let $elapsed = $header.children(`.${ELAPSED_CLASS}`);
    if (!$elapsed.length) {
        $elapsed = $(`<div class="${ELAPSED_CLASS}" title="Running time of this action (RiftScript)">${CLOCK_SVG}<span></span></div>`);
        $header.children('.name').first().after($elapsed);
    }
    let $summary = $card.children(`.${SUMMARY_CLASS}`);
    if ($summary.length > 1) { $summary.slice(1).remove(); $summary = $summary.first(); }
    if (!$summary.length) {
        $summary = $(`<div class="${SUMMARY_CLASS}">
            <div class="rs-ls-row" data-row="collected"><div class="rs-ls-label"><div class="rs-ls-title">Loot value</div><div class="rs-ls-sub"></div></div><div class="rs-ls-worth"><span></span>${COIN}</div></div>
            <div class="rs-ls-row" data-row="expected"><div class="rs-ls-label"><div class="rs-ls-title">Expected</div><div class="rs-ls-sub"></div></div><div class="rs-ls-worth"><span></span>${COIN}</div></div>
        </div>`);
        $card.append($summary);
    } else if (!$summary.is(':last-child')) {
        $card.append($summary); // keep the rows below the item list
    }
    return { $elapsed, $summary };
}

function setText($el, text) {
    if ($el.text() !== text) $el.text(text);
}

function setHtml($el, html) {
    if ($el.data('rsHtml') !== html) { $el.html(html); $el.data('rsHtml', html); }
}

function tick() {
    const ids = currentIds();
    if (!ids) { cleanup(); return; }
    const $card = findLootCard();
    // The game renders the Loot card and the Stop button only for the running action.
    if (!$card.length || !$('skill-page .action-stop').length) { cleanup(); return; }

    const running = pickRunning(liveAction, getCachedUser(), getUserSnapshotTime());
    const known = matchesAction(running, ids.skillId, ids.actionId) && running.startMs != null;

    const { $elapsed, $summary } = ensureInjected($card);
    const now = Date.now();
    const elapsed = known ? Math.max(0, now - running.startMs) : null;
    $elapsed.toggle(known);
    if (known) setText($elapsed.children('span'), formatDuration(elapsed));

    const loot = readLootCard($card);
    const aph = pickActionsPerHour({
        stored: storedAph(ids.skillId, ids.actionId),
        estimation: events.last('estimation'),
        action: ids.action,
        skillId: ids.skillId,
        actionId: ids.actionId,
    });
    const lootChance = currentLootChance(ids);
    const { collected, expected } = lootSummary({
        loot,
        drops: data.drops.byAction[ids.actionId] || [],
        actionsPerHour: aph.value,
        hours: known ? elapsed / 3_600_000 : 0,
        lootChance,
        itemsById: data.items.byId,
    });

    const $c = $summary.children('[data-row="collected"]');
    setText($c.find('.rs-ls-worth > span'), formatGold(collected.total));
    setText($c.find('.rs-ls-sub'), Object.keys(loot).length ? sourceLabel(collected, now) : 'nothing collected yet');

    const $e = $summary.children('[data-row="expected"]');
    if (!known) {
        setText($e.find('.rs-ls-worth > span'), '—');
        setText($e.find('.rs-ls-sub'), 'waiting for the action start time');
        setHtml($e.find('.rs-ls-title'), 'Expected');
    } else if (!expected) {
        setText($e.find('.rs-ls-worth > span'), '—');
        setText($e.find('.rs-ls-sub'), 'no actions/hour for this action');
        setHtml($e.find('.rs-ls-title'), 'Expected');
    } else {
        setText($e.find('.rs-ls-worth > span'), formatGold(expected.total));
        const ratio = expected.total > 0 && collected.total > 0 ? collected.total / expected.total - 1 : null;
        const chip = ratio === null ? '' : ` <span class="rs-ls-chip ${ratio >= 0 ? 'rs-ls-up' : 'rs-ls-down'}" title="Collected vs expected">${ratio >= 0 ? '+' : ''}${Math.round(ratio * 100)}%</span>`;
        setHtml($e.find('.rs-ls-title'), `Expected${chip}`);
        setText($e.find('.rs-ls-sub'),
            `${formatCount(aph.value)} actions/h (${aph.source})${lootChance > 0 ? ` · +${formatPct(lootChance)} loot chance` : ''} · ${expected.lines.length ? sourceLabel(expected, now) : 'no counted drops'}`);
    }
}

function formatPct(v) {
    return `${Math.round(v * 10) / 10}%`;
}

const CSS = `
.${ELAPSED_CLASS} {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: var(--margin, 12px);
    color: #aaa;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.${ELAPSED_CLASS} svg { color: #aaa; flex-shrink: 0; }
.${SUMMARY_CLASS} { border-top: 1px dashed rgba(255,255,255,.1); }
.${SUMMARY_CLASS} .rs-ls-row {
    display: flex;
    align-items: center;
    padding: 12px var(--gap, 16px);
    width: 100%;
    box-sizing: border-box;
}
.${SUMMARY_CLASS} .rs-ls-row + .rs-ls-row { border-top: 1px solid #263849; }
.${SUMMARY_CLASS} .rs-ls-label { flex: 1; min-width: 0; }
.${SUMMARY_CLASS} .rs-ls-title { font-weight: 600; letter-spacing: .25px; display: flex; align-items: center; gap: 8px; }
.${SUMMARY_CLASS} .rs-ls-sub {
    color: #aaa;
    font-size: .85em;
    margin-top: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.${SUMMARY_CLASS} .rs-ls-worth {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-shrink: 0;
    margin-left: var(--margin, 12px);
    font-variant-numeric: tabular-nums;
}
.${SUMMARY_CLASS} .rs-ls-worth img { width: 16px; height: 16px; margin-left: 4px; }
.${SUMMARY_CLASS} .rs-ls-chip {
    font-size: .75em;
    font-weight: 600;
    padding: 1px 6px;
    border-radius: 4px;
    background: #ffffff0a;
}
.${SUMMARY_CLASS} .rs-ls-up { color: #53bd73; }
.${SUMMARY_CLASS} .rs-ls-down { color: #db6565; }
`;

function injectCss() {
    if (document.getElementById(CSS_ID)) return;
    const style = document.createElement('style');
    style.id = CSS_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}

export function initLootSummary() {
    if (started) return;
    started = true;
    injectCss();
    events.on('game-estimates', onGameEstimates);
    events.on('page', () => { cleanup(); setTimeout(tick, 0); });
    events.on('user-data', () => tick());
    onGameResponse(cap => {
        const a = actionFromCapture(cap);
        if (a === undefined) return;
        liveAction = a;
        tick();
    });
    pollWhileVisible(tick, 1000);
}
