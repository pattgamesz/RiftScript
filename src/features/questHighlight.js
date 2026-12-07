// Quests page: highlight the daily quests of the skills the player prefers.
//
// What the game shows (client v1.7.1a, quests-page -> quest-list-component):
//   user.quests = { actions: { [skillId]: { skillId, actionId, amount: {current, required},
//                   reward: {exp, coins}, complete } }, complete, reset, … }
//   - one quest per skill (actions is keyed by skillId), listed in the game's skill order
//     (Taming, gathering, crafting, combat; QUEST_SKILL_ORDER below);
//   - each is "do N of one action of that skill"; 5 can be finished per day, the list is
//     created fresh after the daily reset. There is no reroll.
//   - rows: card "Daily Quests" > button.row > .image img (action) + .name "Action <span>Skill</span>".
// Guild quests are a different system (shown in the market's Guild tab) and are left alone.
//
// Since every quest belongs to exactly one skill and the player has one per skill, the
// preference is a set of skills, grouped in the panel by the game's skill types
// (Gathering / Crafting / Combat / Other) with a whole-group toggle.
//
// Read-only: a gear button in the "Daily Quests" header opens a small panel; matching rows get
// an accent. Nothing here touches the game's buttons or state.
import { data } from '../game/data.js';
import { getCachedUser } from '../core/userCache.js';
import { get, set, getOnDefault } from '../core/settings.js';
import { pageLoop, injectCssOnce, escapeHtml } from './pageOverlayKit.js';

export const KEY = 'quest-highlight';
export const PREFS_KEY = 'quest-preferred-skills';
const STYLE_ID = 'rs-quest-highlight-css';
const ROW_CLASS = 'rs-qh-pref';

// The game's quest list order (Taming, Woodcutting, Mining, Smelting, Smithing, Enchanting,
// Farming, Alchemy, Fishing, Cooking, Delving, Imbuing, Exploring, One-handed, Two-handed,
// Ranged, Defense).
export const QUEST_SKILL_ORDER = ['15', '1', '2', '3', '4', '11', '13', '12', '9', '10', '5', '16', '17', '6', '7', '14', '8'];
const GROUP_ORDER = ['Gathering', 'Crafting', 'Combat', 'Other'];

// ─── Pure ─────────────────────────────────────────────────

// Skills grouped for the panel: [{type, skills: [{id, name, image}]}], quest-list order inside
// each group. `skills` = data.skills.list (type: 'Gathering' | 'Crafting' | 'Combat' | 'Misc').
export function questGroups(skills) {
    const rank = id => { const i = QUEST_SKILL_ORDER.indexOf(String(id)); return i < 0 ? 99 : i; };
    const groups = new Map(GROUP_ORDER.map(t => [t, []]));
    for (const s of skills || []) {
        if (s?.id == null || !s.name) continue;
        const type = GROUP_ORDER.includes(s.type) ? s.type : 'Other';
        groups.get(type).push({ id: String(s.id), name: s.name, image: s.image || null });
    }
    return [...groups].filter(([, list]) => list.length)
        .map(([type, list]) => ({ type, skills: list.sort((a, b) => rank(a.id) - rank(b.id)) }));
}

// Stored value -> Set of skill id strings (ignores junk).
export function normalizePrefs(raw) {
    return new Set((Array.isArray(raw) ? raw : []).map(String).filter(s => /^\d+$/.test(s)));
}

// Turn `ids` on or off in `prefs`; returns a sorted array ready to store.
export function setPrefs(prefs, ids, on) {
    const out = new Set(prefs);
    for (const id of ids) on ? out.add(String(id)) : out.delete(String(id));
    return [...out].sort((a, b) => +a - +b);
}

// The game's quest list: quests sorted like the page shows them.
export function sortedQuests(user) {
    const actions = user?.quests?.actions;
    if (!actions || typeof actions !== 'object') return [];
    const rank = id => { const i = QUEST_SKILL_ORDER.indexOf(String(id)); return i < 0 ? 99 : i; };
    return Object.values(actions).filter(q => q?.skillId != null)
        .sort((a, b) => rank(a.skillId) - rank(b.skillId));
}

// Skill id of the i-th quest row: by the skill name the row shows, else by position in the
// player's quest list (same order as the page).
export function rowSkillId(skillName, index, { skillsByName, quests }) {
    const s = skillName ? skillsByName?.[skillName.trim()] : null;
    if (s?.id != null) return String(s.id);
    const q = quests?.[index];
    return q?.skillId != null ? String(q.skillId) : null;
}

// ─── DOM ──────────────────────────────────────────────────

const GEAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z"/><path d="M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/></svg>`;

const CSS = `
quest-list-component button.row.${ROW_CLASS} {
    background: rgba(74,158,255,0.08);
    box-shadow: inset 3px 0 0 #4a9eff;
}
quest-list-component button.row.${ROW_CLASS}.row-active {
    background: rgba(74,158,255,0.14);
}
quest-list-component button.row.${ROW_CLASS}.done {
    background: rgba(74,158,255,0.03);
    box-shadow: inset 3px 0 0 rgba(74,158,255,0.4);
}
.rs-qh-gear {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    margin: -6px -6px -6px 8px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: #aaa;
    cursor: pointer;
    flex-shrink: 0;
}
.rs-qh-gear:hover { background: rgba(255,255,255,0.06); color: #fff; }
.rs-qh-gear.rs-qh-has { color: #4a9eff; }
.rs-qh-gear.rs-qh-open { background: rgba(74,158,255,0.12); color: #4a9eff; }
.rs-qh-panel {
    border-top: 1px solid #263849;
    padding: 10px var(--gap, 12px) 12px;
    font-size: 13px;
    color: #ccc;
}
.rs-qh-hint { color: #aaa; font-size: 12px; margin-bottom: 8px; line-height: 1.4; }
.rs-qh-group { margin-top: 8px; }
.rs-qh-group:first-of-type { margin-top: 0; }
.rs-qh-group-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0;
    margin-bottom: 4px;
    border: none;
    background: transparent;
    color: #aaa;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.5px;
    text-transform: uppercase;
    cursor: pointer;
}
.rs-qh-group-name:hover { color: #fff; }
.rs-qh-group-name .rs-qh-all { text-transform: none; font-weight: 400; letter-spacing: 0; color: #4a9eff; }
.rs-qh-opts { display: flex; flex-wrap: wrap; gap: 6px; }
.rs-qh-opt {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px 3px 5px;
    border: 1px solid #263849;
    border-radius: 4px;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
    line-height: 1.3;
}
.rs-qh-opt input { position: absolute; opacity: 0; pointer-events: none; width: 0; height: 0; }
.rs-qh-opt img { width: 18px; height: 18px; }
.rs-qh-opt.rs-qh-on { border-color: #4a9eff; background: rgba(74,158,255,0.12); color: #fff; }
.rs-qh-opt:has(input:focus-visible) { outline: 1px solid rgba(74,158,255,0.6); }
.rs-qh-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; font-size: 12px; color: #888; }
.rs-qh-clear {
    padding: 3px 10px;
    border: 1px solid #263849;
    border-radius: 4px;
    background: transparent;
    color: #aaa;
    cursor: pointer;
}
.rs-qh-clear:hover { color: #fff; border-color: #4a9eff; }
@media (max-width: 750px) {
    .rs-qh-opt { padding: 5px 9px 5px 6px; }
}
`;

let panelOpen = false;

const prefs = () => normalizePrefs(get(PREFS_KEY, []));

function dailyQuestCard() {
    for (const card of document.querySelectorAll('quest-list-component .card')) {
        const name = card.querySelector(':scope > .header > .name');
        if (name && name.textContent.trim() === 'Daily Quests') return card;
    }
    return null;
}

function footHtml(n) {
    return `<span>${n ? `${n} preferred skill${n === 1 ? '' : 's'}` : 'No preference yet'} · RiftScript</span>
            ${n ? '<button type="button" class="rs-qh-clear">Clear</button>' : ''}`;
}

function renderPanel(selected) {
    const groups = questGroups(data.skills?.list);
    return `
        <div class="rs-qh-hint">Tick the skills whose daily quests you like doing; their quests get highlighted. Click a group name to tick or untick the whole group.</div>
        ${groups.map(g => {
            const allOn = g.skills.every(s => selected.has(s.id));
            return `
            <div class="rs-qh-group">
                <button type="button" class="rs-qh-group-name" data-type="${escapeHtml(g.type)}" title="${allOn ? 'Untick' : 'Tick'} all ${escapeHtml(g.type)} skills">
                    ${escapeHtml(g.type)} <span class="rs-qh-all">${allOn ? 'none' : 'all'}</span>
                </button>
                <div class="rs-qh-opts">
                    ${g.skills.map(s => `
                        <label class="rs-qh-opt${selected.has(s.id) ? ' rs-qh-on' : ''}">
                            <input type="checkbox" data-skill="${escapeHtml(s.id)}" ${selected.has(s.id) ? 'checked' : ''}>
                            ${s.image ? `<img src="/assets/${escapeHtml(s.image)}" alt="">` : ''}
                            <span>${escapeHtml(s.name)}</span>
                        </label>`).join('')}
                </div>
            </div>`;
        }).join('')}
        <div class="rs-qh-foot">${footHtml(selected.size)}</div>`;
}

// Bring an open panel in line with the stored preference in place (no re-render, so focus
// and scroll position stay where they are).
function syncPanel() {
    const panel = document.querySelector('quest-list-component .rs-qh-panel');
    if (!panel) return;
    const selected = prefs();
    panel.querySelectorAll('input[data-skill]').forEach(input => {
        const on = selected.has(input.dataset.skill);
        input.checked = on;
        input.closest('.rs-qh-opt')?.classList.toggle('rs-qh-on', on);
    });
    for (const g of questGroups(data.skills?.list)) {
        const btn = [...panel.querySelectorAll('.rs-qh-group-name')].find(b => b.dataset.type === g.type);
        if (!btn) continue;
        const allOn = g.skills.every(x => selected.has(x.id));
        const all = btn.querySelector('.rs-qh-all');
        if (all) all.textContent = allOn ? 'none' : 'all';
        btn.title = `${allOn ? 'Untick' : 'Tick'} all ${g.type} skills`;
    }
    const foot = panel.querySelector('.rs-qh-foot');
    if (foot) foot.innerHTML = footHtml(selected.size);
}

function apply() {
    const card = dailyQuestCard();
    if (!card) return;
    const selected = prefs();
    const header = card.querySelector(':scope > .header');

    // Gear button at the end of the header (after the "x / 5" count).
    let gear = header?.querySelector(':scope > .rs-qh-gear');
    if (header && !gear) {
        gear = document.createElement('button');
        gear.type = 'button';
        gear.className = 'rs-qh-gear';
        gear.innerHTML = GEAR_SVG;
        header.appendChild(gear);
    }
    if (gear) {
        gear.classList.toggle('rs-qh-has', selected.size > 0);
        gear.classList.toggle('rs-qh-open', panelOpen);
        const t = `Preferred quests (RiftScript)${selected.size ? `: ${selected.size} skill${selected.size === 1 ? '' : 's'}` : ''}`;
        if (gear.title !== t) gear.title = t;
        gear.setAttribute('aria-expanded', String(panelOpen));
    }

    // Panel right under the header.
    let panel = card.querySelector(':scope > .rs-qh-panel');
    if (panelOpen && !panel && header) {
        panel = document.createElement('div');
        panel.className = 'rs-qh-panel';
        panel.innerHTML = renderPanel(selected);
        header.after(panel);
    } else if (!panelOpen && panel) {
        panel.remove();
    }

    // Row highlight.
    const ctx = { skillsByName: data.skills?.byName, quests: sortedQuests(getCachedUser()?.user) };
    card.querySelectorAll(':scope > button.row').forEach((row, i) => {
        const skill = rowSkillId(row.querySelector('.name span')?.textContent || '', i, ctx);
        const on = skill != null && selected.has(skill);
        if (row.classList.contains(ROW_CLASS) !== on) row.classList.toggle(ROW_CLASS, on);
    });
}

function cleanup() {
    document.querySelectorAll('.rs-qh-gear, .rs-qh-panel').forEach(n => n.remove());
    document.querySelectorAll(`.${ROW_CLASS}`).forEach(n => n.classList.remove(ROW_CLASS));
    panelOpen = false;
}

function bindHandlers(loop) {
    if (typeof document === 'undefined') return;
    document.addEventListener('click', e => {
        const t = e.target;
        if (!(t instanceof Element)) return;
        if (t.closest('.rs-qh-gear')) {
            panelOpen = !panelOpen;
            loop.refresh();
            return;
        }
        const groupBtn = t.closest('.rs-qh-group-name');
        if (groupBtn) {
            const g = questGroups(data.skills?.list).find(x => x.type === groupBtn.dataset.type);
            if (!g) return;
            const cur = prefs();
            const ids = g.skills.map(s => s.id);
            set(PREFS_KEY, setPrefs(cur, ids, !ids.every(id => cur.has(id))));
            syncPanel();
            loop.refresh();
            return;
        }
        if (t.closest('.rs-qh-clear')) {
            set(PREFS_KEY, []);
            syncPanel();
            loop.refresh();
        }
    });
    document.addEventListener('change', e => {
        const input = e.target;
        if (!(input instanceof Element) || !input.matches('.rs-qh-panel input[data-skill]')) return;
        set(PREFS_KEY, setPrefs(prefs(), [input.dataset.skill], input.checked));
        syncPanel();
        loop.refresh();
    });
}

export function initQuestHighlight() {
    injectCssOnce(STYLE_ID, CSS);
    const loop = pageLoop({ pageType: 'quests', tag: 'quests-page', enabled: () => getOnDefault(KEY), apply, cleanup });
    bindHandlers(loop);
}
