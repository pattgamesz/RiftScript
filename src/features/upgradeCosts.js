// Upgrade-cost card — under the Stats/Estimates card on the skill pages whose
// products feed an upgrade chain: gear (Smithing, and Smelting for the bars)
// and tomes (Enchanting).
//
// Everything comes from item.upgradeData {materials: [{id, amount}], item}
// (game client v1.7.1a):
//   Gear, per metal tier t (one base piece kind, e.g. "Helmet"):
//     tier 1 base       : [base t x N]                     -> Superior t
//     tier >1 base      : [Perfect t-1 x 1, base t x N]    -> Superior t
//     Superior t        : [Superior t x 1, base t x N]     -> Exquisite t
//     Exquisite t       : [Exquisite t x 1, base t x N]    -> Perfect t
//     Perfect t         : same as the tier t+1 base entry  -> Superior t+1
//   so only a tier whose first step needs nothing but base pieces starts a
//   chain; a base piece of a higher metal is upgrade material only.
//   Bars per base piece come from the Smithing recipe (data.ingredients of the
//   action that produces the piece), so Body pieces use what their recipe says.
//   Tomes: [essence x N, tome k x 1] -> tome k+1.
// Values: market price from the last market visit (<= 24 h), else NPC price.
import * as events from '../core/events.js';
import { pollWhileVisible } from '../core/util.js';
import { data } from '../game/data.js';
import { getMarketPrice } from '../game/marketReader.js';
import { valueOfLines, sourceLabel, formatGold, formatCount, formatAge, escapeHtml } from './itemValue.js';

const CSS_ID = 'rs-upgrade-costs-css';
const CARD_CLASS = 'rs-uc-card';
const KIND_KEY = 'riftscript_upgrade_costs_kind_v1';
const MAX_STEPS = 20;

// ─── Pure maths (tested) ──────────────────────────────────

const same = (a, b) => String(a) === String(b);

// The skill action that produces `itemId` (first counted, guaranteed drop).
function producerOf(D, itemId) {
    for (const d of D.drops?.list || []) {
        if (!same(d.item, itemId) || !(d.chance >= 1)) continue;
        if (d.type && d.type !== 'GUARANTEED') continue;
        const a = D.actions?.byId?.[d.action];
        if (a && a.skill != null && a.type === 'ACTIVITY') return { action: a, yield: d.avg ?? d.amount ?? 1 };
    }
    return null;
}

function producedByUpgrade(D) {
    const out = new Set();
    for (const it of D.items?.list || []) if (it.upgradeData?.item?.id != null) out.add(String(it.upgradeData.item.id));
    return out;
}

// Walk one base gear piece through the upgrade steps of its own tier.
// Returns null when the item isn't a gear base piece (steps must consume
// copies of the base piece itself).
export function walkGearChain(D, base) {
    const byId = D.items.byId;
    const steps = [];
    let cur = base;
    const seen = new Set();
    while (cur?.upgradeData && steps.length < MAX_STEPS && !seen.has(String(cur.id))) {
        seen.add(String(cur.id));
        const ud = cur.upgradeData;
        const next = byId[ud.item?.id];
        if (!next || next.tier !== base.tier) break;
        let basePieces = 0;
        const needs = [];
        for (const m of ud.materials || []) {
            if (same(m.id, base.id)) basePieces += m.amount || 0;
            else if (!same(m.id, cur.id)) needs.push({ itemId: m.id, amount: m.amount || 0 });
        }
        if (!(basePieces > 0)) return null;
        steps.push({ fromId: cur.id, toId: next.id, basePieces, needs });
        cur = next;
    }
    return steps.length ? steps : null;
}

// Metal name per tier: the most common first word of the tier's base pieces.
function metalNames(bases) {
    const counts = {};
    for (const b of bases) {
        const w = String(b.name || '').split(' ')[0];
        ((counts[b.tier] ||= {})[w] = (counts[b.tier][w] || 0) + 1);
    }
    const out = {};
    for (const [tier, c] of Object.entries(counts)) out[tier] = Object.entries(c).sort((a, b) => b[1] - a[1])[0][0];
    return out;
}

