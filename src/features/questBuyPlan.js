// Guild quest buy plan: for a quest item and the amount still needed, the cheapest way to buy it on the market.
// Read-only: it only works out and shows what to buy; the player buys in the game. Source: every listing of the
// game's own market answer when it was seen (getCapturedListings), else the rows the market page renders.
import { escapeHtml, escapeAttr, formatNumber } from '../core/util.js';
import { isRiftMember, getMemberInfo } from '../core/riftMembers.js';
import { injectCssOnce } from './pageOverlayKit.js';

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// listings: [{ item, amount, price, type: 'SELL'|'BUY', seller, isOwn? }]
// -> { steps: [{ seller, price, amount, take, cost }], bought, cost, short, cheapest, sellers }
// Cheapest first (ties: the bigger listing first, so fewer purchases), own listings and orders left out.
export function buyPlan(listings, { itemId, needed, ownName = null } = {}) {
    const want = Math.max(0, Math.floor(Number(needed) || 0));
    const rows = (listings || [])
        .filter(l => l && String(l.item) === String(itemId) && l.type === 'SELL' && l.price > 0 && l.amount > 0)
        .filter(l => !l.isOwn && !(ownName && sameName(l.seller, ownName)))
        .sort((a, b) => a.price - b.price || b.amount - a.amount || String(a.seller || '').localeCompare(String(b.seller || '')));
    const steps = [];
    let bought = 0;
    let cost = 0;
    for (const l of rows) {
        if (bought >= want) break;
        const take = Math.min(l.amount, want - bought);
        steps.push({ seller: l.seller || null, price: l.price, amount: l.amount, take, cost: take * l.price });
        bought += take;
        cost += take * l.price;
    }
    return {
        steps,
        bought,
        cost,
        short: Math.max(0, want - bought),
        cheapest: rows.length ? rows[0].price : null,
        sellers: rows.length,
    };
}

// Key that matches a plan step to a market row (same seller, price and amount).
export const stepKey = (seller, price, amount) => `${String(seller || '').toLowerCase()}|${price}|${amount}`;

const CSS = `
.rs-qp { margin: 8px 0 4px; border: 1px solid #2a3a50; border-radius: 6px; background: #0d2234; overflow: hidden; }
.rs-qp-head { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: #0000001a; border-bottom: 1px solid #2a3a50; }
.rs-qp-head img { width: 24px; height: 24px; object-fit: contain; }
.rs-qp-title { flex: 1; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rs-qp-need { color: #fbbf24; font-weight: 600; white-space: nowrap; }
.rs-qp-sum { padding: 6px 10px; color: #ddd; font-size: 0.92em; }
.rs-qp-sum b { color: #fff; }
.rs-qp-short { padding: 0 10px 6px; color: #f87171; font-size: 0.88em; }
.rs-qp-step { display: flex; align-items: center; gap: 8px; padding: 4px 10px; border-top: 1px solid #ffffff0a; font-size: 0.9em; }
.rs-qp-step .rs-qp-seller { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #aaa; }
.rs-qp-step .rs-qp-take { color: #fff; white-space: nowrap; }
.rs-qp-step .rs-qp-star { color: #fbbf24; margin-left: 4px; }
.rs-qp-note { padding: 6px 10px; color: #8899aa; font-size: 0.85em; border-top: 1px solid #ffffff0a; }
.rs-gq-quest .rs-gq-from { color: #8899aa; font-size: 0.8em; margin-left: 6px; white-space: nowrap; }
.rs-gq-quest.rs-gq-active { background: rgba(74,158,255,0.14); box-shadow: inset 3px 0 0 #4a9eff; }
.rs-qp-buy-chip { display: inline-block; margin-right: 8px; padding: 1px 6px; border-radius: 4px; font-size: 0.8em; font-weight: 600; color: #0e1621; background: #53bd73; }
`;
export const injectQuestPlanCss = () => injectCssOnce('rs-quest-plan-css', CSS);

const MAX_STEPS = 6;

// The plan box for the panel. `quest`: { name, image, needed }; `source`: 'market' | 'rows'.
export function renderQuestPlan(quest, plan, { source, dataAge = '' } = {}) {
    const img = quest.image ? `<img src="/assets/${escapeAttr(quest.image)}" alt="">` : '';
    const head = `<div class="rs-qp-head">${img}<span class="rs-qp-title">${escapeHtml(quest.name)}</span><span class="rs-qp-need">${formatNumber(quest.needed)} left</span></div>`;
    if (!quest.needed) return `<div class="rs-qp">${head}<div class="rs-qp-sum">This quest is complete.</div></div>`;
    if (!plan.steps.length) {
        return `<div class="rs-qp">${head}<div class="rs-qp-sum">No sell listings found${source === 'rows' ? ' in the rows shown' : ''}.</div></div>`;
    }
    const avg = plan.bought ? plan.cost / plan.bought : 0;
    const sum = `<div class="rs-qp-sum">Buy <b>${formatNumber(plan.bought)}</b> for <b>${formatNumber(plan.cost)}</b> coins `
        + `(avg ${formatNumber(Math.round(avg * 10) / 10)} each) from ${plan.steps.length} listing${plan.steps.length === 1 ? '' : 's'}.</div>`;
    const short = plan.short ? `<div class="rs-qp-short">${formatNumber(plan.short)} more than the market has for sale.</div>` : '';
    const steps = plan.steps.slice(0, MAX_STEPS).map(s => {
        const star = s.seller && isRiftMember(s.seller)
            ? `<span class="rs-qp-star" title="${escapeAttr(getMemberInfo(s.seller)?.guildName || 'Rift')}">★</span>` : '';
        return `<div class="rs-qp-step"><span class="rs-qp-seller">${escapeHtml(s.seller || 'seller unknown')}${star}</span>`
            + `<span class="rs-qp-take">${formatNumber(s.take)} × ${formatNumber(s.price)}</span></div>`;
    }).join('');
    const more = plan.steps.length > MAX_STEPS ? `<div class="rs-qp-note">+ ${plan.steps.length - MAX_STEPS} more listings</div>` : '';
    const note = `<div class="rs-qp-note">${source === 'market' ? `Whole market${dataAge ? ` · data from ${escapeHtml(dataAge)}` : ''}` : 'From the listings shown'}. Rows to buy from are marked green and listed cheapest first.</div>`;
    return `<div class="rs-qp">${head}${sum}${short}${steps}${more}${note}</div>`;
}
