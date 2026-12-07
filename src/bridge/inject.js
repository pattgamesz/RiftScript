// Injects the page-world bridge (src/bridge/page/main.js, bundled by build.js
// into a source string) as an inline <script>. Must run at document-start,
// before the game's bundle, so the bridge sees the game's first requests.
import PAGE_BRIDGE_SOURCE from 'virtual:page-bridge';
import { BRIDGE_READY_EVENT } from './shared/capture.js';

export function injectPageBridge() {
    // The bridge announces itself synchronously while its <script> runs, so whether it started is known right away.
    let started = false;
    const onReady = () => { started = true; };
    document.addEventListener(BRIDGE_READY_EVENT, onReady);
    try {
        const script = document.createElement('script');
        script.textContent = PAGE_BRIDGE_SOURCE;
        (document.head || document.documentElement).appendChild(script);
        script.remove();
    } catch (e) {
        console.warn('[RiftScript] page bridge injection failed:', e);
    }
    const viaScript = started;
    // Some userscript managers block inline <script> elements: run it through the page's own Function instead.
    if (!started) {
        try {
            const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : null;
            if (page && page !== window && typeof page.Function === 'function') page.Function(PAGE_BRIDGE_SOURCE)();
        } catch (e) {
            console.warn('[RiftScript] page bridge fallback failed:', e);
        }
    }
    document.removeEventListener(BRIDGE_READY_EVENT, onReady);
    if (!started) console.warn('[RiftScript] Page bridge did not start: game data is read from the page only.');
    else console.log(`[RiftScript] Page bridge started (${viaScript ? 'script tag' : 'page Function'}).`);
    return started;
}
