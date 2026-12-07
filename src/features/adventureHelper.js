// Adventure map helper (game v1.7.3 map crafting). Read-only, from the cached player data and the game data.
//
// On the Adventure page (<adventure-page>) it adds:
//   - a "Map Helper" card right after the game's Stats card: Map Effect, Tier Points, the weekly Research Points
//     upgrade, the free daily tier-up, the Tier Points the current adventure pays, and per map which passive a
//     Tier Points / Research Points upgrade would raise;
//   - small badges on the passives of the map lists (Storage, Adventure, the map dialog): the passive a TP / RP
//     upgrade or the free daily tier-up would raise, the real chance of T11/T12 passives, and a "Keep" tag on maps
//     the game asks about before selling.
//
// Rules (game client v1.7.3; minified names):
//   passive chance  Ni() = amount x min(tier, 10) x (1 + Map Effect/100)        [Lt(), rB = 10]
//                   The Storage list shows _o() = amount x tier x (1 + Map Effect/100) (tier not capped), so a T11/T12
//                   passive is shown higher there than it works during an adventure.
//   Map Effect      wo() = min(2 x stats.adventure.totalEvents, Exploring level, 100)
//   Tier Points     po() = stats.adventure.tierPoints - stats.adventure.spentTierPoints
//   Map Points      ua() = stats.adventure.mapPoints - stats.adventure.spentMapPoints
//   crafts [hj]     "3" Upgrade the first locked passive (max T8), free, dailyLimit 1 (counter adventure.upgradeAmount;
//                       when used the game offers "4" for 18 Map Points instead)
//                   "8" Use Tier Points to upgrade the first locked T8 or T9 passive: 10 TP
//                   "9" the same for 100,000 Research Points, weeklyLimit 1
//   targets ei()    crafts 3/4: first locked passive with tier < 8; crafts 8/9: first locked passive with 8 <= tier < 10 [H7 = 8]
//   weekly counter  nr() = adventure.weeklyCraftAmount while now < adventure.weeklyCraftResetAt, else 0
//   daily counters  adventure.upgradeAmount / createAmount count until adventure.createResetAt (the page asks the server
//                   for fresh counters once that time has passed)
//   TP reward       Ta(): adventure.event.tierPointRewardId, else Common for adventures started from 2026-12-07T00:01Z
//                   [CL] (none before); ZD = { Common 1, Uncommon 2, Rare 4, Legendary 8 } TP. The game's info text
//                   calls the amount random; it is fixed when the adventure starts.
//   keep            vo(): Legendary maps and maps with a T9+ passive; the game asks before selling them.
//
// Page layout (adventure-page template): map lists render per map a `button.row` (.image, .name > .title "<Skill> Map",
// .tags > rarity) followed by a `.stats` block with one `.stat` per passive ("<x>% <passive name>", span.tier
// "T<tier>" + "Locked"). The map dialog renders a `.header` (same .name / .tags) followed by the same `.stats` block.
import * as settings from '../core/settings.js';
import { getCachedUser } from '../core/userCache.js';
import { expToLevel } from '../core/util.js';
import { data } from '../game/data.js';
import { mapPassiveChance, mapEffectOf, MAP_TIER_CAP } from './modifiers.js';
import { formatCountdown } from './attunementMath.js';
import { pageLoop, injectCssOnce, escapeHtml } from './pageOverlayKit.js';

export const SETTING_KEY = 'adventure-helper';

export const HIGH_TIER_MIN = 8;              // [client H7]
export const TP_TIER_COST = 10;              // craft "8" tierPoints
export const RP_TIER_COST = 100_000;         // craft "9" researchPoints
export const RP_TIER_WEEKLY = 1;             // craft "9" weeklyLimit
export const FREE_TIER_DAILY = 1;            // craft "3" dailyLimit
export const PAID_TIER_MP = 18;              // craft "4" points
export const RARITY = { 1: 'Common', 2: 'Uncommon', 3: 'Rare', 4: 'Legendary' };
export const TIER_POINT_REWARD = { 1: 1, 2: 2, 3: 4, 4: 8 }; // [client ZD]
export const TIER_POINTS_SINCE = Date.parse('2026-12-07T00:01:00.000Z'); // [client CL]
const LEGENDARY = 4;
const KEEP_TIER = 9;

