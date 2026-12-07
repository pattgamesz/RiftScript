// Full Combat Simulator page for RiftScript.
// Every input mirrors something the game client v1.7.1a reads for its combat numbers: worn items (by equipment slot),
// tomes, mastery passives, relic mods (tier), traits and trait sets, marks, attunement passives, guild bonuses, the
// holiday event and the adventure map. When the player is logged in the inputs are filled from getUser (shared cache).
import * as events from '../core/events.js';
import * as storage from '../core/storage.js';
import { formatNumber, secondsToDuration, expToLevel, levelToExp, pollUntilDone } from '../core/util.js';
import {
    simulate, styleMultiplier, regionPercent, weaponStyle, monsterSpeedSeconds, winChance, outskirtsRate,
    combatXpPerHour, secondsPerAction, hitChance, armourReduction, REGION_OF_STYLE, KEY_USES,
} from '../features/combatCalc.js';
import {
    combatModifiers, killXpFactor, lootPerKill, consumableUse, skillRegion, mapEffectOf, usableOnLevel,
    PASSIVE, COMBAT_RELIC_MODS, OUTSKIRTS_RELIC_MODS, TRAIT, TRAIT_SETS, BONES, MAP_RARITY_PASSIVES,
} from '../features/modifiers.js';
import { getUser, getCachedUser } from '../core/userCache.js';
import { gameCalc } from '../bridge/gameCalc.js';
import { simUserOverrides, canonical } from '../features/simUser.js';
import { data } from '../game/data.js';
import { getMode } from '../game/mode.js';
import { registerCustomPage, openCustomPage, closeCustomPage, isCustomPageOpen, mountCustomPage } from './customPage.js';

const NAV_ID = "riftscript-combatsim-btn";
const PAGE_TAG = "combatsim-page";
const ASSET_BASE = "https://ironwoodrpg.com/assets";
const STATE_KEY = "combatsim-v2"; // the v1 settings ("combatsim-config") modelled a spreadsheet and are not read any more
const REGIONS = [
    { id: "forest", label: "Forest" },
    { id: "mountain", label: "Mountain" },
    { id: "ocean", label: "Ocean" },
];
const COMBAT_SKILLS = [
    { key: "OneHanded", id: 6, label: "One-handed" },
    { key: "TwoHanded", id: 7, label: "Two-handed" },
    { key: "Ranged", id: 14, label: "Ranged" },
    { key: "Defense", id: 8, label: "Defense" },
];
const SKILL_ID = { OneHanded: 6, TwoHanded: 7, Ranged: 14, Defense: 8 };
const GATHER_SKILLS = [1, 2, 5, 9, 13, 17];
// Equipment slots of the live client used by the combat numbers.
const SLOT_GROUPS = [
    { card: "Combat", slots: [1, 2, 3, 4, 5, 6] },
    { card: "Accessories", slots: [50, 51, 55] },
    { card: "Combat Runes", slots: [10, 20, 21, 22, 11, 12, 13, 14, 15, 23, 52, 53, 54] },
    { card: "Tomes", slots: [250, 254, 255, 256, 251] },
    { card: "Tools & Gathering Runes (Outskirts)", slots: [101, 100, 103, 104, 105, 106, 17, 16, 18, 19, 24, 25] },
];
const SLOT_LABEL = {
    1: "Weapon", 2: "Shield", 3: "Helmet", 4: "Body", 5: "Gloves", 6: "Boots", 50: "Amulet", 51: "Ring", 55: "Bracelet",
    10: "One-handed Rune", 20: "Two-handed Rune", 21: "Ranged Rune", 22: "Defense Rune", 11: "Forest Damage Rune",
    12: "Forest Block Rune", 13: "Mountain Damage Rune", 14: "Mountain Block Rune", 15: "Ocean Damage Rune", 23: "Ocean Block Rune",
    52: "Elite Damage Rune", 53: "Elite Block Rune", 54: "Elite Preserve Rune", 250: "Savage Looting Tome", 254: "Insatiable Power Tome",
    255: "Potent Concoction Tome", 256: "Runic Wisdom Tome", 251: "Bountiful Harvest Tome", 101: "Hatchet", 100: "Pickaxe", 103: "Rod",
    104: "Spade", 105: "Lantern", 106: "Compass", 17: "Woodcutting Rune", 16: "Mining Rune", 18: "Fishing Rune", 19: "Farming Rune",
    24: "Delving Rune", 25: "Exploring Rune", 200: "Food", 201: "Sigil", 202: "Gathering Potion", 204: "Combat Potion", 207: "Brew",
};
const SKILL_RUNE_SLOT = { 6: 10, 7: 20, 14: 21, 8: 22, 1: 17, 2: 16, 9: 18, 13: 19, 5: 24, 17: 25 };
const SKILL_RUNE_STAT = { 6: "oneHandedEfficiency", 7: "twoHandedEfficiency", 14: "rangedEfficiency", 8: "defenseEfficiency", 1: "woodcuttingEfficiency", 2: "miningEfficiency", 9: "fishingEfficiency", 13: "farmingEfficiency", 5: "delvingEfficiency", 17: "exploringEfficiency" };
const TOOL_SLOT = { 1: 101, 2: 100, 9: 103, 13: 104, 5: 105, 17: 106 };
const REGION_RUNE_SLOTS = [11, 12, 13, 14, 15, 23];
const CONSUMABLE_SLOTS = [200, 201, 202, 204, 207];
const SHOWN_PASSIVES = [PASSIVE.EliteRuneEffect, PASSIVE.SavageLooting, PASSIVE.InsatiablePower, PASSIVE.PotentConcoction,
    PASSIVE.RunicWisdom, PASSIVE.BountifulHarvest, PASSIVE.ForestRelicTiers, PASSIVE.MountainRelicTiers, PASSIVE.OceanRelicTiers];
const RELIC_TIER_PASSIVE = { 1: PASSIVE.ForestRelicTiers, 2: PASSIVE.MountainRelicTiers, 3: PASSIVE.OceanRelicTiers };

let selectedActionId = null;
let selectedRegion = "forest";
let selectedMonsterType = "normal";
let lastXpPerHour = 0;
let fetchedUserData = null;
let state = null;

// ─── state ────────────────────────────────────────────────────────────

function defaultState() {
    return {
        equipment: {}, levels: { 6: 1, 7: 1, 14: 1, 8: 1, 17: 1 }, activeSkill: "Defense", contentType: "normal",
        passives: {}, relics: {}, traits: {}, traitSets: {}, marks: { skill: {}, regionSet: {}, all: false },
        attune: {}, guild: { building: 0, eventEfficiency: 0, trialXp: 0 }, holiday: false,
        map: { state: "Disabled", effect: 0, passives: [] },
        costs: {}, simHours: 1, seed: "RiftScript", ttlStart: 1, ttlEnd: 100,
    };
}
function loadState() {
    const saved = storage.getData(STATE_KEY);
    const s = defaultState();
    if (saved && typeof saved === "object") {
        for (const k of Object.keys(s)) if (saved[k] != null && typeof saved[k] === typeof s[k]) s[k] = saved[k];
    }
    return s;
}
function saveState() {
    if (state) storage.save(STATE_KEY, state);
}

// ─── level curve (time to level) ─────────────────────────────────────

function totalXpToLevelInt(level) {
    if (level < 101) return Math.floor(1.2 * Math.pow(level, 3.5));
    return Math.floor(12_000_000 * Math.pow(Math.pow(3500, 0.01), level - 100));
}
function totalXpToLevel(level) {
    const floorL = Math.floor(level);
    const ceilL = Math.ceil(level);
    if (floorL === ceilL) return totalXpToLevelInt(level);
    const xpFloor = totalXpToLevelInt(floorL);
    const xpCeil = totalXpToLevelInt(ceilL);
    return xpFloor + (level - floorL) * (xpCeil - xpFloor);
}
function timeToLevel(startLevel, endLevel, xpPerHour) {
    if (xpPerHour <= 0 || startLevel < 1 || endLevel <= startLevel) return null;
    const xpNeeded = totalXpToLevel(endLevel) - totalXpToLevel(startLevel);
    return xpNeeded / xpPerHour * 3600;
}

// ─── game data helpers ────────────────────────────────────────────────

// Item stats, whatever shape the game-data adapter gives them (flat `stats`, `stats.global`, or SNAKE_CASE attributes).
function itemStats(item) {
    const s = item?.stats;
    if (s && typeof s === "object") return s.global && typeof s.global === "object" ? s.global : s;
    return {};
}
function itemStat(item, key) {
    const v = itemStats(item)[key];
    if (typeof v === "number") return v;
    const snake = key.replace(/([A-Z])/g, "_$1").toUpperCase();
    const a = item?.attributes?.[snake];
    return typeof a === "number" ? a : 0;
}
const itemById = (id) => (id != null && id !== "" ? data.items?.byId?.[id] ?? null : null);
function itemPrice(item) {
    if (!item) return 0;
    const custom = (storage.getData("custom-prices") || {})[item.id];
    if (custom != null) return custom;
    const market = item.attributes?.MIN_MARKET_PRICE ?? item.minMarketPrice;
    const sell = item.attributes?.SELL_PRICE ?? item.price ?? 0;
    return getMode() === "multiplayer" ? (market || sell) : sell;
}
// Consumables that only work on high-level actions carry actionLevel { min }; Mega / Ultimate items need level 115.
function actionLevelOf(item) {
    if (!item) return null;
    if (item.actionLevel) return item.actionLevel;
    return /^(Mega|Ultimate) /.test(item.name || "") ? { min: 115 } : null;
}
function itemsForSlot(slot) {
    if (!data.ready || !data.items?.list) return [];
    const key = String(slot);
    return data.items.list
        .filter((it) => Array.isArray(it.equipment) && it.equipment.map(String).includes(key))
        .sort((a, b) => (b.tier || 0) - (a.tier || 0) || String(a.name).localeCompare(String(b.name)));
}
const tableList = (name) => data?.[name]?.list || [];
// The game.json tables are told apart by shape: traits have amount + base, adventure map passives have a type.
const traitRows = () => tableList("traits").filter((r) => r.base != null);
const mapPassiveRows = () => tableList("mapPassives").filter((r) => r.type != null && r.base == null);
const skillName = (id) => data.skills?.byId?.[id]?.name || data.skills?.byId?.[id]?.displayName || COMBAT_SKILLS.find((s) => s.id === Number(id))?.label || `Skill ${id}`;
function traitIdsFor(skill) {
    const name = skillName(skill);
    const rows = traitRows();
    const find = (...labels) => rows.find((r) => labels.includes(r.name))?.id;
    const ids = { xp: find(`${name} XP`), loot: find(`${name} Loot`, `${name} Yield`), eff: find(`${name} Efficiency`) };
    const fb = TRAIT[skill] || {};
    return { xp: ids.xp ?? fb.xp, loot: ids.loot ?? fb.loot, eff: ids.eff ?? fb.eff };
}
const markIdFor = (skill) => tableList("marks").find((m) => Number(m.skillId) === Number(skill))?.id;
function attunementIdFor(skill) {
    const name = skillName(skill);
    const row = tableList("attunements").find((a) => a.name === `${name} Attunement`);
    return row ? (row.attunementId ?? row.id) : null;
}
function regionSkills(region) {
    const row = tableList("regions").find((r) => String(r.name).toLowerCase() === region);
    return (row?.skills || []).map(Number);
}

