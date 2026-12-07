// Adventure map helper: v1.7.3 map crafting rules (game client v1.7.3: Ni()/Lt(), wo(), po(), nr(), ei(), vo(), Ta()/ZD)
// and the matching of the adventure-page map rows. Uses public/data/game.json.
//
// The DOM test needs jsdom: installed in the project, or a path to its lib/api.js in RIFTSCRIPT_JSDOM. Without it it is skipped.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildGameData } from '../src/game/gameDataAdapter.js';
import { levelToExp } from '../src/core/util.js';

const H = await import('../src/features/adventureHelper.js');

const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const T = s => Date.parse(s);
const NOW = T('2026-12-07T15:00:00Z');

// Passive ids looked up by name in the game data.
const pid = name => String(raw.mapPassives.find(p => p.name === name).id);
const WC_XP = pid('Chance to gain additional Woodcutting XP');
const EX_XP = pid('Chance to gain additional Exploring XP');
const SHARE_DEF = pid('Chance to transfer XP gained to the Defense Skill');
const LOG = pid('Chance to gather an additional same tier Log');

const user = (extra = {}) => ({
    skills: { 17: { exp: levelToExp(40) } },
    researchPoints: 150_000,
    stats: { adventure: { totalEvents: 30, tierPoints: 27, spentTierPoints: 10, mapPoints: 50, spentMapPoints: 45 } },
    adventure: {
        storage: {
            a: { mapId: 'a', skillId: '1', rarityId: '4', passives: [
                { id: WC_XP, tier: 6, isLocked: true },
                { id: EX_XP, tier: 8, isLocked: true },
                { id: LOG, tier: 9, isLocked: false },
                { id: SHARE_DEF, tier: 3, isLocked: false },
            ] },
            b: { mapId: 'b', skillId: '17', rarityId: '2', passives: [{ id: EX_XP, tier: 12, isLocked: true }, { id: WC_XP, tier: 9, isLocked: true }] },
            c: { mapId: 'c', skillId: '1', rarityId: '1', passives: [{ id: WC_XP, tier: 4, isLocked: false }] },
        },
        upgradeAmount: 1,
        createResetAt: '2026-12-08T00:00:00.000Z',
        weeklyCraftAmount: 1,
        weeklyCraftResetAt: '2026-12-14T00:00:00.000Z',
        ...extra,
    },
});

test('balances: Tier Points po(), Map Points ua(), Map Effect wo() capped by Exploring level and 100', () => {
    const u = user();
    assert.equal(H.tierPointsLeft(u), 17);
    assert.equal(H.mapPointsLeft(u), 5);
    assert.equal(H.exploringLevel(u), 40);
    assert.equal(H.mapEffect(u), 40);                                   // min(60, 40, 100)
    assert.equal(H.mapEffect({ ...u, skills: { 17: { exp: levelToExp(99) } } }), 60);
    assert.equal(H.mapEffect({ skills: { 17: { exp: levelToExp(120) } }, stats: { adventure: { totalEvents: 80 } } }), 100);
    assert.equal(H.tierPointsLeft({}), 0);
});

test('weekly RP counter nr(): counts only while weeklyCraftResetAt is ahead', () => {
    assert.deepEqual(H.weeklyRpCrafts(user(), NOW), { used: 1, limit: 1, resetAt: T('2026-12-14T00:00:00Z') });
    assert.equal(H.weeklyRpCrafts(user(), T('2026-12-14T00:00:01Z')).used, 0);
    assert.equal(H.weeklyRpCrafts(user({ weeklyCraftResetAt: undefined }), NOW).used, 0);
});

test('free daily tier-up: upgradeAmount until createResetAt', () => {
    assert.deepEqual(H.dailyTierUp(user(), NOW), { used: 1, limit: 1, free: false, resetAt: T('2026-12-08T00:00:00Z') });
    assert.equal(H.dailyTierUp(user(), T('2026-12-08T00:00:00Z')).free, true);   // stale counter: the page refreshes it
    assert.equal(H.dailyTierUp(user({ upgradeAmount: 0 }), NOW).free, true);
});

test('craft targets ei(): 8/9 first locked 8 <= tier < 10; 3/4 first locked tier < 8', () => {
    const ps = [{ tier: 9, isLocked: false }, { tier: 12, isLocked: true }, { tier: 7, isLocked: true }, { tier: 8, isLocked: true }, { tier: 9, isLocked: true }];
    assert.equal(H.highTierTarget(ps), 3);
    assert.equal(H.dailyTierTarget(ps), 2);
    assert.equal(H.highTierTarget([{ tier: 10, isLocked: true }, { tier: 9, isLocked: false }]), -1);
    assert.equal(H.dailyTierTarget([{ tier: 8, isLocked: true }]), -1);
    assert.equal(H.highTierTarget(undefined), -1);
});

test('keep vo(): Legendary or any passive T9+', () => {
    assert.equal(H.keepWorthy({ rarityId: '4', passives: [] }), true);
    assert.equal(H.keepWorthy({ rarityId: '2', passives: [{ tier: 9 }] }), true);
    assert.equal(H.keepWorthy({ rarityId: '3', passives: [{ tier: 8 }] }), false);
});

