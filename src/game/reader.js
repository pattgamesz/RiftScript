// DOM readers — extract game state from the page
import * as events from '../core/events.js';
import { parseNumber, expToLevel, pollWhileVisible } from '../core/util.js';
import { data } from './data.js';

export function initReaders() {
    pollWhileVisible(readAll, 1000);
}

function readAll() {
    if (!data.ready) return;
    const page = events.last('page');
    if (!page) return;

    readSidebarLevels();

    if (page.type === 'action') {
        // Skip the whole block if the skill-page is being torn down — prevents
        // a stale page snapshot from emitting a false "inactive" during nav.
        const $skill = $('skill-page');
        if (!$skill.length) return;
        readActionExp(page.skill);
        readActionInventory();
        readActionLoot();
        readActionConsumables();
        readActionEstimates(page.skill, page.action);
        readSetAmount(page.skill);
        const isActive = $skill.find('.action-stop').length > 0;
        events.emit('action-active', isActive);
    }
}

// Read the Consumables card on a skill-page — covers food, sigils, potions,
// brews, anything the game lists with a stored count. Empty slots are skipped.
// The default extractItem helper reads .amount/.value which on this card
// holds the effect (e.g. "240 HP", "22%"), not the stored count — so we
// extract the count separately by scanning the row for plain numbers that
// aren't followed by a unit suffix.
function readActionConsumables() {
    const consumables = {};
    $('skill-page .header > .name:contains("Consumables")')
        .closest('.card')
        .find('.row')
        .each((_i, el) => {
            const $el = $(el);
            const fullText = $el.text() || '';
            // Slot toggle states the player has explicitly disabled / left empty.
            if (/Empty/i.test(fullText)) return;

            const src = $el.find('img').first().attr('src') || '';
            const filename = src.split('/').pop() || '';
            let item = data.items.byImage[filename];

            // Brew isn't in our items DB — synthesize an entry keyed by 'brew'
            // and let the estimator treat it as a 180s sigil-class consumable.
            // Match anywhere in the filename so tiered brew variants are caught.
            if (!item && /brew/i.test(filename)) {
                const stored = readStored($el, fullText);
                if (stored > 0) consumables['brew'] = stored;
                return;
            }
            if (!item) {
                const nameText = ($el.find('.name').first().text() || '')
                    .replace(/\s*\d[\d,]*.*$/, '').trim();
                item = data.items.byName[nameText];
            }
            if (!item) return;

            const stored = readStored($el, fullText);

            // Mastery Contract — consumes 1 per action when toggled On. The
            // row text contains "On" / "Off" matching the toggle state, so
            // detect it from the trailing label.
            if (+item.id === 1041) {
                // v1.7.1a: the row button gets the `row-inactive` class when
                // contracts are off; the `.use` cell reads "On" / "Off".
                const useText = $el.find('.use').first().text().trim();
                const active = !$el.hasClass('row-inactive') && !/^Off$/i.test(useText);
                consumables[item.id] = { count: stored, active };
                return;
            }

            // Emit even with stored=0 so the row appears in the UI.
            consumables[item.id] = stored;
        });
    events.emit('action-consumables', consumables);
}

function readStored($el, fullText) {
    const amountText = ($el.find('.amount').first().text() || '').trim();
    let stored = parseNumber(amountText) || 0;
    if (!stored) stored = findConsumableStored(fullText);
    return stored;
}

// Pick the largest plain number in the row's text that isn't followed by a
// unit suffix (% / HP / hr / gold / sec). On a Consumables row that's the
// stored count; effect values are excluded by the unit-suffix filter.
function findConsumableStored(text) {
    const numberRe = /\d[\d,]*/g;
    let best = 0;
    let m;
    while ((m = numberRe.exec(text)) !== null) {
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 5);
        if (/^(%|\s*HP|\s*hr|\s*gold|\s*sec|\s*min)/i.test(after)) continue;
        const n = parseNumber(m[0]);
        if (n > best) best = n;
    }
    return best;
}

// Read all skill levels from the left sidebar (always visible)
function readSidebarLevels() {
    const levels = {};
    $('nav-component button.skill').each((_i, el) => {
        const $el = $(el);
        const name = $el.find('.name').text();
        const skill = data.skills.byName[name];
        if (!skill) return;
        const level = +(/\d+/.exec($el.find('.level').text())?.[0] || 0);
        levels[skill.id] = { id: skill.id, level, exp: 0 };
    });
    if (Object.keys(levels).length) {
        events.emit('levels', levels);
    }
}