// ─── actions and monsters ────────────────────────────────────────────

const COMBAT_TYPES = ["MONSTER", "ELITE", "OUTSKIRTS"];
function getCombatActions() {
    if (!data.ready || !data.actions?.list) return [];
    return data.actions.list.filter((a) => COMBAT_TYPES.includes(a.type));
}
// The monster record of an action: the data gives it inline (action.monster) or as an id.
function monsterOf(action) {
    const m = action?.monster;
    if (m && typeof m === "object") return m;
    return m != null ? data.monsters?.byId?.[m] ?? null : (action?.monsterId != null ? data.monsters?.byId?.[action.monsterId] ?? null : null);
}
// A monster's attack style encodes its region: TwoHanded = Forest, Ranged = Mountain, OneHanded = Ocean.
const getMonsterRegion = (monster) => REGION_OF_STYLE[monster?.attackStyle] || "forest";
const getActionRegion = (action) => action?.region || getMonsterRegion(monsterOf(action));
const actionSkillOf = (action) => action?.skill ?? (Array.isArray(action?.skills) && action.skills.length === 1 ? action.skills[0] : null);
function getActionsByRegion(region) {
    return getCombatActions().filter((a) => getActionRegion(a) === region).sort((a, b) => (a.level || 0) - (b.level || 0));
}
function getMonsterImage(action, monster) {
    if (monster?.image) return `${ASSET_BASE}/${monster.image}`;
    if (action?.image) return `${ASSET_BASE}/${action.image}`;
    return "";
}
function getItemImage2(item) {
    if (!item?.image) return "";
    if (item.image.startsWith("items/")) return `${ASSET_BASE}/${item.image}`;
    return `${ASSET_BASE}/items/${item.image}`;
}
const monsterDamageOf = (monster) => monster?.damage ?? monster?.attack ?? 0;
const dropAvg = (drop) => drop.avg ?? (drop.amount ? (1 + drop.amount) / 2 : 1);
const dropItemId = (drop) => drop.item ?? drop.id;
const dropsOf = (actionId) => (data.drops?.byAction?.[actionId] || []).map((d) => ({ ...d, item: dropItemId(d), avg: dropAvg(d) }));
// The elite action the "Elite Monster" relic mod swaps in for a normal monster [client Po: Goblin -> EliteGoblin].
function eliteActionFor(action) {
    if (!action?.technicalName || action.type !== "MONSTER") return null;
    return data.actions?.byTechnicalName?.[`Elite${action.technicalName}`]
        ?? getCombatActions().find((a) => a.technicalName === `Elite${action.technicalName}`) ?? null;
}
function boneItems() {
    const out = {};
    for (const tech of BONES) {
        const it = data.items?.list?.find((x) => x.technicalName === tech);
        if (it) out[tech] = it.id;
    }
    return out;
}

// ─── navigation (unchanged) ──────────────────────────────────────────

const navBtnPoller = pollUntilDone(() => {
    injectNavButton();
    return document.getElementById(NAV_ID) ? false : true;
}, 1000);
export function initCombatSimPage() {
    registerCustomPage(PAGE_TAG, {
        navId: NAV_ID,
        title: "Combat Simulator",
        icon: { src: "/assets/items/challenge-scroll.png" },
        render: () => {
            state = loadState();
            renderPage();
            fetchStats();
        },
        onClose: () => {
            selectedActionId = null;
            lastXpPerHour = 0;
            fetchedUserData = null;
        },
    });
    events.on("page", () => {
        // Re-arm nav button polling if Angular tore our button out on navigation.
        if (!document.getElementById(NAV_ID)) navBtnPoller.start();
    });
}
export function openCombatSimPage() {
    openCustomPage(PAGE_TAG);
}
function injectNavButton() {
    if ($(`#${NAV_ID}`).length) return;
    const rsBtn = $("#riftscript-menu-btn");
    if (!rsBtn.length) return;
    const btn = $(`
        <button id="${NAV_ID}" type="button" class="riftscript-nav-btn">
            <img class="riftscript-nav-icon" src="/assets/items/challenge-scroll.png" alt="">
            <div class="name">Combat Sim</div>
        </button>
    `);
    btn.on("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isCustomPageOpen(PAGE_TAG)) closeCustomPage();
        else openCustomPage(PAGE_TAG);
    });
    rsBtn.after(btn);
}

// ─── the trained skill ───────────────────────────────────────────────

function selectedAction() {
    return selectedActionId != null ? data.actions?.byId?.[selectedActionId] ?? null : null;
}
// Fights train the chosen combat skill; an Outskirts action trains its gather skill.
function trainedSkill() {
    const action = selectedAction();
    if (action?.type === "OUTSKIRTS") return Number(actionSkillOf(action)) || null;
    return SKILL_ID[state.activeSkill] || 8;
}
function weaponItem() {
    return itemById(state.equipment[1]);
}

// ─── rendering helpers ───────────────────────────────────────────────

function controlInput(label, id, value, step = 1, suffix = "", extra = "") {
    return `
        <div class="cs-control-row">
            <span>${label}${suffix ? ` <span class="cs-suffix">${suffix}</span>` : ""}</span>
            <span style="display:flex;align-items:center;gap:6px">
                <input class="cs-input" id="${id}" type="number" value="${value}" step="${step}" ${extra}>
            </span>
        </div>`;
}
function toggleRow(label, id, checked, attrs = "") {
    return `
        <div class="cs-toggle-row">
            <span>${label}</span>
            <label><input type="checkbox" id="${id}" ${checked ? "checked" : ""} ${attrs}> Active</label>
        </div>`;
}
function selectRow(label, id, options, current, attrs = "") {
    const opts = options.map((o) => `<option value="${o.value}" ${String(o.value) === String(current ?? "") ? "selected" : ""}>${o.label}</option>`).join("");
    return `
        <div class="cs-control-row">
            <span>${label}</span>
            <select class="cs-input cs-select" id="${id}" ${attrs}>${opts}</select>
        </div>`;
}
function itemOptionLabel(item) {
    const st = itemStats(item);
    const parts = [];
    for (const k of ["heal", "doubleCombatExp", "doubleGatherExp", "combatLoot", "healthPercent", "traitEffect", "doubleMasteryExp"]) {
        if (typeof st[k] === "number" && st[k]) parts.push(k === "heal" ? `${st[k]} HP` : `+${st[k]}%`);
    }
    return parts.length ? `${item.name} (${parts.join(", ")})` : item.name;
}
function slotSelect(slot) {
    const items = itemsForSlot(slot);
    const cur = state.equipment[slot];
    let html = `<select class="cs-equip-select cs-slot-select" data-slot="${slot}"><option value="">None</option>`;
    const tiers = {};
    for (const it of items) (tiers[it.tier || 0] = tiers[it.tier || 0] || []).push(it);
    for (const t of Object.keys(tiers).map(Number).sort((a, b) => b - a)) {
        html += `<optgroup label="Tier ${t}">`;
        for (const it of tiers[t]) html += `<option value="${it.id}" ${String(it.id) === String(cur ?? "") ? "selected" : ""}>${itemOptionLabel(it)}</option>`;
        html += `</optgroup>`;
    }
    return html + `</select>`;
}
function slotCell(slot) {
    const item = itemById(state.equipment[slot]);
    const img = item ? getItemImage2(item) : "";
    return `
        <div class="cs-equip-slot" data-slot-key="${slot}">
            ${img ? `<img class="cs-equip-slot-img" src="${img}" alt="">` : '<div class="cs-equip-slot-img"></div>'}
            <span class="${item ? "cs-equip-slot-name" : "cs-equip-slot-empty"}">${item ? item.name : SLOT_LABEL[slot] || `Slot ${slot}`}</span>
            ${slotSelect(slot)}
        </div>`;
}
const tierOptions = (max = 10) => [{ value: 0, label: "None" }, ...Array.from({ length: max }, (_, i) => ({ value: i + 1, label: `Tier ${i + 1}` }))];

// ─── page ─────────────────────────────────────────────────────────────

