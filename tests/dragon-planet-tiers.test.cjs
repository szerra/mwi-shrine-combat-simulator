const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

const root = path.join(__dirname, "..");
const read = name => fs.readFileSync(path.join(root, name), "utf8");
let Monster, monsters, calculateDrops;

// Reference values use the test client's getScaledCombatDetails, getScaledExperience
// and getScaledDropRate with the December 8 Dragon Planet monster records.
const dragons = {
    frostfire_dragon: {
        hp: [20100, 31650, 44400, 58350, 73500, 89850],
        mp: [20100, 26475, 33450, 41025, 49200, 57975],
        xp: [2500, 4008, 6275, 9305.5, 13104, 17675],
    },
    evergreen_dragon: {
        hp: [21000, 33000, 46200, 60600, 76200, 93000],
        mp: [21000, 27600, 34800, 42600, 51000, 60000],
        xp: [2800, 4488, 7025, 10415.5, 14664, 19775],
    },
    sky_dragon: {
        hp: [24000, 37500, 52200, 68100, 85200, 103500],
        mp: [24000, 31350, 39300, 47850, 57000, 66750],
        xp: [3150, 5048, 7900, 11710.5, 16484, 22225],
    },
    elder_dragon: {
        hp: [90000, 137250, 186300, 237150, 289800, 344250],
        mp: [90000, 114525, 139950, 166275, 193500, 221625],
        xp: [20000, 32008, 50025, 74055.5, 104104, 140175],
    },
};

before(async () => {
    const worker = vm.createContext({
        console, EventTarget, Event, CustomEvent, structuredClone, onmessage: null,
        location: "https://simulator.invalid/0.bundle.js",
    });
    worker.self = worker;
    worker.importScripts = url => vm.runInContext(read(new URL(url).pathname.slice(1)), worker);
    vm.runInContext(read("0.bundle.js"), worker);
    await new Promise(resolve => setImmediate(resolve));
    let zones;
    worker.webpackChunkmwicombatsimulator.push([["tier-test"], {}, requireModule => {
        Monster = requireModule("./src/combatsimulator/monster.js").default;
        monsters = requireModule("./src/combatsimulator/data/combatMonsterDetailMap.json");
        zones = requireModule("./src/combatsimulator/data/actionDetailMap.json");
    }]);
    const frontend = read("bundle.js");
    const dropFunctions = frontend.slice(frontend.indexOf("function fidDropAmount("), frontend.indexOf("function getDropProfit("));
    calculateDrops = vm.runInNewContext(dropFunctions + "\ncalcDropMaps", {
        _combatsimulator_data_actionDetailMap_json__WEBPACK_IMPORTED_MODULE_12__: zones,
        _combatsimulator_data_combatMonsterDetailMap_json__WEBPACK_IMPORTED_MODULE_13__: monsters,
    });
});

function close(actual, expected) {
    assert.ok(Math.abs(actual - expected) < 1e-8, `expected ${expected}, got ${actual}`);
}

function expectedLoot(zone, monster, tier) {
    return calculateDrops({
        zoneName: "/actions/combat/" + zone, deaths: { [monster]: 1 }, difficultyTier: tier,
        numberOfPlayers: 1, dropRateMultiplier: [1], rareFindMultiplier: [1],
        combatDropQuantity: [0], debuffOnLevelGap: [0],
    }, 0).noRngTotalDropMap;
}

for (const [name, expected] of Object.entries(dragons)) {
    test(name + " has test-server HP, MP, XP, accuracy and resistances at T0–T5", () => {
        const id = "/monsters/" + name;
        const base = monsters[id].combatDetails;
        for (let tier = 0; tier <= 5; tier++) {
            const monster = new Monster(id, tier);
            monster.reset();
            const details = monster.combatDetails;
            assert.equal(details.maxHitpoints, expected.hp[tier]);
            assert.equal(details.maxManapoints, expected.mp[tier]);
            close(monster.experience, expected.xp[tier]);
            const attack = (base.attackLevel + 20 * tier) * (1 + 0.25 * tier);
            const defense = (base.defenseLevel + 20 * tier) * (1 + 0.15 * tier);
            close(details.attackLevel, attack);
            close(details.defenseLevel, defense);
            close(details.magicAccuracyRating, (10 + attack) * (1 + (base.combatStats.magicAccuracy || 0)));
            for (const stat of ["armor", "waterResistance", "natureResistance", "fireResistance"]) {
                const total = "total" + stat[0].toUpperCase() + stat.slice(1);
                close(details[total], 0.2 * defense + (base.combatStats[stat] || 0));
            }
        }
    });
}

test("group and solo drops include T2 aura unlock, ordinary scaling, cap and flat rare rate", () => {
    const auras = {frostfire_dragon: "mystic", evergreen_dragon: "guardian", sky_dragon: "critical"};
    const auraRates = [0, 0, 0.0007, 0.0016, 0.0027, 0.004];
    const scaleRates = [0.12, 0.144, 0.168, 0.192, 0.216, 0.24];
    for (const [name, aura] of Object.entries(auras)) {
        const id = "/monsters/" + name;
        for (const zone of [name, "dragon_planet"]) {
            for (let tier = 0; tier <= 5; tier++) {
                const drops = expectedLoot(zone, id, tier);
                close(drops.get("/items/" + aura + "_aura") || 0, auraRates[tier]);
                close(drops.get("/items/dragon_scale"), scaleRates[tier]);
                close(drops.get("/items/dragon_hide"), 1);
                const chest = monsters[id].rareDropTable.find(drop => drop.itemHrid === "/items/large_treasure_chest");
                close(drops.get(chest.itemHrid), chest.dropRate);
            }
        }
    }
    const elderAuraRates = [0, 0, 0.021, 0.048, 0.081, 0.12];
    for (let tier = 0; tier <= 5; tier++) {
        const drops = expectedLoot("dragon_planet", "/monsters/elder_dragon", tier);
        close(drops.get("/items/fierce_aura") || 0, elderAuraRates[tier]);
    }
});

test("an existing zone retains its previous stamina, XP and ordinary loot multipliers", () => {
    const id = "/monsters/skunk";
    const base = monsters[id];
    const tier = 3;
    const monster = new Monster(id, tier);
    monster.reset();
    close(monster.staminaLevel, (base.combatDetails.staminaLevel + 60) * 1.75);
    close(monster.experience, (base.experience + 15) * 2.5);
    const drop = base.dropTable.find(item => item.dropRate > 0 && item.dropRate < 0.5 && !item.dropRatePerDifficultyTier);
    const expected = 1.3 * drop.dropRate * (drop.minCount + drop.maxCount) / 2;
    close(expectedLoot("smelly_planet", id, tier).get(drop.itemHrid), expected);
});