const CARD_ID = 'rs-adv-helper';
const STYLE_ID = 'rs-adv-helper-css';
const BADGES = 'rs-adv-badges';
const KEEP_TAG = 'rs-adv-keep';

const num = x => (Number.isFinite(+x) ? +x : 0);
const stamp = s => { const t = Date.parse(s); return Number.isFinite(t) ? t : NaN; };

// ─── pure rules (tested) ──────────────────────────────────────────────────

export const tierPointsLeft = u => num(u?.stats?.adventure?.tierPoints) - num(u?.stats?.adventure?.spentTierPoints);
export const mapPointsLeft = u => num(u?.stats?.adventure?.mapPoints) - num(u?.stats?.adventure?.spentMapPoints);
export const exploringLevel = u => expToLevel(num(u?.skills?.[17]?.exp));
export const mapEffect = u => mapEffectOf(num(u?.stats?.adventure?.totalEvents), exploringLevel(u));

// RP tier-ups used this week [client nr()] and when that counter resets (null when nothing counts).
export function weeklyRpCrafts(u, now = Date.now()) {
    const a = u?.adventure || {};
    const reset = stamp(a.weeklyCraftResetAt);
    const used = Number.isFinite(reset) && now < reset ? num(a.weeklyCraftAmount) : 0;
    return { used, limit: RP_TIER_WEEKLY, resetAt: used > 0 ? reset : null };
}

// The free daily tier-up: used once adventure.upgradeAmount reached the limit, until adventure.createResetAt.
export function dailyTierUp(u, now = Date.now()) {
    const a = u?.adventure || {};
    const reset = stamp(a.createResetAt);
    const stale = Number.isFinite(reset) && now >= reset;
    const used = stale ? 0 : num(a.upgradeAmount);
    return { used, limit: FREE_TIER_DAILY, free: used < FREE_TIER_DAILY, resetAt: !stale && Number.isFinite(reset) ? reset : null };
}

// Index of the passive crafts 8/9 raise [client ei()]: first locked passive with 8 <= tier < 10, or -1.
export const highTierTarget = passives => (passives || []).findIndex(p => p?.isLocked && num(p.tier) >= HIGH_TIER_MIN && num(p.tier) < MAP_TIER_CAP);
// Index of the passive crafts 3/4 raise [client ei()]: first locked passive below tier 8, or -1.
export const dailyTierTarget = passives => (passives || []).findIndex(p => p?.isLocked && num(p.tier) < HIGH_TIER_MIN);
// The game asks before selling these [client vo()].
export const keepWorthy = m => num(m?.rarityId) === LEGENDARY || (m?.passives || []).some(p => num(p?.tier) >= KEEP_TIER);

// Tier Points the current adventure pays when claimed [client Ta(), ZD]; null without an adventure (or one from before TP).
export function eventTierPoints(u) {
    const ev = u?.adventure?.event;
    if (!ev) return null;
    let id = ev.tierPointRewardId;
    if (!id) {
        const start = stamp(ev.startAt);
        if (Number.isFinite(start) && start < TIER_POINTS_SINCE) return null;
        id = '1';
    }
    const points = TIER_POINT_REWARD[id];
    return points ? { rarityId: Number(id), rarity: RARITY[id], points } : null;
}

// "Chance to gain additional Exploring XP" -> "Exploring XP" (short labels for the badges and the card).
export function shortPassiveName(name) {
    const n = String(name || '').replace(/\s*\(materials required\)\s*/i, ' ').replace(/\s+/g, ' ').trim();
    let m;
    if ((m = n.match(/^Chance to gain additional (.+)$/i))) return m[1];
    if ((m = n.match(/^Chance to transfer XP gained to the (.+?) Skill$/i))) return `XP share to ${m[1]}`;
    if ((m = n.match(/^Chance to \w+ an additional same tier (.+?) and gain (.+)$/i))) return `Extra ${m[1]} + ${m[2]}`;
    if ((m = n.match(/^Chance to \w+ an additional same tier (.+)$/i))) return `Extra ${m[1]}`;
    if ((m = n.match(/^Chance to \w+ an additional equal or lower tier (.+)$/i))) return `Extra lower tier ${m[1]}`;
    return n;
}

