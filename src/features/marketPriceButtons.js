// Adds Min / Low / High quick-fill buttons next to the Price input in the
// market listing/order modal. Reads values from the modal text.
import { getOnDefault } from '../core/settings.js';
import { parseNumber } from '../core/util.js';

const KEY = 'market-price-buttons';

// Row labels in the list / order / edit modals (client v1.7.1a):
//   sell listing: "Current Min Price" → "1,234"
//   buy order:    "Min & Current Max Price" → "1,234 – 5,678" (or "– None")
// The first number on the row is the minimum in both cases. "Minimum" is the
// pre-1.7 label, kept as a fallback.
export const MIN_LABELS = ['Current Min Price', 'Min & Current Max Price', 'Minimum'];
const BTN_CONTAINER_ID = 'rs-market-price-buttons';

export function initMarketPriceButtons() {
    // The modal opens when you click a market row to make a listing/order.
    $(document).on('click', 'market-listings-component .search ~ button.row', () => addButtons('sell'));
    $(document).on('click', 'market-order-component .search ~ button.row', () => addButtons('order'));
    // Cover the case where rows are inside market-list-component on some pages
    $(document).on('click', 'market-list-component .search ~ button.row', () => addButtons('sell'));
    // Listings tab → Edit opens the same kind of price modal for an own sell
    // listing or buy order (v1.7.1a edit modal: "Current Min Price" /
    // "Min & Current Max Price" + "Each" price input).
    $(document).on('click', 'market-listings-component button.action', (e) => {
        if (/^\s*Edit\s*$/.test($(e.currentTarget).text())) addButtons(null);
    });
}

async function addButtons(type) {
    if (!getOnDefault(KEY)) return;
    // Wait for the modal price input to appear (up to 1s).
    const input = await waitForInput();
    if (!input) return;
    if (document.getElementById(BTN_CONTAINER_ID)) return;

    const $input = $(input);
    // Order modals show "Market Highest", sell modals "Market Lowest".
    if (!type) type = hasRow('Market Highest') ? 'order' : 'sell';
    const $container = $(`<div id="${BTN_CONTAINER_ID}" class="rs-price-btns"></div>`);

    $container.append(makeBtn('Min', () => findModalPrice(MIN_LABELS), $input));
    if (type === 'order') {
        $container.append(makeBtn('High', () => findModalPrice(['Market Highest']), $input));
    } else {
        $container.append(makeBtn('Low', () => findModalPrice(['Market Lowest']), $input));
    }
    $input.before($container);
}

function waitForInput(timeout = 1000) {
    return new Promise(resolve => {
        const start = Date.now();
        const check = () => {
            const el = document.querySelector('.modal input[placeholder="Price"]');
            if (el) return resolve(el);
            if (Date.now() - start > timeout) return resolve(null);
            setTimeout(check, 50);
        };
        check();
    });
}

function makeBtn(label, getPrice, $input) {
    const $btn = $(`<button type="button" class="rs-price-btn">${label}</button>`);
    $btn.on('click', (e) => {
        e.preventDefault();
        const price = getPrice();
        if (!price) return;
        $input.val(price);
        $input[0].dispatchEvent(new Event('input', { bubbles: true }));
    });
    return $btn;
}

// Each modal row is `<div class="row"><span>Label</span> value …</div>`; match
// the label span exactly so "Market Lowest" can't be confused with the
// "Current Min Price" row and vice versa.
function findModalPrice(labels) {
    const $rows = $('.modal .row:not(.item-description)');
    for (const label of labels) {
        const $row = $rows.filter((_i, el) => labelOf(el) === label).first();
        if ($row.length) return parseNumber(valueText($row));
    }
    return 0;
}

function hasRow(label) {
    return $('.modal .row:not(.item-description)').filter((_i, el) => labelOf(el) === label).length > 0;
}

function labelOf(el) {
    return ($(el).children('span').first().text() || '').trim();
}

// Row text minus the label span, so digits in the label never leak in.
function valueText($row) {
    const $c = $row.clone();
    $c.children('span').first().remove();
    return $c.text();
}