// All gear base pieces with their chain steps and Smithing recipe.
export function gearChains(D) {
    const upgraded = producedByUpgrade(D);
    const found = [];
    for (const it of D.items?.list || []) {
        if (!it.upgradeData || upgraded.has(String(it.id))) continue;
        const steps = walkGearChain(D, it);
        if (!steps) continue;
        const prod = producerOf(D, it.id);
        const perPiece = prod
            ? (D.ingredients?.byAction?.[prod.action.id] || []).map(g => ({ itemId: g.item, amount: (g.amount || 0) / (prod.yield || 1) }))
            : [];
        found.push({ item: it, steps, prod, perPiece });
    }
    const metals = metalNames(found.map(f => f.item));
    return found.map(({ item, steps, prod, perPiece }) => {
        const metal = metals[item.tier] || '';
        const kind = metal && item.name.startsWith(metal + ' ') ? item.name.slice(metal.length + 1) : item.name;
        return {
            baseId: item.id, tier: item.tier, metal, kind,
            startsChain: steps[0].needs.length === 0,
            needs: steps[0].needs,
            steps,
            recipe: prod ? { actionId: prod.action.id, skillId: prod.action.skill, perPiece } : null,
        };
    });
}

// Piece kinds in data order (order of their lowest-tier piece's id).
export function gearKinds(chains) {
    const first = new Map();
    for (const c of [...chains].sort((a, b) => a.tier - b.tier || (+a.baseId) - (+b.baseId))) {
        if (!first.has(c.kind)) first.set(c.kind, c);
    }
    return [...first.keys()];
}

const scale = (perPiece, n) => perPiece.map(p => ({ itemId: p.itemId, amount: p.amount * n }));

// Rows for one piece kind, by tier: base pieces and recipe materials for one
// step ("one" = the tier's first step) and for all steps of the tier.
export function gearTable(chains, kind) {
    return chains.filter(c => c.kind === kind).sort((a, b) => a.tier - b.tier).map(c => {
        const one = c.steps[0].basePieces;
        const all = c.steps.reduce((s, x) => s + x.basePieces, 0);
        const perPiece = c.recipe?.perPiece || [];
        return {
            tier: c.tier, metal: c.metal, baseId: c.baseId,
            startsChain: c.startsChain, needs: c.needs,
            stepCount: c.steps.length,
            uniform: c.steps.every(s => s.basePieces === one),
            perPiece,
            one: { pieces: one, mats: scale(perPiece, one) },
            all: { pieces: all, mats: scale(perPiece, all) },
        };
    });
}

// Tome lines: products of a skill action whose upgrade steps cost
// [other x N] + the item itself x 1, walked to the end.
export function tomeChains(D) {
    const upgraded = producedByUpgrade(D);
    const byId = D.items.byId;
    const out = [];
    for (const it of D.items?.list || []) {
        if (!it.upgradeData || upgraded.has(String(it.id))) continue;
        const prod = producerOf(D, it.id);
        if (!prod) continue;
        const steps = [];
        let cur = it;
        const seen = new Set();
        while (cur?.upgradeData && steps.length < MAX_STEPS && !seen.has(String(cur.id))) {
            seen.add(String(cur.id));
            const mats = cur.upgradeData.materials || [];
            const self = mats.filter(m => same(m.id, cur.id));
            const cost = mats.filter(m => !same(m.id, cur.id)).map(m => ({ itemId: m.id, amount: m.amount || 0 }));
            const next = byId[cur.upgradeData.item?.id];
            if (!next || self.length !== 1 || self[0].amount !== 1 || !cost.length) break;
            steps.push({ fromId: cur.id, toId: next.id, fromTier: cur.tier, toTier: next.tier, cost });
            cur = next;
        }
        if (steps.length) out.push({ startId: it.id, name: String(it.name || '').replace(/\s+\d+$/, ''), skillId: prod.action.skill, steps });
    }
    return out;
}