// One stored map with every number the helper shows. `defs` = { [passiveId]: { name, amount } }.
export function mapReport(map, { defs = {}, effect = 0, skillName = null } = {}) {
    const passives = (Array.isArray(map?.passives) ? map.passives : []).map(p => {
        const def = defs[p?.id] || null;
        const tier = num(p?.tier);
        return {
            id: p?.id != null ? String(p.id) : null,
            name: def?.name || null,
            short: def ? shortPassiveName(def.name) : `Passive ${p?.id}`,
            tier,
            locked: !!p?.isLocked,
            amount: def ? num(def.amount) : null,
            chance: def ? mapPassiveChance(def.amount, tier, 1, effect) : null,
            capped: tier > MAP_TIER_CAP,
        };
    });
    const step = i => {
        if (i < 0) return null;
        const p = passives[i];
        const to = p.tier + 1;
        return { index: i, from: p.tier, to, short: p.short, chance: p.chance,
            next: p.amount != null ? mapPassiveChance(p.amount, to, 1, effect) : null };
    };
    const rarityId = num(map?.rarityId) || 1;
    return {
        mapId: map?.mapId != null ? String(map.mapId) : null,
        skillId: map?.skillId != null ? String(map.skillId) : null,
        skillName,
        rarityId,
        rarity: RARITY[rarityId] || 'Common',
        favourite: !!map?.isFavourite,
        keep: keepWorthy(map),
        passives,
        high: step(highTierTarget(map?.passives)),
        daily: step(dailyTierTarget(map?.passives)),
    };
}

// Passive table from the game data (`mapPassives`) as { id: { name, amount } }.
export function passiveDefs(gameData = data) {
    const out = {};
    for (const r of gameData?.mapPassives?.list || []) {
        if (r?.id == null || r.type == null || r.base != null) continue;
        out[String(r.id)] = { name: r.name, amount: num(r.amount) };
    }
    return out;
}

const skillNameOf = (gameData, id) => gameData?.skills?.byId?.[id]?.name || gameData?.skills?.byId?.[id]?.displayName || null;

// Everything the card and the badges need, from one player payload.
export function helperState(u, { gameData = data, now = Date.now() } = {}) {
    if (!u?.adventure) return null;
    const defs = passiveDefs(gameData);
    const effect = mapEffect(u);
    const tp = tierPointsLeft(u);
    const rp = num(u.researchPoints);
    const weekly = weeklyRpCrafts(u, now);
    const maps = Object.values(u.adventure.storage || {})
        .filter(m => m && typeof m === 'object')
        .map(m => mapReport(m, { defs, effect, skillName: skillNameOf(gameData, m.skillId) }));
    const ev = u.adventure.event || null;
    const endAt = stamp(ev?.endAt);
    return {
        effect,
        uncappedEffect: Math.min(2 * num(u.stats?.adventure?.totalEvents), 100),
        events: num(u.stats?.adventure?.totalEvents),
        exploring: exploringLevel(u),
        tierPoints: tp,
        tpUpgrades: Math.max(0, Math.floor(tp / TP_TIER_COST)),
        mapPoints: mapPointsLeft(u),
        researchPoints: rp,
        weekly,
        canTp: tp >= TP_TIER_COST,
        canRp: rp >= RP_TIER_COST && weekly.used < weekly.limit,
        daily: dailyTierUp(u, now),
        event: ev ? { active: Number.isFinite(endAt) && now < endAt, endAt, skillName: skillNameOf(gameData, ev.skillId), reward: eventTierPoints(u) } : null,
        maps,
    };
}

