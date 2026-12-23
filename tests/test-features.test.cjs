const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

const root = path.join(__dirname, "..");
const base = {
    hrid: "player1", staminaLevel: 160, intelligenceLevel: 160, attackLevel: 160,
    meleeLevel: 160, defenseLevel: 160, rangedLevel: 160, magicLevel: 160,
    equipment: {}, food: [], drinks: [], abilities: [], houseRooms: {}, achievements: {},
};
const legacy = { force: 9, tempo: 7, rarity: 5, spirit: 3, scholar: 14 };
const native = {
    "/guild_buffs/force_combat": 9, "/guild_buffs/tempo_combat": 7,
    "/guild_buffs/rarity_combat": 5, "/guild_buffs/spirit_combat": 3, "/guild_buffs/scholar_combat": 14,
};
const equipment = { "/equipment_types/belt": { hrid: "/items/orions_belt", enhancementLevel: 0 } };
const labyrinthUpgrades = { "/buff_uniques/labyrinth_upgrade_cast_speed": 2 };
let worker, Player, monsters, result, workerModule, uiModule, getPermanentCombatDetails;

before(async () => {
    worker = vm.createContext({
        console, EventTarget, Event, CustomEvent, structuredClone, onmessage: null,
        location: "https://simulator.invalid/0.bundle.js",
        postMessage(message) {
            if (message.type === "simulation_error") throw message.error;
            if (message.type === "simulation_result") result = message.simResult;
        },
    });
    worker.self = worker;
    const load = name => vm.runInContext(fs.readFileSync(path.join(root, name), "utf8"), worker, { filename: name });
    worker.importScripts = url => load(new URL(url).pathname.slice(1));
    load("0.bundle.js");
    await new Promise(resolve => setImmediate(resolve));
    worker.webpackChunkmwicombatsimulator.push([["feature-test"], {}, requireModule => {
        workerModule = requireModule;
        Player = requireModule("./src/combatsimulator/player.js").default;
        monsters = requireModule("./src/combatsimulator/data/combatMonsterDetailMap.json");
    }]);
    const ui = fs.readFileSync(path.join(root, "bundle.js"), "utf8");
    // Include Webpack's module helpers, stop before it initializes the browser app.
    uiModule = vm.runInNewContext(ui.slice(0, ui.indexOf("/* webpack/runtime/publicPath */")) + "return __webpack_require__;})()", { structuredClone });
    getPermanentCombatDetails = vm.runInNewContext(
        ui.slice(ui.indexOf("const GUILD_COMBAT_BUFF_DETAILS ="), ui.indexOf("function combatLevels(")) +
        ui.slice(ui.indexOf("function getPermanentCombatDetails("), ui.indexOf("function updateCombatStatsUI(")) +
        "getPermanentCombatDetails", {
            _combatsimulator_player_js__WEBPACK_IMPORTED_MODULE_1__: uiModule("./src/combatsimulator/player.js"),
            _combatsimulator_data_guildBuffDetailMap_json__WEBPACK_IMPORTED_MODULE_6__: uiModule("./src/combatsimulator/data/guildBuffDetailMap.json"),
        }
    );
});

function makePlayer(properties = {}) {
    const player = Player.createFromDTO({ ...base, ...properties });
    player.zoneBuffs = [];
    player.extraBuffs = [];
    player.generatePermanentBuffs();
    player.reset();
    return player;
}

async function simulate(data) {
    let seed = 20261209;
    vm.runInContext("Math", worker).random = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
    result = undefined;
    await worker.onmessage({ data: { type: "start_simulation", extra: {}, simulationTimeLimit: 120e9, ...data } });
    assert.ok(result?.simulatedTime >= 120e9);
    return result;
}

function close(actual, expected) {
    assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
}

