const { before, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

let supplyTrials, items, Consumable, Player, data, dependencies, conditions, comparators;
before(async () => {
    ({ supplyTrials } = await import("../js/supply-candidates.js"));
    const ui = fs.readFileSync(path.join(__dirname, "..", "bundle.js"), "utf8");
    const load = vm.runInNewContext(ui.slice(0, ui.indexOf("/* webpack/runtime/publicPath */")) +
        "return __webpack_require__;})()", { structuredClone });
    items = load("./src/combatsimulator/data/itemDetailMap.json");
    dependencies = load("./src/combatsimulator/data/combatTriggerDependencyDetailMap.json");
    conditions = load("./src/combatsimulator/data/combatTriggerConditionDetailMap.json");
    comparators = load("./src/combatsimulator/data/combatTriggerComparatorDetailMap.json");
    Consumable = load("./src/combatsimulator/consumable.js").default;
    Player = load("./src/combatsimulator/player.js").default;
    data = {
        items, makeConsumable: (id, rules) => new Consumable(id, rules),
        combatDetails: player => restore(player).combatDetails,
    };
});

function restore(dto) {
    const result = Player.createFromDTO(structuredClone(dto));
    result.generatePermanentBuffs();
    result.reset();
    return result;
}
const supplied = (...names) => names.map(name => name ? structuredClone(new Consumable("/items/" + name)) : null);
const gear = name => ({ hrid: "/items/" + name, enhancementLevel: 0 });
function player() {
    return {
        hrid: "player2", staminaLevel: 120, intelligenceLevel: 120, attackLevel: 120, magicLevel: 120,
        rangedLevel: 120, meleeLevel: 120, defenseLevel: 120, combatLevel: 120,
        equipment: { "/equipment_types/main_hand": gear("arcane_water_staff"), "/equipment_types/pouch": gear("giant_pouch") },
        food: supplied("spaceberry_donut", "spaceberry_cake", "star_fruit_yogurt"),
        drinks: supplied("ultra_attack_coffee", "critical_coffee", "ultra_magic_coffee"),
        abilities: [], houseRooms: {}, achievements: {}, guildBuffs: {},
    };
}

test("bounded, reproducible trials use real combat DTOs and never change the party or the other supply group", () => {
    const p = player(), copy = structuredClone(p);
    for (const kind of ["food", "coffee"]) {
        const field = kind === "food" ? "food" : "drinks";
        const trials = supplyTrials(p, data, kind);
        assert.ok(trials.length >= 20 && trials.length <= 35);
        assert.equal(new Set(trials.map(c => c.key)).size, trials.length);
        assert.deepEqual(trials.map(c => c.key), supplyTrials(p, data, kind).map(c => c.key));
        assert.ok(trials.every(c => c.strategy !== "off" && c.setup[field].every(v => v?.hrid)));
        for (const c of trials) {
            assert.deepEqual(c.changes, []);
            assert.deepEqual(Object.keys(c.setup), [field]);
            assert.equal(c.slot, kind);
            assert.equal(c.setup[field].length, 3);
            const restored = restore({ ...p, ...c.setup });
            const seen = new Set();
            for (const item of restored[field].filter(Boolean)) {
                assert.ok(items[item.hrid].consumableDetail.usableInActionTypeMap["/action_types/combat"]);
                const group = kind === "food"
                    ? [!!item.hitpointRestore, !!item.recoveryDuration].join("/")
                    : items[item.hrid].consumableDetail.defaultCombatTriggers[0].conditionHrid;
                assert.ok(!seen.has(group), c.key);
                seen.add(group);
                assert.equal(typeof item.shouldTrigger(0, restored, null, [restored], []), "boolean");
            }
        }
    }
    assert.deepEqual(p, copy);
});

test("every occupied position survives sparse loadouts, including a gap before the last slot", () => {
    for (const kind of ["food", "coffee"]) {
        const field = kind === "food" ? "food" : "drinks";
        for (let mask = 1; mask < 8; mask++) {
            const p = player();
            p[field] = p[field].map((v,i) => mask & (1 << i) ? v : null);
            const trials = supplyTrials(p,data,kind);
            assert.ok(trials.length);
            for (const c of trials) {
                assert.ok(p[field].every((v, i) => !v || c.setup[field][i]?.hrid), c.key);
            }
        }
    }
});

test("starter characters can reach new default food thresholds while alive", () => {
    const p = player();
    p.staminaLevel = p.intelligenceLevel = 1;
    p.food.fill(null);
    const trials = supplyTrials(p,data,"food");
    assert.ok(trials.some(c => c.strategy === "swap"));
    for (const c of trials) {
        const restored = restore({ ...p, ...c.setup });
        const d = restored.combatDetails;
        d.currentHitpoints = 1;
        d.currentManapoints = 0;
        for (const item of restored.food.filter(Boolean)) {
            assert.ok(item.shouldTrigger(0, restored, null, [restored], []), item.hrid);
        }
    }
});

test("pouch limits, empty active slots, and disabled profile slots stay distinct", () => {
    const p = player();
    p.equipment["/equipment_types/pouch"] = gear("small_pouch");
    p.configuredFood = p.food;
    p.configuredDrinks = p.drinks;
    p.food = [null, null, null];
    p.drinks = [null, null, null];
    const foods = supplyTrials(p, data, "food"), drinks = supplyTrials(p, data, "coffee");
    assert.ok(foods.some(c => c.setup.food[1]));
    assert.ok(foods.every(c => !c.setup.food[2] && c.setup.food[0]));
    assert.ok(drinks.length && drinks.every(c => c.setup.drinks[0] && !c.setup.drinks[1] && !c.setup.drinks[2]));
    assert.ok(foods.every(c => !c.setup.food.some(x => x?.hrid === p.configuredFood[2].hrid)));
    assert.ok(drinks.every(c => !p.configuredDrinks.slice(1).some(x => x.hrid === c.setup.drinks[0].hrid)));
    const none = { ...data, combatDetails: () => ({ combatStats: { foodSlots: 0 } }) };
    assert.deepEqual(supplyTrials(p, none, "food"), []);
});

test("coffee sets match the weapon, include starter tiers and leave other styles out of new builds", () => {
    const p = player();
    p.drinks = [null, null, null];
    p.combatLevel = 22;
    for (const style of ["magic", "ranged", "melee"]) {
        const drinks = supplyTrials(p, data, "coffee").flatMap(c => c.setup.drinks).filter(Boolean).map(d => d.hrid);
        assert.ok(drinks.includes("/items/" + style + "_coffee"));
        assert.ok(drinks.includes("/items/ultra_" + style + "_coffee"));
        for (const other of ["magic", "ranged", "melee"].filter(x => x !== style)) {
            assert.ok(drinks.every(id => !id.endsWith(other + "_coffee")));
        }
        delete p.equipment["/equipment_types/main_hand"];
        p.equipment["/equipment_types/two_hand"] = gear(style === "magic" ? "cursed_bow" : "taurus_slasher");
    }
});

test("unmodified items keep custom triggers including empty lists, without sharing trigger objects", () => {
    const p = player();
    p.food[1].triggers[0].value = 417;
    p.food[2].triggers = [];
    const foods = supplyTrials(p, data, "food");
    const swap = foods.find(c => c.strategy === "swap" && c.setup.food[0]?.hrid === "/items/marsberry_donut"
        && c.setup.food[1]?.hrid === p.food[1].hrid && c.setup.food[2]?.hrid === p.food[2].hrid);
    assert.equal(swap.setup.food[1].triggers[0].value, 417);
    assert.deepEqual(swap.setup.food[2].triggers, []);
    assert.equal(foods.find(c => c.strategy === "default").setup.food[1].triggers[0].value, 350);
    swap.setup.food[1].triggers[0].value = 1;
    assert.equal(p.food[1].triggers[0].value, 417);
});

test("early and late HP/MP plans fire at the indicated absolute missing amount, including one-slot adjustments", () => {
    const p = player();
    const foods = supplyTrials(p, data, "food");
    const early = foods.find(c => c.strategy === "early");
    const late = foods.find(c => c.strategy === "late");
    const restored = restore({ ...p, ...early.setup });
    for (const [i, pool] of [[0, "Hitpoints"], [2, "Manapoints"]]) {
        const item = restored.food[i], threshold = item.triggers[0].value;
        assert.equal(threshold, Math.round(p.food[i].triggers[0].value * 0.6));
        assert.ok(late.setup.food[i].triggers[0].value > p.food[i].triggers[0].value);
        const d = restored.combatDetails;
        d["current" + pool] = d["max" + pool] - threshold + 1;
        assert.equal(item.shouldTrigger(0, restored, null, [restored], []), false);
        d["current" + pool]--;
        assert.equal(item.shouldTrigger(0, restored, null, [restored], []), true);
    }
    assert.ok(foods.some(c => c.strategy === "early" && c.setup.food[0].triggers[0].value === 280
        && c.setup.food[1].triggers[0].value === 350 && c.setup.food[2].triggers[0].value === 210));
});

test("even full loadouts include individual swaps that retain both other items and their conditions", () => {
    const p = player();
    for (const [kind,key] of [["food","food"], ["coffee","drinks"]]) {
        p[key].forEach(item => {item.triggers = [];});
        const trials = supplyTrials(p,data,kind);
        for (const [i,item] of p[key].entries()) {
            assert.ok(trials.some(t => t.strategy === "swap" && t.setup[key][i].hrid !== item.hrid &&
                t.setup[key].every((v,j) => j === i || (v.hrid === p[key][j].hrid && !v.triggers.length))));
        }
    }
});

test("individual coffee conditions leave the other two custom triggers intact", () => {
    const p = player();
    p.drinks[1].triggers = [];
    const trials = supplyTrials(p, data, "coffee");
    for (const strategy of ["crowd", "boss"]) {
        for (const [i, item] of p.drinks.entries()) {
            const c = trials.find(t => t.strategy === strategy && t.requiresUse.length === 1 && t.requiresUse[0] === item.hrid);
            assert.ok(c);
            c.setup.drinks.forEach((v,j) => {
                assert.equal(v.hrid, p.drinks[j].hrid);
                if (i !== j) assert.deepEqual(structuredClone(v.triggers),p.drinks[j].triggers);
                else assert.equal(v.triggers.length,2);
            });
        }
    }
});

test("every combat coffee can express crowd and target-boss rules in the consumable trigger editor", () => {
    const coffees = Object.values(items).filter(item => item.categoryHrid === "/item_categories/drink"
        && item.consumableDetail?.usableInActionTypeMap?.["/action_types/combat"]);
    assert.ok(coffees.length > 0);
    for (const item of coffees) {
        const p = player();
        p.drinks = [new Consumable(item.hrid), null, null];
        const trials = supplyTrials(p, data, "coffee");
        for (const strategy of ["crowd", "boss"]) {
            const trial = trials.find(c => c.strategy === strategy && c.setup.drinks[0]?.hrid === item.hrid);
            assert.ok(trial, item.hrid);
            const rules = trial.setup.drinks[0].triggers;
            assert.ok(rules.length <= 4);
            assert.deepEqual(structuredClone(rules.slice(0,-1)), structuredClone(item.consumableDetail.defaultCombatTriggers));
            for (const rule of rules) {
                const target = dependencies[rule.dependencyHrid];
                const condition = conditions[rule.conditionHrid];
                assert.ok((target.isSingleTarget && condition.isSingleTarget) ||
                    (target.isMultiTarget && condition.isMultiTarget));
                assert.ok(condition.allowedComparatorHrids.includes(rule.comparatorHrid));
                if (comparators[rule.comparatorHrid].allowValue) assert.ok(Number.isInteger(rule.value));
            }
        }
    }
});

test("coffee thresholds require a living crowd or a targeted boss and still guard active buffs", () => {
    const p = player(), source = restore(p);
    const trials = supplyTrials(p, data, "coffee");
    const first = strategy => restore({ ...p, ...trials.find(c => c.strategy === strategy).setup }).drinks[0];
    const crowd = first("crowd"), boss = first("boss");
    const target = { isBoss: false, combatDetails: { currentHitpoints: 2 } };
    const other = { isBoss: true, combatDetails: { currentHitpoints: 0 } };
    const trigger = item => item.shouldTrigger(0, source, target, [source], [target, other]);
    assert.equal(trigger(crowd), false);
    other.combatDetails.currentHitpoints++;
    assert.equal(trigger(crowd), true);
    assert.equal(trigger(boss), false, "a living boss outside the current target must not trigger coffee");
    target.isBoss = true;
    assert.equal(trigger(boss), true);
    source.addBuff(crowd.buffs[0], 0);
    assert.equal(trigger(crowd), false);
    assert.equal(trigger(boss), false);
});
