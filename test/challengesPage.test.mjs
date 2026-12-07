// Challenges page: tier blocking and the click guard, against markup shaped like
// the <challenges-page> template of game client v1.7.1a.
//
// The DOM tests need jsdom: installed in the project, or a path to its
// lib/api.js in RIFTSCRIPT_JSDOM. Without it they are skipped.
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const {
    DEFAULT_TIERS, GRANDMASTER_TIER, tierOfName, blockedTiers, tierList,
    isBlockedClick, guardClick, markPage, BLOCK_GRANDMASTER_KEY, MAX_TIER_KEY, unmarkPage, isNotStarted, selectedTierName,
} = await import('../src/features/challengesPage.js');

async function loadJsdom() {
    try { return (await import('jsdom')).JSDOM; } catch (e) { /* not installed */ }
    const p = process.env.RIFTSCRIPT_JSDOM;
    if (!p) return null;
    try { return createRequire(import.meta.url)(p).JSDOM; } catch (e) { return null; }
}
const JSDOM = await loadJsdom();
const skip = JSDOM ? false : 'jsdom not available (install it or set RIFTSCRIPT_JSDOM)';

test('tier names map to tiers', () => {
    assert.equal(tierOfName('Grandmaster Challenge'), 7);
    assert.equal(tierOfName('  master   challenge '), 6);
    assert.equal(tierOfName('Legendary Challenge'), 8);
    assert.equal(tierOfName('Grandmaster'), null);
    assert.equal(tierOfName(''), null);
    assert.equal(tierOfName('Custom', [{ tier: 9, name: 'Custom' }]), 9);
    assert.equal(GRANDMASTER_TIER, DEFAULT_TIERS.find(t => t.name === 'Grandmaster Challenge').tier);
});

test('blocked tiers from the settings', () => {
    assert.deepEqual([...blockedTiers()], []);
    assert.deepEqual([...blockedTiers({ blockGrandmaster: true })], [7]);
    assert.deepEqual([...blockedTiers({ maxTier: 6 })], [7, 8]);
    assert.deepEqual([...blockedTiers({ maxTier: 5, blockGrandmaster: true })].sort(), [6, 7, 8]);
    assert.deepEqual([...blockedTiers({ maxTier: 8 })], []);
    assert.deepEqual([...blockedTiers({ maxTier: 0, blockGrandmaster: false })], []);
    assert.deepEqual([...blockedTiers({ maxTier: 'x' })], []);
});

test('built-in tier list matches the game data', async () => {
    const { readFileSync } = await import('node:fs');
    const raw = JSON.parse(readFileSync(new URL('../public/data/game.json', import.meta.url), 'utf8'));
    const fromData = raw.challenges.map(c => ({ tier: c.tier, name: c.name }));
    assert.deepEqual(fromData, DEFAULT_TIERS);
    // Without loaded game data the module falls back to the built-in list.
    assert.equal(tierList(), DEFAULT_TIERS);
});

// ─── DOM ──────────────────────────────────────────────────

const TIERS = DEFAULT_TIERS.map(t => t.name);

function tierRowsHtml(selected, { activeId = null, disabledFrom = 99 } = {}) {
    return TIERS.map((name, i) => {
        const id = i + 1;
        const disabled = (activeId && activeId !== id) || id >= disabledFrom;
        const tail = activeId === id ? '<div class="amount"><span>Active</span></div>' : '<div class="amount">5,000 <span>RP</span></div>';
        return `<button type="button" class="row${selected === id ? ' row-active' : ''}"${disabled ? ' disabled' : ''}>
            <div class="image"><img src="/assets/items/x.png"></div><div class="name">${name}</div>${tail}</button>`;
    }).join('');
}