test("the UI and worker agree on gear, combat data, achievements and talisman modifiers", () => {
    for (const key of ["itemDetailMap", "actionDetailMap", "combatMonsterDetailMap", "abilityDetailMap",
        "achievementDetailMap", "talismanModifierDetailMap", "enhancementLevelTotalBonusMultiplierTable"]) {
        const id = "./src/combatsimulator/data/" + key + ".json";
        assert.deepEqual(structuredClone(uiModule(id)), structuredClone(workerModule(id)), key);
    }
    const items = uiModule("./src/combatsimulator/data/itemDetailMap.json");
    for (const slot of ["boots", "gloves", "hat", "watch"]) {
        for (const suffix of ["", "_refined"]) {
            assert.deepEqual(structuredClone(items["/items/explorers_" + slot + suffix].equipmentDetail.combatStats), {});
        }
    }
    for (const [suffix, level, power] of [["", 1500, 0.2], ["_refined", 1600, 0.216]]) {
        const belt = items["/items/orions_belt" + suffix].equipmentDetail;
        assert.deepEqual(structuredClone(belt.levelRequirements), [{ skillHrid: "/skills/total_level", level }]);
        assert.equal(belt.combatStats.talismanSlots, 3);
        close(belt.combatStats.talismanPower, power);
    }
});

test("December Test balance applies to +0 gear, including refined variants, bows and bulwarks", () => {
    const items = uiModule("./src/combatsimulator/data/itemDetailMap.json");
    const changes = {
        chaotic_flail: { smashAccuracy: 0.80 },
        sundering_crossbow: { rangedDamage: 1.24 },
        regal_sword: { slashDamage: 1.60 },
        maelstrom_plate_body: { stabDamage: 0.28, slashDamage: 0.28, smashDamage: 0.32 },
        maelstrom_plate_legs: { stabDamage: 0.22, slashDamage: 0.22, smashDamage: 0.25 },
        kraken_tunic: { rangedDamage: 0.18 },
        kraken_chaps: { rangedDamage: 0.14 },
        anchorbound_plate_body: { stabAccuracy: 0.21, slashAccuracy: 0.21, smashAccuracy: 0.21, autoAttackDamage: 0.09 },
        anchorbound_plate_legs: { stabAccuracy: 0.17, slashAccuracy: 0.17, smashAccuracy: 0.17, autoAttackDamage: 0.09 },
    };
    for (const [name, stats] of Object.entries(changes)) {
        for (const suffix of ["", "_refined"]) {
            const hrid = "/items/" + name + suffix;
            const slot = items[hrid].equipmentDetail.type;
            const unit = makePlayer({ equipment: { [slot]: { hrid, enhancementLevel: 0 } } });
            for (const [key, value] of Object.entries(stats)) {
                close(unit.combatDetails.combatStats[key], value * (suffix ? 1.08 : 1));
            }
        }
    }
    const bows = Object.keys(items).filter(id => /_bow(?:_refined)?$/.test(id));
    const shields = Object.keys(items).filter(id => /_bulwark(?:_refined)?$/.test(id));
    assert.equal(bows.length, 10);
    assert.equal(shields.length, 10);
    for (const id of bows) assert.equal(items[id].equipmentDetail.combatStats.attackInterval, 3e9, id);
    for (const hrid of shields) {
        const unit = makePlayer({ equipment: { "/equipment_types/two_hand": { hrid, enhancementLevel: 0 } } });
        assert.equal(unit.combatDetails.combatStats.primaryTraining, "/skills/defense", hrid);
        assert.equal(unit.combatDetails.combatStats.defenseExperience, 0, hrid);
    }
});