function renderPage() {
    $(PAGE_TAG).remove();
    const c = state;
    const skill = trainedSkill() || 8;
    const sName = skillName(skill);
    const region = skillRegion(skill, itemStats(weaponItem()).weaponType);
    const regionLabel = region ? region[0].toUpperCase() + region.slice(1) : "Ocean";
    const traitsFor = c.traits[skill] || {};
    const att = c.attune[skill] || {};
    const regionTabs = REGIONS.map((r) => `<button class="cs-region-tab${r.id === selectedRegion ? " active" : ""}" data-region="${r.id}">${r.label}</button>`).join("");

    const equipCards = SLOT_GROUPS.map((g) => `
        <div class="cs-card">
            <div class="cs-card-header"><span>${g.card}</span></div>
            <div class="cs-equip-grid">${g.slots.map(slotCell).join("")}</div>
        </div>`).join("");

    const passiveRows = SHOWN_PASSIVES.map((id) => {
        const row = data.masteryPassives?.byId?.[id];
        const label = row ? `${row.name} <span class="cs-suffix">${row.description}</span>` : `Mastery passive ${id}`;
        return toggleRow(label, `cs-passive-${id}`, c.passives[id], `data-passive="${id}"`);
    }).join("");

    const relicMods = (data.relicMods?.list || []).filter((m) => COMBAT_RELIC_MODS.includes(Number(m.id)) || OUTSKIRTS_RELIC_MODS.includes(Number(m.id)));
    const relicGroups = [
        { label: "Forest Relic", test: (m) => (m.relicIds || []).map(String).join() === "1" },
        { label: "Mountain Relic", test: (m) => (m.relicIds || []).map(String).join() === "2" },
        { label: "Ocean Relic", test: (m) => (m.relicIds || []).map(String).join() === "3" },
        { label: "Any Relic", test: (m) => (m.relicIds || []).length > 1 },
    ];
    const relicHtml = relicGroups.map((g) => {
        const mods = relicMods.filter(g.test);
        if (!mods.length) return "";
        return `<div class="cs-section-label" style="padding:8px 16px 0;opacity:0.6;font-size:0.8em">${g.label}</div>` + mods.map((m) => {
            const maxTier = (m.relicIds || []).some((r) => c.passives[RELIC_TIER_PASSIVE[r]]) ? 10 : 8;
            return selectRow(`${m.description} <span class="cs-suffix">max ${m.max}${m.max === 100 ? "%" : ""}</span>`, `cs-relic-${m.id}`, tierOptions(maxTier), c.relics[m.id] || 0, `data-relic="${m.id}"`);
        }).join("");
    }).join("");

    const setIds = [...(TRAIT_SETS[region || "ocean"] || []), ...TRAIT_SETS.all];
    const setRows = setIds.map((id) => {
        const row = data.traitSets?.byId?.[id];
        return toggleRow(row ? `${row.name} <span class="cs-suffix">${row.description}</span>` : `Trait set ${id}`, `cs-traitset-${id}`, c.traitSets[id], `data-traitset="${id}"`);
    }).join("");
    const traitRow = (kind, label) => {
        const t = traitsFor[kind] || {};
        return `
        <div class="cs-control-row">
            <span>${sName} ${label} trait</span>
            <span style="display:flex;align-items:center;gap:6px">
                <label><input type="checkbox" id="cs-trait-${kind}-on" ${t.unlocked ? "checked" : ""}> Unlocked</label>
                <input class="cs-input-sm" id="cs-trait-${kind}-lvl" type="number" min="1" max="130" value="${t.level || 1}" title="Trait level">
            </span>
        </div>`;
    };
    const attRow = (kind, label) => {
        const a = att[kind] || {};
        return `
        <div class="cs-control-row">
            <span>${label} <span class="cs-suffix">own / ${regionLabel} min / all min</span></span>
            <span style="display:flex;align-items:center;gap:4px">
                <input class="cs-input-sm" id="cs-att-${kind}-own" type="number" min="0" max="12" value="${a.own || 0}">
                <input class="cs-input-sm" id="cs-att-${kind}-region" type="number" min="0" max="12" value="${a.regionMin || 0}">
                <input class="cs-input-sm" id="cs-att-${kind}-all" type="number" min="0" max="12" value="${a.allMin || 0}">
            </span>
        </div>`;
    };
    const mapRows = mapPassiveRows();
    const mapOptions = [{ value: "", label: "None" }, ...mapRows.map((p) => ({ value: p.id, label: p.name }))];
    const mapPassiveHtml = Array.from({ length: MAP_RARITY_PASSIVES }, (_, i) => {
        const p = c.map.passives[i] || {};
        return `
        <div class="cs-control-row">
            <span>Passive ${i + 1}</span>
            <span style="display:flex;align-items:center;gap:4px">
                <select class="cs-input cs-select" id="cs-map-p${i}">${mapOptions.map((o) => `<option value="${o.value}" ${String(o.value) === String(p.id ?? "") ? "selected" : ""}>${o.label}</option>`).join("")}</select>
                <input class="cs-input-sm" id="cs-map-t${i}" type="number" min="1" max="12" value="${p.tier || 1}" title="Passive tier">
            </span>
        </div>`;
    }).join("");

    const consumableRow = (slot) => `
        <div class="cs-consumable-select-row">
            <span>${SLOT_LABEL[slot]}</span>
            ${slotSelect(slot).replace('class="cs-equip-select cs-slot-select"', 'class="cs-input cs-select cs-slot-select"')}
        </div>`;

    const page = $(`
        <${PAGE_TAG}>
            <div class="cs-alert" id="cs-alert" style="display:none"></div>
            <div class="cs-layout">
                <div class="cs-col-main">
                    <div class="cs-card" id="cs-monster-card">
                        <div class="cs-card-header"><span>Monster</span><span id="cs-selected-monster-name"></span></div>
                        <div id="cs-monster-detail">
                            <div style="opacity:0.4;font-size:0.85em;padding:32px 16px;text-align:center">Select a monster from the list</div>
                        </div>
                    </div>
                    <div class="cs-card">
                        <div class="cs-setup-tabs">
                            <button class="cs-setup-tab active" data-tab="equipment">Equipment</button>
                            <button class="cs-setup-tab" data-tab="modifiers">Modifiers</button>
                            <button class="cs-setup-tab" data-tab="consumables">Consumables</button>
                        </div>
                    </div>

                    <div class="cs-tab-content" id="cs-tab-equipment">
                        ${equipCards}
                        <div class="cs-card" id="cs-equip-summary-card">
                            <div class="cs-card-header"><span>Stat Summary</span></div>
                            <div class="cs-equip-summary" id="cs-equip-summary"></div>
                        </div>
                    </div>

                    <div class="cs-tab-content" id="cs-tab-modifiers" style="display:none">
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Mastery Passives</span></div>
                            <div class="cs-control-grid">${passiveRows}</div>
                        </div>
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Relic Mods</span></div>
                            <div class="cs-control-grid">
                                <div style="font-size:0.75em;opacity:0.6;padding:4px 16px">Value = max × tier / 8 (tiers 9-10 need the region's Relic Tiers mastery passive).</div>
                                ${relicHtml}
                            </div>
                        </div>
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Traits (${sName})</span></div>
                            <div class="cs-control-grid">
                                ${traitRow("xp", "XP")}
                                ${traitRow("loot", "Loot")}
                                ${traitRow("eff", "Efficiency")}
                                ${setRows}
                            </div>
                        </div>
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Marks</span></div>
                            <div class="cs-control-grid">
                                ${toggleRow(`${sName} Mark (+4% XP)`, "cs-mark-skill", (c.marks.skill || {})[skill])}
                                ${toggleRow(`${regionLabel} mark set complete (+2% efficiency)`, "cs-mark-region", (c.marks.regionSet || {})[region || "none"])}
                                ${toggleRow("All 17 marks (+2% efficiency)", "cs-mark-all", c.marks.all)}
                            </div>
                        </div>
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Attunement Passives (${sName})</span></div>
                            <div class="cs-control-grid">
                                ${attRow("xp", "XP (+1%/lvl)")}
                                ${attRow("loot", "Loot (+1%/lvl)")}
                                ${attRow("eff", "Efficiency (+0.5%/lvl)")}
                            </div>
                        </div>
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Guild & Events</span></div>
                            <div class="cs-control-grid">
                                ${controlInput(skill && GATHER_SKILLS.includes(skill) ? "Guild Storehouse Lv." : "Guild Armoury Lv.", "cs-guild-building", c.guild.building || 0, 1, "+1%/lvl")}
                                ${controlInput("Guild event efficiency", "cs-guild-event", c.guild.eventEfficiency || 0, 1, "%")}
                                ${controlInput(`Guild trial XP (${sName})`, "cs-guild-trial", c.guild.trialXp || 0, 1, "%")}
                                ${toggleRow("Holiday event (x1.5 XP)", "cs-holiday", c.holiday)}
                            </div>
                        </div>
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Active Map (adventure event for ${sName})</span></div>
                            <div class="cs-control-grid">
                                ${selectRow("Map State", "cs-mapState", [
                                    { value: "Enabled", label: "Enabled (event running)" },
                                    { value: "Average", label: "Average (24h/week)" },
                                    { value: "Disabled", label: "Disabled" }], c.map.state)}
                                ${controlInput("Map Effect", "cs-mapEffect", c.map.effect || 0, 1, "% (max 100)")}
                                ${controlInput("Exploring Lv. (Map Effect cap)", "cs-level-17", c.levels[17] || 1, 1)}
                                ${mapPassiveHtml}
                            </div>
                        </div>
                    </div>

                    <div class="cs-tab-content" id="cs-tab-consumables" style="display:none">
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Food, Potions, Sigil, Brew</span></div>
                            <div class="cs-control-grid">${CONSUMABLE_SLOTS.map(consumableRow).join("")}</div>
                        </div>
                        <div class="cs-card">
                            <div class="cs-card-header"><span>Costs (per unit)</span></div>
                            <div class="cs-control-grid">
                                ${controlInput("Food", "cs-cost-200", c.costs[200] ?? "", 1, "g")}
                                ${controlInput("Combat Potion", "cs-cost-204", c.costs[204] ?? "", 1, "g")}
                                ${controlInput("Gathering Potion", "cs-cost-202", c.costs[202] ?? "", 1, "g")}
                                ${controlInput("Sigil", "cs-cost-201", c.costs[201] ?? "", 1, "g")}
                                ${controlInput("Brew", "cs-cost-207", c.costs[207] ?? "", 1, "g")}
                                ${controlInput("Elite Key", "cs-cost-205", c.costs[205] ?? "", 1, "g")}
                            </div>
                        </div>
                    </div>

                    <div class="cs-card" id="cs-loot-card" style="display:none">
                        <div class="cs-card-header"><span>Loot Breakdown</span></div>
                        <div id="cs-loot-body"></div>
                    </div>
                    <div class="cs-card" id="cs-eff-breakdown-card" style="display:none">
                        <div class="cs-card-header"><span>Efficiency Breakdown</span></div>
                        <div id="cs-eff-breakdown-body"></div>
                    </div>
                    <div class="cs-card" id="cs-xp-breakdown-card" style="display:none">
                        <div class="cs-card-header"><span>XP Modifiers</span></div>
                        <div id="cs-xp-breakdown-body"></div>
                    </div>
                    <div class="cs-card" id="cs-loot-mod-breakdown-card" style="display:none">
                        <div class="cs-card-header"><span>Loot Modifiers</span></div>
                        <div id="cs-loot-mod-breakdown-body"></div>
                    </div>
                    <div class="cs-card" id="cs-dmg-breakdown-card" style="display:none">
                        <div class="cs-card-header"><span>Damage / Block</span></div>
                        <div id="cs-dmg-breakdown-body"></div>
                    </div>
                    <div class="cs-card" id="cs-consumable-cost-card" style="display:none">
                        <div class="cs-card-header"><span>Consumable Costs</span></div>
                        <div id="cs-consumable-cost-body"></div>
                    </div>
                </div>

                <div class="cs-col-side">
                    <div class="cs-card" id="cs-skill-card" style="display:none">
                        <div class="cs-skill-header">
                            <span class="cs-skill-level" id="cs-skill-name">Combat</span>
                            <span class="cs-skill-xp" id="cs-skill-level"></span>
                        </div>
                        <div id="cs-skill-xp-bar" style="padding:0 16px 12px">
                            <div class="cs-xp-bar" style="margin-top:8px"><div class="cs-xp-fill" id="cs-xp-fill" style="width:0%"></div></div>
                            <div style="display:flex;justify-content:space-between;font-size:0.7em;color:rgba(255,255,255,0.35);margin-top:4px">
                                <span id="cs-xp-current">0 XP</span><span id="cs-xp-next">0 XP</span>
                            </div>
                        </div>
                    </div>

                    <div class="cs-card">
                        <div class="cs-card-header"><span>Content</span></div>
                        <div class="cs-control-grid">
                            ${selectRow("Content Type", "cs-contentType", [
                                { value: "normal", label: "Normal" }, { value: "elite", label: "Elite" }, { value: "outskirts", label: "Outskirts" }], c.contentType)}
                            ${selectRow("Active Skill", "cs-activeSkill", COMBAT_SKILLS.map((s) => ({ value: s.key, label: s.label })), c.activeSkill)}
                            ${COMBAT_SKILLS.map((s) => controlInput(`${s.label} Lv.`, `cs-level-${s.id}`, c.levels[s.id] || 1, 1)).join("")}
                            ${GATHER_SKILLS.includes(skill) && skill !== 17 ? controlInput(`${sName} Lv.`, `cs-level-${skill}`, c.levels[skill] || 1, 1) : ""}
                        </div>
                    </div>

                    <div class="cs-card"><div class="cs-region-tabs">${regionTabs}</div></div>

                    <div class="cs-card">
                        <div class="cs-card-header"><span>Actions</span></div>
                        <div class="cs-type-tabs">
                            <button class="cs-type-tab${selectedMonsterType === "normal" ? " active" : ""}" data-type="normal">Normal</button>
                            <button class="cs-type-tab${selectedMonsterType === "elite" ? " active" : ""}" data-type="elite">Elite</button>
                        </div>
                        <div class="cs-monster-list" id="cs-monster-list"></div>
                    </div>

                    <div class="cs-card">
                        <div class="cs-card-header"><span>Simulation</span></div>
                        <div class="cs-control-grid">
                            ${controlInput("Duration", "cs-simHours", c.simHours || 1, 1, "hours")}
                            <div class="cs-control-row">
                                <span>Seed</span>
                                <input class="cs-input" id="cs-seed" type="text" value="${c.seed || "RiftScript"}" placeholder="any text" title="Same seed → same dice rolls. Change to re-roll.">
                            </div>
                        </div>
                        <div style="padding:12px 16px"><button class="cs-simulate-btn" id="cs-run">SIMULATE</button></div>
                    </div>

                    <div class="cs-card" id="cs-results-card" style="display:none">
                        <div class="cs-card-header"><span>Results</span></div>
                        <div id="cs-result-hero" class="cs-result-hero"></div>
                        <div id="cs-results-body"></div>
                    </div>

                    <div class="cs-card" id="cs-ttl-card" style="display:none">
                        <div class="cs-card-header"><span>Time to Level</span></div>
                        <div class="cs-control-grid">
                            ${controlInput("Current Level", "cs-ttl-start", c.ttlStart || 1, 1)}
                            ${controlInput("Target Level", "cs-ttl-end", c.ttlEnd || 100, 1)}
                        </div>
                        <div id="cs-ttl-result" class="cs-ttl-result"></div>
                    </div>
                </div>
            </div>
            <div class="cs-credit">Combat simulation originally based on a <a href="https://docs.google.com/spreadsheets/d/19iQkvGIyW2f_a3vmF7vNnE2EIEKOOHTNlsKdgnsOtzQ/edit?gid=907392018#gid=907392018" target="_blank" style="color:#4a9eff;text-decoration:none">spreadsheet</a> by Rivea; formulas follow the game client v1.7.1a</div>
        </${PAGE_TAG}>
    `);

    page.find(".cs-setup-tab").on("click", function () {
        const tab = $(this).data("tab");
        page.find(".cs-setup-tab").removeClass("active");
        $(this).addClass("active");
        page.find(".cs-tab-content").hide();
        page.find(`#cs-tab-${tab}`).show();
    });
    page.find(".cs-region-tab").on("click", function () {
        selectedRegion = $(this).data("region");
        page.find(".cs-region-tab").removeClass("active");
        $(this).addClass("active");
        renderMonsterList(page);
    });
    page.find(".cs-type-tab").on("click", function () {
        selectedMonsterType = $(this).data("type");
        page.find(".cs-type-tab").removeClass("active");
        $(this).addClass("active");
        renderMonsterList(page);
    });
    page.find("#cs-contentType").on("change", () => { readInputs(page); renderMonsterList(page); });
    // The skill-specific cards (traits, marks, attunement) are redrawn for the new skill / weapon region.
    page.find("#cs-activeSkill").on("change", () => { readInputs(page); saveState(); rerender(); });
    page.find(".cs-slot-select").on("change", function () {
        const slot = Number($(this).data("slot"));
        const v = $(this).val();
        readInputs(page);
        state.equipment[slot] = v ? v : null;
        const item = itemById(v);
        if (item && [200, 201, 202, 204, 207].includes(slot)) state.costs[slot] = Math.round(itemPrice(item));
        saveState();
        if (slot === 1) return rerender(); // the weapon decides Defense's region (trait sets, marks)
        page.find(`#cs-cost-${slot}`).val(state.costs[slot] ?? "");
        const cell = $(this).closest(".cs-equip-slot");
        if (cell.length) {
            const img = item ? getItemImage2(item) : "";
            cell.find(".cs-equip-slot-img").replaceWith(img ? `<img class="cs-equip-slot-img" src="${img}" alt="">` : '<div class="cs-equip-slot-img"></div>');
            cell.find(".cs-equip-slot-name, .cs-equip-slot-empty").replaceWith(item ? `<span class="cs-equip-slot-name">${item.name}</span>` : `<span class="cs-equip-slot-empty">${SLOT_LABEL[slot]}</span>`);
        }
        renderEquipmentSummary(page);
    });
    page.find("[data-passive]").on("change", () => { readInputs(page); saveState(); rerender(); });
    page.find("#cs-run").on("click", () => runSimulation(page));
    page.find("#cs-ttl-start, #cs-ttl-end").on("input", () => updateTTL(page));
    mountCustomPage(PAGE_TAG, page);
    renderEquipmentSummary(page);
    renderMonsterList(page);
    if (selectedActionId != null) {
        page.find(`#cs-monster-list .cs-monster-entry[data-action-id="${selectedActionId}"]`).addClass("active");
        selectMonster(page, selectedActionId);
    }
    renderSkillCard(page);
}
function rerender() {
    const tab = $(PAGE_TAG).find(".cs-setup-tab.active").data("tab") || "equipment";
    renderPage();
    $(PAGE_TAG).find(`.cs-setup-tab[data-tab="${tab}"]`).trigger("click");
}

