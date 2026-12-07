// Reads the game's Firebase auth token from IndexedDB
// Token is never stored or transmitted anywhere outside the Ironwood API
//
// Firebase ID tokens live about an hour. The game itself calls
// currentUser.getIdToken() before every API call (client v1.7.1a
// `getIdToken(){return this.firebaseAuth.currentUser.getIdToken()}`), and the
// Firebase SDK writes the refreshed token back to IndexedDB
// (firebaseLocalStorageDb / firebaseLocalStorage, value.stsTokenManager
// { accessToken, expirationTime }). So instead of reading the token once, we
// re-read IndexedDB when ours is close to / past its expirationTime, or after
// the API rejected it. That is a local read only — it never adds a request to
// the game's servers.

const REFRESH_MARGIN_MS = 5 * 60_000;  // re-read when < 5 min left
const MIN_REREAD_GAP_MS = 15_000;      // don't hammer IndexedDB

let authToken = null;
let authExpiry = 0;        // ms epoch; 0 = unknown
let lastReadAt = 0;
let rereadInFlight = null;

// Picks the freshest stsTokenManager among the stored entries.
export function pickToken(entries) {
    let best = null;
    for (const entry of entries || []) {
        const mgr = entry?.value?.stsTokenManager;
        const token = mgr?.accessToken;
        if (!token) continue;
        const exp = Number(mgr.expirationTime) || 0;
        if (!best || exp > best.exp) best = { token, exp };
    }
    return best;
}

// True when a token with this expiry should be re-read from storage.
export function needsReread(expiry, now = Date.now(), margin = REFRESH_MARGIN_MS) {
    if (!expiry) return false; // unknown expiry — only re-read on a 401
    return expiry - now < margin;
}

function readTokenFromIndexedDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('firebaseLocalStorageDb');
        req.onerror = () => reject(new Error('Cannot open Firebase IndexedDB'));
        req.onsuccess = () => {
            const db = req.result;
            try {
                const tx = db.transaction('firebaseLocalStorage', 'readonly');
                const store = tx.objectStore('firebaseLocalStorage');
                const getAll = store.getAll();
                getAll.onsuccess = () => {
                    db.close();
                    const best = pickToken(getAll.result);
                    if (best) resolve(best);
                    else reject(new Error('No auth token found in Firebase storage'));
                };
                getAll.onerror = () => {
                    db.close();
                    reject(new Error('Failed to read Firebase storage'));
                };
            } catch (e) {
                try { db.close(); } catch (_) { /* ignore */ }
                reject(e);
            }
        };
    });
}

async function reread() {
    if (rereadInFlight) return rereadInFlight;
    rereadInFlight = (async () => {
        lastReadAt = Date.now();
        try {
            const { token, exp } = await readTokenFromIndexedDB();
            authToken = token;
            authExpiry = exp;
        } catch (e) { /* keep what we had */ }
        return authToken;
    })().finally(() => { rereadInFlight = null; });
    return rereadInFlight;
}

export async function initAuthInterceptor() {
    await reread();
    if (!authToken) {
        // Retry after a few seconds in case Firebase hasn't written it yet
        setTimeout(() => { reread(); }, 5000);
    }
}

// Sync accessor. If the token is about to expire this also kicks off a
// background re-read so the next call picks up the game's refreshed token.
export function getAuthToken() {
    if (needsReread(authExpiry) && Date.now() - lastReadAt > MIN_REREAD_GAP_MS) reread();
    return authToken;
}

// Async accessor for callers that can wait: returns a token that is not
// known to be expired, re-reading IndexedDB first when needed.
export async function getFreshAuthToken() {
    if (!authToken || (needsReread(authExpiry) && Date.now() - lastReadAt > MIN_REREAD_GAP_MS)) {
        await reread();
    }
    return authToken;
}

// Called after the API rejected `rejectedToken` (401/403). Re-reads storage
// and returns the new token, or null when storage still holds the same one
// (then a retry would fail the same way, so callers should not retry).
export async function refreshAfterReject(rejectedToken) {
    if (authToken && authToken !== rejectedToken) return authToken;
    if (Date.now() - lastReadAt > 2_000) await reread();
    return authToken && authToken !== rejectedToken ? authToken : null;
}

export function hasAuth() {
    return authToken !== null;
}
