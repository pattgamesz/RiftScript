// XP/h breakdown: leave-one-out candidates, what-ifs and rendering, with a small stand-in for the game's
// calcEstimates applied to the player the way the page bridge does (mergeUser). Uses public/data/game.json.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { buildGameData } = await import('../src/game/gameDataAdapter.js');
const { mergeUser } = await import('../src/bridge/shared/capture.js');
const { expToLevel, levelToExp } = await import('../src/core/util.js');
const X = await import('../src/features/xpBreakdown.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const byName = n => { const i = D.items.byName[n]; assert.ok(i, `item ${n} missing`); return i; };
const woodcutting = D.skills.byName.Woodcutting;
const smelting = D.skills.byName.Smelting;
const pine = D.actions.byName['Pine Tree'];
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

const hatchet = byName('Copper Hatchet');
const ring = byName('Topaz Efficiency Ring');
const potion = byName('Super Gather XP Potion');
const potion2 = byName('Regular Gather XP Potion');
const brew = byName('Basic Mastery Brew');
const wcMark = D.marks.list.find(m => String(m.skillId) === '1');

// Stand-in for the game's formula (shape of client calcEstimates, not all its terms): tool speed, ring + level
// efficiency, bracelet / potion / mark / XP trait pool, a relic level mod, a 6-mark set.
function makeEstimate(base, action) {
    const calls = [];
    const estimate = (opts) => {
        calls.push(opts);
        const u = mergeUser(base, opts.overrides, opts.patch);
        const eq = u.equipment || {};
        const stat = (slot, k) => D.items.byId[eq[slot]?.id]?.stats?.global?.[k] || 0;
        const live = s => !!s && (s.amount > 0 || s.uses > 0);
        const speed = stat(101, 'skillSpeed');
        let K = stat(55, 'doubleSkillExp') + (live(eq[202]) ? stat(202, 'doubleGatherExp') : 0) + 4 * (u.marks?.[wcMark.id]?.active || 0);
        if (u.traits?.storage?.[1]) K += 5;
        let E = 0.25 * expToLevel(u.skills[1].exp) + stat(51, 'allEfficiency');
        if (u.relics?.equippedMods?.[69]) E += u.relics.equippedMods[69].tier;
        if (Object.keys(u.marks || {}).length >= 6) E += 2;
        const brewXp = live(eq[207]) ? stat(207, 'doubleMasteryExp') : 0;
        const ticks = Math.round(action.speed * 10 / (1 + speed / 100));
        const actions = 3600 / ((1 + ticks) / 10) * (1 + E / 100);
        const skillExp = Math.floor(action.exp * (1 + K / 100) * (1 + brewXp / 100) * actions);
        return { actions: Math.floor(actions), skillExp, totalExp: skillExp };
    };
    return { estimate, calls };
}

const markSet = { 1501: { active: 1 }, 1513: { active: 1 }, 1512: { active: 1 }, 1517: { active: 1 }, 1514: { active: 1 }, 1508: { active: 1 } };
const user = {
    skills: { 1: { exp: levelToExp(40) }, 3: { exp: levelToExp(20) } },
    equipment: {
        1: { id: '1' },                                  // weapon: gear, never a candidate
        101: { id: String(hatchet.id) },                 // Woodcutting tool
        100: { id: String(byName('Copper Pickaxe').id) }, // Mining tool: other skill
        51: { id: String(ring.id) },
        200: { id: '1', amount: 10 },                    // food
        202: { id: String(potion2.id), amount: 0, uses: 0 }, // potion slot, used up
    },
    inventory: {
        [potion.id]: { id: String(potion.id), amount: 40 },
        [potion2.id]: { id: String(potion2.id), amount: 5 },
        [brew.id]: { id: String(brew.id), amount: 3 },
    },
    traits: { storage: { 1: { exp: levelToExp(50) }, 4: { exp: 0 } }, sets: {} },
    marks: markSet,
    relics: { equippedMods: { 69: { tier: 4 }, 70: { tier: 8 } } },
    masteries: { passives: { 10: { level: 1 } }, skills: {} },
};

test('combinePatch merges one level deep like the bridge, keeping both second levels', () => {
    assert.deepEqual(X.combinePatch({ skills: { 1: 'a' } }, { skills: { 2: 'b' }, home: null }), { skills: { 1: 'a', 2: 'b' }, home: null });
    assert.deepEqual(X.combinePatch(null, { equipment: { 51: null } }), { equipment: { 51: null } });
    assert.equal(X.combinePatch(null, undefined), null);
    assert.deepEqual(X.omitKey({ 1: 'a', 2: 'b' }, 1), { 2: 'b' });
});

test('candidates: only slots and sources that can touch this skill', () => {
    const c = X.sourceCandidates(D, user, woodcutting, pine);
    const keys = c.map(x => x.key);
    assert.ok(keys.includes('eq-101') && keys.includes('eq-51'));
    for (const k of ['eq-1', 'eq-200', 'eq-100', 'eq-202']) assert.ok(!keys.includes(k), k);
    assert.ok(keys.includes('trait-1') && !keys.includes('trait-4'), 'only the skill\'s own traits');
    assert.ok(keys.includes('mark') && keys.includes('mark-sets') && keys.includes('level'));
    assert.ok(keys.includes('relic-69') && keys.includes('relic-70') && keys.includes('mastery-10'));
    assert.ok(!keys.includes('house'), 'house only for crafting');
    assert.equal(c.find(x => x.key === 'eq-101').label, 'Copper Hatchet');
    assert.deepEqual(c.find(x => x.key === 'mark-sets').overrides, { marks: { [wcMark.id]: { active: 1 } } });
    assert.deepEqual(c.find(x => x.key === 'trait-1').patch, { traits: { storage: { 4: { exp: 0 } } } });
    assert.equal(c.find(x => x.key === 'relic-69').label, 'Woodcutting Level');

    // Crafting: house, speed structure and its enchant.
    const furnace = D.structures.list.find(s => s.type === 'Speed' && String(s.skill) === '3');
    const cu = { ...user, home: { [furnace.id]: { level: 3, enchantLevel: 2 } } };
    const smelt = D.actions.list.find(a => a.skill === smelting.id && a.monsterId == null);
    const ck = X.sourceCandidates(D, cu, smelting, smelt);
    const s = ck.find(x => x.key === 'structure');
    assert.equal(s.label, `${furnace.name} level 3`);
    assert.deepEqual(s.patch, { home: { [furnace.id]: { level: 0, enchantLevel: 2 } } });
    assert.deepEqual(ck.find(x => x.key === 'enchant').patch, { home: { [furnace.id]: { level: 3, enchantLevel: 0 } } });
    assert.deepEqual(ck.find(x => x.key === 'house').patch, { home: null });
    assert.ok(!ck.some(x => x.key === 'eq-101'), 'Woodcutting tool is not a Smelting source');
});

test('leave-one-out with the formula: totals, deltas, zero effects dropped, sorted', () => {
    const { estimate, calls } = makeEstimate(user, pine);
    const b = X.computeBreakdown({ D, user, skill: woodcutting, action: pine, estimate });
    const full = estimate({ patch: null });
    assert.equal(b.total.xpPerHour, full.skillExp);
    near(b.base.actionsPerHour, 3600 / 4.1);
    near(b.base.xpPerHour, 4.8 * 3600 / 4.1);
    near(b.total.multiplier, full.skillExp / b.base.xpPerHour);

    const row = k => b.sources.find(r => r.key === k);
    const noRing = estimate({ patch: { equipment: { 51: null } } }).skillExp;
    assert.equal(row('eq-51').delta, full.skillExp - noRing);
    near(row('eq-51').pct, (full.skillExp - noRing) / full.skillExp * 100);
    assert.ok(row('eq-101').delta > 0 && row('trait-1').delta > 0 && row('mark').delta > 0 && row('mark-sets').delta > 0);
    assert.ok(row('relic-69').delta > 0);
    assert.equal(row('relic-70'), undefined, 'Mining Level relic does nothing here');
    assert.equal(row('mastery-10'), undefined, 'no tome equipped, passive has no effect');
    for (let i = 1; i < b.sources.length; i++) assert.ok(b.sources[i - 1].delta >= b.sources[i].delta);
    assert.ok(calls.every(o => !o.overrides || o.overrides.marks), 'overrides only for the mark sets');
});

test('the sidebar level patch goes into every call', () => {
    const { estimate, calls } = makeEstimate(user, pine);
    const basePatch = { skills: { 1: { exp: levelToExp(41) } } };
    const b = X.computeBreakdown({ D, user, skill: woodcutting, action: pine, estimate, basePatch });
    assert.ok(calls.length > 5);
    for (const o of calls) assert.ok(o.patch?.skills?.[1], 'skills patch kept');
    // The level line overrides the level patch for that call only.
    assert.ok(calls.some(o => o.patch.skills[1].exp === 0));
    assert.equal(b.total.xpPerHour, estimate({ patch: basePatch }).skillExp);
});

test('what-ifs: next tool upgrade and the best owned potion; brew needs a completed mastery', () => {
    const { estimate } = makeEstimate(user, pine);
    const b = X.computeBreakdown({ D, user, skill: woodcutting, action: pine, estimate });
    const up = b.whatIfs.find(r => r.key === 'up-101');
    const next = D.items.byId[hatchet.upgradeData.item.id];
    assert.ok(up, 'hatchet upgrade');
    assert.equal(up.label, `Copper Hatchet → ${next.name}`);
    const full = estimate({ patch: null }).skillExp;
    assert.equal(up.delta, estimate({ patch: { equipment: { 101: { id: String(next.id) } } } }).skillExp - full);
    const pots = b.whatIfs.filter(r => r.key.startsWith('use-202-'));
    assert.equal(pots.length, 1, 'best potion only');
    assert.equal(pots[0].label, `Use ${potion.name}`);
    assert.equal(pots[0].detail, 'you have 40');
    assert.ok(!b.whatIfs.some(r => r.key.startsWith('use-207-')), 'no completed mastery -> no brew');

    const master = { ...user, masteries: { passives: {}, skills: { 1: { complete: true } } } };
    const m = makeEstimate(master, pine);
    const b2 = X.computeBreakdown({ D, user: master, skill: woodcutting, action: pine, estimate: m.estimate });
    assert.ok(b2.whatIfs.some(r => r.key === `use-207-${brew.id}`));
    assert.ok(b2.whatIfs.length <= 4);
});

test('an active potion is a source, and a stronger one is offered as a swap', () => {
    const u = { ...user, equipment: { ...user.equipment, 202: { id: String(potion2.id), amount: 5, uses: 100 } } };
    const { estimate } = makeEstimate(u, pine);
    const b = X.computeBreakdown({ D, user: u, skill: woodcutting, action: pine, estimate });
    assert.ok(b.sources.some(r => r.key === 'eq-202' && r.label === potion2.name));
    const w = b.whatIfs.find(r => r.key.startsWith('use-202-'));
    assert.equal(w.label, `${potion.name} instead of ${potion2.name}`);
});

test('no formulas: base only, with the reason', () => {
    const b = X.computeBreakdown({ D, user, skill: woodcutting, action: pine, estimate: () => null });
    assert.equal(b.total, null);
    assert.deepEqual(b.sources, []);
    const html = X.cardHtml(b, { reason: 'No player data yet.' });
    assert.ok(html.includes('Base') && html.includes('No player data yet.'));
    assert.ok(!html.includes('Without each source'));
});

test('card html: top rows, collapsible rest, what-ifs, escaping', () => {
    const { estimate } = makeEstimate(user, pine);
    const b = X.computeBreakdown({ D, user, skill: woodcutting, action: pine, estimate });
    b.sources.push(...Array.from({ length: 6 }, (_, i) => ({ key: `x${i}`, label: `<b>${i}`, detail: '', delta: 1, pct: 0.1 })));
    const html = X.cardHtml(b);
    assert.ok(html.includes('Without each source') && html.includes('What if'));
    assert.ok(html.includes('<details class="rs-xpb-more">'));
    assert.ok(X.cardHtml(b, { open: true }).includes('<details class="rs-xpb-more" open>'));
    assert.ok(!html.includes('<b>0') && html.includes('&lt;b&gt;0'));
    assert.equal(X.fmtPct(-12.34), '−12%');
    assert.equal(X.fmtPct(3.25), '+3.3%');
    assert.equal(X.fmtDelta(-1234), '−1.23K');
});

test('placement: after Stats (and Best action), other RiftScript cards may sit between', () => {
    const el = (id, cls = '') => ({ nodeType: 1, id, classList: { contains: c => c === cls }, previousElementSibling: null });
    const chain = (...els) => { for (let i = 1; i < els.length; i++) els[i].previousElementSibling = els[i - 1]; return els; };
    const [stats, , card] = chain(el('stats'), el('', 'rs-uc-card'), el('rs-xp-breakdown'));
    assert.equal(X.placedOk(card, stats, null), true);
    const [s2, best, c2] = chain(el('stats'), el('rs-best-action'), el('rs-xp-breakdown'));
    assert.equal(X.placedOk(c2, s2, best), true);
    const [s3, c3] = chain(el('stats'), el('rs-xp-breakdown'));
    assert.equal(X.placedOk(c3, s3, el('rs-best-action')), false, 'must come after Best action');
    const [s4, , c4] = chain(el('stats'), el('game-card'), el('rs-xp-breakdown'));
    assert.equal(X.placedOk(c4, s4, null), false, 'a game card in between');
});

test('skill kinds: gathering and crafting only', () => {
    assert.equal(X.skillKind(woodcutting), 'gather');
    assert.equal(X.skillKind(smelting), 'craft');
    assert.equal(X.skillKind(D.skills.byName['One-handed']), null);
    assert.equal(X.skillKind(D.skills.byName.Taming), null);
});

test('brews: required masteries follow the tier', () => {
    const brews = raw.items.filter(i => (i.equipment || []).includes('207'));
    assert.ok(brews.length >= 2);
    for (const r of brews) assert.equal(X.requiredMasteries(D.items.byId[r.id], '207'), r.requiredMasteries, r.name);
    assert.equal(X.requiredMasteries(potion, '202'), 0);
});

test('action-level range: Ultimate sigil on a low action is flagged, the swap says why, Outskirts allowed', () => {
    const ultimate = byName('Ultimate Wisdom Sigil');
    const divine = byName('Divine Wisdom Sigil');
    assert.equal(X.worksOn(ultimate, pine), false);
    assert.equal(X.worksOn(ultimate, { level: 115 }), true);
    assert.equal(X.worksOn(divine, pine), true);
    assert.equal(X.actionLevelText(ultimate), 'Lv. 115 or higher actions');
    const user = {
        skills: { 1: { exp: 0 } },
        equipment: { 201: { id: String(ultimate.id), amount: 0, uses: 900 } },
        inventory: { [divine.id]: { id: String(divine.id), amount: 2558 }, [byName('Mega Wisdom Sigil').id]: { id: String(byName('Mega Wisdom Sigil').id), amount: 5 } },
    };
    const inactive = X.inactiveItems(D, user, woodcutting, pine);
    assert.deepEqual(inactive.map(i => i.name), ['Ultimate Wisdom Sigil']);
    const cands = X.whatIfCandidates(D, user, woodcutting, pine).filter(c => c.group === 'use-201');
    assert.deepEqual(cands.map(c => c.label), ['Divine Wisdom Sigil instead of Ultimate Wisdom Sigil']); // Mega doesn't work here either
    assert.match(cands[0].detail, /Ultimate Wisdom Sigil only works on Lv\. 115 or higher actions/);
    const html = X.cardHtml({ base: X.baseNumbers(pine), total: { xpPerHour: 100, actionsPerHour: 10, xpPerAction: 10, multiplier: 1 }, sources: [], whatIfs: [], inactive });
    assert.match(html, /Your Ultimate Wisdom Sigil does nothing here/);
});