// Read every input back into `state` (the inputs of the shown skill only touch that skill's entries).
function readInputs(page) {
    const num = (id) => parseFloat(page.find(`#${id}`).val()) || 0;
    const checked = (id) => page.find(`#${id}`).is(":checked");
    const skill = trainedSkill() || 8;
    const region = skillRegion(skill, itemStats(weaponItem()).weaponType);
    state.contentType = page.find("#cs-contentType").val() || state.contentType;
    state.activeSkill = page.find("#cs-activeSkill").val() || state.activeSkill;
    for (const id of [6, 7, 14, 8, 17, ...GATHER_SKILLS]) if (page.find(`#cs-level-${id}`).length) state.levels[id] = Math.max(1, num(`cs-level-${id}`));
    page.find("[data-passive]").each(function () { state.passives[$(this).data("passive")] = $(this).is(":checked"); });
    page.find("[data-relic]").each(function () { state.relics[$(this).data("relic")] = Number($(this).val()) || 0; });
    page.find("[data-traitset]").each(function () { state.traitSets[$(this).data("traitset")] = $(this).is(":checked"); });
    if (page.find("#cs-trait-xp-on").length) {
        state.traits[skill] = {};
        for (const k of ["xp", "loot", "eff"]) state.traits[skill][k] = { unlocked: checked(`cs-trait-${k}-on`), level: Math.min(130, Math.max(1, num(`cs-trait-${k}-lvl`))) };
        state.attune[skill] = {};
        for (const k of ["xp", "loot", "eff"]) state.attune[skill][k] = { own: num(`cs-att-${k}-own`), regionMin: num(`cs-att-${k}-region`), allMin: num(`cs-att-${k}-all`) };
        state.marks.skill = { ...(state.marks.skill || {}), [skill]: checked("cs-mark-skill") ? 1 : 0 };
        state.marks.regionSet = { ...(state.marks.regionSet || {}), [region || "none"]: checked("cs-mark-region") };
        state.marks.all = checked("cs-mark-all");
    }
    state.guild = { building: num("cs-guild-building"), eventEfficiency: num("cs-guild-event"), trialXp: num("cs-guild-trial") };
    state.holiday = checked("cs-holiday");
    state.map = {
        state: page.find("#cs-mapState").val() || "Disabled",
        effect: Math.min(100, Math.max(0, num("cs-mapEffect"))),
        passives: Array.from({ length: MAP_RARITY_PASSIVES }, (_, i) => {
            const id = page.find(`#cs-map-p${i}`).val();
            return id ? { id, tier: Math.max(1, num(`cs-map-t${i}`)) } : null;
        }),
    };
    for (const slot of [200, 201, 202, 204, 205, 207]) {
        const v = page.find(`#cs-cost-${slot}`).val();
        if (v !== undefined) state.costs[slot] = v === "" ? null : parseFloat(v) || 0;
    }
    state.simHours = num("cs-simHours") || 1;
    state.seed = page.find("#cs-seed").val() || "RiftScript";
    state.ttlStart = num("cs-ttl-start") || 1;
    state.ttlEnd = num("cs-ttl-end") || 100;
}

// ─── equipment summary ───────────────────────────────────────────────