// ─── matching the game's map rows to stored maps ──────────────────────────

const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

// Key of one map as the page shows it: skill, rarity, then name / tier / lock of every passive in order.
export function mapKey({ skillName, rarity, passives }) {
    return [norm(skillName), norm(rarity), ...(passives || []).map(p => `${norm(p.name)}|${num(p.tier)}|${p.locked ? 1 : 0}`)].join('~');
}

// One rendered passive: "12.5% Chance to gain additional Woodcutting XP" + "T8 Locked" -> { name, tier, locked }.
export function parsePassiveText(mainText, tierText) {
    const main = String(mainText ?? '').replace(/\s+/g, ' ').trim();
    const name = main.replace(/^[\d.,]+\s*%\s*/, '');
    const t = String(tierText ?? '').match(/T\s*(\d+)/);
    return { name, tier: t ? Number(t[1]) : 0, locked: /\bLocked\b/i.test(String(tierText ?? '')) };
}

// "Woodcutting Map" -> "Woodcutting"; anything else -> null.
export function skillFromTitle(text) {
    const m = String(text ?? '').replace(/\s+/g, ' ').trim().match(/^(.+?) Map$/);
    return m ? m[1] : null;
}

// ─── card ─────────────────────────────────────────────────────────────────

const pct = n => (Number.isFinite(n) ? `${(Math.round(n * 100) / 100).toFixed(2).replace(/\.?0+$/, '')}%` : '–');
const intl = n => Math.round(num(n)).toLocaleString('en-US');
const until = (t, now) => (Number.isFinite(t) ? formatCountdown((t - now) / 1000) : '');
const rarityClass = id => ({ 2: 'rs-adv-uncommon', 3: 'rs-adv-rare', 4: 'rs-adv-legendary' }[id] || '');

function row(label, sub, value, valueClass = '') {
    return `<div class="rs-adv-row"><div class="rs-adv-col"><div>${label}</div>${sub ? `<div class="rs-adv-sub">${sub}</div>` : ''}</div>`
        + `<div class="rs-adv-val ${valueClass}">${value}</div></div>`;
}

function stepText(s) {
    const gain = s.chance != null && s.next != null ? ` (${pct(s.chance)} → ${pct(s.next)})` : '';
    return `${escapeHtml(s.short)} T${s.from} → T${s.to}${gain}`;
}