// Read XP from the action page Stats tab. v1.7.1a Stats row:
// "Total <Skill> XP" → "1,234,567 XP". The Estimates tab has a "Total XP"
// row too ("12,345 / hour" — the XP rate when total XP ≠ skill XP), which must
// not be read as the skill's total, so the label has to carry a skill name and
// the value must not be a per-hour figure.
function readActionExp(skillId) {
    const card = $('skill-page .tabs > button:contains("Stats")').closest('.card');
    if (!card.length) return;

    let text = '';
    card.find('.row').each((_i, el) => {
        const $el = $(el);
        const name = $el.children('.name').first().text();
        const value = $el.children('.value').first().text();
        if (isTotalSkillXpRow(name, value)) { text = value; return false; }
    });
    if (text) {
        const exp = parseNumber(text);
        const level = expToLevel(exp);
        events.emit('action-exp', { id: skillId, exp, level });
    }
}

export function isTotalSkillXpRow(name, value) {
    const n = String(name || '').replace(/\s+/g, ' ').trim();
    const v = String(value || '');
    return /^Total \S.* XP$/.test(n) && !v.includes('/');
}

// Read materials from the action page
function readActionInventory() {
    const inventory = {};
    $('skill-page .header > .name:contains("Materials")')
        .closest('.card')
        .find('.row')
        .each((_i, el) => {
            const $el = $(el);
            extractItem($el, inventory);
        });
    events.emit('action-inventory', inventory);
}

// Read loot items and their counts from the Loot section
function readActionLoot() {
    const loot = {};
    $('skill-page .header > .name:contains("Loot")')
        .closest('.card')
        .find('.row')
        .each((_i, el) => {
            extractItem($(el), loot);
        });
    events.emit('action-loot', loot);
}

// Read the set amount from the Loot header (e.g. "1,177 / 2,734")
function readSetAmount(skillId) {
    const amountText = $('skill-page .header > .name:contains("Loot")').parent().find('.amount').text();
    if (!amountText || !amountText.includes('/')) {
        events.emit('action-set-amount', { skill: skillId, remaining: null });
        return;
    }
    const done = parseNumber(amountText.split('/')[0]);
    const total = parseNumber(amountText.split('/')[1]);
    const remaining = total - done;
    events.emit('action-set-amount', { skill: skillId, remaining: remaining > 0 ? remaining : null });
}

// Read the game's own Estimates values. v1.7.1a Estimates tab rows
// (name → value):
//   "XP" or "<Skill> XP"  → "12,345 / hour"  (skill XP; the skill prefix is
//                            shown when total XP ≠ skill XP)
//   "Total XP"            → "13,000 / hour"  (only when it differs)
//   "Actions" | "Monsters"→ "123 / hour"
//   "Food" | "Keys"       → "45 / hour"      (combat)
//   "Revive Counter", "Mastery" — not per-hour
// There are no Damage / Health rows any more. Numbers use the layoutNumber
// pipe (short "12.3K" on the tiny layout).
function readActionEstimates(skillId, actionId) {
    const result = { skill: skillId, action: actionId };

    const card = $('skill-page .tabs > button:contains("Estimates")').closest('.card');
    if (!card.length) return;

    card.find('.row').each((_i, el) => {
        const $el = $(el);
        const name = $el.children('.name').first().text().trim();
        const value = $el.children('.value').first().text().trim();
        if (!name || !value) return;
        const field = classifyEstimateRow(name, value);
        if (!field) return;
        result[field] = parseNumber(value.split('/')[0]);
    });

    if (result.xpPerHour || result.actionsPerHour) {
        events.emit('game-estimates', result);
    }
}

// Maps one Estimates row to the result field it fills, or null.
export function classifyEstimateRow(name, value) {
    const n = String(name || '').replace(/\s+/g, ' ').trim();
    if (!/\/\s*hour/i.test(String(value || ''))) return null;
    if (/^Total XP$/i.test(n)) return 'totalXpPerHour';
    if (/^(?!Total )(.+ )?XP$/i.test(n)) return 'xpPerHour';
    if (/^(Actions|Monsters)$/i.test(n)) return 'actionsPerHour';
    if (/^Food$/i.test(n)) return 'foodPerHour';
    if (/^Keys$/i.test(n)) return 'keysPerHour';
    return null;
}

function extractItem($el, target) {
    const name = $el.find('.name').text().trim();
    if (!name) return;

    let item = data.items.byName[name];
    if (!item) {
        const src = $el.find('img').attr('src');
        if (src) {
            const filename = src.split('/').pop();
            item = data.items.byImage[filename];
        }
    }
    if (!item) return;

    let amount = parseNumber($el.find('.amount, .value').text()) || 1;
    const uses = parseNumber($el.find('.uses, .use').text());
    if (uses) amount = uses;
    target[item.id] = (target[item.id] || 0) + amount;
}