// Steps grouped by position and cost: one row per tier step shared by every
// line with the same cost.
export function tomeSteps(chains) {
    const groups = new Map();
    for (const c of chains) {
        c.steps.forEach((s, i) => {
            const sig = `${i}|${s.fromTier}|${s.toTier}|${s.cost.map(x => `${x.itemId}x${x.amount}`).join('+')}`;
            let g = groups.get(sig);
            if (!g) groups.set(sig, g = { index: i, fromTier: s.fromTier, toTier: s.toTier, cost: s.cost, lines: [] });
            g.lines.push(c.name);
        });
    }
    return [...groups.values()].sort((a, b) => a.index - b.index || a.fromTier - b.fromTier);
}

// Which skill pages get which card: gear = the skill that crafts the base
// pieces plus the skill(s) that make their recipe materials; tomes = the
// skill that crafts the first tome.
export function cardSkills(D, gear = gearChains(D), tomes = tomeChains(D)) {
    const gearSkills = new Set();
    for (const c of gear) {
        if (c.recipe?.skillId == null) continue;
        gearSkills.add(String(c.recipe.skillId));
        for (const p of c.recipe.perPiece) {
            const prod = producerOf(D, p.itemId);
            if (prod) gearSkills.add(String(prod.action.skill));
        }
    }
    const tomeSkills = new Set(tomes.map(t => String(t.skillId)));
    return { gearSkills, tomeSkills };
}

// ─── Cache of the derived tables ──────────────────────────

let derived = null;
function getDerived() {
    if (!data.ready || !data.items?.list) return null;
    if (derived?.list === data.items.list) return derived;
    const gear = gearChains(data);
    const tomes = tomeChains(data);
    derived = { list: data.items.list, gear, tomes, kinds: gearKinds(gear), skills: cardSkills(data, gear, tomes) };
    return derived;
}

// ─── Rendering ────────────────────────────────────────────

let selectedKind = null;
let autoForAction = null; // action whose own piece kind was auto-selected
let started = false;

function loadKind() {
    try { return localStorage.getItem(KIND_KEY); } catch (e) { return null; }
}
function saveKind(k) {
    try { localStorage.setItem(KIND_KEY, k); } catch (e) { /* quota */ }
}

const COIN = '<img src="/assets/misc/coin.png" alt="">';

function itemName(id) {
    return data.items.byId[id]?.name || `#${id}`;
}
function itemImg(id) {
    const img = data.items.byId[id]?.image;
    return img ? `<img src="/assets/${escapeHtml(img)}" alt="">` : '';
}

function valueCell(amount, itemId, now) {
    const v = valueOfLines([{ itemId, amount }], data.items.byId, getMarketPrice);
    const npc = v.npc && !v.market;
    const title = v.market ? `market · ${formatAge(now - v.oldest)}` : npc ? 'NPC sell price' : 'no price';
    return `<div class="rs-uc-cell"><div class="rs-uc-count">${formatCount(amount)}</div>`
        + `<div class="rs-uc-val" title="${escapeHtml(title)}">${v.total > 0 ? formatGold(v.total) + COIN : '—'}${npc ? '<span class="rs-uc-tag">NPC</span>' : ''}</div></div>`;
}

function line(itemId, oneAmount, allAmount, now) {
    return `<div class="rs-uc-line">
        <div class="rs-uc-item">${itemImg(itemId)}<span>${escapeHtml(itemName(itemId))}</span></div>
        ${valueCell(oneAmount, itemId, now)}
        ${valueCell(allAmount, itemId, now)}
    </div>`;
}

function footer(lines, now) {
    const v = valueOfLines(lines, data.items.byId, getMarketPrice);
    const label = v.market
        ? `Values: lowest market listing (${formatAge(now - v.oldest)}), else NPC price (marked NPC)`
        : 'Values: NPC sell price. Open the market to load market prices.';
    return `<div class="rs-uc-foot">${escapeHtml(label)}</div>`;
}

