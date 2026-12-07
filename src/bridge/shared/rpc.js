// Synchronous calls from the userscript into the page world.
//
// dispatchEvent runs every listener before it returns, across Tampermonkey's
// isolated world and the page. So the client dispatches a request event
// (JSON string detail), the page listener computes and dispatches a response
// event, the client's response listener stores it, and by the time the
// client's dispatchEvent returns the answer is there. Strings only cross the
// world boundary, so both sides encode with JSON.

export const RPC_REQUEST_EVENT = 'riftscript-calc-request';
export const RPC_RESPONSE_EVENT = 'riftscript-calc-response';

export function encodeRequest(id, method, args) {
    return JSON.stringify({ id, method, args: args === undefined ? null : args });
}

export function decodeRequest(detail) {
    if (typeof detail !== 'string') return null;
    try {
        const r = JSON.parse(detail);
        return r && typeof r.id === 'number' && typeof r.method === 'string' ? r : null;
    } catch (e) {
        return null;
    }
}

export function encodeResponse(id, ok, value) {
    return ok ? JSON.stringify({ id, ok: true, value: value === undefined ? null : value })
        : JSON.stringify({ id, ok: false, error: String(value) });
}

export function decodeResponse(detail) {
    if (typeof detail !== 'string') return null;
    try {
        const r = JSON.parse(detail);
        return r && typeof r.id === 'number' && typeof r.ok === 'boolean' ? r : null;
    } catch (e) {
        return null;
    }
}

// Page side: answers requests with handlers[method](args).
export function serveRpc(target, handlers, makeEvent) {
    target.addEventListener(RPC_REQUEST_EVENT, (e) => {
        const req = decodeRequest(e.detail);
        if (!req) return;
        let res;
        try {
            const fn = Object.prototype.hasOwnProperty.call(handlers, req.method) ? handlers[req.method] : null;
            if (!fn) throw new Error('unknown method ' + req.method);
            res = encodeResponse(req.id, true, fn(req.args));
        } catch (err) {
            res = encodeResponse(req.id, false, (err && err.message) || err);
        }
        target.dispatchEvent(makeEvent(RPC_RESPONSE_EVENT, res));
    });
}

// Userscript side: call(method, args) → { ok, value } | { ok: false, error }.
export function createRpcClient(target, makeEvent) {
    let seq = 0;
    let answer = null;
    target.addEventListener(RPC_RESPONSE_EVENT, (e) => { answer = e.detail; });
    return function call(method, args) {
        const id = ++seq;
        answer = null;
        target.dispatchEvent(makeEvent(RPC_REQUEST_EVENT, encodeRequest(id, method, args)));
        const raw = answer;
        answer = null;
        if (raw == null) return { ok: false, error: 'no bridge' };
        const r = decodeResponse(raw);
        if (!r || r.id !== id) return { ok: false, error: 'bad response' };
        return r;
    };
}