test("both Taurus Slashers use updated slash damage across the full enhancement range", () => {
    const levels = uiModule("./src/combatsimulator/data/enhancementLevelTotalBonusMultiplierTable.json");
    const Equipment = uiModule("./src/combatsimulator/equipment.js").default;
    assert.equal(levels[20], 50);
    for (const [suffix, damage, gain, finisher] of [["", 2, 0.04, 0.30], ["_refined", 2.16, 0.0432, 0.32]]) {
        for (let enhancementLevel = 0; enhancementLevel <= 20; enhancementLevel++) {
            const gear = { hrid: "/items/taurus_slasher" + suffix, enhancementLevel };
            const player = makePlayer({ equipment: { "/equipment_types/two_hand": gear } });
            const stats = player.combatDetails.combatStats;
            const expected = damage + levels[enhancementLevel] * gain;
            close(stats.slashDamage, expected);
            close(stats.finisher, finisher);
            close(Equipment.createFromDTO(gear).getCombatStat("slashDamage"), expected);
        }
    }
});

test("legacy and native profiles apply all five shrines once, with explicit native settings taking precedence", () => {
    const old = makePlayer({ guildCombatBuffLevels: legacy });
    const current = makePlayer({ guildBuffs: native });
    const both = makePlayer({ guildBuffs: native, guildCombatBuffLevels: { force: 20 } });
    const cleared = makePlayer({ guildBuffs: {}, guildCombatBuffLevels: legacy });
    const withSkilling = makePlayer({ guildBuffs: {
        ...native, "/guild_buffs/rarity_skilling": 20, "/guild_buffs/scholar_skilling": 20,
    } });
    assert.equal(withSkilling.guildBuffs.length, 5);
    assert.deepEqual(withSkilling.combatDetails, current.combatDetails);
    assert.deepEqual(old.combatDetails, current.combatDetails);
    assert.deepEqual(both.combatDetails, current.combatDetails);
    assert.deepEqual(cleared.combatDetails, makePlayer().combatDetails);
    assert.equal(old.guildBuffs.length, 5);
    close(old.getBuffBoost("/buff_types/damage").ratioBoost, 0.027);
    close(old.getBuffBoost("/buff_types/attack_speed").ratioBoost, 0.028);
    close(old.getBuffBoost("/buff_types/cast_speed").flatBoost, 0.028);
    close(old.getBuffBoost("/buff_types/rare_find").flatBoost, 0.075);
    close(old.getBuffBoost("/buff_types/max_hitpoints").ratioBoost, 0.03);
    close(old.getBuffBoost("/buff_types/max_manapoints").ratioBoost, 0.03);
    close(old.getBuffBoost("/buff_types/wisdom").flatBoost, 0.07);
});

test("the panel and worker round HP and MP only after room, equipment and shrine bonuses", () => {
    const source = {
        ...base, staminaLevel: 100, intelligenceLevel: 100,
        equipment: { "/equipment_types/pouch": { hrid: "/items/guzzling_pouch", enhancementLevel: 10 } },
        houseRooms: { "/house_rooms/dining_room": 3, "/house_rooms/library": 6 },
        guildBuffs: { "/guild_buffs/spirit_combat": 4 },
    };
    const original = structuredClone(source);
    // Pouch adds 322.5 to each pool, then spirit multiplies both by 1.04.
    for (const details of [getPermanentCombatDetails(source), makePlayer(source).combatDetails]) {
        assert.equal(details.maxHitpoints, 1511);
        assert.equal(details.maxManapoints, 1542);
        close(details.combatStats.hpRegenPer10, 0.0109);
        close(details.combatStats.mpRegenPer10, 0.0118);
    }
    assert.deepEqual(source, original);
    source.combatDetails = getPermanentCombatDetails(source);
    assert.deepEqual(getPermanentCombatDetails(source), source.combatDetails);
    source.houseRooms = {};
    // Rounding the equipment contribution before spirit would give 1480.
    assert.equal(getPermanentCombatDetails(source).maxHitpoints, 1479);
    assert.equal(makePlayer(source).combatDetails.maxManapoints, 1479);
    source.guildBuffs = {};
    for (const details of [getPermanentCombatDetails(source), makePlayer(source).combatDetails]) {
        assert.equal(details.maxHitpoints, 1423);
        assert.equal(details.maxManapoints, 1423);
    }
});

