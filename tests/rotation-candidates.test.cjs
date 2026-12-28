const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

let skillTrials, data, Ability, conditions, dependencies, worker, result;
before(async () => {
    ({ skillTrials } = await import("../js/rotation-candidates.js"));
    worker = vm.createContext({
        console, structuredClone, EventTarget, Event, CustomEvent, onmessage: null,
        location: "https://simulator.invalid/0.bundle.js",
        postMessage(message) {
            if (message.type === "simulation_error") throw message.error;
            if (message.type === "simulation_result") result = message.simResult;
        },
    });
    worker.self = worker;
    const load = name => vm.runInContext(fs.readFileSync(path.join(__dirname, "..", name), "utf8"), worker);
    worker.importScripts = url => load(new URL(url).pathname.slice(1));
    load("0.bundle.js");
    await new Promise(resolve => setImmediate(resolve));
    worker.webpackChunkmwicombatsimulator.push([["rotation-test"], {}, get => {
        Ability = get("./src/combatsimulator/ability.js").default;
        data = { abilities: get("./src/combatsimulator/data/abilityDetailMap.json") };
    }]);
    const ui = fs.readFileSync(path.join(__dirname, "..", "bundle.js"), "utf8");
    const modules = vm.runInNewContext(ui.slice(0, ui.indexOf("/* webpack/runtime/publicPath */")) +
        "return __webpack_require__;})()", { structuredClone });
    conditions = modules("./src/combatsimulator/data/combatTriggerConditionDetailMap.json");
    dependencies = modules("./src/combatsimulator/data/combatTriggerDependencyDetailMap.json");
});

const fixture = (...names) => ({
    hrid: "player1", staminaLevel: 140, intelligenceLevel: 140, attackLevel: 140, defenseLevel: 140,
    meleeLevel: 140, rangedLevel: 140, magicLevel: 140, food: [], drinks: [], debuffOnLevelGap: 0,
    equipment: { "/equipment_types/main_hand": { hrid: "/items/arcane_fire_staff", enhancementLevel: 12 } },
    combatDetails: { maxHitpoints: 1500, maxManapoints: 1500 },
    abilities: names.map((name, i) => name ? structuredClone(new Ability("/abilities/" + name, 40 + i)) : null),
});
const preset = (trials, mode) => trials.find(c => c.key.startsWith("skill:" + mode + ":")).setup.abilities;
const rotations = trials => trials.filter(c => c.key.startsWith("skill:order:"));

test("the 23 alternative rotations preserve the full individual DTOs and do not move the special slot", () => {
    const player = fixture("mystic_aura", "heal", "firestorm", "berserk", "quick_aid");
    const before = structuredClone(player);
    const trials = skillTrials(player, data);
    assert.equal(rotations(trials).length, 23);
    assert.equal(trials.length, 28);
    assert.equal(new Set(trials.map(c => c.key)).size, trials.length);
    assert.equal(new Set(trials.map(c => JSON.stringify(c.setup.abilities))).size, trials.length);
    for (const c of trials) {
        assert.equal(c.slot, "skill");
        assert.equal(c.kind, "skill");
        assert.deepEqual(c.changes, []);
        assert.deepEqual(c.setup.abilities[0], player.abilities[0]);
        assert.notDeepEqual(c.setup.abilities, player.abilities);
    }
    for (const c of rotations(trials)) {
        for (const ability of c.setup.abilities) {
            assert.deepEqual(ability, player.abilities.find(a => a.hrid === ability.hrid));
        }
    }
    trials[0].setup.abilities[0].level = 1;
    assert.deepEqual(player, before);
    assert.deepEqual(trials[1].setup.abilities[0], player.abilities[0]);
});

test("only worker-distinct priorities are simulated, preserving empty slots and cooldown groups", () => {
    assert.deepEqual(skillTrials(fixture(null, null, null, null, null), data), []);
    assert.deepEqual(skillTrials(fixture("revive", null, null, null, null), data), []);
    const trials = skillTrials(fixture(null, "heal", null, "fireball", "frost_surge"), data);
    assert.equal(rotations(trials).length, 1);
    for (const { setup } of trials) {
        assert.equal(setup.abilities[0], null);
        assert.equal(setup.abilities[2], null);
        assert.equal(setup.abilities[3].hrid, "/abilities/fireball");
    }
    const two = fixture("critical_aura", "fireball", "heal", "water_strike", "quick_aid");
    assert.equal(rotations(skillTrials(two, data)).length, 3);
});

