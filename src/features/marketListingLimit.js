// Warns when the visible market listings hit the cap (250) — meaning there
// are more listings than the game can show on screen. Client v1.7.1a sorts the
// filtered listings and keeps `.slice(0,250)`, while the `.count` line above
// the rows shows the full filtered count (listingCount).
import * as events from '../core/events.js';
import { getOnDefault } from '../core/settings.js';

const KEY = 'market-listing-limit';
const LIMIT = 250;
const WARN_ID = 'rs-market-listing-limit-warning';

export function initMarketListingLimit() {
    events.on('reader-market', update);
}

function update(marketData) {
    $(`#${WARN_ID}`).remove();
    if (!getOnDefault(KEY)) return;
    if (!marketData) return;
    if (marketData.type === 'OWN') return;
    // `count` is only the rows we could read (never above 250), so compare
    // the game's own total against the cap.
    const total = marketData.total;
    if (!(total > LIMIT)) return;
    if ((marketData.rows ?? marketData.listings.length) < LIMIT) return;

    const $target = $('market-page .count');
    if (!$target.length) return;
    $target.before(
        `<div id="${WARN_ID}" class="rs-listing-limit-warning">
            <span class="rs-listing-limit-icon">⚠</span>
            Showing ${LIMIT} of ${total} — not all listings visible
        </div>`
    );
}