function getEquipmentSummaryStats() {
    const totals = {};
    for (const slot of [1, 2, 3, 4, 5, 6, 50, 51, 55, ...REGION_RUNE_SLOTS, 52, 53, 54]) {
        const item = itemById(state.equipment[slot]);
        if (!item) continue;
        for (const [k, v] of Object.entries(itemStats(item))) {
            if (typeof v !== "number" || k === "speed") continue;
            totals[k] = (totals[k] || 0) + v;
        }
        if (slot === 1 && itemStat(item, "speed")) totals.speed = itemStat(item, "speed");
    }
    return totals;
}
function renderEquipmentSummary(page) {
    const stats = getEquipmentSummaryStats();
    const container = page.find("#cs-equip-summary");
    if (!container.length) return;
    const LABELS = {
        damage: "Damage", armour: "Armour", health: "Health", speed: "Atk Speed", combatExp: "Combat XP", allEfficiency: "Efficiency",
        combatLoot: "Loot Roll", doubleSkillExp: "XP", forestDamagePercent: "Forest Dmg", mountainDamagePercent: "Mtn Dmg",
        oceanDamagePercent: "Ocean Dmg", forestBlockPercent: "Forest Block", mountainBlockPercent: "Mtn Block", oceanBlockPercent: "Ocean Block",
        eliteDamagePercent: "Elite Dmg", eliteBlockPercent: "Elite Block", keyPreserveChance: "Key Preserve",
    };
    const entries = Object.entries(stats).filter(([k, v]) => v && LABELS[k]);
    if (!entries.length) {
        container.html(`<div class="cs-equip-summary-title">Equipment Totals</div><div style="font-size:0.8em;color:rgba(255,255,255,0.25);padding:4px 0">No equipment selected</div>`);
        return;
    }
    const order = Object.keys(LABELS);
    entries.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    let html = `<div class="cs-equip-summary-title">Equipment Totals</div><div class="cs-equip-summary-grid">`;
    for (const [k, v] of entries) {
        const pct = !["damage", "armour", "health", "speed"].includes(k);
        html += `<div class="cs-equip-stat"><span class="cs-equip-stat-label">${LABELS[k]}</span><span class="cs-equip-stat-value">${formatNumber(v)}${pct ? "%" : ""}</span></div>`;
    }
    container.html(html + "</div>");
}

// ─── monster list ────────────────────────────────────────────────────

function renderMonsterList(page) {
    const container = page.find("#cs-monster-list");
    container.empty();
    if (!data.ready) {
        container.html('<div style="padding:16px;text-align:center;opacity:0.4;font-size:0.85em">Loading game data...</div>');
        return;
    }
    const typeFilter = page.find("#cs-contentType").val() === "outskirts" ? "OUTSKIRTS" : selectedMonsterType === "elite" ? "ELITE" : "MONSTER";
    const actions = getActionsByRegion(selectedRegion).filter((a) => a.type === typeFilter);
    if (!actions.length) {
        container.html('<div style="padding:16px;text-align:center;opacity:0.4;font-size:0.85em">No monsters found</div>');
        return;
    }
    for (const action of actions) {
        const monster = monsterOf(action);
        const imgSrc = getMonsterImage(action, monster);
        const isActive = String(selectedActionId) === String(action.id);
        const xp = Math.round((action.exp || 0) * 100) / 100;
        const unit = action.type === "OUTSKIRTS" ? "XP" : "XP/s";
        const entry = $(`
            <button class="cs-monster-entry${isActive ? " active" : ""}" data-action-id="${action.id}">
                ${imgSrc ? `<img class="cs-monster-entry-img" src="${imgSrc}" alt="">` : '<div style="width:32px;height:32px;background:rgba(255,255,255,0.06);border-radius:4px"></div>'}
                <span class="cs-monster-entry-name">${action.name}</span>
                <span class="cs-monster-entry-xp">${xp} ${unit}</span>
                <span class="cs-monster-entry-level">Lv. ${action.level || "?"}</span>
            </button>`);
        entry.on("click", () => {
            readInputs(page);
            const wasOutskirts = selectedAction()?.type === "OUTSKIRTS";
            selectedActionId = action.id;
            state.contentType = action.type === "OUTSKIRTS" ? "outskirts" : action.type === "ELITE" ? "elite" : "normal";
            if (action.eliteKey) state.costs[205] = Math.round(itemPrice(itemById(action.eliteKey)));
            saveState();
            // An Outskirts action trains a gather skill: the skill cards change.
            if (wasOutskirts || action.type === "OUTSKIRTS") return rerender();
            page.find("#cs-monster-list .cs-monster-entry").removeClass("active");
            entry.addClass("active");
            page.find("#cs-contentType").val(state.contentType);
            page.find("#cs-cost-205").val(state.costs[205] ?? "");
            selectMonster(page, action.id);
        });
        container.append(entry);
    }
}
function selectMonster(page, actionId) {
    const action = data.actions?.byId?.[actionId];
    if (!action) return;
    const monster = monsterOf(action);
    if (!monster) return;
    const imgSrc = getMonsterImage(action, monster);
    const isElite = action.type === "ELITE" || !!monster.isElite;
    const badges = [];
    badges.push(badgeHtml(`${formatNumber(monster.health || 0)} HP`, "neutral"));
    badges.push(badgeHtml(`${formatNumber(monsterDamageOf(monster))} Damage`, "red"));
    badges.push(badgeHtml(`${monsterSpeedSeconds(monster.speed)}s Speed`, "neutral"));
    if (monster.armour) badges.push(badgeHtml(`${formatNumber(monster.armour)} Armour`, "green"));
    if (monster.armourPenetration) badges.push(badgeHtml(`${formatNumber(monster.armourPenetration)} Armour Pen.`, "red"));
    if (isElite) badges.push(badgeHtml("ELITE", "elite"));
    if (action.type === "OUTSKIRTS") badges.push(badgeHtml("OUTSKIRTS: gather, needs 85% win chance", "neutral"));
    page.find("#cs-monster-detail").html(`
        <div class="cs-monster-card">
            <div style="display:flex;gap:16px;padding:16px;align-items:flex-start">
                <div class="cs-monster-image">
                    ${imgSrc ? `<img src="${imgSrc}" alt="${action.name}" style="width:80px;height:80px;image-rendering:pixelated">` : '<div style="width:80px;height:80px;background:rgba(255,255,255,0.06);border-radius:6px"></div>'}
                </div>
                <div style="flex:1">
                    <div class="cs-monster-name" style="padding:0">${action.name}</div>
                    <div style="font-size:0.75em;color:rgba(255,255,255,0.35);margin-bottom:8px">Level ${action.level || "?"} ${isElite ? "- Elite" : ""}</div>
                    <div class="cs-stat-badges">${badges.join("")}</div>
                </div>
            </div>
        </div>
        <div id="cs-drops-table"></div>`);
    page.find("#cs-selected-monster-name").text(action.name);
    renderDropsTable(page, actionId);
    page.find("#cs-loot-card").hide();
}
function badgeHtml(text, variant) {
    return `<span class="cs-badge cs-badge-${variant}">${text}</span>`;
}
function renderDropsTable(page, actionId) {
    const container = page.find("#cs-drops-table");
    const drops = dropsOf(actionId);
    if (!drops.length) {
        container.html('<div style="padding:12px 16px;font-size:0.8em;opacity:0.4">No drop data available</div>');
        return;
    }
    let html = '<div class="cs-drops-table">';
    for (const drop of drops) {
        const item = itemById(drop.item);
        if (!item) continue;
        const imgSrc = getItemImage2(item);
        const chance = drop.type === "GUARANTEED" ? 1 : drop.chance ?? 0;
        const max = drop.amount || 1;
        const amountStr = drop.type === "GUARANTEED" || max === 1 ? `${max}` : `1-${max}`;
        html += `
            <div class="cs-drop-row">
                ${imgSrc ? `<img class="cs-drop-img" src="${imgSrc}" alt="">` : ""}
                <span class="cs-drop-name">${item.name}</span>
                <span class="cs-drop-amount">x${amountStr}</span>
                <span class="cs-drop-chance ${getRarityClass(chance)}">${drop.type === "RARE" ? "Rare (server)" : getRarityLabel(chance)}</span>
            </div>`;
    }
    container.html(html + "</div>");
}
function getRarityClass(chance) {
    if (chance >= 1) return "cs-rarity-always";
    if (chance >= 0.5) return "cs-rarity-common";
    if (chance >= 0.01) return "cs-rarity-uncommon";
    if (chance >= 5e-3) return "cs-rarity-rare";
    return "cs-rarity-legendary";
}
function getRarityLabel(chance) {
    if (chance >= 1) return "Always";
    if (chance >= 0.5) return "Common";
    if (chance >= 0.01) return "Uncommon";
    if (chance >= 5e-3) return "Rare";
    return "Legendary";
}
function renderSkillCard(page) {
    const skills = fetchedUserData?.user?.skills;
    const skill = trainedSkill();
    const exp = skills?.[skill]?.exp;
    if (exp === undefined) return;
    const level = expToLevel(exp);
    const cur = levelToExp(level), next = levelToExp(level + 1);
    const pct = next > cur ? Math.min(100, (exp - cur) / (next - cur) * 100) : 0;
    page.find("#cs-skill-name").text(skillName(skill));
    page.find("#cs-skill-level").text(`Level ${level}`);
    page.find("#cs-xp-fill").css("width", `${pct}%`);
    page.find("#cs-xp-current").text(`${formatNumber(exp - cur)} XP`);
    page.find("#cs-xp-next").text(`${formatNumber(next - cur)} XP`);
    page.find("#cs-skill-card").show();
    if (!state.ttlStart || state.ttlStart === 1) page.find("#cs-ttl-start").val(level);
}

// ─── prefill from getUser (shared cache, no extra request) ───────────

