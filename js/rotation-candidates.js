// Player abilities are worker DTOs. Reordering moves the whole ability,
// including its level and existing rules, never just the HRID.
const condition = (target, test, value, comparator = "greater_than_equal") => ({
    dependencyHrid: "/combat_trigger_dependencies/" + target,
    conditionHrid: "/combat_trigger_conditions/" + test,
    comparatorHrid: "/combat_trigger_comparators/" + comparator, value,
});
const shape = t => [t.dependencyHrid, t.conditionHrid, t.comparatorHrid].join(":");
const signature = triggers => triggers.map(t => shape(t) + ":" + t.value).sort().join(",");
const countEnemies = n => condition("all_enemies", "number_of_active_units", n);
const lowestAlly = n => condition("all_allies", "lowest_hp_percentage", n, "less_than_equal");
const selfHeal = n => condition("self", "missing_hp", n);
const mana = n => condition("self", "current_mp", n);

function role(detail) {
    const effects = detail?.abilityEffects ?? [];
    const heal = effects.find(e => e.effectType === "/ability_effect_types/heal");
    if (heal) return heal.targetType === "self" ? "self" : "ally";
    const damage = effects.find(e => e.effectType === "/ability_effect_types/damage");
    if (damage) return damage.targetType === "allEnemies" ? "area" : "attack";
    if (effects.some(e => e.effectType === "/ability_effect_types/buff")) return "buff";
    return null;
}

// Do not discard custom boss checks, debuff dependencies, combinations,
// or any other rules that aren't simple variations of a known template.
function canTune({ triggers }, defaults, type) {
    if (!triggers.length || signature(triggers) === signature(defaults)) return true;
    const matches = t => triggers.length === 1 && shape(triggers[0]) === shape(t);
    if (type === "self") return matches(selfHeal(1));
    if (type === "ally") return matches(lowestAlly(1)) || matches(condition("all_allies", "missing_hp", 1));
    if (type === "area") {
        const rest = triggers.filter(t => shape(t) !== shape(countEnemies(1)));
        return triggers.length === rest.length + 1 && (!rest.length ||
            signature(rest) === signature(defaults.filter(t => shape(t) !== shape(countEnemies(1)))));
    }
    if (type === "attack") return matches(condition("targeted_enemy", "current_hp", 1));
    return false;
}

function rulesFor(entry, mode, { hp, mp, reserve }) {
    const { ability, detail, type } = entry;
    const defaults = detail.defaultCombatTriggers;
    const rules = ability.triggers;
    if (!Array.isArray(defaults) || !canTune(ability, defaults, type)) return rules;
    if (mode === "default") return defaults;
    if (mode === "mana" || mode === "reserve") {
        // If the first eligible skill is unaffordable, the engine skips
        // subsequent skills. Check MP up front so cheaper abilities can fire.
        const attack = type === "area" || type === "attack";
        const cost = detail.manaCost;
        const keep = mode === "reserve" && attack ? reserve : 0;
        if (!(cost > 0) || cost > mp || rules.length >= 4) return rules;
        return [...rules, mana(Math.min(mp, cost + keep))];
    }
    if (mode === "early" || mode === "late") {
        const early = mode === "early";
        if (type === "self" && hp > 0) return [selfHeal(Math.max(1, Math.round(hp * (early ? 0.15 : 0.4))))];
        if (type === "ally") return [lowestAlly(early ? 90 : 60)];
    }
    if (type === "area" && (mode === "two" || mode === "three")) {
        const count = countEnemies(mode === "two" ? 2 : 3);
        if (rules.some(t => shape(t) === shape(count))) return rules.map(t => shape(t) === shape(count) ? count : t);
        if (rules.length < 4) return [...rules, count];
    }
    return rules;
}

// The worker tries all positive-cooldown skills before zero-cooldown
// attacks. Permuting across those groups only changes the displayed order.
function* permutations(entries, start = 0) {
    if (start === entries.length) {
        yield entries;
        return;
    }
    for (let i = start; i < entries.length; i++) {
        if (entries[i].hasCooldown !== entries[start].hasCooldown) continue;
        const next = entries.slice();
        [next[start], next[i]] = [next[i], next[start]];
        yield* permutations(next, start + 1);
    }
}

export function skillTrials(player, { abilities }) {
    const original = player.abilities ?? [];
    const entries = [];
    let reserve = 0;
    for (const [index, ability] of original.entries()) {
        if (!ability) continue;
        const detail = abilities[ability.hrid];
        const type = role(detail);
        if (detail?.isSpecialAbility || ["self", "ally", "buff"].includes(type)) {
            reserve = Math.max(reserve, detail.manaCost ?? 0);
        }
        if (!type || detail.isSpecialAbility || ability.isSpecialAbility || (original.length === 5 && index === 0)) continue;
        if (!Array.isArray(ability.triggers)) continue;
        entries.push({ ability, index, detail, type, hasCooldown: detail.cooldownDuration > 0 });
    }
    if (!entries.length || entries.length > 4) return [];
    const limits = {
        hp: player.combatDetails?.maxHitpoints,
        mp: player.combatDetails?.maxManapoints || Infinity,
        reserve,
    };
    const trials = [];
    const identify = list => JSON.stringify(list.map(a => a && [a.hrid, a.level, signature(a.triggers ?? [])]));
    const seen = new Set([identify(original)]);
    function add(name, list) {
        if (trials.length >= 28) return;
        const id = identify(list);
        if (seen.has(id)) return;
        seen.add(id);
        trials.push({
            key: "skill:" + name, slot: "skill", kind: "skill",
            changes: [], requirements: [], inactive: {},
            setup: { abilities: structuredClone(list) },
        });
    }
    function reorder(order) {
        const changed = original.slice();
        entries.forEach(({ index }, i) => { changed[index] = order[i].ability; });
        add("order:" + order.map(e => e.index).join("-"), changed);
    }
    function tune(mode, selected = entries) {
        const changed = original.slice();
        for (const entry of selected) {
            changed[entry.index] = { ...entry.ability, triggers: rulesFor(entry, mode, limits) };
        }
        add(mode + ":" + selected.map(e => e.index).join("-"), changed);
    }
    // Lead with distinct priorities and threshold changes for short runs.
    const rank = { self: 0, ally: 0, buff: 1, area: 2, attack: 3 };
    for (const direction of [1, -1]) {
        const groups = [false, true].map(cd => entries.filter(e => e.hasCooldown === cd)
            .sort((a, b) => direction * (rank[a.type] - rank[b.type])));
        reorder(entries.map(e => groups[Number(e.hasCooldown)].shift()));
    }
    const modes = ["mana", "two", "early", "reserve", "default", "late", "three"];
    // Leave room for every effective ordering, up to 4! - 1 alternatives.
    for (const mode of modes.slice(0, 5)) tune(mode);
    for (const order of permutations(entries)) reorder(order);
    for (const mode of modes.slice(5)) tune(mode);
    // The editor saves triggers per HRID, even when a skill appears in
    // multiple slots. A trial must remain reproducible after applying it.
    const bySkill = new Map();
    for (const entry of entries) {
        const key = entry.ability.hrid;
        if (!bySkill.has(key)) bySkill.set(key, []);
        bySkill.get(key).push(entry);
    }
    for (const mode of modes) {
        for (const group of bySkill.values()) {
            if (trials.length >= 28) return trials;
            tune(mode, group);
        }
    }
    return trials;
}
