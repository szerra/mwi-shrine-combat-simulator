const LIMIT = 32;
const COMBAT = "/action_types/combat";

// Instant and sustained recovery can complement one another. Coffee tiers
// share a buff condition, so never spend two slots on the same effect.
function family(item) {
    const d = item.consumableDetail;
    if (item.categoryHrid === "/item_categories/food") {
        const pool = d.hitpointRestore > 0 ? "hp" : "mp";
        return pool + (d.recoveryDuration > 0 ? "Regen" : "");
    }
    return d.defaultCombatTriggers[0].conditionHrid.split("/").pop().replace(/_coffee$/, "");
}

function signature(list) {
    // The worker ignores runtime fields such as lastUsed and expectedStrength.
    return JSON.stringify(list.map(v => v && [v.hrid, v.triggers.map(t =>
        [t.dependencyHrid, t.conditionHrid, t.comparatorHrid, Number(t.value ?? 0)])]));
}

function adjustedTriggers(item, strategy, details) {
    const triggers = structuredClone(item.consumableDetail.defaultCombatTriggers);
    for (const trigger of triggers) {
        const hp = trigger.conditionHrid.endsWith("/missing_hp");
        if (!hp && !trigger.conditionHrid.endsWith("/missing_mp")) continue;
        const max = (hp ? details.maxHitpoints : details.maxManapoints) || trigger.value * 2;
        // Brand new items can also have thresholds above a low-level player's
        // entire HP/MP pool. Leave reachable defaults and custom rules intact.
        if (strategy === "early") trigger.value *= 0.6;
        else if (strategy === "late") trigger.value = Math.max(trigger.value, max * (hp ? 0.45 : 0.60));
        else if (trigger.value < max) continue;
        trigger.value = Math.max(1, Math.round(Math.min(max * 0.8, trigger.value)));
    }
    if (strategy === "crowd" || strategy === "boss") {
        const boss = strategy === "boss";
        triggers.push({
            dependencyHrid: "/combat_trigger_dependencies/" + (boss ? "targeted_enemy" : "all_enemies"),
            conditionHrid: "/combat_trigger_conditions/" + (boss ? "boss_status" : "number_of_active_units"),
            comparatorHrid: "/combat_trigger_comparators/" + (boss ? "is_active" : "greater_than_equal"),
            value: boss ? 0 : 2,
        });
    }
    return triggers;
}

function foodSets() {
    return [
        ["hpRegen", "hp", "mpRegen"], ["hp", "mpRegen", "mp"],
        ["hpRegen", "mp", "hp"], ["mpRegen", "hpRegen", "mp"],
        ["mp", "hp", "hpRegen"], ["hpRegen", "mpRegen", "hp"],
        ["mpRegen", "mp", "hp"], ["hp", "hpRegen", "mp"],
    ];
}

function coffeeSets(style) {
    const speed = style === "magic" ? "channeling" : "swiftness";
    return [
        [style, "attack", "critical"], [style, "critical", speed],
        [style, "attack", "lucky"], [style, "wisdom", "lucky"],
        ["stamina", "defense", style], ["intelligence", style, "channeling"],
        ["lucky", "critical", style], ["wisdom", style, "attack"],
        ["dragon_scale", "stamina", style], ["attack", "critical", speed],
        ["critical", "attack", "channeling"], ["defense", style, "attack"],
        ["channeling", style, "attack"], ["swiftness", style, "attack"],
    ];
}

