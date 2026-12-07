// Quests page preferred-quest highlight: grouping + row -> skill matching (game client v1.7.1a).
import './dom-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGameData } from '../src/game/gameDataAdapter.js';

const Q = await import('../src/features/questHighlight.js');
const raw = JSON.parse(readFileSync(fileURLToPath(new URL('../public/data/game.json', import.meta.url)), 'utf8'));
const D = buildGameData(raw);

test('every skill lands in exactly one group, in the quest list order', () => {
    const groups = Q.questGroups(D.skills.list);
    assert.deepEqual(groups.map(g => g.type), ['Gathering', 'Crafting', 'Combat', 'Other']);
    const ids = groups.flatMap(g => g.skills.map(s => s.id));
    assert.equal(ids.length, D.skills.list.length);
    assert.equal(new Set(ids).size, ids.length);
    const byType = Object.fromEntries(groups.map(g => [g.type, g.skills.map(s => s.name)]));
    assert.deepEqual(byType.Gathering, ['Woodcutting', 'Mining', 'Farming', 'Fishing', 'Delving', 'Exploring']);
    assert.deepEqual(byType.Crafting, ['Smelting', 'Smithing', 'Enchanting', 'Alchemy', 'Cooking', 'Imbuing']);
    assert.deepEqual(byType.Combat, ['One-handed', 'Two-handed', 'Ranged', 'Defense']);
    assert.deepEqual(byType.Other, ['Taming']);
});

test('quest skill order covers every skill once', () => {
    assert.equal(Q.QUEST_SKILL_ORDER.length, D.skills.list.length);
    assert.deepEqual([...Q.QUEST_SKILL_ORDER].sort(), D.skills.list.map(s => String(s.id)).sort());
});

test('prefs: normalize junk, toggle groups', () => {
    assert.deepEqual([...Q.normalizePrefs(['1', 2, 'x', null])], ['1', '2']);
    assert.deepEqual([...Q.normalizePrefs('nope')], []);
    const p = Q.normalizePrefs(['9']);
    assert.deepEqual(Q.setPrefs(p, ['1', '2', '9'], true), ['1', '2', '9']);
    assert.deepEqual(Q.setPrefs(p, ['9'], false), []);
});

test('rows map to skills by the shown skill name, else by list position', () => {
    const user = { quests: { actions: {
        8: { skillId: '8', actionId: '1', amount: { current: 0, required: 10 } },
        1: { skillId: '1', actionId: '2', amount: { current: 0, required: 10 } },
        15: { skillId: '15', actionId: '3', amount: { current: 0, required: 10 } },
    } } };
    const quests = Q.sortedQuests(user);
    assert.deepEqual(quests.map(q => q.skillId), ['15', '1', '8']);
    const ctx = { skillsByName: D.skills.byName, quests };
    assert.equal(Q.rowSkillId('Woodcutting', 2, ctx), '1');
    assert.equal(Q.rowSkillId(' One-handed ', 0, ctx), '6');
    assert.equal(Q.rowSkillId('', 2, ctx), '8');
    assert.equal(Q.rowSkillId('', 5, ctx), null);
    assert.deepEqual(Q.sortedQuests({}), []);
});