function fillFromUser(user, s = state) {
    const now = Date.now();
    const live = (end) => end && new Date(end).getTime() > now;
    // Worn items (every slot the sim reads).
    const slots = new Set([...SLOT_GROUPS.flatMap((g) => g.slots), ...CONSUMABLE_SLOTS]);
    for (const slot of slots) {
        const e = user.equipment?.[slot];
        s.equipment[slot] = e?.id && (e.amount == null || e.amount > 0 || e.uses > 0 || slot < 200) ? String(e.id) : null;
        const it = itemById(s.equipment[slot]);
        if (it && [200, 201, 202, 204, 207].includes(slot)) s.costs[slot] = Math.round(itemPrice(it));
    }
    // Levels (base, without the relic level mod which is applied separately).
    for (const id of [6, 7, 14, 8, 17, ...GATHER_SKILLS]) {
        const exp = user.skills?.[id]?.exp;
        if (exp !== undefined) s.levels[id] = expToLevel(exp);
    }
    // Relic mods worn: { modId: { tier } }.
    s.relics = {};
    for (const [id, m] of Object.entries(user.relics?.equippedMods || {})) s.relics[id] = Number(m?.tier) || 0;
    // Mastery passives.
    s.passives = {};
    for (const [id, p] of Object.entries(user.masteries?.passives || {})) if ((p?.level ?? 0) > 0) s.passives[id] = true;
    // Traits (each trait levels with its own XP, capped at 130) and trait sets.
    const storageT = user.traits?.storage || {};
    for (const skill of [6, 7, 14, 8, ...GATHER_SKILLS]) {
        const ids = traitIdsFor(skill);
        const one = (id) => (storageT[id] ? { unlocked: true, level: Math.min(130, expToLevel(Math.floor(storageT[id].exp || 0))) } : { unlocked: false, level: 1 });
        s.traits[skill] = { xp: one(ids.xp), loot: one(ids.loot), eff: one(ids.eff) };
    }
    s.traitSets = {};
    for (const [id, v] of Object.entries(user.traits?.sets || {})) if (v) s.traitSets[id] = true;
    // Marks: the skill's mark, the region sets (6 marks incl. Defense) and all 17.
    const marks = user.marks || {};
    const has = (skill) => { const id = markIdFor(skill); return id != null && !!marks[id]; };
    s.marks = { skill: {}, regionSet: {}, all: tableList("marks").length > 0 && tableList("marks").every((m) => !!marks[m.id]) };
    for (const skill of [6, 7, 14, 8, ...GATHER_SKILLS]) { const id = markIdFor(skill); s.marks.skill[skill] = id != null ? Number(marks[id]?.active || 0) : 0; }
    for (const r of ["forest", "mountain", "ocean"]) { const sk = regionSkills(r); s.marks.regionSet[r] = sk.length > 0 && sk.every(has); }
    // Attunement passives: own level, lowest in the skill's region, lowest of all [client li()].
    const ap = user.attunements?.passives || {};
    const lvlOf = (skill, kind) => Number(ap[attunementIdFor(skill)]?.[kind] ?? 0);
    const allSkills = tableList("attunements").map((a) => tableList("skills").find((x) => `${x.name} Attunement` === a.name)?.id).filter((x) => x != null).map(Number);
    const kinds = { xp: "1", loot: "2", eff: "3" };
    const weaponType = itemStats(itemById(s.equipment[1])).weaponType;
    for (const skill of [6, 7, 14, 8, ...GATHER_SKILLS]) {
        const region = skillRegion(skill, weaponType);
        const rs = region ? regionSkills(region) : [];
        s.attune[skill] = {};
        for (const [k, key] of Object.entries(kinds)) {
            s.attune[skill][k] = {
                own: lvlOf(skill, key),
                regionMin: rs.length ? Math.min(...rs.map((x) => lvlOf(x, key))) : 0,
                allMin: allSkills.length ? Math.min(...allSkills.map((x) => lvlOf(x, key))) : 0,
            };
        }
    }
    // Guild building, running event and trial; holiday.
    const skill = trainedSkill();
    const guild = user.guild;
    if (guild) {
        const bld = GATHER_SKILLS.includes(skill) ? 4 : 6; // Storehouse / Armoury
        s.guild.building = Number(guild.structures?.[bld]?.level || 0);
        const ev = guild.event;
        s.guild.eventEfficiency = ev && live(ev.endDate) ? Number((GATHER_SKILLS.includes(skill) ? ev.stats?.gatherEfficiency : ev.stats?.combatEfficiency) || 0) : 0;
        const tr = guild.trial;
        s.guild.trialXp = tr && live(tr.endDate) && Number(tr.skillId) === skill ? Number(tr.expBonus || 0) : 0;
    }
    s.holiday = !!(user.holiday && live(user.holiday.endAt));
    // Adventure map event: passives, Map Effect = min(2 x events claimed, Exploring level, 100).
    const ev = user.adventure?.event;
    if (ev && live(ev.endAt)) {
        s.map.state = Number(ev.skillId) === skill ? "Enabled" : "Disabled";
        s.map.passives = (ev.passives || []).slice(0, MAP_RARITY_PASSIVES).map((p) => ({ id: String(p.id), tier: Number(p.tier) || 1 }));
    }
    s.map.effect = mapEffectOf(user.stats?.adventure?.totalEvents || 0, s.levels[17] || 1);
}

