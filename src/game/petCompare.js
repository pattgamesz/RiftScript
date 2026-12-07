// Pure pet-vs-pet comparison for the pet manager's "worse" marker.
//
// How the game values a pet (client v1.7.1a, the pet stat function):
//   health  = (base.health  - 10 + bonuses.health)  / 100 * level + 10   (same for attack / defense)
//   passive stats are the plain sum of the passives' values (meleeDefense, rangedDefense,
//   magicDefense, itemFind, eggFind, hunger); every passive family is linear in its tier
//   (Melee Block 1..4 = 2/4/6/8, Hunger 1..4 = 6/12/18/24).
// `base` and the species abilities belong to the pet's current form, which only changes by
// evolving at Lv. 40 / 70 along the evolution line (the `species` field in the game data, the
// pet manager's "family"). Every pet of a line ends as the same final form, so at full
// potential two pets of one line differ only in what they were born with: the H / A / D stat
// bonuses and the passives. Level, current form and abilities converge and are left out.
//
// Pet A is BETTER than pet B (B is "worse") when, at that potential, A is at least as good on
// every point and strictly better on at least one:
//   - H / A / D bonus %: A >= B on each (rounded to whole %, like the duplicate fingerprint)
//   - every positive passive B has: A has the same passive at the same or a higher tier
//     (two of the same passive add up, like in the game). Extra positive passives on A only
//     count in A's favour; a passive B has and A lacks makes them not comparable.
//   - Hunger (raises food use, a downside): A's Hunger tier <= B's (none = 0).
// Equal on everything = exact duplicate, which the manager already marks; never "worse".

const STATS = [['health', 'Health'], ['attack', 'Attack'], ['defense', 'Defense']];

export function isHungerPassive(name) {
    return /hunger/i.test(name || '');
}

// Passive key without its tier: "Loot Find 3" / {name:"Loot Find", level:3} -> "loot find".
function passiveKey(name) {
    return String(name || '').replace(/\s+\d+$/, '').trim().toLowerCase();
}

// {health, attack, defense, passives: {key: tierSum}, labels: {key: name}, hunger} or null
// when the pet's H / A / D aren't known yet.
export function petQuality(stats) {
    if (!stats || stats.health == null || stats.attack == null || stats.defense == null) return null;
    const q = {
        health: Math.round(+stats.health || 0),
        attack: Math.round(+stats.attack || 0),
        defense: Math.round(+stats.defense || 0),
        passives: {},
        labels: {},
        hunger: 0,
    };
    for (const p of Array.isArray(stats.passives) ? stats.passives : []) {
        if (!p?.name) continue;
        const m = String(p.name).match(/^(.*?)\s+(\d+)$/);
        const tier = +(p.level ?? (m ? m[2] : 0)) || 0;
        const name = (m && p.level == null ? m[1] : p.name).trim();
        if (isHungerPassive(name)) { q.hunger += tier; continue; }
        const key = passiveKey(name);
        q.passives[key] = (q.passives[key] || 0) + tier;
        q.labels[key] = name;
    }
    return q;
}

// Does quality `a` dominate `b`? Returns {better: true, reasons: [...]} when a is at least as
// good on everything and strictly better somewhere, else {better: false}. Reasons are short
// human strings ("Health 92% vs 80%") for the tooltip.
export function dominates(a, b) {
    if (!a || !b) return { better: false };
    const reasons = [];
    for (const [k, label] of STATS) {
        if (a[k] < b[k]) return { better: false };
        if (a[k] > b[k]) reasons.push(`${label} ${a[k]}% vs ${b[k]}%`);
    }
    for (const [key, tier] of Object.entries(b.passives)) {
        const at = a.passives[key] || 0;
        if (at < tier) return { better: false };
        if (at > tier) reasons.push(`${a.labels[key] || key} ${at} vs ${tier}`);
    }
    for (const [key, tier] of Object.entries(a.passives)) {
        if (tier > 0 && !(key in b.passives)) reasons.push(`+${a.labels[key] || key} ${tier}`);
    }
    if (a.hunger > b.hunger) return { better: false };
    if (a.hunger < b.hunger) reasons.push(a.hunger ? `Hunger ${a.hunger} vs ${b.hunger}` : `no Hunger (vs ${b.hunger})`);
    return reasons.length ? { better: true, reasons } : { better: false };
}

// For every pet with known stats, the best owned pet of the same evolution line that beats
// it. `pets` are {key, family, stats, ...}; returns Map(key -> {better, reasons}). When
// several pets beat one, the strongest (highest H+A+D, then most passive tiers, then
// higher level) is named. Only pets in `markable(pet)` get an entry; any pet may be the
// better one.
export function findWorsePets(pets, { markable = () => true } = {}) {
    const byFamily = new Map();
    for (const p of pets || []) {
        const q = petQuality(p?.stats);
        if (!q || !p.family) continue;
        if (!byFamily.has(p.family)) byFamily.set(p.family, []);
        byFamily.get(p.family).push({ pet: p, q });
    }
    const out = new Map();
    const strength = ({ pet, q }) => [
        q.health + q.attack + q.defense,
        Object.values(q.passives).reduce((s, t) => s + t, 0) - q.hunger,
        +pet.level || 0,
    ];
    const stronger = (x, y) => {
        const a = strength(x), b = strength(y);
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
        return false;
    };
    for (const group of byFamily.values()) {
        if (group.length < 2) continue;
        for (const target of group) {
            if (!markable(target.pet)) continue;
            let best = null;
            for (const other of group) {
                if (other === target) continue;
                const d = dominates(other.q, target.q);
                if (!d.better) continue;
                if (!best || stronger(other, best.entry)) best = { entry: other, reasons: d.reasons };
            }
            if (best) out.set(target.pet.key, { better: best.entry.pet, reasons: best.reasons });
        }
    }
    return out;
}

// Tooltip text for a worse pet: "Worse than Deowl34 (Lv. 50) — Health 92% vs 80%, Loot Find 3 vs 2".
export function worseTooltip(pet, info) {
    const b = info.better;
    const where = b.location === 'team' ? ', team' : b.location === 'ranch' ? ', ranch' : '';
    const lv = b.level != null ? ` (Lv. ${b.level}${where})` : '';
    const reasons = info.reasons.length ? ` — ${info.reasons.join(', ')}` : '';
    const note = (+pet.level || 0) > (+b.level || 0)
        ? ` · compared at full potential: this pet is Lv. ${pet.level}, the better one Lv. ${b.level}`
        : '';
    return `Worse than ${b.name || 'another pet'}${lv}${reasons}${note}`;
}