export function panelHtml(st, now = Date.now()) {
    const parts = [`<div class="rs-adv-header"><div class="rs-adv-title">Map Helper</div><div class="rs-adv-tag">RiftScript</div></div>`];

    const effectSub = `2% per finished adventure (${intl(st.events)}), capped at your Exploring level (${st.exploring}) and 100%.`
        + ` Passive chance = amount × tier (max T${MAP_TIER_CAP}) × (1 + Map Effect).`;
    parts.push(row('Map Effect', escapeHtml(effectSub), `+${pct(st.effect)}`));

    const tpSub = st.canTp
        ? `${st.tpUpgrades} upgrade${st.tpUpgrades === 1 ? '' : 's'} of a locked T8 / T9 passive (${TP_TIER_COST} TP each)`
        : `${TP_TIER_COST} TP upgrade a locked T8 / T9 passive · ${TP_TIER_COST - Math.max(0, st.tierPoints)} TP to go`;
    parts.push(row('Tier Points', tpSub, `${intl(st.tierPoints)} TP`, st.canTp ? 'rs-adv-good' : ''));

    const w = st.weekly;
    const rpSub = w.used >= w.limit
        ? `used this week${w.resetAt ? ` · resets in ${until(w.resetAt, now)}` : ''}`
        : st.researchPoints >= RP_TIER_COST
            ? `available: ${intl(RP_TIER_COST)} RP for a locked T8 / T9 passive`
            : `${intl(RP_TIER_COST)} RP needed · you have ${intl(st.researchPoints)} RP`;
    parts.push(row('Research Points upgrade', rpSub, `${w.used} / ${w.limit} weekly`, st.canRp ? 'rs-adv-good' : ''));

    const d = st.daily;
    const dSub = d.free
        ? 'raises the first locked passive below T8 by one tier (up to T8)'
        : `used today${d.resetAt ? ` · resets in ${until(d.resetAt, now)}` : ''} · more cost ${PAID_TIER_MP} Map Points each (you have ${intl(st.mapPoints)} MP)`;
    parts.push(row('Free daily tier-up', dSub, d.free ? 'Available' : `${d.used} / ${d.limit}`, d.free ? 'rs-adv-good' : ''));

    if (st.event) {
        const r = st.event.reward;
        const what = st.event.active ? `Running adventure${st.event.skillName ? ` (${escapeHtml(st.event.skillName)})` : ''}` : 'Finished adventure, ready to claim';
        const sub = r ? `${what} · ${r.rarity} reward` : `${what} · started before Tier Points existed`;
        parts.push(row('Adventure reward', sub, r ? `+${r.points} TP` : '–', r ? rarityClass(r.rarityId) : ''));
    } else {
        parts.push(row('Adventure reward', 'each finished adventure gives Common 1, Uncommon 2, Rare 4 or Legendary 8 TP; the game picks it, shown on the Claim screen', '–'));
    }

    // Per map: what a TP / RP upgrade would raise.
    const maps = [...st.maps].sort((a, b) => (b.high ? 1 : 0) - (a.high ? 1 : 0) || b.rarityId - a.rarityId || String(a.skillName).localeCompare(String(b.skillName)));
    const withTarget = maps.filter(m => m.high);
    let mapsHtml = '';
    for (const m of withTarget) {
        const title = `${escapeHtml(m.skillName || 'Unknown')} Map <span class="${rarityClass(m.rarityId)}">${m.rarity}</span>${m.keep ? ' <span class="rs-adv-pill">Keep</span>' : ''}`;
        const how = [st.canTp ? 'Tier Points' : null, st.canRp ? 'Research Points' : null].filter(Boolean);
        const sub = `TP / RP upgrade → ${stepText(m.high)}`;
        mapsHtml += row(title, sub, how.length ? how.join(' or ') : 'not affordable now', how.length ? 'rs-adv-good' : 'rs-adv-dim');
    }
    const rest = maps.length - withTarget.length;
    const restNote = maps.length
        ? `${rest ? `${rest} other map${rest === 1 ? ' has' : 's have'} no locked T8 / T9 passive. ` : ''}TP and RP upgrades raise the first locked passive with tier 8 or 9 (up to T${MAP_TIER_CAP}). Badges on the map lists show the targets.`
        : 'No maps in storage.';
    parts.push(`<div class="rs-adv-section">Upgrade targets</div>${mapsHtml}<div class="rs-adv-info">${escapeHtml(restNote)}</div>`);
    return parts.join('');
}

// ─── DOM ──────────────────────────────────────────────────────────────────