test("mana, area, missing HP and allied HP thresholds use real engine predicates", () => {
    const player = fixture("mystic_aura", "heal", "firestorm", "berserk", "quick_aid");
    const trials = skillTrials(player, data);
    const early = preset(trials, "early");
    const late = preset(trials, "late");
    const source = { combatDetails: { combatStats: { abilityHaste: 0 }, currentHitpoints: 1200, maxHitpoints: 1500 } };
    const enemy = { combatDetails: { currentHitpoints: 100 } };
    const canUse = (ability, enemies = [enemy]) => Ability.createFromDTO(ability)
        .shouldTrigger(0, source, enemy, [source], enemies);
    for (const i of [1, 4]) {
        assert.equal(canUse(early[i]), true);
        assert.equal(canUse(late[i]), false);
    }
    const area = preset(trials, "two")[2];
    assert.equal(canUse(area), false);
    assert.equal(canUse(area, [enemy, enemy]), true);
    const reserve = preset(trials, "reserve")[2];
    const guarded = preset(trials, "mana")[2];
    source.combatDetails.currentManapoints = guarded.manaCost - 1;
    assert.equal(canUse(guarded), false);
    source.combatDetails.currentManapoints++;
    assert.equal(canUse(guarded), true);
    assert.equal(canUse(reserve), false);
    source.combatDetails.currentManapoints += player.abilities[0].manaCost;
    assert.equal(canUse(reserve), true);
});

test("custom conditions are kept, default restoration is opt-in and repeated HRIDs share the same settings", () => {
    const player = fixture(null, "heal", "firestorm", "berserk", "berserk");
    player.abilities[1].triggers[0].value = 731;
    player.abilities[2].triggers.push({
        dependencyHrid: "/combat_trigger_dependencies/targeted_enemy",
        conditionHrid: "/combat_trigger_conditions/boss_status",
        comparatorHrid: "/combat_trigger_comparators/is_active", value: 0,
    });
    const trials = skillTrials(player, data);
    assert.equal(preset(trials, "default")[1].triggers[0].value, 1);
    for (const { setup } of trials) {
        const fire = setup.abilities.find(a => a?.hrid === "/abilities/firestorm");
        const buffs = setup.abilities.filter(a => a?.hrid === "/abilities/berserk");
        assert.deepEqual(fire, player.abilities[2]);
        assert.deepEqual(buffs[0].triggers, buffs[1].triggers);
    }
});

test("generated rules conform to the editor's four-rule cap, target types and comparators", () => {
    for (const a of Object.values(data.abilities)) {
        if (a.isSpecialAbility || ["/abilities/dragonbreath", "/abilities/meteor_shower"].includes(a.hrid)) continue;
        const player = fixture(null, a.hrid.split("/").pop(), null, null, null);
        for (const { setup } of skillTrials(player, data)) {
            const rules = setup.abilities[1].triggers;
            assert(rules.length <= 4);
            for (const rule of rules) {
                const target = dependencies[rule.dependencyHrid];
                const detail = conditions[rule.conditionHrid];
                assert(target.isSingleTarget ? detail.isSingleTarget : detail.isMultiTarget);
                assert(detail.allowedComparatorHrids.includes(rule.comparatorHrid));
            }
        }
    }
});

test("all proposed rotations and trigger rules run through the combat worker in the same zone", async () => {
    const player = fixture("mystic_aura", "heal", "firestorm", "berserk", "quick_aid");
    for (const { setup, key } of skillTrials(player, data)) {
        const zone = { zoneHrid: "/actions/combat/gobo_planet", difficultyTier: 0 };
        result = null;
        await worker.onmessage({ data: {
            type: "start_simulation", players: [{ ...player, ...setup }], zone, extra: {},
            simulationTimeLimit: 90e9,
        } });
        assert.equal(result?.zoneName, zone.zoneHrid, key);
        assert(result.simulatedTime >= 90e9, key);
    }
});