async function fetchStats() {
    try {
        const userData = await getUser();
        if (!userData?.user || !isCustomPageOpen(PAGE_TAG)) return;
        fetchedUserData = userData;
        const actionId = userData.user.action?.actionId;
        const actionData = data.actions?.byId?.[actionId];
        if (actionData && COMBAT_TYPES.includes(actionData.type)) {
            selectedActionId = actionData.id;
            selectedRegion = getActionRegion(actionData);
            selectedMonsterType = actionData.type === "ELITE" ? "elite" : "normal";
            state.contentType = actionData.type === "OUTSKIRTS" ? "outskirts" : selectedMonsterType;
            const sk = COMBAT_SKILLS.find((x) => x.id === Number(userData.user.action.skillId));
            if (sk) state.activeSkill = sk.key;
            if (actionData.eliteKey) state.costs[205] = Math.round(itemPrice(itemById(actionData.eliteKey)));
        }
        fillFromUser(userData.user);
        saveState();
        rerender();
        const active = $(PAGE_TAG).find("#cs-monster-list .cs-monster-entry.active")[0];
        if (active && active.scrollIntoView) active.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch (e) {
        console.error("[RiftScript] CombatSim fetchStats:", e);
        $(PAGE_TAG).find("#cs-alert").text("Could not fetch your game stats. Try refreshing the page.").show();
    }
}

// ─── the model inputs ────────────────────────────────────────────────

function buildModelConfig(action) {
    const s = state;
    const skill = trainedSkill() || 8;
    const weapon = weaponItem();
    const ws = itemStats(weapon);
    const style = weapon ? weaponStyle(weapon.required, ws.weaponType) : null;
    const eq = (slot) => itemById(s.equipment[slot]);
    const potion = eq(204), gPotion = eq(202), sigil = eq(201), brew = eq(207), food = eq(200);
    const mapRows = mapPassiveRows();
    const uptime = { Enabled: 1, Average: 24 / 168, Disabled: 0 }[s.map.state] ?? 0;
    const tome = (slot) => itemStats(eq(slot));
    return {
        skill,
        region: skillRegion(skill, ws.weaponType),
        actionRegion: getActionRegion(action),
        actionLevel: action?.level || 0,
        isOutskirts: action?.type === "OUTSKIRTS",
        isElite: action?.type === "ELITE",
        levels: s.levels,
        styleSkill: style ? { OneHanded: 6, TwoHanded: 7, Ranged: 14 }[style] : null,
        stats: {
            ring: itemStat(eq(51), "allEfficiency"),
            amulet: itemStat(eq(50), "combatLoot"),
            bracelet: itemStat(eq(55), "doubleSkillExp"),
            skillRune: itemStat(eq(SKILL_RUNE_SLOT[skill]), SKILL_RUNE_STAT[skill] || ""),
            preserve: itemStat(eq(54), "keyPreserveChance"),
            combatExp: itemStat(weapon, "combatExp"),
        },
        tomes: { savage: tome(250), insatiable: tome(254), potent: tome(255), runic: tome(256), bountiful: tome(251) },
        passives: s.passives,
        potion: potion ? { ...itemStats(potion), actionLevel: actionLevelOf(potion) } : null,
        gatherPotion: gPotion ? { ...itemStats(gPotion), actionLevel: actionLevelOf(gPotion) } : null,
        sigil: sigil ? { traitEffect: itemStat(sigil, "traitEffect"), actionLevel: actionLevelOf(sigil) } : null,
        brew: itemStat(brew, "doubleMasteryExp"),
        foodHeal: itemStat(food, "heal"),
        traits: s.traits[skill] || {},
        traitSets: s.traitSets,
        marks: { skill: (s.marks.skill || {})[skill] || 0, regionSet: !!(s.marks.regionSet || {})[skillRegion(skill, ws.weaponType) || "none"], all: !!s.marks.all },
        attunement: s.attune[skill] || {},
        guild: s.guild,
        holiday: s.holiday,
        relics: s.relics,
        relicMax: Object.fromEntries((data.relicMods?.list || []).map((m) => [m.id, m.max])),
        map: {
            uptime, effect: s.map.effect, exploringLevel: s.levels[17] || 1,
            passives: (s.map.passives || []).filter(Boolean).map((p) => {
                const row = mapRows.find((r) => String(r.id) === String(p.id));
                return row ? { ...row, tier: p.tier } : null;
            }).filter(Boolean),
        },
    };
}

// Player and monster for the fight model [client Li() / es()].
function buildFighters(m, cfg, action) {
    const eq = (slot) => itemById(state.equipment[slot]);
    const weapon = eq(1);
    const ws = itemStats(weapon);
    const style = weapon ? weaponStyle(weapon.required, ws.weaponType) : null;
    let health = 0, armour = 0;
    for (const slot of [2, 3, 4, 5, 6]) { health += itemStat(eq(slot), "health"); armour += itemStat(eq(slot), "armour"); }
    // Region damage / block: weapon + the six region runes; elite runes x2 with the Elite Rune Effect passive.
    const stats = {};
    for (const k of ["forest", "mountain", "ocean"]) for (const t of ["Damage", "Block"]) stats[`${k}${t}Percent`] = itemStat(weapon, `${k}${t}Percent`);
    for (const slot of REGION_RUNE_SLOTS) for (const [k, v] of Object.entries(itemStats(eq(slot)))) if (/Percent$/.test(k) && typeof v === "number") stats[k] = (stats[k] || 0) + v;
    stats.eliteDamagePercent = itemStat(eq(52), "eliteDamagePercent") * m.eliteRuneMult;
    stats.eliteBlockPercent = itemStat(eq(53), "eliteBlockPercent") * m.eliteRuneMult;
    const mon = monsterOf(action) || {};
    const isElite = action?.type === "ELITE" || !!mon.isElite;
    const level = mon.level || action?.level || 1;
    const player = {
        maxHealth: Math.floor((10 + health) * (1 + m.healthPercent / 100)),
        damage: itemStat(weapon, "damage"),
        speed: itemStat(weapon, "speed") || 2.5,
        armour,
        attackStyle: style,
        offenseLevel: style ? m.offenseLevel : 1,
        defenseLevel: m.defenseLevel,
        bonusAccuracy: m.bonusAccuracy,
        bonusEvasion: m.bonusEvasion,
        damagePercent: regionPercent(stats, style, mon.attackStyle, isElite, "Damage"),
        blockPercent: regionPercent(stats, style, mon.attackStyle, isElite, "Block"),
    };
    const monster = {
        maxHealth: mon.health || 0, damage: monsterDamageOf(mon), speed: monsterSpeedSeconds(mon.speed), armour: mon.armour || 0,
        armourPenetration: mon.armourPenetration || 0, attackStyle: mon.attackStyle || null, offenseLevel: level, defenseLevel: level, isElite,
    };
    return { player, monster, style, styleMult: styleMultiplier(style, mon.attackStyle) };
}

// ─── the game's own formulas ─────────────────────────────────────────

// Sim inputs that have no getUser field of their own (they are derived from
// several). They must still be what the player's data gives, else the
// game's formulas would not see the edit. Returns the labels that differ.
function derivedInputsEdited(own, cur, skill) {
    const region = skillRegion(skill, itemStats(weaponItem()).weaponType) || "none";
    const map = (m) => ({ state: m?.state || "Disabled", effect: Number(m?.effect) || 0, passives: (m?.passives || []).filter(Boolean).map((p) => ({ id: String(p.id), tier: Number(p.tier) || 1 })) });
    const marks = (m) => ({ skill: !!(m?.skill || {})[skill], region: !!(m?.regionSet || {})[region], all: !!m?.all });
    const pairs = [
        ["marks", marks(own.marks), marks(cur.marks)],
        ["attunement", own.attune?.[skill] || {}, cur.attune?.[skill] || {}],
        ["guild bonuses", own.guild || {}, cur.guild || {}],
        ["map event", map(own.map), map(cur.map)],
    ];
    return pairs.filter(([, a, b]) => canonical(a) !== canonical(b)).map(([label]) => label);
}

// Kills / food / keys / win rate (calcSurvival) and XP (calcEstimates) from the
// game's own formulas, on the player's data with the sim's inputs applied.
// { reason } when they can't be used (RiftScript's formulas run instead).
function gameFormulaNumbers(action, skill) {
    const user = getCachedUser()?.user;
    if (!user) return { reason: "no player data from the game yet" };
    if (!gameCalc.available()) {
        const st = gameCalc.status();
        return { reason: st.disabled || st.error || "game formulas not available" };
    }
    const own = defaultState();
    fillFromUser(user, own);
    const edited = derivedInputsEdited(own, state, skill);
    if (edited.length) return { reason: `${edited.join(", ")} differ from your game data` };
    const traits = [];
    for (const [sk, t] of Object.entries(state.traits || {})) {
        const ids = traitIdsFor(Number(sk));
        for (const k of ["xp", "loot", "eff"]) if (ids[k] != null && t?.[k]) traits.push({ id: ids[k], unlocked: !!t[k].unlocked, level: t[k].level });
    }
    const slots = [...new Set([...SLOT_GROUPS.flatMap((g) => g.slots), ...CONSUMABLE_SLOTS])];
    const overrides = simUserOverrides(user, {
        slots, equipment: state.equipment, levels: state.levels, relics: state.relics, passives: state.passives,
        traits, traitSets: state.traitSets, holiday: state.holiday,
    }, { expToLevel, levelToExp });
    // As if this were the current action (potions check the current action's level).
    overrides.action = { ...(user.action || {}), skillId: String(skill), actionId: String(action.id) };
    const opts = { overrides };
    const est = gameCalc.estimates(skill, action.id, opts);
    if (!est) return { reason: "the game's formulas gave no result for this action" };
    const surv = gameCalc.survival(skill, [action.id], opts)?.[action.id] || null;
    return {
        xpPerHour: est.skillExp,
        actionsPerHour: est.actions || 0,
        killsPerHour: surv ? surv.actions : null,
        foodPerHour: surv ? surv.food : null,
        keysPerHour: surv ? surv.keys : null,
        rate: surv ? surv.rate : null,
    };
}

// ─── run ─────────────────────────────────────────────────────────────

function runSimulation(page) {
    const action = selectedAction();
    if (!action) {
        page.find("#cs-alert").text("Select a monster from the list first.").show();
        setTimeout(() => page.find("#cs-alert").fadeOut(), 3000);
        return;
    }
    readInputs(page);
    saveState();
    const btn = page.find("#cs-run");
    btn.text("Simulating...").prop("disabled", true);
    setTimeout(() => {
        try {
            renderResults(page, action);
        } catch (e) {
            console.error("[RiftScript] CombatSim error:", e);
        }
        btn.text("SIMULATE").prop("disabled", false);
    }, 50);
}

function renderResults(page, action) {
    const fmt = (n) => formatNumber(Math.round(n));
    const pct = (n) => `${formatNumber(Math.round(n * 100) / 100)}%`;
    const cfg = buildModelConfig(action);
    const m = combatModifiers(cfg);
    const { player, monster, styleMult } = buildFighters(m, cfg, action);
    if (!monster.maxHealth) {
        page.find("#cs-alert").text("Monster has no health. Cannot simulate.").show();
        return;
    }
    const isOutskirts = action.type === "OUTSKIRTS";
    const food = itemById(state.equipment[200]);
    const baseHeal = itemStat(food, "heal");
    const heal = m.foodEffect ? Math.round(baseHeal * (1 + m.foodEffect / 100)) : baseHeal; // [client Vi()]
    const price = (slot) => state.costs[slot] ?? Math.round(itemPrice(itemById(state.equipment[slot])));
    const bones = boneItems();
    const boneDrop = dropsOf(action.id).find((d) => d.type === "GUARANTEED");
    const boneTech = boneDrop ? itemById(boneDrop.item)?.technicalName : null;
    const coinItem = data.items?.list?.find((x) => x.technicalName === "Coin")?.id ?? 1;

    // The game's own formulas when they can run on these inputs; RiftScript's
    // model stays for everything they don't compute (loot, costs, breakdowns).
    const game = gameFormulaNumbers(action, cfg.skill);
    const useGame = !game.reason;
    let hero, heroLabel, rows = [], xpPerHour, lootItems = {}, killsPerHour, use, foodPerHour, activeSeconds = 3600;
    if (isOutskirts) {
        // Outskirts: a gather action, no fight. It can start when P(win) >= 85% (food ignored) [client vr/si/Er].
        const win = winChance(player, monster);
        const rate = outskirtsRate(win);
        const toolSlot = TOOL_SLOT[cfg.skill];
        const spa = secondsPerAction(action.speed, itemStat(itemById(state.equipment[toolSlot]), "skillSpeed"));
        const actionsPerHour = spa > 0 ? 3600 / spa : 0;
        killsPerHour = actionsPerHour;
        // Gathering XP per action: exp x (1 + K) x (1 + brew) (x1.5 holiday), repeated by efficiency; the practice relic
        // pays the XP twice instead of the loot [client pt(), Yi()].
        xpPerHour = rate >= 100 ? (action.exp || 0) * actionsPerHour * m.xpMultiplier * (1 + m.efficiency / 100) * (1 + m.practice / 100 + m.mapXp / 100) : 0;
        for (const d of dropsOf(action.id)) lootItems[d.item] = (lootItems[d.item] || 0) + (d.chance ?? 0) * d.avg * (1 + m.efficiency / 100) * (1 - m.practice / 100);
        use = consumableUse(m, { killsPerHour: 0, foodHeal: baseHeal });
        foodPerHour = use.hungerFood;
        hero = actionsPerHour * (1 + m.efficiency / 100);
        heroLabel = "actions / hour";
        if (useGame) {
            if (game.actionsPerHour > 0) hero = game.actionsPerHour;
            xpPerHour = game.xpPerHour;
        }
        if (useGame && game.rate != null) {
            rows.push(`<div class="cs-result-row"><span>Success rate</span><span class="${game.rate >= 100 ? "cs-positive" : "cs-negative"}">${pct(game.rate)}</span></div>`);
        } else {
            rows.push(`<div class="cs-result-row"><span>Win Chance (needs 85%)</span><span class="${rate >= 100 ? "cs-positive" : "cs-negative"}">${pct(win * 100)}${rate >= 100 ? "" : " - cannot start"}</span></div>`);
        }
    } else {
        const sim = simulate({ player, monster, foodHp: heal, simHours: state.simHours, seed: state.seed, efficiency: m.efficiency });
        activeSeconds = Math.max(0, 3600 - sim.deadSecondsPerHour);
        killsPerHour = sim.baseKPH;
        xpPerHour = combatXpPerHour({ expPerSecond: action.exp || 0, xpSecondsPerHour: sim.xpSecondsPerHour, styleMult }) * m.xpMultiplier * killXpFactor(m);
        const eliteAction = m.eliteRelic ? eliteActionFor(action) : null;
        const perKill = lootPerKill(m, {
            drops: dropsOf(action.id), eliteDrops: eliteAction ? dropsOf(eliteAction.id) : null,
            coinItem, boneTech, bones, tier: action.tier || 1,
        });
        for (const [id, n] of Object.entries(perKill)) lootItems[id] = n;
        const keyItem = action.eliteKey ? itemById(action.eliteKey) : null;
        use = consumableUse(m, { killsPerHour, activeSeconds, foodHeal: baseHeal, isElite: !!action.eliteKey, keyUses: itemStat(keyItem, "uses") || KEY_USES });
        foodPerHour = sim.foodPerHour + use.hungerFood;
        hero = sim.finalKPH;
        heroLabel = "kills / hour";
        if (useGame && game.killsPerHour != null) {
            hero = game.killsPerHour;
            foodPerHour = (game.foodPerHour || 0) + use.hungerFood;
            use.keys = game.keysPerHour || 0;
            xpPerHour = game.xpPerHour;
            rows.push(`<div class="cs-result-row"><span>Win rate</span><span class="${game.rate >= 99 ? "cs-positive" : "cs-negative"}">${pct(game.rate)}</span></div>`);
        } else if (useGame) {
            xpPerHour = game.xpPerHour;
        }
        if (!(useGame && game.killsPerHour != null) && sim.playerDefeats > 0) rows.push(`<div class="cs-result-row"><span>Deaths</span><span class="cs-negative">${sim.playerDefeats}</span></div>`);
    }

    // Loot value per hour.
    const loot = Object.entries(lootItems).map(([id, perAction]) => {
        const item = itemById(id);
        const qty = perAction * killsPerHour;
        const p = itemPrice(item);
        return { id, item, qty, price: p, gold: qty * p };
    }).filter((x) => x.item && x.qty > 0).sort((a, b) => b.gold - a.gold);
    const lootPerHour = loot.reduce((a, x) => a + x.gold, 0);

    // Consumables per hour (one unit per 180 s of action time; keys per kill loop).
    // A potion / sigil only drains while it works on the action (Mega / Ultimate: level 115+) [client aa(), ra(): Vn()].
    const potionSlot = isOutskirts ? 202 : 204;
    const worksHere = (slot) => { const it = itemById(state.equipment[slot]); return !!it && usableOnLevel(actionLevelOf(it), action.level || 0); };
    const costs = {
        food: foodPerHour * price(200),
        potion: worksHere(potionSlot) ? use.potions * price(potionSlot) : 0,
        sigil: worksHere(201) ? use.sigils * price(201) : 0,
        brew: state.equipment[207] ? use.brews * price(207) : 0,
        key: use.keys * (state.costs[205] || 0),
    };
    if (!worksHere(potionSlot)) use.potions = 0;
    if (!worksHere(201)) use.sigils = 0;
    if (!state.equipment[207]) use.brews = 0;
    const totalCost = Object.values(costs).reduce((a, b) => a + b, 0);
    const profit = lootPerHour - totalCost;

    const srcTitle = useGame
        ? "Kills, food, keys, win rate and XP from the game's own formulas on your player data with these inputs; loot and costs from RiftScript's model"
        : `RiftScript's own model (${game.reason})`;
    page.find("#cs-result-hero").html(`<div class="cs-hero-number">${fmt(hero)}</div><div class="cs-hero-label">${heroLabel}</div><div class="cs-formula-src" title="${escapeAttrText(srcTitle)}">${useGame ? "game formulas" : "RiftScript formulas"}</div>`);
    page.find("#cs-results-body").html(`
        ${rows.join("")}
        <div class="cs-result-row"><span>Food/Hr</span><span>${formatNumber(Math.round(foodPerHour * 10) / 10)}</span></div>
        ${use.keys ? `<div class="cs-result-row"><span>Elite Keys/Hr</span><span>${formatNumber(Math.round(use.keys * 10) / 10)}</span></div>` : ""}
        <div class="cs-result-row"><span>XP/Hr</span><span>${fmt(xpPerHour)}</span></div>
        <div class="cs-divider"></div>
        <div class="cs-result-row"><span>Loot/Hr</span><span>${fmt(lootPerHour)}</span></div>
        <div class="cs-result-row"><span>Total Cost/Hr</span><span class="cs-negative">-${fmt(totalCost)}</span></div>
        <div class="cs-divider"></div>
        <div class="cs-result-row cs-result-profit"><span>Profit/Hr</span><span class="${profit >= 0 ? "cs-positive" : "cs-negative"}">${fmt(profit)}</span></div>`);
    page.find("#cs-results-card").show();

    if (loot.length) {
        page.find("#cs-loot-body").html(loot.map((x) => `
            <div class="cs-loot-row">
                ${x.item.image ? `<img class="cs-loot-img" src="${getItemImage2(x.item)}">` : ""}
                <span class="cs-loot-name">${x.item.name}</span>
                <span class="cs-loot-qty">${formatNumber(Math.round(x.qty * 10) / 10)}/hr</span>
                <span class="cs-loot-gold">${fmt(x.gold)}g</span>
            </div>`).join(""));
        page.find("#cs-loot-card").show();
    } else page.find("#cs-loot-card").hide();

    const row = (label, value) => `<div class="cs-breakdown-row"><span>${label}</span><span>${pct(value || 0)}</span></div>`;
    const sName = skillName(cfg.skill);
    page.find("#cs-eff-breakdown-body").html(`
        <div class="cs-breakdown">
            <div class="cs-breakdown-total">Total Efficiency: ${pct(m.efficiency)}</div>
            ${row(`${sName} Lv. ${formatNumber(m.effectiveLevel)} × 0.25`, m.eff.level)}
            ${row("Efficiency Ring", m.eff.ring)}
            ${row("Insatiable Power Tome (needs food)", m.eff.insatiable)}
            ${row(`${sName} Rune × Rune Effect relic`, m.eff.skillRune)}
            ${row("Guild building + event", m.eff.guild)}
            ${row("Mark sets", m.eff.marks)}
            ${row("Efficiency trait", m.eff.trait)}
            ${row("Trait sets", m.eff.traitSets)}
            ${row("Attunement", m.eff.attunement)}
        </div>`);
    page.find("#cs-eff-breakdown-card").show();
    page.find("#cs-xp-breakdown-body").html(`
        <div class="cs-breakdown">
            <div class="cs-breakdown-total">XP pool: ${pct(m.xpPool)} · total multiplier ×${formatNumber(Math.round(m.xpMultiplier * styleMultFor(isOutskirts, styleMult) * 1000) / 1000)}</div>
            ${row(isOutskirts ? "Gathering potion (× Potent)" : "Combat potion (× Potent)", m.pool.potion)}
            ${row(isOutskirts ? "Bountiful Harvest Tome" : "Savage Looting Tome", m.pool.tome)}
            ${row("Wisdom Bracelet", m.pool.bracelet)}
            ${row("Mark", m.pool.mark)}
            ${row("XP trait", m.pool.trait)}
            ${row("Attunement", m.pool.attunement)}
            ${row("Guild trial", m.pool.trial)}
            <div class="cs-breakdown-total" style="margin-top:8px">Separate multipliers</div>
            ${row("Weapon combat XP", m.combatExp)}
            ${row("Mastery Brew", m.brew)}
            ${isOutskirts ? "" : row(`Style triangle (×${formatNumber(Math.round(styleMult * 1000) / 1000)})`, (styleMult - 1) * 100)}
            ${row("Holiday", m.holiday ? 50 : 0)}
            <div class="cs-breakdown-total" style="margin-top:8px">Per kill / action</div>
            ${row("Efficiency repeats", m.efficiency)}
            ${isOutskirts ? "" : row("Elite Monster relic (×1.5 XP)", m.eliteRelic)}
            ${row("Practice relic (double XP)", m.practice)}
            ${row("Map XP passives", m.mapXp)}
        </div>`);
    page.find("#cs-xp-breakdown-card").show();
    page.find("#cs-loot-mod-breakdown-body").html(`
        <div class="cs-breakdown">
            <div class="cs-breakdown-total">Extra loot roll: ${pct(m.lootRoll)}</div>
            ${row("Combat Loot potion (× Potent)", m.loot.potion)}
            ${row("Loot Amulet", m.loot.amulet)}
            ${row("Loot trait", m.loot.trait)}
            ${row("Attunement", m.loot.attunement)}
            ${row("Coin relic (extra coin drop)", m.coinRelic)}
            ${row("Savage Looting carve (2 lower bones)", m.carve)}
            ${row("Map bone passives", m.mapSameBone + m.mapLowerBone)}
        </div>`);
    page.find("#cs-loot-mod-breakdown-card").show();
    const accP = hitChance(player.offenseLevel, monster.defenseLevel, player.bonusAccuracy, 0);
    const accM = hitChance(monster.offenseLevel, player.defenseLevel, 0, player.bonusEvasion);
    page.find("#cs-dmg-breakdown-body").html(`
        <div class="cs-breakdown">
            <div class="cs-breakdown-row"><span>Your max HP</span><span>${fmt(player.maxHealth)}</span></div>
            <div class="cs-breakdown-row"><span>Your damage</span><span>${fmt(player.damage)}</span></div>
            <div class="cs-breakdown-row"><span>Region / elite damage</span><span>${pct(player.damagePercent)}</span></div>
            <div class="cs-breakdown-row"><span>Your accuracy (Lv. ${formatNumber(player.offenseLevel)} vs ${formatNumber(monster.defenseLevel)}, relic +${formatNumber(player.bonusAccuracy)})</span><span>${pct(accP)}</span></div>
            <div class="cs-breakdown-row"><span>Monster armour reduction</span><span>${pct(armourReduction(monster.armour, player.armourPenetration || 0))}</span></div>
            <div class="cs-breakdown-total" style="margin-top:8px">Defence</div>
            <div class="cs-breakdown-row"><span>Your armour (reduction after pen. ${formatNumber(monster.armourPenetration)})</span><span>${formatNumber(player.armour)} (${pct(armourReduction(player.armour, monster.armourPenetration))})</span></div>
            <div class="cs-breakdown-row"><span>Region / elite block</span><span>${pct(player.blockPercent)}</span></div>
            <div class="cs-breakdown-row"><span>Monster accuracy (Lv. ${formatNumber(monster.offenseLevel)} vs ${formatNumber(player.defenseLevel)}, relic evasion ${formatNumber(player.bonusEvasion)})</span><span>${pct(accM)}</span></div>
            <div class="cs-breakdown-row"><span>Food heal${m.foodEffect ? ` (+${formatNumber(m.foodEffect)}% potion)` : ""}</span><span>${fmt(heal)}</span></div>
        </div>`);
    page.find("#cs-dmg-breakdown-card").show();
    page.find("#cs-consumable-cost-body").html(`
        <div class="cs-breakdown">
            <div class="cs-cost-total">Total Cost/Hr: ${fmt(totalCost)}g</div>
            <div class="cs-cost-row"><span>Food (${formatNumber(Math.round(foodPerHour * 10) / 10)}/h${use.hungerFood ? `, ${formatNumber(Math.round(use.hungerFood * 10) / 10)} from Insatiable hunger` : ""})</span><span>${fmt(costs.food)}g</span></div>
            <div class="cs-cost-row"><span>Potion (${formatNumber(Math.round(use.potions * 10) / 10)}/h)</span><span>${fmt(costs.potion)}g</span></div>
            <div class="cs-cost-row"><span>Sigil (${formatNumber(Math.round(use.sigils * 10) / 10)}/h)</span><span>${fmt(costs.sigil)}g</span></div>
            <div class="cs-cost-row"><span>Brew (${formatNumber(Math.round(use.brews * 10) / 10)}/h)</span><span>${fmt(costs.brew)}g</span></div>
            ${use.keys ? `<div class="cs-cost-row"><span>Elite Keys (${formatNumber(Math.round(use.keys * 10) / 10)}/h)</span><span>${fmt(costs.key)}g</span></div>` : ""}
        </div>`);
    page.find("#cs-consumable-cost-card").show();
    page.find("#cs-ttl-card").show();
    updateTTL(page, xpPerHour);
}
const styleMultFor = (isOutskirts, styleMult) => (isOutskirts ? 1 : styleMult);
const escapeAttrText = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function updateTTL(page, xpPerHour) {
    if (xpPerHour !== void 0) lastXpPerHour = xpPerHour;
    const startLevel = parseFloat(page.find("#cs-ttl-start").val()) || 1;
    const endLevel = parseFloat(page.find("#cs-ttl-end").val()) || 100;
    if (lastXpPerHour <= 0) {
        page.find("#cs-ttl-result").html('<span style="opacity:0.4">Run simulation first</span>');
        return;
    }
    const seconds = timeToLevel(startLevel, endLevel, lastXpPerHour);
    if (seconds === null) {
        page.find("#cs-ttl-result").html('<span style="opacity:0.4">Invalid levels</span>');
        return;
    }
    page.find("#cs-ttl-result").html(`
        <div class="cs-ttl-time">${secondsToDuration(seconds)}</div>
        <div class="cs-ttl-label">at ${formatNumber(Math.round(lastXpPerHour))} XP/hr</div>`);
}