const CSS = `
#${CARD_ID} { background-color: #0d2234; box-shadow: 0 6px 12px -6px #0006; border-radius: 4px; margin-top: var(--gap, 12px); color: #fff; }
#${CARD_ID} .rs-adv-header { display: flex; align-items: center; padding: 12px var(--gap, 12px); }
#${CARD_ID} .rs-adv-title { font-weight: 600; letter-spacing: .25px; }
#${CARD_ID} .rs-adv-tag { margin-left: auto; color: #aaa; font-size: .75rem; }
#${CARD_ID} .rs-adv-row { display: flex; align-items: center; gap: var(--margin, 8px); padding: 10px var(--gap, 12px); border-top: 1px solid #263849; min-height: 48px; box-sizing: border-box; }
#${CARD_ID} .rs-adv-col { flex: 1; overflow: hidden; }
#${CARD_ID} .rs-adv-sub { color: #aaa; font-size: .875rem; }
#${CARD_ID} .rs-adv-val { margin-left: auto; text-align: right; white-space: nowrap; }
#${CARD_ID} .rs-adv-section { padding: 10px var(--gap, 12px) 4px; border-top: 4px solid #263849; color: #aaa; font-size: .875rem; font-weight: 600; }
#${CARD_ID} .rs-adv-info { color: #aaa; font-size: .875rem; padding: 10px var(--gap, 12px) 12px; border-top: 1px solid #263849; }
#${CARD_ID} .rs-adv-good { color: #53bd73; }
#${CARD_ID} .rs-adv-dim { color: #aaa; }
#${CARD_ID} .rs-adv-pill { border: 1px solid #263849; border-radius: 4px; padding: 0 6px; font-size: .75rem; color: #dbcc65; }
.rs-adv-uncommon { color: #53bd73; }
.rs-adv-rare { color: #65aadb; }
.rs-adv-legendary { color: #dbcc65; }
adventure-page .${BADGES} { display: inline-flex; flex-wrap: wrap; gap: 4px; margin-left: 8px; vertical-align: middle; }
adventure-page .${BADGES} > span { border: 1px solid #263849; border-radius: 4px; padding: 0 6px; font-size: 12px; line-height: 18px; color: #aaa; background: #0d2234; }
adventure-page .${BADGES} > .rs-adv-b-tp { color: #4a9eff; border-color: #4a9eff66; }
adventure-page .${BADGES} > .rs-adv-b-daily { color: #53bd73; border-color: #53bd7366; }
adventure-page .${BADGES} > .rs-adv-b-cap { color: #db6565; border-color: #db656566; }
adventure-page .tags > .${KEEP_TAG} { color: #dbcc65; border-color: #dbcc6566; }
`;

const textOf = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();

// The game's Stats card (adventure-page: .card > .header > .name "Stats").
export function findStatsCard(root) {
    for (const card of root.querySelectorAll('adventure-page .card')) {
        const name = card.querySelector(':scope > .header > .name');
        if (name && textOf(name) === 'Stats') return card;
    }
    return null;
}

// Every rendered map with its passives: [{ head, stats, skillName, rarity, passives: [{ el, name, tier, locked }] }].
// `head` is the map's button.row (lists) or .header (map dialog); `stats` the .stats block right after it.
export function renderedMaps(page) {
    const out = [];
    if (!page) return out;
    for (const stats of page.querySelectorAll('.stats')) {
        const head = stats.previousElementSibling;
        if (!head || !head.querySelector('.tags')) continue;
        const titleEl = head.querySelector('.title > div') || head.querySelector('.name');
        const skillName = skillFromTitle(textOf(titleEl));
        if (!skillName) continue;
        const rarityEl = head.querySelector('.tags > div:not(.' + KEEP_TAG + ')');
        const passives = [...stats.querySelectorAll(':scope > .stat')].map(el => {
            const spans = el.querySelectorAll(':scope > span');
            const main = spans[0] ? textOf(spans[0]) : '';
            const tierEl = el.querySelector(':scope > .tier');
            return { el, ...parsePassiveText(main, tierEl ? textOf(tierEl) : '') };
        });
        out.push({ head, stats, skillName, rarity: textOf(rarityEl) || 'Common', passives });
    }
    return out;
}

// Badges a passive gets: [{ cls, text, title }].
export function passiveBadges(report, i, st) {
    const p = report.passives[i];
    const out = [];
    if (!p) return out;
    if (p.capped) out.push({ cls: 'rs-adv-b-cap', text: `works as T${MAP_TIER_CAP}${p.chance != null ? `: ${pct(p.chance)}` : ''}`, title: `Tiers above ${MAP_TIER_CAP} count as T${MAP_TIER_CAP} since game v1.7.3. This list shows the uncapped number.` });
    if (report.high?.index === i) {
        const how = [st.canTp ? 'TP' : null, st.canRp ? 'RP' : null].filter(Boolean).join(' / ');
        out.push({ cls: 'rs-adv-b-tp', text: `TP / RP → T${report.high.to}`, title: `A Tier Points (${TP_TIER_COST} TP) or Research Points (${intl(RP_TIER_COST)} RP, once a week) upgrade raises this passive.${report.high.next != null ? ` ${pct(report.high.chance)} → ${pct(report.high.next)}.` : ''} ${how ? `Affordable now: ${how}.` : 'Not affordable now.'}` });
    }
    if (report.daily?.index === i && st.daily.free) {
        out.push({ cls: 'rs-adv-b-daily', text: `Free daily → T${report.daily.to}`, title: `The free daily tier-up raises this passive.${report.daily.next != null ? ` ${pct(report.daily.chance)} → ${pct(report.daily.next)}.` : ''}` });
    }
    return out;
}

