const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Exercise the real request builder and dispatcher with a persistent editor.
// Keep all three crates selected, even while their controls would be hidden.
const src = readFileSync(path.join(__dirname, "..", "bundle.js"), "utf8");
const load = vm.runInNewContext(src.slice(0, src.indexOf("/* webpack/runtime/publicPath */")) +
    "return __webpack_require__;})()", { structuredClone });
const controls = new vm.Script(src.slice(src.indexOf("function initSimulationControls("),
    src.indexOf("function parsePlayerJson(")));
const planet = "/actions/combat/gobo_planet", solo = "/actions/combat/rat";
const dungeon = "/actions/combat/pirate_cove", monster = "/monsters/dryad";
const crates = ["tea", "coffee", "food"].map(kind => "/items/expert_" + kind + "_crate");
const upgrades = { "/buff_uniques/labyrinth_upgrade_attack_speed": 8 };
const food = "/items/marsberry_cake", drink = "/items/lucky_coffee";

function editor() {
    const values = {
        selectTeaCrates: crates[0], selectCoffeeCrates: crates[1], selectFoodCrates: crates[2],
        selectZone: planet, selectDungeon: dungeon, selectLabyrinth: monster,
        inputRoomLevel: "40", selectDifficulty: "0", inputSimulationTime: "1",
    };
    const fields = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value }]));
    for (const id of [planet, solo, dungeon]) fields[id] = { checked: true };
    let dispatched;
    const context = vm.createContext({
        structuredClone, document: { getElementById: id => fields[id] ??= { checked: false } },
        player: {
            food: [], drinks: [], abilities: [], labyrinthUpgrades: { ...upgrades },
            combatDetails: { combatStats: { foodSlots: 1, drinkSlots: 1 } },
        },
        main_food: [food], main_drinks: [drink], main_abilities: [], triggerMap: {},
        updateNextPlayer() {}, updateState() {}, updateUI() {}, currentPlayerTabId: "1",
        getPersonalBuffSelection: () => [], calcCombatLevel: () => 100, levelPenalty: () => 1,
        LabyrinthSupplyItems: { TeaCrates: [crates[0]], CoffeeCrates: [crates[1]], FoodCrates: [crates[2]] },
        _combatsimulator_consumable_js__WEBPACK_IMPORTED_MODULE_9__: load("./src/combatsimulator/consumable.js"),
        _combatsimulator_data_actionDetailMap_json__WEBPACK_IMPORTED_MODULE_17__: load("./src/combatsimulator/data/actionDetailMap.json"),
        _combatsimulator_data_combatMonsterDetailMap_json__WEBPACK_IMPORTED_MODULE_18__: load("./src/combatsimulator/data/combatMonsterDetailMap.json"),
        buttonStopSimulation: { style: {} }, ONE_HOUR: 3.6e12,
        worker: {}, multiWorker: {}, onWorkerMessage() {}, onMultiWorkerMessage() {},
        dispatchSimulation(_worker, message) { dispatched = structuredClone(message); },
    });
    controls.runInContext(context);
    return (checked, gear = false) => {
        for (const mode of ["Labyrinth", "AllLabyrinths", "AllZone", "AllSolo", "Dungeon"]) {
            fields["sim" + mode + "Toggle"] = { checked: checked.includes(mode) };
        }
        if (gear) return structuredClone(context.prepareSimulation([1, 2], true).singleRequest);
        dispatched = null;
        context.startSimulation([1, 2]);
        assert.ok(dispatched, "expected worker request");
        const expected = checked.includes("AllLabyrinths") ? "start_simulation_all_labyrinths"
            : checked.includes("AllZone") || checked.includes("AllSolo") ? "start_simulation_all_zones"
                : "start_simulation";
        assert.equal(dispatched.type, expected);
        return dispatched;
    };
}

function checkZones(request, ...expected) {
    const zones = request.zones ?? [request.zone];
    assert.deepEqual(new Set(zones.map(z => z.zoneHrid)), new Set(expected));
    assert.ok(!request.labyrinth && !request.labyrinths);
    const payload = JSON.stringify(request);
    for (const id of crates) assert.ok(!payload.includes(id));
    assert.equal(request.players.length, 2);
    for (const p of request.players) {
        assert.deepEqual(p.labyrinthUpgrades ?? {}, {});
        assert.equal(p.food[0].hrid, food);
        assert.equal(p.drinks[0].hrid, drink);
    }
}

function checkMaze(request) {
    const rooms = request.labyrinths ?? [request.labyrinth];
    assert.ok(rooms.some(r => r.labyrinthHrid === monster));
    assert.ok(!request.zone && !request.zones);
    for (const room of rooms) assert.deepEqual(room.crates, crates);
    assert.equal(request.players.length, 2);
    for (const p of request.players) {
        assert.deepEqual(p.labyrinthUpgrades, upgrades);
        for (const field of ["food", "drinks", "configuredFood", "configuredDrinks"]) {
            assert.ok(!p[field]?.some(Boolean), field + " leaked into a maze");
        }
    }
}

test("switching between planets, labyrinths and dungeons isolates ordinary and optimization supplies", () => {
    const run = editor();
    for (const gear of [false, true]) {
        checkZones(run([], gear), planet);
        checkMaze(run(["Labyrinth"], gear));
        checkZones(run(["Dungeon"], gear), dungeon);
        checkMaze(run(["Labyrinth"], gear));
        checkZones(run([], gear), planet);
    }
});

test("batch jobs use only their own supplies even with stale single-room or dungeon toggles", () => {
    const run = editor();
    checkZones(run(["AllZone"]), planet);
    checkMaze(run(["AllLabyrinths"]));
    checkZones(run(["AllSolo"]), solo);
    checkZones(run(["AllZone", "Labyrinth"]), planet);
    checkZones(run(["AllSolo", "Labyrinth"]), solo);
    checkZones(run(["AllZone", "AllSolo", "Dungeon", "Labyrinth"]), planet, solo);
    checkMaze(run(["Labyrinth", "Dungeon"]));
    checkMaze(run(["AllLabyrinths", "AllZone", "AllSolo", "Labyrinth", "Dungeon"]));
});
