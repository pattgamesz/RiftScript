// RiftScript's own pages (the RiftScript menu and the Combat Sim) inside the game's content area.
//
// The game's router is never touched: no fake navigation, no pushState, no removing Angular's page element. The game
// page that is active stays mounted but hidden (CSS on the host wrapper) while ours is shown next to it, and the header
// title is covered with our own element instead of overwriting Angular's text node (overwriting it is what made the game
// stop updating its title). Any real navigation, or a click on one of the game's nav buttons, closes our page again.
// After a reload the page that was open is opened again, as long as the game is still on the same route.
import * as events from '../core/events.js';

const OPEN_CLASS = 'rs-custom-open';
const HOST_CLASS = 'rs-custom-host';
const TITLE_CLASS = 'rs-custom-title';
const SESSION_KEY = 'riftscript-open-page';

const pages = {};          // tag -> { navId, title, icon: { src }, render, onClose }
let current = null;        // tag of the open page
let savedActiveLinks = []; // game nav buttons that were active when we opened

export function registerCustomPage(tag, opts) {
    pages[tag] = opts;
    if (Object.keys(pages).length === 1) init();
}

export const isCustomPageOpen = (tag) => current === tag;

function outlet() {
    const o = $('div.wrapper > router-outlet');
    return o.length ? o.first() : $('router-outlet').last();
}

// Puts a rendered page element into the content area. Renderers call this instead of inserting it themselves.
export function mountCustomPage(tag, el) {
    if (current !== tag) return false;
    const out = outlet();
    if (!out.length) return false;
    $(Object.keys(pages).join(',')).not(el).remove();
    out.parent().addClass(HOST_CLASS);
    out.after(el);
    return true;
}

export function openCustomPage(tag) {
    const p = pages[tag];
    if (!p) return;
    if (current && current !== tag) closeCustomPage({ switching: true });
    if (!current && !document.body.classList.contains(OPEN_CLASS)) {
        savedActiveLinks = $('nav-component button.active-link').not('.riftscript-nav-btn').toArray();
    }
    current = tag;
    document.body.classList.add(OPEN_CLASS);
    $('nav-component button.active-link').not('.riftscript-nav-btn').removeClass('active-link');
    $('.riftscript-nav-btn').removeClass('rs-nav-active');
    $(`#${p.navId}`).addClass('rs-nav-active');
    setTitle(p.title, p.icon);
    closeMobileNav();
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ tag, path: location.pathname })); } catch (e) { /* noop */ }
    try {
        p.render();
    } catch (e) {
        console.error(`[RiftScript] ${tag} render error:`, e);
    }
    scrollToTop();
}

export function closeCustomPage({ switching = false, navigated = false } = {}) {
    if (!current) return;
    const p = pages[current];
    current = null;
    $(Object.keys(pages).join(',')).remove();
    $('.riftscript-nav-btn').removeClass('rs-nav-active');
    try { p?.onClose?.(); } catch (e) { console.error('[RiftScript] page close error:', e); }
    if (switching) return;
    document.body.classList.remove(OPEN_CLASS);
    $('.rs-custom-header').remove();
    // Same route as before: give the game's nav button its highlight back. After a real navigation Angular's
    // routerLinkActive sets the right button itself.
    if (!navigated) for (const el of savedActiveLinks) if (el.isConnected) el.classList.add('active-link');
    savedActiveLinks = [];
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* noop */ }
}

// The header's title and image use the game's component-scoped CSS (attributes like _ngcontent-abc-c12): our own
// elements carry the same attributes, so they get the game's font, size and the title's flex: 1 that keeps the coins
// on the right. The game's own title and image are only hidden (CSS), never changed.
function setTitle(text, icon) {
    $('.rs-custom-header').remove();
    const title = $('header-component div.wrapper > div.title').not('.rs-custom-header').first();
    if (!title.length) return;
    const scoped = [...title[0].attributes].filter((a) => a.name.startsWith('_ngcontent')).map((a) => a.name);
    const ours = title.clone().empty().addClass(`${TITLE_CLASS} rs-custom-header`).text(text);
    const image = $('<div class="image rs-custom-image rs-custom-header"></div>');
    for (const name of scoped) image.attr(name, '');
    if (icon?.src) {
        const img = $('<img alt="">').attr('src', icon.src).css({ width: '100%', height: '100%', objectFit: 'contain' });
        for (const name of scoped) img.attr(name, '');
        image.append(img);
    }
    title.after(ours);
    ours.before(image);
}

// Below the desktop layout the game's nav is a drawer that its own buttons close (client handleRoute(): only when
// !desktopLayout, i.e. window width < 1190). The drawer's backdrop (.shadow) sets navOpen = false, so it may only be
// clicked in that layout: on desktop the same flag hides the whole nav.
const DESKTOP_MIN_WIDTH = 1190;
function closeMobileNav() {
    if (window.innerWidth >= DESKTOP_MIN_WIDTH) return;
    const shadow = $('nav-component .shadow:visible')[0];
    if (shadow) shadow.click();
}

function scrollToTop() {
    const out = outlet()[0];
    for (let el = out?.parentElement; el; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY !== 'visible') el.scrollTop = 0;
    }
}

function init() {
    // Real navigation (URL change, back/forward) closes our page.
    events.on('page', () => { if (current) closeCustomPage({ navigated: true }); });
    // A click on a game nav button closes our page too: clicking the button of the route that is already active
    // does not navigate, so no page event would come.
    document.addEventListener('click', (e) => {
        if (!current) return;
        const btn = e.target.closest?.('nav-component button, nav-component a');
        if (btn && !btn.classList.contains('riftscript-nav-btn')) closeCustomPage();
    }, true);
    restoreAfterReload();
}

// Reopen the page that was open before a reload, once the game's layout is there.
function restoreAfterReload() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { /* noop */ }
    if (!saved?.tag) return;
    const started = Date.now();
    const timer = setInterval(() => {
        if (Date.now() - started > 15000 || location.pathname !== saved.path) {
            clearInterval(timer);
            try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* noop */ }
            return;
        }
        if (!pages[saved.tag] || !outlet().length || !$('nav-component').length) return;
        if (!$(`#${pages[saved.tag].navId}`).length) return;
        clearInterval(timer);
        if (!current) openCustomPage(saved.tag);
    }, 200);
}