test("permanent panel stats match a fresh worker and exclude encounter and labyrinth buffs", () => {
    const achievements = Object.fromEntries(Object.values(uiModule("./src/combatsimulator/data/achievementDetailMap.json"))
        .filter(a => a.tierHrid === "/achievement_tiers/elite").map(a => [a.hrid, true]));
    const source = {
        ...base, equipment, achievements, guildCombatBuffLevels: legacy,
        houseRooms: { "/house_rooms/dojo": 2, "/house_rooms/armory": 3 },
        slottedTalismans: [talisman(1, "max_hitpoints", 6)],
    };
    const incidental = { typeHrid: "/buff_types/damage", flatBoost: 0, ratioBoost: 0.2 };
    const details = getPermanentCombatDetails({ ...source, labyrinthUpgrades, zoneBuffs: [incidental], extraBuffs: [incidental] });
    const combatant = makePlayer(source);
    assert.deepEqual(structuredClone(details), structuredClone(combatant.combatDetails));
    combatant.generatePermanentBuffs();
    combatant.reset();
    assert.deepEqual(structuredClone(details), structuredClone(combatant.combatDetails));
    assert.equal(details.stabAccuracyRating, 172);
    assert.equal(details.defenseLevel, 163);
    close(details.totalArmor, 32.6);
    close(details.stabMaxDamage, 170 * (1 + 0.027 + 0.02));
    close(details.totalAttackSpeed, (1 + 162 / 2000) * (1 + 0.01 + 0.028) - 1);
    close(details.combatStats.castSpeed, 162 / 2000 + 0.01 + 0.028);
    close(details.combatStats.combatExperience, 0.0025 + 0.07);
    close(details.combatStats.combatRareFind, 0.01 + 0.075);
    delete achievements[Object.keys(achievements)[0]];
    close(getPermanentCombatDetails(source).stabMaxDamage, 170 * 1.027);
    close(getPermanentCombatDetails({ ...source, guildBuffs: {} }).stabMaxDamage, 170);
});

test("importing another tab resets missing rooms and achievements without editing the saved build", () => {
    const ui = fs.readFileSync(path.join(root, "bundle.js"), "utf8");
    const player = {};
    const room = { dataset: { houseHrid: "/house_rooms/dining_room" } };
    const check = { dataset: { achievementHrid: "/achievements/example" } };
    const apply = vm.runInNewContext(
        ui.slice(ui.indexOf("function applyProfileBuffsToState("), ui.indexOf("function refreshAchievementStatics(")) +
        "applyProfileBuffsToState", {
            player, document: { querySelectorAll: selector => selector === "[data-house-hrid]" ? [room] : [check] },
            refreshAchievementStatics() {}, applyLabyrinthUpgradesToState() {}, applyGuildBuffsToState() {}, normalizeGuildBuffs() {},
        }
    );
    const first = { houseRooms: { "/house_rooms/dining_room": 3 }, achievements: { "/achievements/example": true } };
    apply(first);
    assert.equal(room.value, 3);
    assert.equal(check.checked, true);
    apply({ houseRooms: {}, achievements: {} });
    assert.equal(room.value, "");
    assert.equal(check.checked, false);
    assert.equal(player.houseRooms[room.dataset.houseHrid], 0);
    assert.equal(player.achievements[check.dataset.achievementHrid], false);
    assert.equal(first.houseRooms[room.dataset.houseHrid], 3);
    assert.equal(first.achievements[check.dataset.achievementHrid], true);
});

test("the same fight keeps each party member's own shrine levels", async () => {
    const fight = await simulate({
        zone: { zoneHrid: "/actions/combat/dragon_planet", difficultyTier: 0 },
        players: [
            { ...base, guildCombatBuffLevels: legacy },
            { ...base, hrid: "player2", guildBuffs: { "/guild_buffs/rarity_combat": 20 } },
            { ...base, hrid: "player3", guildBuffs: {}, guildCombatBuffLevels: legacy },
        ],
    });
    assert.equal(fight.numberOfPlayers, 3);
    close(fight.rareFindMultiplier.player1, 1.075);
    close(fight.rareFindMultiplier.player2, 1.3);
    close(fight.rareFindMultiplier.player3, 1);
});