function setBadges(statEl, badges) {
    let box = statEl.querySelector(`:scope > .${BADGES}`);
    const sig = badges.map(b => `${b.cls}:${b.text}:${b.title}`).join('|');
    if (!badges.length) { box?.remove(); return; }
    if (box && box.getAttribute('data-sig') === sig) return;
    if (!box) {
        box = statEl.ownerDocument.createElement('span');
        box.className = BADGES;
        statEl.appendChild(box);
    }
    box.setAttribute('data-sig', sig);
    box.innerHTML = badges.map(b => `<span class="${b.cls}" title="${escapeHtml(b.title)}">${escapeHtml(b.text)}</span>`).join('');
}

function setKeepTag(head, keep) {
    const tags = head.querySelector('.tags');
    if (!tags) return;
    let tag = tags.querySelector(`:scope > .${KEEP_TAG}`);
    if (!keep) { tag?.remove(); return; }
    if (tag) return;
    tag = head.ownerDocument.createElement('div');
    tag.className = KEEP_TAG;
    tag.title = 'Legendary map or a T9+ passive: the game asks before selling these (RiftScript)';
    tag.textContent = 'Keep';
    tags.appendChild(tag);
}

// Marks every rendered map that matches a stored one. Unmatched maps lose any old marks.
export function annotatePage(page, st) {
    const byKey = new Map();
    for (const r of st.maps) {
        const key = mapKey({ skillName: r.skillName, rarity: r.rarity, passives: r.passives.map(p => ({ name: p.name, tier: p.tier, locked: p.locked })) });
        if (!byKey.has(key)) byKey.set(key, r);
    }
    let marked = 0;
    for (const m of renderedMaps(page)) {
        const report = byKey.get(mapKey(m));
        setKeepTag(m.head, !!report?.keep);
        m.passives.forEach((p, i) => setBadges(p.el, report ? passiveBadges(report, i, st) : []));
        if (report) marked++;
    }
    return marked;
}

export function clearPage(root = typeof document !== 'undefined' ? document : null) {
    if (!root) return;
    for (const el of root.querySelectorAll(`.${BADGES}, .${KEEP_TAG}`)) el.remove();
    root.getElementById?.(CARD_ID)?.remove();
}

let lastHtml = '';

export function syncPage(root = document, now = Date.now()) {
    const page = root.querySelector('adventure-page');
    if (!page) return false;
    const u = getCachedUser()?.user;
    const st = data.ready ? helperState(u, { now }) : null;
    let card = root.getElementById ? root.getElementById(CARD_ID) : root.querySelector(`#${CARD_ID}`);
    if (!st) { clearPage(root); return false; }
    annotatePage(page, st);
    const stats = findStatsCard(root);
    if (!stats) { card?.remove(); return true; }
    if (!card) {
        card = root.createElement ? root.createElement('div') : document.createElement('div');
        card.id = CARD_ID;
        lastHtml = '';
    }
    if (stats.nextElementSibling !== card) stats.after(card);
    const html = panelHtml(st, now);
    if (html !== lastHtml || !card.firstChild) {
        card.innerHTML = html;
        lastHtml = html;
    }
    return true;
}

export function initAdventureHelper() {
    injectCssOnce(STYLE_ID, CSS);
    pageLoop({
        pageType: 'adventure',
        tag: 'adventure-page',
        enabled: () => settings.getOnDefault(SETTING_KEY),
        apply: () => syncPage(),
        cleanup: () => { clearPage(); lastHtml = ''; },
        ms: 500,
    });
}
