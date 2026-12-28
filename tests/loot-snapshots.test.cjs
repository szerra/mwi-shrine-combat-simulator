const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const origin = "https://simulator.invalid/";
const scriptName = url => new URL(url).pathname.slice(1);
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");

// Exercise the actual batch coordinator and its nested worker with the same
// structured-clone boundary as a browser. Each simulation gets its own PRNG.
class NestedWorker {
    constructor(url) { this.name = scriptName(url); }
    async postMessage(data) {
        try {
            const worker = await loadWorker(this.name, message => this.onmessage({ data: message }));
            await worker.onmessage({ data: structuredClone(data) });
        } catch (error) {
            this.onmessage({ data: { type: "simulation_error", error } });
        }
    }
    terminate() {}
}

async function loadWorker(name, send) {
    const worker = vm.createContext({
        console: { ...console, log() {} }, EventTarget, Event, CustomEvent, structuredClone,
        onmessage: null, location: origin + name, URL, Worker: NestedWorker,
        navigator: { hardwareConcurrency: 2 },
        postMessage: message => send(structuredClone(message)),
    });
    worker.self = worker;
    const load = file => vm.runInContext(read(file), worker, { filename: file });
    worker.importScripts = url => load(scriptName(url));
    load(name);
    await new Promise(resolve => setImmediate(resolve));
    let seed = 20261209;
    vm.runInContext("Math", worker).random = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
    return worker;
}

test("non-contiguous party slots retain distinct modifiers and merge repeated kills", async () => {
    const worker = await loadWorker("0.bundle.js");
    let SimResult;
    worker.webpackChunkmwicombatsimulator.push([["loot-test"], {}, get => {
        SimResult = get("./src/combatsimulator/simResult.js").default;
    }]);
    const result = new SimResult({ isDungeon: false }, null, 2);
    const first = { isPlayer: true, hrid: "player2", combatDetails: { combatStats: {} } };
    const stats = { combatRareFind: 0.3, combatDropQuantity: 0.2, combatDropRate: 0.15 };
    const last = { isPlayer: true, hrid: "player5", combatDetails: { combatStats: stats }, debuffOnLevelGap: -0.15 };
    const party = [first, last];
    const enemy = { hrid: "/monsters/abyssal_imp" };
    result.addDeath(first, party);
    result.addDeath(enemy, party);
    for (const key of Object.keys(stats)) {
        const previous = stats[key];
        stats[key] = 0;
        result.addDeath(enemy, party);
        stats[key] = previous;
    }
    last.debuffOnLevelGap = 0;
    result.addDeath(enemy, party);
    last.debuffOnLevelGap = -0.15;
    for (let i = 0; i < 1000; i++) result.addDeath(enemy, party);
    result.addDeath({ hrid: "/monsters/fly" }, party);
    const buckets = structuredClone(result.lootBuckets);
    assert.equal(buckets.player2, undefined);
    assert.equal(buckets["/monsters/fly"][0].count, 1);
    assert.deepEqual(buckets[enemy.hrid].map(b => b.count), [1001, 1, 1, 1, 1]);
    assert.deepEqual(buckets[enemy.hrid][0].byPlayer, {
        player2: { rate: 1, rare: 1, quantity: 0, gap: 0 },
        player5: { rate: 1.15, rare: 1.3, quantity: 0.2, gap: -0.15 },
    });
    assert.equal(result.deaths[enemy.hrid], 1005);
    assert.equal(result.deaths.player2, 1);
    for (const other of [new SimResult({ isDungeon: true }, null, 2), new SimResult(null, {}, 2)]) {
        other.addDeath(enemy, party);
        assert.equal(other.lootBuckets, undefined);
        assert.equal(other.deaths[enemy.hrid], 1);
    }
});

const zone = { zoneHrid: "/actions/combat/gobo_planet", difficultyTier: 0 };
const request = {
    simulationTimeLimit: 3600e9, extra: {},
    players: [{
        hrid: "player1", staminaLevel: 160, intelligenceLevel: 160, attackLevel: 160,
        defenseLevel: 160, meleeLevel: 160, rangedLevel: 160, magicLevel: 160,
        equipment: {}, food: [], houseRooms: {}, achievements: {}, abilities: [],
        guildBuffs: { "/guild_buffs/rarity_combat": 20 }, debuffOnLevelGap: 0,
        drinks: [{ hrid: "/items/lucky_coffee", triggers: [{
            dependencyHrid: "/combat_trigger_dependencies/targeted_enemy",
            conditionHrid: "/combat_trigger_conditions/boss_status",
            comparatorHrid: "/combat_trigger_comparators/is_active", value: 0,
        }] }],
    }],
};

function checkCoffee(result) {
    // Reference from recording combatStats on every death before aggregation.
    // With FIFO ties there are 49 kills. Only the chieftain (1983.995s) and
    // boomy (2028.662s) died with coffee active, despite the final buff.
    assert.equal(result.dropRateMultiplier.player1, 1.15);
    assert.equal(result.rareFindMultiplier.player1, 1.3);
    const counts = { 1: 0, 1.15: 0 };
    for (const [id, deaths] of Object.entries(result.deaths)) {
        if (!id.startsWith("/monsters/")) continue;
        const groups = result.lootBuckets[id];
        assert.equal(groups.reduce((sum, b) => sum + b.count, 0), deaths);
        assert.ok(groups.length <= 2);
        for (const { count, byPlayer } of groups) {
            assert.equal(byPlayer.player1.rare, 1.3);
            counts[byPlayer.player1.rate] += count;
        }
    }
    assert.deepEqual(counts, { 1: 47, 1.15: 2 });
    const boosted = Object.entries(result.lootBuckets)
        .filter(([, groups]) => groups.some(b => b.byPlayer.player1.rate === 1.15))
        .map(([id]) => id).sort();
    assert.deepEqual(boosted, ["/monsters/gobo_boomy", "/monsters/gobo_chieftain"]);
}

test("boss-only Lucky Coffee applies to kills during the buff in single and batch workers", async () => {
    let direct, batch;
    const send = message => {
        if (message.type === "simulation_error") throw message.error;
        if (message.type === "simulation_result") direct = message.simResult;
        if (message.type === "simulation_result_allZones") batch = message.simResults;
    };
    const single = await loadWorker("0.bundle.js", send);
    await single.onmessage({ data: { ...request, type: "start_simulation", zone } });
    checkCoffee(direct);
    const multi = await loadWorker("src_multiWorker_js-_004d0.bundle.js", send);
    await multi.onmessage({ data: {
        ...request, type: "start_simulation_all_zones",
        zones: [zone, { zoneHrid: "/actions/combat/fly", difficultyTier: 0 }],
    } });
    checkCoffee(batch[0]);
    assert.deepEqual(batch[0].lootBuckets, direct.lootBuckets);
    assert.deepEqual(Object.keys(batch[1].lootBuckets), ["/monsters/fly"]);
});
