const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

let GEAR_SLOTS, listGear, swapGear, withOffhand, items, Player;
const base = () => ({
    hrid: "player3", staminaLevel: 145, intelligenceLevel: 145, attackLevel: 145, meleeLevel: 145,
    defenseLevel: 145, rangedLevel: 145, magicLevel: 145, equipment: {}, abilities: [], food: [], drinks: [],
    slottedTalismans: [], guildBuffs: { "/guild_buffs/force_combat": 6 }, houseRooms: {}, achievements: {},
});
const id = slot => "/equipment_types/" + slot;
const item = (name, enhancementLevel = 0) => ({ hrid: "/items/" + name, enhancementLevel });
const find = (list, name) => list.find(c => c.hrid === "/items/" + name);

before(async () => {
    ({ GEAR_SLOTS, listGear, swapGear, withOffhand } = await import("../js/gear-candidates.js"));
    const ui = fs.readFileSync(path.join(__dirname, "..", "bundle.js"), "utf8");
    const modules = vm.runInNewContext(ui.slice(0, ui.indexOf("/* webpack/runtime/publicPath */")) +
        "return __webpack_require__;})()", { structuredClone });
    items = modules("./src/combatsimulator/data/itemDetailMap.json");
    Player = modules("./src/combatsimulator/player.js").default;
});

test("all supported combat gear, including empty slots, round-trips through the simulator DTO", () => {
    const player = base();
    const plans = listGear(player, items);
    assert.equal(new Set(plans.map(p => p.key)).size, plans.length);
    assert.deepEqual(new Set(plans.slice(0, GEAR_SLOTS.length).map(p => p.slot)), new Set(GEAR_SLOTS));
    assert(!find(plans, "explorers_hat") && !find(plans, "expert_task_badge"));
    assert.equal(plans.length, Object.values(items).filter(i => {
        const d = i.equipmentDetail;
        return d && d.type !== id("trinket") && Object.keys(d.combatStats).length;
    }).length);
    for (const candidate of plans) {
        assert.equal(candidate.enhancementLevel, 0);
        assert.equal(candidate.changes.length, 1);
        assert.equal(candidate.changes[0].before, null);
        const copy = swapGear(player, candidate, items);
        const restored = Player.createFromDTO(copy);
        restored.updateCombatDetails();
        assert(Number.isFinite(restored.combatDetails.maxHitpoints), candidate.key);
        assert.equal(restored.equipment[id(candidate.changes[0].slot)].hrid, candidate.hrid);
    }
    assert.deepEqual(player, base());
});

test("same weapon family, element priority and implicit removals are reflected in the plan", () => {
    const player = base();
    player.equipment[id("main_hand")] = item("arcane_water_staff", 15);
    player.equipment[id("off_hand")] = item("bishops_codex", 11);
    const original = structuredClone(player);
    const plans = listGear(player, items, { slot: "weapon" });
    assert.equal(plans[0].hrid, "/items/rippling_trident_refined");
    assert(!find(plans, "cursed_bow"));
    assert(find(plans, "blazing_trident"));
    const bow = find(listGear(player, items, { style: "all" }), "cursed_bow");
    assert.deepEqual(bow.changes, [
        { slot: "two_hand", before: null, after: item("cursed_bow", 15) },
        { slot: "main_hand", before: item("arcane_water_staff", 15), after: null },
        { slot: "off_hand", before: item("bishops_codex", 11), after: null },
    ]);
    const next = swapGear(player, bow, items);
    assert.equal(next.equipment[id("main_hand")], null);
    assert.equal(next.equipment[id("off_hand")], null);
    assert.deepEqual(next.equipment[id("two_hand")], item("cursed_bow", 15));
    assert.deepEqual(listGear(next, items, { slot: "off_hand" }), []);
    const crossbow = find(listGear(next, items), "sundering_crossbow");
    const again = swapGear(next, crossbow, items);
    assert.equal(again.equipment[id("two_hand")], null);
    assert.deepEqual(again.equipment[id("main_hand")], item("sundering_crossbow", 15));
    assert(find(listGear(again, items, { slot: "off_hand" }), "orions_shield"));
    next.guildBuffs["/guild_buffs/force_combat"] = 20;
    assert.deepEqual(player, original);
});

test("all skill requirements apply and unknown total level is not a failed combat-level check", () => {
    const player = { ...base(), attackLevel: 59 };
    assert(!find(listGear(player, items), "gobo_defender"));
    const plan = find(listGear(player, items, { wearable: false }), "gobo_defender");
    assert.equal(plan.unmet, true);
    assert.equal(plan.requirements.length, 3);
    assert.equal(plan.requirements.find(r => r.skillHrid === "/skills/attack").actual, 59);
    player.attackLevel = 60;
    assert(find(listGear(player, items), "gobo_defender"));
    assert.equal(find(listGear(player, items), "orions_belt").unknownTotal, true);
    assert.equal(find(listGear(player, items), "large_pouch").unknownTotal, false);
    player.totalLevel = 1500;
    assert.equal(find(listGear(player, items), "orions_belt").unknownTotal, false);
    assert(!find(listGear(player, items), "orions_belt_refined"));
    assert(find(listGear(player, items, { totalLevel: 1600 }), "orions_belt_refined"));
});