test('Tier Points reward Ta()/ZD: event.tierPointRewardId, Common after CL, none before', () => {
    assert.deepEqual(H.eventTierPoints({ adventure: { event: { tierPointRewardId: '3', startAt: '2026-12-07T10:00:00Z' } } }), { rarityId: 3, rarity: 'Rare', points: 4 });
    assert.deepEqual(H.eventTierPoints({ adventure: { event: { startAt: '2026-12-07T10:00:00Z' } } }), { rarityId: 1, rarity: 'Common', points: 1 });
    assert.equal(H.eventTierPoints({ adventure: { event: { startAt: '2026-12-06T10:00:00Z' } } }), null);
    assert.equal(H.eventTierPoints({ adventure: {} }), null);
    assert.deepEqual(Object.values(H.TIER_POINT_REWARD), [1, 2, 4, 8]);
});

test('short passive names', () => {
    assert.equal(H.shortPassiveName('Chance to gain additional Exploring XP'), 'Exploring XP');
    assert.equal(H.shortPassiveName('Chance to transfer XP gained to the Two-handed Skill'), 'XP share to Two-handed');
    assert.equal(H.shortPassiveName('Chance to gather an additional same tier Flower and gain Farming XP (materials required)'), 'Extra Flower + Farming XP');
    assert.equal(H.shortPassiveName('Chance to craft an additional same tier Bar (materials required)'), 'Extra Bar');
    assert.equal(H.shortPassiveName('Chance to loot an additional equal or lower tier Bone'), 'Extra lower tier Bone');
    assert.equal(H.shortPassiveName('Something new'), 'Something new');
});

test('map report: real chance with min(tier, 10), upgrade steps, keep', () => {
    const st = H.helperState(user(), { gameData: D, now: NOW });
    assert.equal(st.effect, 40);
    assert.equal(st.tierPoints, 17);
    assert.equal(st.tpUpgrades, 1);
    assert.equal(st.canTp, true);
    assert.equal(st.canRp, false);                        // weekly used
    const a = st.maps.find(m => m.mapId === 'a');
    assert.equal(a.skillName, 'Woodcutting');
    assert.equal(a.rarity, 'Legendary');
    assert.equal(a.keep, true);
    near(a.passives[0].chance, 2 * 6 * 1.4);
    assert.equal(a.high.index, 1);
    assert.equal(a.high.short, 'Exploring XP');
    assert.equal(a.high.from, 8);
    assert.equal(a.high.to, 9);
    near(a.high.next, 2 * 9 * 1.4);
    assert.equal(a.daily.index, 0);
    const b = st.maps.find(m => m.mapId === 'b');
    assert.equal(b.passives[0].capped, true);
    near(b.passives[0].chance, 2 * 10 * 1.4);             // T12 counts as T10
    assert.equal(b.high.index, 1);                          // the T12 one is not a target
    assert.equal(b.keep, true);
    const c = st.maps.find(m => m.mapId === 'c');
    assert.equal(c.high, null);
    assert.equal(c.daily, null);
    assert.equal(c.keep, false);
    // affordability changes with the counters
    const fresh = H.helperState(user({ weeklyCraftAmount: 0 }), { gameData: D, now: NOW });
    assert.equal(fresh.canRp, true);
    assert.equal(H.helperState({}, { gameData: D }), null);
});

test('badges: TP/RP target, free daily target, capped tier', () => {
    const st = H.helperState(user({ upgradeAmount: 0 }), { gameData: D, now: NOW });
    const a = st.maps.find(m => m.mapId === 'a');
    assert.deepEqual(H.passiveBadges(a, 0, st).map(b => b.text), ['Free daily → T7']);
    assert.deepEqual(H.passiveBadges(a, 1, st).map(b => b.text), ['TP / RP → T9']);
    assert.deepEqual(H.passiveBadges(a, 2, st), []);
    const b = st.maps.find(m => m.mapId === 'b');
    assert.deepEqual(H.passiveBadges(b, 0, st).map(x => x.text), ['works as T10: 28%']);
    // no daily badge once the free tier-up is used
    const used = H.helperState(user(), { gameData: D, now: NOW });
    assert.deepEqual(H.passiveBadges(used.maps.find(m => m.mapId === 'a'), 0, used), []);
});