export function currentHighlight(D, chains, actionId) {
    // Tiers of the piece / material the current action makes.
    const out = { kind: null, tiers: new Set() };
    const prod = (D.drops?.byAction?.[actionId] || []).find(d => !d.type || d.type === 'GUARANTEED');
    if (!prod) return out;
    for (const c of chains) {
        if (same(c.baseId, prod.item)) { out.kind = c.kind; out.tiers.add(c.tier); }
        else if (c.recipe?.perPiece.some(p => same(p.itemId, prod.item))) out.tiers.add(c.tier);
    }
    return out;
}

function gearBody(d, kind, highlight, now) {
    const rows = gearTable(d.gear, kind);
    if (!rows.length) return '<div class="rs-uc-foot">No upgrade data for this piece.</div>';
    const starters = rows.filter(r => r.startsChain).map(r => r.metal);
    const stepNames = d.gear.find(c => c.kind === kind)?.steps.map(s => itemName(s.toId)) || [];
    const lastTier = rows[rows.length - 1];
    let html = `<div class="rs-uc-note">${escapeHtml(stepNames.length ? `Steps per tier: ${stepNames.map(n => n.split(' ')[0]).join(' → ')}.` : '')}
        Only ${escapeHtml(starters.join(', ') || 'no')} ${escapeHtml(kind)} starts a chain: a base piece of a higher metal can't be upgraded by itself,
        its first step needs the Perfect piece of the tier below (used as the item to upgrade) plus base pieces as material.</div>`;
    html += `<div class="rs-uc-line rs-uc-head"><div class="rs-uc-item">Tier</div><div class="rs-uc-cell">One step</div><div class="rs-uc-cell">All ${lastTier.stepCount} steps</div></div>`;
    const totals = [];
    for (const r of rows) {
        const cur = highlight.tiers.has(r.tier) && (!highlight.kind || highlight.kind === kind);
        const needs = r.needs.map(n => `${n.amount > 1 ? formatCount(n.amount) + ' × ' : ''}${itemName(n.itemId)}`).join(', ');
        html += `<div class="rs-uc-tier${cur ? ' rs-uc-current' : ''}">
            <span class="rs-uc-metal">${escapeHtml(r.metal)}</span><span class="rs-uc-t">T${r.tier}</span>
            <span class="rs-uc-needs">${r.startsChain ? 'starts the chain' : `first step also takes ${escapeHtml(needs)}`}${r.uniform ? '' : ' · steps differ'}</span>
        </div>`;
        html += line(r.baseId, r.one.pieces, r.all.pieces, now);
        r.one.mats.forEach((m, i) => { html += line(m.itemId, m.amount, r.all.mats[i].amount, now); });
        totals.push({ itemId: r.baseId, amount: r.all.pieces }, ...r.all.mats);
    }
    return html + footer(totals, now);
}

function tomeBody(d, skillId, now) {
    const chains = d.tomes.filter(t => same(t.skillId, skillId));
    const steps = tomeSteps(chains);
    if (!steps.length) return '<div class="rs-uc-foot">No tome upgrade data.</div>';
    const names = [...new Set(chains.map(c => c.name))];
    let html = `<div class="rs-uc-note">Essence for one upgrade of a tome to the next tier${steps.every(s => s.lines.length === names.length) ? `, the same for all ${names.length} tomes (${escapeHtml(names.join(', '))})` : ''}.</div>`;
    html += '<div class="rs-uc-line rs-uc-head rs-uc-two"><div class="rs-uc-item">Upgrade</div><div class="rs-uc-cell">Essence</div></div>';
    const all = [];
    for (const s of steps) {
        const who = s.lines.length === names.length ? '' : ` <span class="rs-uc-needs">${escapeHtml(s.lines.join(', '))}</span>`;
        html += `<div class="rs-uc-tier"><span class="rs-uc-metal">Tier ${s.fromTier} → ${s.toTier}</span>${who}</div>`;
        for (const c of s.cost) {
            html += `<div class="rs-uc-line rs-uc-two"><div class="rs-uc-item">${itemImg(c.itemId)}<span>${escapeHtml(itemName(c.itemId))}</span></div>${valueCell(c.amount, c.itemId, now)}</div>`;
            if (s.lines.length === names.length) all.push(c);
        }
    }
    if (all.length) {
        const v = valueOfLines(all, data.items.byId, getMarketPrice);
        const first = steps[0].fromTier, last = steps[steps.length - 1].toTier;
        html += `<div class="rs-uc-line rs-uc-two rs-uc-total"><div class="rs-uc-item">Tier ${first} → ${last}, one tome</div>
            <div class="rs-uc-cell"><div class="rs-uc-val" title="${escapeHtml(sourceLabel(v, now))}">${formatGold(v.total)}${COIN}</div></div></div>`;
    }
    return html + footer(all, now);
}

