const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { before, test } = require("node:test");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");

// Exercise the actual seeded entry and combat engine. Only the browser
// worker boundary is emulated. Each comparison starts at round zero.
const events = new EventTarget();
const entry = pathToFileURL(path.join(__dirname, "..", "gear-worker.js"));
const worker = vm.createContext({
    location: entry, onmessage: null, structuredClone, EventTarget, Event, CustomEvent,
    addEventListener: events.addEventListener.bind(events),
    importScripts(url) {
        const file = new URL(url, entry);
        vm.runInContext(readFileSync(file, "utf8"), worker, { filename: file.pathname });
    },
});
let Ability, Consumable, summarizeArea;
before(async () => {
    worker.self = worker;
    worker.importScripts(entry);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof worker.onmessage, "function");
    worker.webpackChunkmwicombatsimulator.push([["yogurt-test"], {}, load => {
        Ability = load("./src/combatsimulator/ability.js").default;
        Consumable = load("./src/combatsimulator/consumable.js").default;
    }]);
    ({ summarizeArea } = await import("../js/simulation-history.js"));
});

const dragon = "/items/dragon_fruit_yogurt";
const star = "/items/star_fruit_yogurt";
const equipment = {
    two_hand: "taurus_slasher", head: "rainbow_helmet", body: "demonic_plate_body",
    legs: "demonic_plate_legs", feet: "rainbow_boots", hands: "rainbow_gauntlets", pouch: "giant_pouch",
};

function player(hrid, yogurt, intelligenceLevel) {
    const item = name => new Consumable("/items/" + name);
    const abilities = ["sweep", "cleave", "berserk", "frenzy"].map(name => new Ability("/abilities/" + name, 68));
    assert.ok(abilities.every(a => a.triggers.every(t => !t.conditionHrid.endsWith("_mp"))));
    return {
        hrid, staminaLevel: 185, intelligenceLevel, attackLevel: 185, defenseLevel: 185,
        meleeLevel: 185, rangedLevel: 185, magicLevel: 185, guildBuffs: {}, debuffOnLevelGap: 0,
        equipment: Object.fromEntries(Object.entries(equipment).map(([slot, name]) => [
            "/equipment_types/" + slot, { hrid: "/items/" + name, enhancementLevel: slot === "pouch" ? 0 : 17 },
        ])),
        food: [item("spaceberry_donut"), item("spaceberry_cake"), yogurt && new Consumable(yogurt)],
        drinks: ["critical_coffee", "ultra_melee_coffee", "ultra_attack_coffee"].map(item),
        abilities,
    };
}

async function run(yogurt, intelligenceLevel, minutes, manual = false) {
    const players = [player("player1", yogurt, intelligenceLevel), player("player2", star, 185), player("player3", star, 185)];
    const data = structuredClone({
        type: "start_simulation", ...(manual ? { fixedSeed: true } : { gearRound: 0 }),
        simulationTimeLimit: minutes * 60e9, players,
        zone: { zoneHrid: "/actions/combat/enchanted_fortress", difficultyTier: 0 },
        extra: { enableHpMpVisualization: false },
    });
    const result = await new Promise((resolve, reject) => {
        worker.postMessage = msg => {
            if (msg.type === "simulation_result") resolve(msg.simResult);
            else if (msg.type !== "simulation_progress") reject(msg.error ?? new Error(msg.type));
        };
        if (manual) worker.onmessage({ data }).catch(reject);
        else events.dispatchEvent(new MessageEvent("message", { data }));
    });
    await new Promise(resolve => setImmediate(resolve));
    const { byPlayer, shared } = summarizeArea(result, players.map(p => ({ id: p.hrid })));
    return {
        dps: byPlayer.player1.dps, teamDps: shared.teamDps,
        casts: byPlayer.player1.casts, oom: byPlayer.player1.oom,
        outOfMana: result.playerRanOutOfMana.player1,
        manaSpent: structuredClone(result.manaUsed.player1),
        servings: result.consumablesUsed.player1?.[yogurt] ?? 0,
        restored: result.manapointsGained.player1?.[yogurt] ?? 0,
    };
}

test("different yogurt schedules leave damage unchanged when mana never limits casting", async () => {
    // Three equal-speed players produce simultaneous attacks. This seed also
    // reaches a bishop's blind while one of the yogurts is restoring mana.
    const a = await run(dragon, 185, 22);
    const b = await run(star, 185, 22);
    assert.equal(a.outOfMana, false);
    assert.equal(b.outOfMana, false);
    assert.ok(a.servings > 0 && b.servings > 0);
    assert.notEqual(a.servings, b.servings);
    assert.notEqual(a.restored, b.restored);
    assert.deepEqual(a.manaSpent, b.manaSpent);
    assert.ok(a.casts > 0);
    assert.equal(a.casts, b.casts);
    assert.equal(a.oom, 0);
    assert.equal(b.oom, 0);
    assert.equal(a.dps, b.dps);
    assert.equal(a.teamDps, b.teamDps);
});

test("manual fixed-seed comparisons replay the first paired round and release the worker RNG", async () => {
    const math = vm.runInContext("Math", worker);
    const original = math.random;
    const paired = await run(star, 185, 5);
    assert.equal(math.random, original);
    assert.deepEqual(await run(star, 185, 5, true), paired);
    assert.equal(math.random, original);
    assert.deepEqual(await run(star, 185, 5, true), paired);
    assert.equal(math.random, original);
});

test("a mana-limited player can cast more skills with yogurt", async () => {
    // The empty slot is a control, not an optimizer candidate.
    const dry = await run(null, 100, 5);
    const fed = await run(star, 100, 5);
    assert.equal(dry.outOfMana, true);
    assert.equal(fed.outOfMana, false);
    assert.ok(dry.oom > 0);
    assert.equal(fed.oom, 0);
    assert.ok(fed.casts > dry.casts);
    assert.ok(fed.restored > 0);
    assert.ok(fed.manaSpent["/abilities/cleave"] > dry.manaSpent["/abilities/cleave"]);
    assert.ok(fed.dps > dry.dps);
});
