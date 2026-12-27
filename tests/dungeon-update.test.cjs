const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

// MWICombatSimulatorTest/Test 810632e. Each phase starts after its fixed wave.
const dungeons = [
    ["chimerical_den", 50, [0, 10, 30], ["griffin"]],
    ["sinister_circus", 60, [0, 15, 40], ["deranged_jester"]],
    ["enchanted_fortress", 65, [0, 20, 40], ["enchanted_queen", "enchanted_king"]],
    ["pirate_cove", 65, [0, 20, 40], ["the_kraken"]],
    ["constellation_temple", 50, [0, 15, 30], ["orion"]],
];
const templeBosses = [
    ["pegasus"], ["gemini"], ["leo"], ["taurus"], ["pegasus", "gemini"],
    ["gemini", "leo"], ["taurus", "pegasus"], ["leo", "taurus"], ["draco"], ["orion"],
];
// Base, per-tier increment, and final per-clear probabilities at T1 and T2.
const purityRates = {
    chimerical_den: [-0.005, 0.020, 0.018, 0.049],
    sinister_circus: [-0.006, 0.024, 0.0216, 0.0588],
    enchanted_fortress: [-0.007, 0.028, 0.0252, 0.0686],
    pirate_cove: [-0.008, 0.032, 0.0288, 0.0784],
    constellation_temple: [-0.010, 0.040, 0.036, 0.098],
};
const baseTierZero = new Set([
    "butterjerry", "jackalope", "rabid_rabbit", "zombie_bear", "enchanted_pawn", "squawker",
    "anchor_shark", "brine_marksman", "tidal_conjuror", "elder_dragon",
].map(name => "/monsters/" + name));
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const ui = read("bundle.js");
let dungeonRewardRates;
const monsterId = name => "/monsters/" + name;
let worker, Zone, actions, monsters, uiActions, loot, result, seed;

before(async () => {
    ({ dungeonRewardRates } = await import("../js/dungeon-economy.js"));
    worker = vm.createContext({
        console: { ...console, log() {} }, EventTarget, Event, CustomEvent, structuredClone, onmessage: null,
        location: "https://simulator.invalid/0.bundle.js",
        postMessage(message) {
            if (message.type === "simulation_error") throw message.error;
            if (message.type === "simulation_result") result = message.simResult;
        },
    });
    worker.self = worker;
    const load = name => vm.runInContext(read(name), worker, { filename: name });
    worker.importScripts = url => load(new URL(url).pathname.slice(1));
    load("0.bundle.js");
    await new Promise(resolve => setImmediate(resolve));
    worker.webpackChunkmwicombatsimulator.push([["dungeon-test"], {}, requireModule => {
        Zone = requireModule("./src/combatsimulator/zone.js").default;
        actions = requireModule("./src/combatsimulator/data/actionDetailMap.json");
        monsters = requireModule("./src/combatsimulator/data/combatMonsterDetailMap.json");
    }]);
    vm.runInContext("Math", worker).random = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };

    // Read the UI's webpack data modules without starting the browser app.
    const bundle = ui;
    const runtime = bundle.indexOf("__webpack_require__.m =");
    assert.ok(runtime > 0);
    const uiModule = vm.runInNewContext(bundle.slice(0, runtime) + "return __webpack_require__;})()");
    uiActions = uiModule("./src/combatsimulator/data/actionDetailMap.json");
    loot = uiModule("./src/combatsimulator/data/openableLootDropMap.json");
});

async function simulate(zoneHrid, difficultyTier, level, seconds, partySize = 1) {
    seed = 20261216;
    result = undefined;
    const players = Array.from({ length: partySize }, (_, i) => ({
        hrid: "player" + (i + 1), staminaLevel: level, intelligenceLevel: level, attackLevel: level,
        meleeLevel: level, defenseLevel: level, rangedLevel: level, magicLevel: level,
        equipment: {}, food: [], drinks: [], abilities: [], houseRooms: {}, achievements: {},
    }));
    await worker.onmessage({ data: {
        type: "start_simulation", players, extra: {}, zone: { zoneHrid, difficultyTier },
        simulationTimeLimit: seconds * 1e9,
    } });
    assert.ok(result?.isDungeon);
    assert.equal(result.difficultyTier, difficultyTier);
    return result;
}

