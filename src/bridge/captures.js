// Userscript side of the traffic bridge: receives the game's own API
// responses forwarded by the page bridge (shared/capture.js describes the
// shape) and hands them to subscribers. The last capture of each endpoint is
// kept, so a subscriber that registers later still sees what already came in.
import { CAPTURE_EVENT, BRIDGE_READY_EVENT, decodeCapture } from './shared/capture.js';

const lastByEndpoint = new Map();
const handlers = [];
let listening = false;
let count = 0;
let bridgeStarted = false;

// Events go through `document`: it is the same object in the page and in every userscript sandbox, while some
// userscript managers (Safari) hand the script a `window` that never sees the page's window events.
export function startCaptureListener(target = typeof document !== 'undefined' ? document : null) {
    if (listening || !target) return;
    listening = true;
    target.addEventListener(CAPTURE_EVENT, (e) => {
        const cap = decodeCapture(e.detail);
        if (cap) dispatchCapture(cap);
    });
    target.addEventListener(BRIDGE_READY_EVENT, () => { bridgeStarted = true; });
}

// Exported for tests (and the own-fetch fallback, which feeds its answer
// through the same path as a captured one).
export function dispatchCapture(cap) {
    count++;
    lastByEndpoint.set(cap.endpoint, cap);
    for (const h of handlers) {
        try { h(cap); } catch (e) { console.error('[RiftScript] capture handler:', e); }
    }
}

// handler(capture) for every capture; replays the last one per endpoint.
export function onGameResponse(handler) {
    handlers.push(handler);
    const past = [...lastByEndpoint.values()].sort((a, b) => (a.at || 0) - (b.at || 0));
    for (const cap of past) {
        try { handler(cap); } catch (e) { console.error('[RiftScript] capture handler:', e); }
    }
}

// True once the page bridge announced itself (it was injected and runs in the page).
export function bridgeRunning() {
    return bridgeStarted || count > 0;
}

export function captureCount() {
    return count;
}