function pageHtml(state, selected) {
    const title = `<div class="card"><div class="header"><div class="name">${TIERS[selected - 1]}</div></div>
        <div class="body"><div class="image"><img></div></div>
        ${state === 'idle' ? '<div class="info"><span>Includes Lv. 85 to 115 Requirements</span></div>' : ''}</div>`;
    let column;
    if (state === 'idle') {
        column = `${title}<!--container--><div class="categories">
                <button type="button" class="category" disabled><div class="name">Forest</div></button>
                <button type="button" class="category"><div class="name">Mountain</div></button></div>
            <div class="card"><div class="header"><div class="name">Requirements</div></div></div>
            <div class="card"><div class="header"><div class="name">Rewards</div></div></div>
            <div class="buttons"><button type="button" class="action-button" id="buy">Buy</button>
                <button type="button" class="action-button" id="start">Start</button></div>`;
    } else if (state === 'active') {
        column = `${title}<div class="card"><div class="header"><div class="name">Steps</div>
                <button type="button" class="text-button" id="abandon"></button></div></div>
            <div class="buttons"><button type="button" class="action-button" id="view">View Action</button>
                <button type="button" class="action-button" id="auto">Auto Complete</button></div>`;
    } else {
        column = `${title}<div class="card"><div class="header"><div class="name">Select Skill</div></div>
                <div class="multi-row"><button type="button" class="row row-active" id="skill">Woodcutting</button></div></div>
            <div class="card"><div class="header"><div class="name">Reward</div></div></div>
            <button type="button" class="action-button" id="claim">Claim Reward</button>`;
    }
    const activeId = state === 'idle' ? null : selected;
    return `<challenges-page><div class="groups">
        <div class="group last">${column}</div>
        <div class="group"><div class="card"><div class="header"><div class="bold">Challenges</div>
            <button type="button" class="action" id="info"></button></div>
            ${tierRowsHtml(selected, { activeId })}</div></div>
    </div>
        <modal-component><div class="modal"><div class="wrapper"><div class="container"><div class="preview">
            <div class="header"><div class="name">Challenge Entry</div><button type="button" class="close" id="close"></button></div>
            <div class="actions"><button type="button" class="action warn" id="cancel">Cancel</button>
                <button type="button" class="action" id="modal-buy">Buy</button></div>
        </div></div></div></div></modal-component>
    </challenges-page>`;
}

function setup(state, selected) {
    const dom = new JSDOM(`<!doctype html><html><head></head><body>${pageHtml(state, selected)}</body></html>`);
    const doc = dom.window.document;
    const page = doc.querySelector('challenges-page');
    const row = name => [...page.querySelectorAll('.group:not(.last) button.row')].find(r => r.querySelector('.name').textContent === name);
    return { dom, doc, page, row, byId: id => doc.getElementById(id) };
}

const opts = (blocked, fixed = true) => ({ fixed, blocked: new Set(blocked), tiers: DEFAULT_TIERS });

test('page state and selected tier are read from the markup', { skip }, () => {
    const idle = setup('idle', 7);
    assert.equal(isNotStarted(idle.page), true);
    assert.equal(selectedTierName(idle.page), 'Grandmaster Challenge');
    const active = setup('active', 6);
    assert.equal(isNotStarted(active.page), false);
    assert.equal(selectedTierName(active.page), 'Master Challenge');
    // No highlighted row: falls back to the title card.
    active.page.querySelector('.row-active').classList.remove('row-active');
    assert.equal(selectedTierName(active.page), 'Master Challenge');
});

test('blocked tier row is marked and its click is cancelled', { skip }, () => {
    const { page, doc, row } = setup('idle', 6);
    markPage(page, opts([7]));
    const gm = row('Grandmaster Challenge');
    assert.ok(gm.classList.contains('rs-ch-blocked-tier'));
    assert.equal(gm.getAttribute('aria-disabled'), 'true');
    assert.ok(!row('Master Challenge').classList.contains('rs-ch-blocked-tier'));
    assert.ok(!row('Legendary Challenge').classList.contains('rs-ch-blocked-tier'));
    assert.ok(doc.documentElement.classList.contains('rs-ch-fixed'));
    // Clicks on the row (or anything inside it) are guarded, other tiers are not.
    assert.equal(isBlockedClick(gm, opts([7])), true);
    assert.equal(isBlockedClick(gm.querySelector('.name'), opts([7])), true);
    assert.equal(isBlockedClick(row('Master Challenge'), opts([7])), false);
    assert.equal(isBlockedClick(row('Legendary Challenge'), opts([7])), false);
    // Master on view: Buy / Start stay usable.
    assert.equal(isBlockedClick(doc.getElementById('start'), opts([7])), false);
    assert.equal(isBlockedClick(doc.getElementById('buy'), opts([7])), false);
    assert.ok(!page.querySelector('.buttons').classList.contains('rs-ch-blocked-actions'));
    // Setting off: nothing guarded.
    assert.equal(isBlockedClick(gm, opts([])), false);
});