test("optional matched off-hand pairs replace one two-hander, merge skill checks and honor the chosen level", () => {
    const player = { ...base(), defenseLevel: 20, rangedLevel: 100 };
    player.equipment[id("two_hand")] = item("cursed_bow", 15);
    const all = listGear(player, items, { slot: "weapon" });
    const one = find(all, "sundering_crossbow");
    assert.deepEqual(withOffhand(player, items, find(all, "vampiric_bow")), []);
    assert.deepEqual(withOffhand(swapGear(player, one, items), items, one), []);
    const pairs = withOffhand(player, items, one);
    const byOffhand = (plans, name) => plans.find(c => c.changes.some(d => d.after?.hrid === "/items/" + name));
    assert.equal(new Set([...pairs, one].map(c => c.key)).size, pairs.length + 1);
    const pair = byOffhand(pairs, "orions_shield");
    assert.equal(pair.hrid, one.hrid);
    assert.equal(pair.slot, "weapon");
    assert.equal(pair.unmet, false);
    assert.equal(pair.requirements.length, 1);
    assert.deepEqual(pair.changes, [
        { slot: "main_hand", before: null, after: item("sundering_crossbow", 15) },
        { slot: "two_hand", before: item("cursed_bow", 15), after: null },
        { slot: "off_hand", before: null, after: item("orions_shield", 15) },
    ]);
    assert.equal(one.changes.length, 2);
    assert.deepEqual(swapGear(player, pair, items).equipment, {
        [id("main_hand")]: item("sundering_crossbow", 15),
        [id("two_hand")]: null,
        [id("off_hand")]: item("orions_shield", 15),
    });
    assert(!byOffhand(pairs, "orions_shield_refined"));
    const options = { level: 12, wearable: false };
    const main = find(listGear(player, items, options), "sundering_crossbow");
    const unrestricted = withOffhand(player, items, main, options);
    const refined = byOffhand(unrestricted, "orions_shield_refined");
    assert.equal(refined.unmet, true);
    assert.equal(refined.requirements.length, 1);
    assert.equal(refined.requirements[0].level, 110);
    assert.deepEqual(refined.changes.filter(c => c.after).map(c => c.after.enhancementLevel), [12, 12]);
    assert.equal(byOffhand(unrestricted, "knights_aegis").requirements.length, 2);
});

test("same-level replacements, explicit targets and optional +1 never add duplicates or +21", () => {
    const player = base();
    player.equipment[id("head")] = item("magicians_hat", 19);
    const options = { slot: "head" };
    const list = listGear(player, items, options);
    assert.equal(find(list, "magicians_hat_refined").enhancementLevel, 19);
    assert.equal(find(list, "magicians_hat").enhancementLevel, 20);
    assert(!find(listGear(player, items, { ...options, includeEnhance: false }), "magicians_hat"));
    assert.equal(listGear(player, items, { ...options, level: 20 }).filter(c => c.kind === "enhance").length, 1);
    player.equipment[id("head")].enhancementLevel = 20;
    assert(!find(listGear(player, items, options), "magicians_hat"));
    assert.equal(find(listGear(player, items, { ...options, level: 0 }), "magicians_hat_refined").enhancementLevel, 0);
    for (const level of [-1, 21, 1.5, NaN]) {
        assert.throws(() => listGear(player, items, { level }), RangeError);
    }
});

test("shrinking capacity preserves slot positions and never edits the original supplies or talismans", () => {
    const player = base();
    player.equipment[id("belt")] = item("orions_belt");
    player.equipment[id("pouch")] = item("giant_pouch");
    player.slottedTalismans = [2, 3].map(slotIndex => ({ slotIndex, modifiers: [] }));
    player.food = [null, item("apple"), item("pear")];
    player.drinks = [item("coffee"), null, item("lucky_coffee")];
    const original = structuredClone(player);
    const list = listGear(player, items);
    const belt = find(list, "dragon_belt");
    assert.equal(belt.inactive.talismans, 1);
    assert.deepEqual(swapGear(player, belt, items).slottedTalismans, [{ slotIndex: 2, modifiers: [] }]);
    const pouch = find(list, "small_pouch");
    assert.deepEqual(pouch.inactive, { talismans: 0, food: 1, drinks: 1 });
    const safe = listGear(player, items, {keepSupplies:true});
    assert.ok(safe.length && safe.every(c => !c.inactive.food && !c.inactive.drinks));
    assert.deepEqual(pouch.capacity, {food:2,drinks:1});
    const next = swapGear(player, pouch, items);
    assert.deepEqual(next.food, [null, item("apple"), null]);
    assert.deepEqual(next.drinks, [item("coffee"), null, null]);
    assert.deepEqual(next.slottedTalismans, player.slottedTalismans);
    assert.deepEqual(player, original);
});

test("a larger pouch unlocks configured slots without enabling them for unrelated changes", () => {
    const player = base();
    player.equipment[id("pouch")] = item("small_pouch");
    player.food = [item("apple"), null, null];
    player.drinks = [item("coffee"), null, null];
    player.configuredFood = [item("apple"), null, item("pear")];
    player.configuredDrinks = [item("coffee"), item("lucky_coffee"), item("critical_coffee")];
    const original = structuredClone(player);
    const list = listGear(player, items);
    const partial = swapGear(player, find(list, "large_pouch"), items);
    assert.deepEqual(partial.food, player.configuredFood);
    assert.deepEqual(partial.drinks, [item("coffee"), item("lucky_coffee"), null]);
    const full = swapGear(player, find(list, "giant_pouch"), items);
    assert.deepEqual(full.food, player.configuredFood);
    assert.deepEqual(full.drinks, player.configuredDrinks);
    const unrelated = swapGear(player, find(list, "magicians_hat"), items);
    assert.deepEqual(unrelated.food, player.food);
    assert.deepEqual(unrelated.drinks, player.drinks);
    assert.deepEqual(player, original);
});
