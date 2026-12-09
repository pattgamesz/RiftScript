// Page-world bridge. Injected by the userscript as an inline <script> at
// document-start, so it runs before the game's bundle.
//
// 1. Traffic: XMLHttpRequest (what Angular's HttpClient uses in client
//    v1.7.1a) and fetch are observed — never altered — and every response
//    from api*.ironwoodrpg.com is forwarded to the userscript as a
//    CAPTURE_EVENT with a JSON string detail { endpoint, method, status,
//    body, at, solo }. The session token is never read.
// 2. Game formulas: on first use, webpack's require is taken from a no-op
//    chunk and the game's own calcEstimates / calcSurvival are rebuilt
//    (engine.js). The userscript calls them synchronously through the RPC in
//    shared/rpc.js; the last captured player object stays here, so a call
//    only carries the overrides.
import { CAPTURE_EVENT, BRIDGE_READY_EVENT, isGameApiUrl, endpointOf, userPayloadFrom, sameCharacter, mergeUser } from '../shared/capture.js';
import { serveRpc } from '../shared/rpc.js';
import { findChunkGlobal, captureRequire, createEngine } from './engine.js';

(function riftscriptPageBridge() {
    'use strict';
    const MARK = '__riftscriptBridge';
    if (window[MARK]) return;
    try { Object.defineProperty(window, MARK, { value: true }); } catch (e) { return; }

    const installedAt = Date.now();
    // Installed before the game's bundle ran (expected at document-start)?
    const early = !findChunkGlobal(window);
    let captures = 0;
    let user = null;      // last own player object
    let userAt = 0;

    const makeEvent = (type, detail) => new CustomEvent(type, { detail });

    function forward(method, url, status, text, solo) {
        let body = null;
        if (typeof text === 'string' && text) {
            try { body = JSON.parse(text); } catch (e) { body = null; }
        } else if (text && typeof text === 'object') {
            body = text;
        }
        const cap = { endpoint: endpointOf(url), method, status, body, at: Date.now(), solo };
        const p = userPayloadFrom(cap);
        if (p && (p.fromGetUser || sameCharacter(user, p.user))) { user = p.user; userAt = cap.at; }
        captures++;
        let detail;
        try { detail = JSON.stringify(cap); } catch (e) { return; }
        document.dispatchEvent(makeEvent(CAPTURE_EVENT, detail));
    }

    // ── XMLHttpRequest. The URL is checked when the response is there (responseURL), so only `send` needs a hook;
    // `open` / `setRequestHeader` hooks only add the method and the is-solo header when they can be installed.
    // A hook is installed with defineProperty (plain assignment fails when another script made it read-only). When
    // `send` can't be hooked, new instances are caught by wrapping the constructor, and as a last resort when the
    // game adds its own load listener. Every request still runs the game's own code unchanged.
    const stats = { sends: 0, api: 0, hooks: [] };
    const watched = new WeakSet();
    const meta = new WeakMap();
    function replace(obj, name, make) {
        try {
            const orig = obj[name];
            if (typeof orig !== 'function') return false;
            Object.defineProperty(obj, name, { value: make(orig), writable: true, configurable: true, enumerable: false });
            return obj[name] !== orig;
        } catch (e) { return false; }
    }
    function onXhrLoad() {
        try {
            const m = meta.get(this) || {};
            const url = this.responseURL || m.url || '';
            if (!isGameApiUrl(url)) return;
            stats.api++;
            const rt = this.responseType;
            const payload = (!rt || rt === 'text') ? this.responseText : (rt === 'json' ? this.response : null);
            if (payload != null) forward(m.method || 'GET', url, this.status, payload, m.solo ?? null);
        } catch (e) { /* observe only */ }
    }
    function watch(xhr) {
        try {
            if (!xhr || watched.has(xhr)) return;
            watched.add(xhr);
            stats.sends++;
            xhr.addEventListener('load', () => onXhrLoad.call(xhr)); // marked as watched first, so a hooked addEventListener doesn't recurse
        } catch (e) { /* observe only */ }
    }
    try {
        const XP = XMLHttpRequest.prototype;
        if (replace(XP, 'open', (orig) => function (method, url) {
            try { meta.set(this, { method: String(method || 'GET').toUpperCase(), url: String(url), solo: null }); } catch (e) { /* observe only */ }
            return orig.apply(this, arguments);
        })) stats.hooks.push('open');
        replace(XP, 'setRequestHeader', (orig) => function (name, value) {
            try {
                const m = meta.get(this);
                if (m && String(name).toLowerCase() === 'is-solo') m.solo = String(value) === 'true';
            } catch (e) { /* observe only */ }
            return orig.apply(this, arguments);
        });
        if (replace(XP, 'send', (orig) => function () {
            watch(this);
            return orig.apply(this, arguments);
        })) stats.hooks.push('send');
        else {
            try {
                const Orig = window.XMLHttpRequest;
                const Wrapped = new Proxy(Orig, {
                    construct(target, args, newTarget) {
                        const xhr = Reflect.construct(target, args, newTarget === Wrapped ? target : newTarget);
                        watch(xhr);
                        return xhr;
                    },
                });
                Object.defineProperty(window, 'XMLHttpRequest', { value: Wrapped, writable: true, configurable: true, enumerable: false });
                if (window.XMLHttpRequest === Wrapped) stats.hooks.push('constructor');
            } catch (e) { /* next fallback */ }
            if (replace(EventTarget.prototype, 'addEventListener', (orig) => function () {
                try { if (this instanceof XMLHttpRequest) watch(this); } catch (e) { /* observe only */ }
                return orig.apply(this, arguments);
            })) stats.hooks.push('addEventListener');
        }
    } catch (e) { /* no XHR hooks */ }

    // ── fetch: the original promise is returned untouched; a clone is read.
    try {
        const origFetch = window.fetch;
        if (typeof origFetch === 'function') {
            const soloOf = (headers) => {
                try {
                    if (!headers) return null;
                    const v = typeof headers.get === 'function' ? headers.get('is-solo')
                        : (headers['is-solo'] ?? headers['Is-Solo'] ?? null);
                    return v == null ? null : String(v) === 'true';
                } catch (e) { return null; }
            };
            window.fetch = function (input, init) {
                const promise = origFetch.apply(this, arguments);
                try {
                    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
                    if (isGameApiUrl(url)) {
                        const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
                        const solo = soloOf(init && init.headers) ?? soloOf(input && input.headers);
                        promise.then((res) => {
                            res.clone().text().then(text => forward(method, res.url || url, res.status, text, solo), () => {});
                        }, () => {});
                    }
                } catch (e) { /* observe only */ }
                return promise;
            };
        }
    } catch (e) { /* no fetch hook */ }

    // ── game formulas
    let engine = null;
    let engineError = null;   // permanent failure (discovery)
    let loggedError = false;

    function getEngine() {
        if (engine || engineError) return engine;
        const chunks = findChunkGlobal(window);
        // The webpack runtime replaces the chunk array's push once it runs;
        // before that the game is still loading: try again on the next call.
        if (!chunks || chunks.push === Array.prototype.push) return null;
        try {
            const req = captureRequire(window);
            if (!req) throw new Error('webpack require not found');
            engine = createEngine(req);
        } catch (e) {
            engineError = (e && e.message) || String(e);
        }
        if (engineError && !loggedError) {
            loggedError = true;
            console.warn('[RiftScript] game formulas unavailable:', engineError);
        }
        return engine;
    }

    let selfTested = false;
    function withUser(args) {
        const eng = getEngine();
        if (!eng) throw new Error(engineError || 'game not loaded');
        const base = user;
        if (!base) throw new Error('no player data yet');
        if (!selfTested) {
            try { eng.selfTest(base); selfTested = true; } catch (e) {
                engineError = (e && e.message) || String(e);
                engine = null;
                console.warn('[RiftScript] game formulas unavailable:', engineError);
                throw e;
            }
        }
        return { eng, u: mergeUser(base, args && args.overrides, args && args.patch) };
    }

    serveRpc(document, {
        status() {
            const eng = getEngine();
            return {
                early, installedAt, captures, userAt,
                xhrSends: stats.sends, xhrApi: stats.api, hooks: stats.hooks.slice(),
                pageWorld: !!findChunkGlobal(window),
                hasUser: !!user,
                available: !!eng && !!user,
                error: engineError,
                modules: eng ? eng.modules : null,
            };
        },
        estimates(args) {
            const { eng, u } = withUser(args);
            return eng.estimates(u, args.skillId, args.actionId);
        },
        survival(args) {
            const { eng, u } = withUser(args);
            return eng.survival(u, args.skillId, args.actionIds);
        },
        lootChances(args) {
            const { eng, u } = withUser(args);
            return eng.lootChances(u, args.skillId, args.actionId);
        },
    }, makeEvent);

    try { document.dispatchEvent(makeEvent(BRIDGE_READY_EVENT, JSON.stringify({ early, installedAt, hooks: stats.hooks }))); } catch (e) { /* noop */ }
})();