test('rendered passive text parses into the match key', () => {
    assert.deepEqual(H.parsePassiveText('16.8% Chance to gain additional Woodcutting XP', 'T6 Locked'), { name: 'Chance to gain additional Woodcutting XP', tier: 6, locked: true });
    assert.deepEqual(H.parsePassiveText(' 1,234.5%  Chance to gain additional Exploring XP ', 'T12 '), { name: 'Chance to gain additional Exploring XP', tier: 12, locked: false });
    assert.equal(H.skillFromTitle(' Woodcutting Map '), 'Woodcutting');
    assert.equal(H.skillFromTitle('Reroll Map Passive'), null);
    const st = H.helperState(user(), { gameData: D, now: NOW });
    const a = st.maps.find(m => m.mapId === 'a');
    const fromStore = H.mapKey({ skillName: a.skillName, rarity: a.rarity, passives: a.passives });
    const fromPage = H.mapKey({ skillName: 'Woodcutting', rarity: 'Legendary', passives: [
        H.parsePassiveText('16.8% Chance to gain additional Woodcutting XP', 'T6 Locked'),
        H.parsePassiveText('22.4% Chance to gain additional Exploring XP', 'T8 Locked'),
        H.parsePassiveText('25.2% Chance to gather an additional same tier Log', 'T9'),
        H.parsePassiveText('12.6% Chance to transfer XP gained to the Defense Skill', 'T3'),
    ] });
    assert.equal(fromPage, fromStore);
});

test('card html: balances, counters, targets', () => {
    const st = H.helperState(user({ event: { skillId: '1', startAt: '2026-12-07T10:00:00Z', endAt: '2026-12-08T10:00:00Z', tierPointRewardId: '4' } }), { gameData: D, now: NOW });
    const html = H.panelHtml(st, NOW);
    assert.match(html, /Map Effect/);
    assert.match(html, /\+40%/);
    assert.match(html, /17 TP/);
    assert.match(html, /1 \/ 1 weekly/);
    assert.match(html, /used today · resets in 9h 00m/);
    assert.match(html, /\+8 TP/);
    assert.match(html, /Exploring XP T8 → T9 \(22\.4% → 25\.2%\)/);
    assert.match(html, /Woodcutting XP T9 → T10/);
    assert.match(html, /1 other map has no locked T8 \/ T9 passive/);
});

async function loadJsdom() {
    try { return (await import('jsdom')).JSDOM; } catch (e) { /* not installed */ }
    const p = process.env.RIFTSCRIPT_JSDOM;
    if (!p) return null;
    try { return createRequire(import.meta.url)(p).JSDOM; } catch (e) { return null; }
}
const JSDOM = await loadJsdom();

test('page marks: badges on matching rows, keep tag, idempotent, cleared', { skip: JSDOM ? false : 'jsdom not available (install it or set RIFTSCRIPT_JSDOM)' }, () => {
    // Markup shaped like the adventure-page Storage list (button.row + .stats) and the map dialog (.header + .stats).
    const stat = (main, tier) => `<div class="stat"><span>${main}</span><span class="tier">${tier}</span></div>`;
    const html = `<adventure-page><div class="groups"><div class="group"><div class="card"><div class="header"><div class="name">Maps</div></div>
        <button class="row"><div class="image"></div><div class="name"><div class="title"><div>Woodcutting Map</div></div><div class="tags"><div class="legendary">Legendary</div></div></div></button>
        <div class="stats">${stat('16.8% Chance to gain additional Woodcutting XP', 'T6 Locked')}${stat('22.4% Chance to gain additional Exploring XP', 'T8 Locked')}${stat('25.2% Chance to gather an additional same tier Log', 'T9')}${stat('12.6% Chance to transfer XP gained to the Defense Skill', 'T3')}</div>
        <button class="row"><div class="image"></div><div class="name"><div class="title"><div>Woodcutting Map</div></div><div class="tags"><div>Common</div></div></div></button>
        <div class="stats">${stat('5.6% Chance to gain additional Woodcutting XP', 'T4')}</div>
        </div></div></div>
        <modal-component><div><div class="header"><div class="image"></div><div><div class="name">Exploring Map</div><div class="tags"><div class="uncommon">Uncommon</div></div></div></div>
        <div class="stats">${stat('33.6% Chance to gain additional Exploring XP', 'T12 Locked')}${stat('25.2% Chance to gain additional Woodcutting XP', 'T9 Locked')}</div></div></modal-component>
        </adventure-page>`;
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
    const page = dom.window.document.querySelector('adventure-page');
    const st = H.helperState(user({ upgradeAmount: 0 }), { gameData: D, now: NOW });
    assert.equal(H.annotatePage(page, st), 3);
    const stats = page.querySelectorAll('.stats');
    const badges = el => [...el.querySelectorAll('.rs-adv-badges > span')].map(s => s.textContent);
    const rows = stats[0].querySelectorAll('.stat');
    assert.deepEqual(badges(rows[0]), ['Free daily → T7']);
    assert.deepEqual(badges(rows[1]), ['TP / RP → T9']);
    assert.deepEqual(badges(rows[2]), []);
    assert.equal(page.querySelectorAll('.rs-adv-keep').length, 2);   // Legendary + the dialog's T12/T9 map
    const dialogRows = stats[2].querySelectorAll('.stat');
    assert.deepEqual(badges(dialogRows[0]), ['works as T10: 28%']);
    assert.deepEqual(badges(dialogRows[1]), ['TP / RP → T10']);
    const before = page.innerHTML;
    H.annotatePage(page, st);
    assert.equal(page.innerHTML, before);
    H.clearPage(dom.window.document);
    assert.equal(page.querySelectorAll('.rs-adv-badges, .rs-adv-keep').length, 0);
});
