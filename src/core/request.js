// Cross-origin request wrapper using Tampermonkey's GM_xmlhttpRequest
// Falls back to regular fetch if GM_xmlhttpRequest is not available
import { getFreshAuthToken, refreshAfterReject } from './auth.js';

class HttpError extends Error {
    constructor(status, url) {
        super(`HTTP ${status}: ${url}`);
        this.status = status;
    }
}

function gmFetchOnce(url, options = {}) {
    if (typeof GM_xmlhttpRequest === 'undefined') {
        return fetch(url, options).then(res => {
            if (!res.ok) throw new HttpError(res.status, url);
            return res.json();
        });
    }

    return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
            method: options.method || 'GET',
            url,
            headers: options.headers || {},
            onload(response) {
                if (response.status >= 200 && response.status < 300) {
                    try {
                        resolve(JSON.parse(response.responseText));
                    } catch (e) {
                        reject(new Error(`JSON parse error: ${url}`));
                    }
                } else {
                    console.warn(`[RiftScript] HTTP ${response.status} from ${url}:`, response.responseText?.substring(0, 500));
                    reject(new HttpError(response.status, url));
                }
            },
            onerror(err) {
                reject(new Error(`Request failed: ${url}`));
            },
        });
    });
}

// 4xx answers are final: retrying the same request only repeats the error
// (and adds load on the game's API). 408/429 are the exceptions worth a wait.
export function isRetryable(err) {
    const s = err?.status;
    if (!s) return true;              // network error / parse error
    if (s === 408 || s === 429) return true;
    return s >= 500;
}

// Requests to the game API carry the session token in a `token` header. Make
// sure it is not a stale one (re-read from the game's own storage when close
// to expiry) — local only, no extra request.
async function withFreshToken(options) {
    const headers = options.headers;
    if (!headers || !('token' in headers)) return options;
    const fresh = await getFreshAuthToken();
    if (!fresh || fresh === headers.token) return options;
    return { ...options, headers: { ...headers, token: fresh } };
}

export async function gmFetch(url, options = {}) {
    const maxRetries = options.retries ?? 3;
    options = await withFreshToken(options);
    let authRetried = false;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            return await gmFetchOnce(url, options);
        } catch (e) {
            // Rejected token: pick up the game's refreshed token and try once
            // more, but only if the stored token actually changed.
            if ((e.status === 401 || e.status === 403) && options.headers?.token && !authRetried) {
                authRetried = true;
                const fresh = await refreshAfterReject(options.headers.token);
                if (fresh) {
                    options = { ...options, headers: { ...options.headers, token: fresh } };
                    return await gmFetchOnce(url, options);
                }
                throw e;
            }
            if (attempt < maxRetries && isRetryable(e)) {
                const delay = 1000 * Math.pow(2, attempt); // 1s, 2s, 4s
                console.warn(`[RiftScript] Retry ${attempt + 1}/${maxRetries} in ${delay}ms: ${url}`);
                await new Promise(r => setTimeout(r, delay));
            } else {
                throw e;
            }
        }
    }
}

export function gmFetchText(url) {
    if (typeof GM_xmlhttpRequest === 'undefined') {
        return fetch(url).then(res => {
            if (!res.ok) throw new HttpError(res.status, url);
            return res.text();
        });
    }

    return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
            method: 'GET',
            url,
            onload(response) {
                if (response.status >= 200 && response.status < 300) {
                    resolve(response.responseText);
                } else {
                    reject(new HttpError(response.status, url));
                }
            },
            onerror() {
                reject(new Error(`Request failed: ${url}`));
            },
        });
    });
}