function findStatsCard() {
    return $('skill-page .card > .tabs > button')
        .filter((_i, el) => $(el).text().trim() === 'Stats')
        .first().closest('.card');
}

function cleanup() {
    $(`.${CARD_CLASS}`).remove();
}

function tick() {
    const page = events.last('page');
    const d = getDerived();
    if (page?.type !== 'action' || !d) { cleanup(); return; }
    const skill = data.skills.byId[page.skill] || data.skills.byTechnicalName?.[page.skillRaw];
    const action = data.actions.byId[page.action] || data.actions.byTechnicalName?.[page.actionRaw];
    const sid = skill ? String(skill.id) : null;
    const mode = sid && d.skills.gearSkills.has(sid) ? 'gear' : sid && d.skills.tomeSkills.has(sid) ? 'tome' : null;
    if (!mode) { cleanup(); return; }
    const $stats = findStatsCard();
    if (!$stats.length) return; // skill page still rendering; poll again

    let $card = $(`.${CARD_CLASS}`);
    if ($card.length > 1) { $card.slice(1).remove(); $card = $card.first(); }
    if ($card.length && ($card.data('rsMode') !== mode || !followsStats($card, $stats))) { $card.remove(); $card = $(); }
    if (!$card.length) {
        $card = $(`<div class="card ${CARD_CLASS}">
            <div class="rs-uc-header"><div class="rs-uc-name">${mode === 'gear' ? 'Upgrade costs' : 'Tome upgrades'}</div></div>
            <div class="rs-uc-body"></div></div>`);
        $card.data('rsMode', mode);
        if (mode === 'gear') {
            const $sel = $('<select class="rs-uc-kind" title="Piece"></select>');
            for (const k of d.kinds) $sel.append($('<option>').val(k).text(k));
            $sel.on('change', function () { selectedKind = this.value; saveKind(selectedKind); render($card, mode, sid, action, d); });
            $card.find('.rs-uc-header').append($sel);
        }
        // Below the Best action / XP breakdown cards when they are there (order: Stats, Best action, XP breakdown, this).
        const $before = $stats.nextAll('#rs-xp-breakdown, #rs-best-action').last();
        ($before.length && followsStats($before, $stats) ? $before : $stats).after($card);
    }
    render($card, mode, sid, action, d);
}

// The card sits after the Stats card with only other RiftScript cards in between.
const isRsCard = el => /^rs-/.test(el.id || '') || /(^|\s)rs-/.test(el.className || '');
function followsStats($card, $stats) {
    let el = $card[0]?.previousElementSibling;
    while (el && el !== $stats[0] && isRsCard(el)) el = el.previousElementSibling;
    return !!el && el === $stats[0];
}

function render($card, mode, sid, action, d) {
    const now = Date.now();
    let html;
    if (mode === 'gear') {
        const hl = action ? currentHighlight(data, d.gear, action.id) : { kind: null, tiers: new Set() };
        if (action && !same(action.id, autoForAction)) {
            autoForAction = action.id;
            if (hl.kind) selectedKind = hl.kind;
        }
        if (!selectedKind || !d.kinds.includes(selectedKind)) {
            const saved = loadKind();
            selectedKind = d.kinds.includes(saved) ? saved : d.kinds[0];
        }
        const $sel = $card.find('.rs-uc-kind');
        if ($sel.val() !== selectedKind) $sel.val(selectedKind);
        html = gearBody(d, selectedKind, hl, now);
    } else {
        html = tomeBody(d, sid, now);
    }
    const $body = $card.children('.rs-uc-body');
    if ($body.data('rsHtml') !== html) { $body.html(html); $body.data('rsHtml', html); }
}

