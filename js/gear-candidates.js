// The form has one weapon selector, while a worker DTO has two mutually
// exclusive weapon locations. Keep both names in every proposed change.
export const GEAR_SLOTS = Object.freeze([
    "head", "neck", "earrings", "body", "legs", "feet", "hands", "ring",
    "weapon", "off_hand", "pouch", "back", "belt", "charm",
]);
const priority = ["weapon", "off_hand", "body", "legs", "head", "hands", "feet",
    "back", "neck", "ring", "earrings", "belt", "pouch", "charm"];
const combatSkills = ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"];
const prefix = "/equipment_types/";
const isWeapon = slot => slot === "main_hand" || slot === "two_hand";
const equipped = (player, slot) => player.equipment?.[prefix + slot];
const gear = item => item?.hrid ? { hrid: item.hrid, enhancementLevel: Number(item.enhancementLevel ?? 0) } : null;
const validLevel = n => Number.isInteger(n) && n >= 0 && n <= 20;

function family(stats) {
    const style = stats?.combatStyleHrids?.[0];
    if (!style) return null;
    if (style === "/combat_styles/magic") return "magic";
    if (style === "/combat_styles/ranged") return "ranged";
    return "melee";
}

// Use style only to order armour and accessories. Mixed defence / damage
// pieces can be the best option, so do not silently exclude them.
function affinity(detail, style) {
    if (!style) return 0;
    const stats = detail.combatStats;
    if (family(stats)) return Number(family(stats) === style);
    const attacks = style === "melee" ? ["stab", "slash", "smash", "defensive"] : [style];
    return Number(attacks.some(key => stats[key + "Damage"] > 0 || stats[key + "Accuracy"] > 0) ||
        stats.focusTraining === "/skills/" + style);
}

function requirementsFor(player, totalLevel) {
    // Bridge snapshots contain combat levels only. Their sum is a lower
    // bound, never a substitute for the character's actual total level.
    const lowerBound = combatSkills.reduce((n, k) => n + Number(player[k + "Level"] ?? 0), 0);
    return ({ skillHrid, level }) => {
        const skill = skillHrid.slice("/skills/".length);
        let actual = Number(player[skill + "Level"] ?? 1);
        if (skill === "total_level") {
            actual = Number(totalLevel) > 0 ? Number(totalLevel) : lowerBound >= level ? lowerBound : null;
        }
        return { skillHrid, level, actual };
    };
}

function inactiveSlots(player, slot, stats) {
    // Slot numbers are significant: an empty slot 1 must not move slot 3
    // into slot 2. Food/drink bonuses are *additional* slots.
    const count = (list, extra) => (list ?? []).slice(1 + (extra ?? 0)).filter(Boolean).length;
    return {
        talismans: slot === "belt" ? (player.slottedTalismans ?? []).filter(t => t.slotIndex > (stats.talismanSlots ?? 0)).length : 0,
        food: slot === "pouch" ? count(player.food, stats.foodSlots) : 0,
        drinks: slot === "pouch" ? count(player.drinks, stats.drinkSlots) : 0,
    };
}

function changesFor(player, location, after) {
    const changes = [{ slot: location, before: gear(equipped(player, location)), after }];
    const removed = location === "two_hand" ? ["main_hand", "off_hand"] : location === "main_hand" ? ["two_hand"] : [];
    for (const slot of removed) {
        const before = gear(equipped(player, slot));
        if (before) changes.push({ slot, before, after: null });
    }
    return changes;
}