function talisman(slotIndex, name, grade) {
    return { slotIndex, talismanTypeHrid: "/talisman_types/combat", modifiers: [{ hrid: "/talisman_modifiers/" + name, grade }] };
}

test("party imports preserve legacy belt slots and honor explicit top-level talismans, including an empty list", () => {
    const ui = fs.readFileSync(path.join(root, "bundle.js"), "utf8");
    const normalize = vm.runInNewContext(ui.slice(ui.indexOf("const legacyBelts ="), ui.indexOf("function importedPlayer(")) + "normalizeCombatLoadout");
    const old = [talisman(1, "max_hitpoints", 6)];
    for (const [size, current] of [["small", "talisman_belt"], ["medium", "dragon_belt"], ["large", "orions_belt"]]) {
        const item = { itemLocationHrid: "/item_locations/belt", itemHrid: "/items/" + size + "_talisman_belt", enhancementLevel: 12 };
        const player = { equipment: [item], slottedTalismans: old };
        const migrated = normalize({ player });
        assert.equal(migrated.player.equipment[0].itemHrid, "/items/" + current);
        assert.equal(migrated.player.equipment[0].enhancementLevel, 12);
        assert.equal(migrated.slottedTalismans, old);
        assert.equal(normalize({ player, slottedTalismans: [] }).player.slottedTalismans.length, 0);
        assert.equal(normalize(migrated).player.equipment[0].itemHrid, "/items/" + current);
    }
});

test("belt slots, talisman power and the strongest duplicate special modifier apply together", () => {
    const baseline = makePlayer({ equipment }).combatDetails;
    const slottedTalismans = [
        talisman(0, "max_hitpoints", 6), talisman(1, "max_hitpoints", 6), talisman(2, "echo", 1),
        talisman(3, "echo", 6), talisman(4, "max_hitpoints", 6),
    ];
    const equipped = makePlayer({ equipment, slottedTalismans }).combatDetails;
    assert.equal(equipped.combatStats.talismanSlots, 3);
    close(equipped.combatStats.talismanPower, 0.2);
    assert.equal(equipped.maxHitpoints - baseline.maxHitpoints, 96);
    close(equipped.combatStats.echo, 0.12 * 1.2);
    assert.deepEqual(makePlayer({ slottedTalismans }).combatDetails, makePlayer().combatDetails);
});

test("labyrinth cast-speed upgrades stack with the member's tempo shrine", () => {
    const player = makePlayer({ labyrinthUpgrades, guildBuffs: native });
    close(player.getBuffBoost("/buff_types/cast_speed").flatBoost, 0.02 + 0.028);
});

const labyrinthMonsters = [
    "cyclops", "dryad", "frost_sniper", "giant_mantis", "giant_scorpion",
    "mimic", "pyre_hunter", "salamander", "shadow_archer", "siren",
];
for (const name of labyrinthMonsters) {
    test("labyrinth room 100 runs with upgrades, talismans and shrines against " + name, async () => {
        const labyrinthHrid = "/monsters/" + name;
        assert.equal(monsters[labyrinthHrid].isLabyrinthMonster, true);
        const fight = await simulate({
            players: [{
                ...base, equipment, labyrinthUpgrades, guildCombatBuffLevels: legacy,
                slottedTalismans: [talisman(1, "max_hitpoints", 6)],
            }],
            labyrinth: { labyrinthHrid, roomLevel: 100, crates: [] },
        });
        assert.equal(fight.labyrinthName, labyrinthHrid);
        assert.equal(fight.roomLevel, 100);
        assert.ok(fight.attacks[labyrinthHrid]?.player1 || fight.attacks.player1?.[labyrinthHrid]);
    });
}