for (const [area, waves, phases, bosses] of dungeons) {
    const zoneHrid = "/actions/combat/" + area;
    const temple = area === "constellation_temple";
    test(area + " UI and worker agree on dungeon rules, keys and chest rewards", () => {
        const action = actions[zoneHrid];
        assert.equal(action.maxDifficulty, 2);
        assert.equal(action.maxPartySize, 5);
        const dungeon = action.combatZoneInfo.dungeonInfo;
        assert.deepEqual(structuredClone(uiActions[zoneHrid].combatZoneInfo.dungeonInfo), structuredClone(dungeon));
        assert.equal(dungeon.maxWaves, waves);
        assert.deepEqual(Object.keys(dungeon.randomSpawnInfoMap).map(Number), phases);
        const pools = Object.values(dungeon.randomSpawnInfoMap);
        if (temple) {
            assert.deepEqual(pools.map(p => [p.maxSpawnCount, p.maxTotalStrength]), [[4, 270], [5, 350], [5, 450]]);
            assert.ok(pools[2].spawns.some(s => s.combatMonsterHrid === monsterId("elder_dragon")));
        }
        for (const pool of pools) {
            for (const spawn of pool.spawns) {
                const baseTier = baseTierZero.has(spawn.combatMonsterHrid) ? 0 : (temple ? 2 : 4);
                assert.equal(spawn.difficultyTier, baseTier, spawn.combatMonsterHrid);
            }
        }
        const prefix = "/items/" + area.split("_")[0];
        assert.equal(dungeon.keyItemHrid, prefix + "_entry_key");
        const [base, step, t1, t2] = purityRates[area];
        assert.deepEqual(structuredClone(dungeon.rewardDropTable), [
            { itemHrid: prefix + "_chest", dropRate: 1, minCount: 1, maxCount: 1 },
            { itemHrid: prefix + "_refinement_chest", dropRate: -0.3, dropRatePerDifficultyTier: 0.6, minCount: 1, maxCount: 1 },
            { itemHrid: "/items/purity_rune", dropRate: base, dropRatePerDifficultyTier: step, minCount: 1, maxCount: 1 },
        ]);
        for (const [difficultyTier, chance] of [0, 0.36, 1].entries()) {
            const result = { difficultyTier, dungeonsCompleted: 6, numberOfPlayers: 5 };
            const [chest, refined, rune] = dungeonRewardRates(result, "player1", dungeon);
            const runeChance = [0, t1, t2][difficultyTier];
            assert.ok(Math.abs(rune.chance - runeChance) < 1e-10);
            assert.ok(Math.abs(rune.quantity / 2 - 3 * runeChance) < 1e-10);
            assert.equal(chest.quantity / 2, 3);
            assert.equal(refined.chance, chance);
            assert.equal(refined.quantity / 2, 3 * chance);
            assert.equal(dungeonRewardRates({ ...result, dungeonsCompleted: 0 }, "player1", dungeon)[0].quantity, 0);
        }
        assert.ok(loot[prefix + "_chest"].some(drop => drop.itemHrid === prefix + "_essence"
            && drop.dropRate === 1 && drop.minCount === 400 && drop.maxCount === 800));
        const shards = loot[prefix + "_refinement_chest"].filter(drop => drop.itemHrid === prefix + "_refinement_shard");
        assert.deepEqual(Array.from(shards, drop => [drop.dropRate, drop.minCount, drop.maxCount]), [[1, 1, 2], [0.05, 5, 10]]);
    });

    for (let tier = 0; tier <= 2; tier++) {
        test(area + " T" + tier + " adds the selected tier to each spawn and clears the final wave", async () => {
            seed = 20261216;
            const zone = new Zone(zoneHrid, tier);
            const dungeon = actions[zoneHrid].combatZoneInfo.dungeonInfo;
            for (let n = 1; n <= waves; n++) {
                const wave = zone.getNextWave();
                assert.ok(wave.length > 0, "Empty wave " + n);
                if (n % 5 === 0) {
                    const expected = temple ? templeBosses[n / 5 - 1].map(monsterId)
                        : Array.from(dungeon.fixedSpawnsMap[n], spawn => spawn.combatMonsterHrid);
                    assert.deepEqual(Array.from(wave, m => m.hrid), expected);
                    for (const m of wave) assert.equal(m.difficultyTier, tier);
                } else {
                    const phase = phases.findLast(start => start < n);
                    const pool = dungeon.randomSpawnInfoMap[phase];
                    assert.ok(wave.length <= pool.maxSpawnCount);
                    let strength = 0;
                    for (const m of wave) {
                        const spawn = pool.spawns.find(s => s.combatMonsterHrid === m.hrid);
                        assert.ok(spawn, m.hrid + " out of pool on wave " + n);
                        assert.equal(m.difficultyTier, tier + spawn.difficultyTier);
                        strength += spawn.strength;
                    }
                    assert.ok(strength <= pool.maxTotalStrength);
                }
                if (n === waves) {
                    assert.deepEqual(Array.from(wave, m => m.hrid), bosses.map(monsterId));
                    if (temple) {
                        const orion = wave[0];
                        orion.reset(0);
                        assert.equal(orion.combatDetails.maxHitpoints, [290000, 435250, 580700][tier]);
                        assert.ok(Math.abs(orion.experience - [36000, 57608, 90025][tier]) < 1e-6);
                        const meteor = orion.abilities.find(a => a?.hrid === "/abilities/meteor_shower");
                        assert.equal(meteor.isCharged, true);
                        assert.equal(meteor.castDuration, 5e9);
                        assert.equal(meteor.cooldownDuration, 30e9);
                    }
                }
            }
            // Deliberately overpower the fixture to exercise completion accounting, not balance.
            const run = await simulate(zoneHrid, tier, 10_000_000, 395);
            assert.equal(run.maxWaveReached, waves);
            assert.ok(run.dungeonsCompleted > 0);
            assert.equal(run.dungeonsFailed, 0);
            for (const boss of bosses) assert.equal(run.deaths[monsterId(boss)], run.dungeonsCompleted);
        });
    }
}