export function listGear(player, items, {
    slot = "all", style = "same", wearable = true, level = "same", includeEnhance = true,
    totalLevel = player.totalLevel, keepSupplies = false,
} = {}) {
    const target = level === "same" ? null : Number(level);
    if (target !== null && !validLevel(target)) throw new RangeError("Enhancement must be 0–20");
    const twoHand = equipped(player, "two_hand");
    const weapon = twoHand ?? equipped(player, "main_hand");
    const weaponStats = items[weapon?.hrid]?.equipmentDetail?.combatStats;
    const weaponStyle = family(weaponStats);
    const check = requirementsFor(player, totalLevel);
    const groups = new Map(priority.map(name => [name, []]));
    for (const item of Object.values(items)) {
        const detail = item.equipmentDetail;
        if (item.categoryHrid !== "/item_categories/equipment" || !detail?.type?.startsWith(prefix)) continue;
        const location = detail.type.slice(prefix.length);
        const name = isWeapon(location) ? "weapon" : location;
        if (!groups.has(name) || (slot !== "all" && slot !== name)) continue;
        if (!Object.keys(detail.combatStats ?? {}).length) continue;
        // A single off-hand swap must not turn a two-handed user into an
        // unarmed character. Changing to a one-hander first unlocks this slot.
        if (name === "off_hand" && twoHand) continue;
        if (name === "weapon" && style === "same" && weaponStyle && family(detail.combatStats) !== weaponStyle) continue;
        const requirements = (detail.levelRequirements ?? []).map(check);
        const unmet = requirements.some(r => r.actual !== null && r.actual < r.level);
        if (wearable && unmet) continue;
        const inactive = inactiveSlots(player, location, detail.combatStats);
        if (keepSupplies && (inactive.food || inactive.drinks)) continue;
        const before = gear(name === "weapon" ? weapon : equipped(player, location));
        const current = before?.enhancementLevel ?? 0;
        const sameItem = before?.hrid === item.hrid;
        const levels = new Set([target ?? current]);
        if (sameItem && includeEnhance) levels.add(current + 1);
        for (const enhancementLevel of levels) {
            if (!validLevel(enhancementLevel) || (sameItem && current === enhancementLevel)) continue;
            if (enhancementLevel > 0 && !item.enhancementCosts?.length) continue;
            const after = { hrid: item.hrid, enhancementLevel };
            groups.get(name).push({
                key: item.hrid + ":" + enhancementLevel, slot: name, ...after,
                kind: sameItem ? "enhance" : "replace", itemLevel: item.itemLevel ?? 0,
                changes: changesFor(player, location, after), requirements, unmet,
                unknownTotal: requirements.some(r => r.actual === null),
                inactive,
                ...(location === "pouch" ? { capacity: {
                    food: 1 + (detail.combatStats.foodSlots ?? 0),
                    drinks: 1 + (detail.combatStats.drinkSlots ?? 0),
                } } : {}),
            });
        }
    }
    // Interleave slots so even a short run covers the whole character. This
    // is search order only; recommendations must be ranked by worker results.
    const fit = c => affinity(items[c.hrid].equipmentDetail, weaponStyle);
    const element = weaponStats?.damageType?.split("/").pop();
    const specialization = c => {
        const stats = items[c.hrid].equipmentDetail.combatStats;
        return Number(!!weaponStats && (stats.combatStyleHrids?.[0] === weaponStats.combatStyleHrids?.[0] ||
            (weaponStyle === "magic" && stats[element + "Amplify"] > 0))) +
            Number(weaponStyle === "magic" && stats.damageType === weaponStats.damageType);
    };
    const order = (a, b) => Number(a.unmet) - Number(b.unmet) ||
        fit(b) - fit(a) || b.itemLevel - a.itemLevel ||
        Number(b.hrid.endsWith("_refined")) - Number(a.hrid.endsWith("_refined")) ||
        specialization(b) - specialization(a) ||
        b.enhancementLevel - a.enhancementLevel || a.key.localeCompare(b.key);
    const ranked = [];
    for (const group of groups.values()) {
        group.sort(order);
        // Give a +1 upgrade of the existing piece a place in the first two
        // passes, even if many higher-tier replacements exist.
        const next = group.findIndex(c => c.kind === "enhance" &&
            c.enhancementLevel === c.changes[0].before.enhancementLevel + 1);
        if (next > 1) group.splice(1, 0, ...group.splice(next, 1));
    }
    const passes = Math.max(...Array.from(groups.values(), g => g.length));
    for (let i = 0; i < passes; i++) {
        for (const group of groups.values()) if (group[i]) ranked.push(group[i]);
    }
    return ranked;
}

// Expand only a selected two-hand -> one-hand proposal. Keep the default
// single-item search small and quote both purchases against one resale.
export function withOffhand(player, items, candidate, options = {}) {
    if (!equipped(player, "two_hand") || candidate?.slot !== "weapon" ||
        candidate.changes[0]?.slot !== "main_hand" || !candidate.changes[0].after) return [];
    if (candidate.unmet && options.wearable !== false) return [];
    const main = swapGear(player, candidate, items);
    // A two-handed baseline has no off-hand level. In same-level mode
    // compare a matched pair to the original weapon.
    const level = options.level == null || options.level === "same" ? candidate.enhancementLevel : options.level;
    const alternatives = listGear(main, items, { ...options, slot: "off_hand", level });
    return alternatives.map(other => {
        const requirements = new Map();
        for (const req of [...candidate.requirements, ...other.requirements]) {
            if (!requirements.has(req.skillHrid) || requirements.get(req.skillHrid).level < req.level) {
                requirements.set(req.skillHrid, req);
            }
        }
        return {
            ...candidate, key: candidate.key + "|" + other.key,
            changes: [...candidate.changes, ...other.changes],
            requirements: [...requirements.values()],
            unmet: candidate.unmet || other.unmet,
            unknownTotal: candidate.unknownTotal || other.unknownTotal,
        };
    });
}

export function swapGear(player, candidate, items) {
    const next = structuredClone(player);
    next.equipment ??= {};
    for (const { slot, after } of candidate.changes) {
        if (after && (items[after.hrid]?.equipmentDetail?.type !== prefix + slot || !validLevel(after.enhancementLevel))) {
            throw new Error("Invalid gear change: " + slot);
        }
        next.equipment[prefix + slot] = gear(after);
        if (slot === "belt") {
            const capacity = items[after?.hrid]?.equipmentDetail?.combatStats.talismanSlots ?? 0;
            next.slottedTalismans = (next.slottedTalismans ?? []).filter(t => t.slotIndex >= 1 && t.slotIndex <= capacity);
        } else if (slot === "pouch") {
            const stats = items[after?.hrid]?.equipmentDetail?.combatStats;
            const limit = (list, extra = 0) => (list ?? []).map((v, i) => i <= extra ? v : null);
            next.food = limit(next.configuredFood ?? next.food, stats?.foodSlots);
            next.drinks = limit(next.configuredDrinks ?? next.drinks, stats?.drinkSlots);
        }
    }
    if (equipped(next, "two_hand") && (equipped(next, "main_hand") || equipped(next, "off_hand"))) {
        throw new Error("Two-handed weapons require both hands");
    }
    return next;
}