test('blocked tier on view: Buy, Start and the dialog Buy are guarded', { skip }, () => {
    const { page, byId } = setup('idle', 7);
    markPage(page, opts([7]));
    const buttons = page.querySelector('.group.last > .buttons');
    assert.ok(buttons.classList.contains('rs-ch-blocked-actions'));
    assert.match(buttons.getAttribute('data-rs-ch-note'), /^Grandmaster Challenge is blocked in RiftScript settings/);
    for (const id of ['start', 'buy', 'modal-buy']) assert.equal(isBlockedClick(byId(id), opts([7])), true, id);
    // Region choice, info, dialog Cancel / close are never guarded.
    for (const id of ['cancel', 'close', 'info']) assert.equal(isBlockedClick(byId(id), opts([7])), false, id);
    assert.equal(isBlockedClick(page.querySelector('.category:not([disabled])'), opts([7])), false);
    // Player picks Master: the game moves .row-active and the title; everything is usable again.
    page.querySelector('.row-active').classList.remove('row-active');
    [...page.querySelectorAll('.group:not(.last) button.row')][5].classList.add('row-active');
    page.querySelector('.group.last > .card .header .name').textContent = 'Master Challenge';
    assert.equal(isBlockedClick(byId('start'), opts([7])), false);
    markPage(page, opts([7]));
    assert.ok(!buttons.classList.contains('rs-ch-blocked-actions'));
    assert.equal(buttons.hasAttribute('data-rs-ch-note'), false);
});

test('a running challenge of a blocked tier is left alone', { skip }, () => {
    const { page, row, byId } = setup('active', 7);
    markPage(page, opts([7, 8]));
    assert.ok(!row('Grandmaster Challenge').classList.contains('rs-ch-blocked-tier'));
    assert.ok(row('Legendary Challenge').classList.contains('rs-ch-blocked-tier'));
    for (const id of ['view', 'auto', 'abandon']) assert.equal(isBlockedClick(byId(id), opts([7, 8])), false, id);
    const done = setup('complete', 7);
    markPage(done.page, opts([7]));
    assert.equal(isBlockedClick(done.byId('claim'), opts([7])), false);
    assert.equal(isBlockedClick(done.byId('skill'), opts([7])), false);
});

test('marking is idempotent and fully undone', { skip }, async () => {
    const { page, doc, dom } = setup('idle', 7);
    markPage(page, opts([7]));
    const records = [];
    const obs = new dom.window.MutationObserver(m => records.push(...m));
    obs.observe(doc.documentElement, { subtree: true, attributes: true, childList: true });
    markPage(page, opts([7]));
    await new Promise(r => setTimeout(r, 0));
    obs.disconnect();
    assert.equal(records.length, 0, 'a second pass must not touch the DOM');
    unmarkPage(doc);
    assert.equal(doc.querySelectorAll('.rs-ch-blocked-tier, .rs-ch-blocked-actions, [aria-disabled], [data-rs-ch-note]').length, 0);
    assert.ok(!doc.documentElement.classList.contains('rs-ch-fixed'));
    // Fixed layout off, blocking on.
    markPage(page, opts([7], false));
    assert.ok(!doc.documentElement.classList.contains('rs-ch-fixed'));
    assert.ok(page.querySelector('.rs-ch-blocked-tier'));
});

test('the capture guard only cancels blocked clicks', { skip }, () => {
    const { doc, dom, row, byId } = setup('idle', 7);
    const settings = { set: (k, v) => localStorage.setItem('riftscript_global_' + k, JSON.stringify(v)) };
    doc.addEventListener('click', guardClick, true);
    const hits = [];
    for (const el of [row('Grandmaster Challenge'), row('Master Challenge'), byId('start'), byId('cancel')]) {
        el.addEventListener('click', () => hits.push(el.id || el.querySelector('.name').textContent));
    }
    const click = el => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    settings.set(BLOCK_GRANDMASTER_KEY, false);
    assert.equal(click(row('Grandmaster Challenge')), true);
    assert.deepEqual(hits.splice(0), ['Grandmaster Challenge']);

    settings.set(BLOCK_GRANDMASTER_KEY, true);
    assert.equal(click(row('Grandmaster Challenge')), false, 'default prevented');
    assert.equal(click(byId('start')), false);
    click(byId('cancel'));
    click(row('Master Challenge'));
    assert.deepEqual(hits.splice(0), ['cancel', 'Master Challenge']);

    // Generic limit: highest allowed tier 5 also locks Master.
    settings.set(BLOCK_GRANDMASTER_KEY, false);
    settings.set(MAX_TIER_KEY, 5);
    click(row('Master Challenge'));
    assert.deepEqual(hits.splice(0), []);
    settings.set(MAX_TIER_KEY, 0);
});