const CSS = `
.${CARD_CLASS} {
    margin-top: var(--gap, 16px);
    background-color: #0d2234;
    box-shadow: 0 6px 12px -6px #0006;
    border-radius: 4px;
    overflow: hidden;
}
.${CARD_CLASS} .rs-uc-header { display: flex; align-items: center; gap: 8px; padding: 12px var(--gap, 16px); }
.${CARD_CLASS} .rs-uc-name { font-weight: 600; letter-spacing: .25px; flex: 1; }
.${CARD_CLASS} .rs-uc-kind {
    background-color: #ffffff0a;
    color: inherit;
    border: 1px solid #263849;
    border-radius: 4px;
    height: 32px;
    padding: 0 8px;
    font: inherit;
}
.${CARD_CLASS} .rs-uc-kind option { background: #0d2234; }
.${CARD_CLASS} .rs-uc-note, .${CARD_CLASS} .rs-uc-foot {
    padding: 12px var(--gap, 16px);
    border-top: 1px solid #263849;
    color: #aaa;
    font-size: .85em;
    line-height: 1.4;
}
.${CARD_CLASS} .rs-uc-line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(76px, auto) minmax(76px, auto);
    gap: var(--margin, 12px);
    align-items: center;
    padding: 8px var(--gap, 16px);
    border-top: 1px solid #263849;
}
.${CARD_CLASS} .rs-uc-line.rs-uc-two { grid-template-columns: minmax(0, 1fr) minmax(76px, auto); }
.${CARD_CLASS} .rs-uc-head { color: #aaa; font-size: .85em; font-weight: 600; }
.${CARD_CLASS} .rs-uc-head .rs-uc-cell, .${CARD_CLASS} .rs-uc-cell { text-align: right; }
.${CARD_CLASS} .rs-uc-item { display: flex; align-items: center; gap: 8px; min-width: 0; }
.${CARD_CLASS} .rs-uc-item img { width: 24px; height: 24px; flex-shrink: 0; }
.${CARD_CLASS} .rs-uc-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.${CARD_CLASS} .rs-uc-count { font-variant-numeric: tabular-nums; }
.${CARD_CLASS} .rs-uc-val {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    color: #aaa;
    font-size: .85em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.${CARD_CLASS} .rs-uc-val img { width: 14px; height: 14px; margin-left: 4px; }
.${CARD_CLASS} .rs-uc-tag {
    margin-left: 4px;
    padding: 0 4px;
    border-radius: 3px;
    background: #ffffff0a;
    font-size: .8em;
}
.${CARD_CLASS} .rs-uc-tier {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px var(--gap, 16px) 4px;
    border-top: 1px solid #263849;
    background-color: #061a2e;
}
.${CARD_CLASS} .rs-uc-tier.rs-uc-current { box-shadow: inset 3px 0 0 #53bd73; }
.${CARD_CLASS} .rs-uc-metal { font-weight: 600; letter-spacing: .25px; }
.${CARD_CLASS} .rs-uc-t { color: #aaa; font-size: .85em; }
.${CARD_CLASS} .rs-uc-needs { color: #aaa; font-size: .8em; }
.${CARD_CLASS} .rs-uc-total { font-weight: 600; }
.${CARD_CLASS} .rs-uc-total .rs-uc-val { color: inherit; font-size: 1em; }
`;

function injectCss() {
    if (document.getElementById(CSS_ID)) return;
    const style = document.createElement('style');
    style.id = CSS_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}

export function initUpgradeCosts() {
    if (started) return;
    started = true;
    injectCss();
    events.on('page', () => { autoForAction = null; cleanup(); setTimeout(tick, 0); });
    events.on('game-data', () => { derived = null; });
    pollWhileVisible(tick, 1000);
}