test("Constellation Temple can roll five light enemies starting on wave 16", t => {
    t.mock.method(vm.runInContext("Math", worker), "random", () => 0.01);
    const zone = new Zone("/actions/combat/constellation_temple", 2);
    zone.encountersKilled = 14;
    assert.equal(zone.getNextWave().length, 4);
    assert.equal(zone.getNextWave()[0].hrid, monsterId("leo"));
    assert.equal(zone.getNextWave().length, 5);
});

test("Constellation Temple T2 distinguishes a wipe from a five-player clear", async () => {
    const temple = "/actions/combat/constellation_temple";
    const wipe = await simulate(temple, 2, 1, 50);
    assert.equal(wipe.dungeonsCompleted, 0);
    assert.ok(wipe.dungeonsFailed > 0 && wipe.wipeEvents.length > 0);
    const party = await simulate(temple, 2, 10_000_000, 395, 5);
    assert.equal(party.numberOfPlayers, 5);
    assert.ok(party.dungeonsCompleted > 0);
    assert.equal(party.dungeonsCompleted, party.deaths[monsterId("orion")]);
});

test("Pirate Cove tenacity and Demonic Overlord fire damage match the updated data", () => {
    for (const name of ["captain_fishhook", "the_kraken"]) {
        assert.equal(monsters[monsterId(name)].combatDetails.combatStats.tenacity, 100);
    }
    assert.equal(monsters[monsterId("demonic_overlord")].combatDetails.combatStats.fireAmplify, 0.1);
});