export function supplyTrials(player, { items, makeConsumable, combatDetails }, kind) {
    if (kind !== "food" && kind !== "coffee") throw new RangeError("Unknown supply group");
    const food = kind === "food";
    const field = food ? "food" : "drinks";
    const details = combatDetails(player);
    const stats = details.combatStats;
    const count = Math.min(3, stats[food ? "foodSlots" : "drinkSlots"] ?? 1);
    if (!(count > 0)) return [];
    const active = Array.from({ length: 3 }, (_, i) => i < count ? player[field]?.[i] ?? null : null);
    const current = active.map(v => v?.hrid ?? null);
    const held = new Map(active.filter(Boolean).map(v => [v.hrid, v]));
    // A greyed-out slot may share its triggerMap entry with an active item.
    const reserved = new Set((player[food ? "configuredFood" : "configuredDrinks"] ?? [])
        .slice(count).filter(Boolean).map(v => v.hrid));
    const seen = new Set([signature(active)]);
    const trials = [];
    const styleHrid = stats.combatStyleHrid?.split("/").pop();
    const style = ["magic", "ranged"].includes(styleHrid) ? styleHrid : "melee";
    const category = "/item_categories/" + (food ? "food" : "drink");
    const groups = new Map();
    for (const value of Object.values(items)) {
        if (value.categoryHrid !== category || !value.consumableDetail?.usableInActionTypeMap?.[COMBAT]) continue;
        const group = family(value);
        if (!food && ["magic", "melee", "ranged"].includes(group) && group !== style) continue;
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(value);
    }
    for (const list of groups.values()) list.sort((a, b) => b.itemLevel - a.itemLevel);

    function offer(ids, strategy = "swap", focus = null) {
        if (trials.length >= LIMIT || current.some((id, i) => id && !ids[i])) return;
        const chosen = ids.filter(Boolean);
        if (chosen.some(id => !items[id]?.consumableDetail || reserved.has(id))) return;
        if (new Set(chosen.map(id => family(items[id]))).size !== chosen.length) return;
        const setup = [null, null, null];
        for (let i = 0; i < count; i++) {
            const id = ids[i];
            if (!id) continue;
            const existing = held.get(id);
            const keep = strategy === "swap" || (focus !== null && focus !== i);
            const rules = keep && existing
                ? structuredClone(existing.triggers) : adjustedTriggers(items[id], strategy, details);
            setup[i] = makeConsumable(id, rules);
        }
        const key = signature(setup);
        if (seen.has(key)) return;
        seen.add(key);
        // A boss-only or crowd-only condition can otherwise simulate turning
        // coffee off on maps that never have that kind of encounter.
        const requiresUse = !food && (strategy === "boss" || strategy === "crowd")
            ? setup.filter((v, i) => v && (focus === null || focus === i)).map(v => v.hrid) : [];
        trials.push({
            key: [kind, strategy, focus ?? "all", ...setup.map(v => v?.hrid ?? "-")].join(":"),
            kind, slot: kind, strategy, changes: [], requirements: [], inactive: {},
            setup: { [field]: setup }, requiresUse,
        });
    }

    // Consumables have item levels, not hard skill requirements. Include
    // level-matched and lower-tier alternatives alongside endgame supplies.
    const level = player.combatLevel ?? Math.max(player.staminaLevel ?? 1, player.intelligenceLevel ?? 1);
    const choices = food ? foodSets() : coffeeSets(style);
    function plan(roles, tier) {
        const list = roles.slice(0, count).map(role => {
            const versions = groups.get(role);
            if (!versions) return null;
            if (tier === "matched") return versions.find(v => v.itemLevel <= level) ?? versions.at(-1);
            return versions[tier] ?? versions.at(-1);
        });
        if (list.some(v => !v)) return;
        // Do not offer a mere reshuffle of the existing supplies. Keep every
        // retained effect in place and only use spare positions for new ones.
        const placed = current.slice(0, count).map(id => {
            if (!id || !items[id]?.consumableDetail) return null;
            const index = list.findIndex(v => family(v) === family(items[id]));
            return index < 0 ? null : list.splice(index, 1)[0].hrid;
        });
        return placed.map(id => id ?? list.shift().hrid);
    }
    const variants = food ? ["early", "late"] : ["crowd", "boss"];
    const main = plan(choices[0], 0);
    if (main) offer(main);
    offer(current, "default");
    if (held.size) for (const strategy of variants) offer(current, strategy);
    // Reserve room for a one-slot replacement before full sets fill the limit.
    const alternatives = new Set(choices.flat().map(role => groups.get(role)?.[0].hrid).filter(Boolean));
    for (let i = 0; i < count; i++) {
        if (!current[i]) continue;
        const before = trials.length;
        for (const id of alternatives) {
            if (current[i] === id) continue;
            const ids = current.slice();
            ids[i] = id;
            offer(ids);
            if (trials.length > before) break;
        }
    }
    for (const roles of choices) {
        const ids = plan(roles, 0);
        if (ids) offer(ids);
    }
    // Let one slot change timing without imposing that rule on all the others.
    if (held.size > 1) {
        for (let i = 0; i < count; i++) {
            if (current[i]) for (const strategy of [...variants, "default"]) offer(current, strategy, i);
        }
    }
    for (const roles of choices.slice(0, 2)) {
        const ids = plan(roles, 0);
        if (ids) for (const strategy of variants) offer(ids, strategy);
    }
    for (const tier of ["matched", 1, 2]) {
        for (const roles of choices.slice(0, 3)) {
            const ids = plan(roles, tier);
            if (ids) offer(ids);
        }
    }
    // Single-slot trials isolate a substitution without rewriting the other
    // slots or their user-defined triggers.
    if (held.size) {
        for (let i = 0; i < count; i++) {
            const existing = items[current[i]];
            if (!existing?.consumableDetail) continue;
            const lowerTier = groups.get(family(existing))?.find(v => v.itemLevel < existing.itemLevel);
            if (lowerTier) {
                const ids = current.slice();
                ids[i] = lowerTier.hrid;
                offer(ids);
            }
        }
        for (const id of alternatives) {
            for (let i = 0; i < count; i++) {
                if (current[i] === id) continue;
                const ids = current.slice();
                ids[i] = id;
                offer(ids);
            }
        }
    }
    return trials;
}
