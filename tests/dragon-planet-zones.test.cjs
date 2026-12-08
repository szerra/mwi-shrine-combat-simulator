const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

const root = path.join(__dirname, "..");
const second = 1e9;
const ordinaryDragons = ["frostfire_dragon", "evergreen_dragon", "sky_dragon"];
const areas = ["dragon_planet", ...ordinaryDragons];
let worker, Zone, actionMap, resultMessage;

before(async () => {
    worker = vm.createContext({
        console, EventTarget, Event, CustomEvent, structuredClone, onmessage: null,
        location: "http://localhost/0.bundle.js",
        postMessage(message) {
            if (message.type === "simulation_error") throw message.error;
            if (message.type === "simulation_result") resultMessage = message.simResult;
        },
    });
    worker.self = worker;
    const load = name => vm.runInContext(fs.readFileSync(path.join(root, name), "utf8"), worker);
    worker.importScripts = url => load(new URL(url).pathname.slice(1));
    load("0.bundle.js");
    await new Promise(resolve => setImmediate(resolve));
    worker.webpackChunkmwicombatsimulator.push([["zone-test"], {}, requireModule => {
        Zone = requireModule("./src/combatsimulator/zone.js").default;
        actionMap = requireModule("./src/combatsimulator/data/actionDetailMap.json");
    }]);
    let seed = 20261208;
    vm.runInContext("Math", worker).random = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
});

const player = {
    hrid: "player1", staminaLevel: 160, intelligenceLevel: 160, attackLevel: 160,
    meleeLevel: 160, defenseLevel: 160, rangedLevel: 160, magicLevel: 160,
    equipment: {}, food: [], drinks: [], abilities: [], houseRooms: {}, achievements: {},
};

for (const area of areas) {
    for (let tier = 0; tier <= 5; tier++) {
        test(`${area} T${tier} resolves the encounter and runs the worker`, async () => {
            const zoneHrid = "/actions/combat/" + area;
            const action = actionMap[zoneHrid];
            assert.equal(action.maxDifficulty, 5);
            const zone = new Zone(zoneHrid, tier);
            const group = area === "dragon_planet";
            assert.equal(action.maxPartySize, group ? 3 : 1);
            for (let wave = 1; wave <= 10; wave++) {
                const monsters = zone.getRandomEncounter();
                assert.ok(monsters.length >= 1 && monsters.length <= (group ? 3 : 1));
                for (const monster of monsters) {
                    assert.equal(monster.difficultyTier, tier);
                    if (group && wave === 10) {
                        assert.equal(monsters.length, 1);
                        assert.equal(monster.hrid, "/monsters/elder_dragon");
                    } else {
                        const allowed = group ? ordinaryDragons : [area];
                        assert.ok(allowed.some(name => monster.hrid === "/monsters/" + name));
                    }
                }
            }
            const duration = 300 * second;
            resultMessage = undefined;
            await worker.onmessage({ data: {
                type: "start_simulation", extra: {}, players: [player],
                zone: { zoneHrid, difficultyTier: tier }, simulationTimeLimit: duration,
            } });
            assert.equal(resultMessage.zoneName, zoneHrid);
            assert.equal(resultMessage.difficultyTier, tier);
            assert.ok(resultMessage.simulatedTime >= duration);
            assert.ok(Object.keys(resultMessage.attacks).some(name => name.startsWith("/monsters/")));
            assert.ok(JSON.stringify(resultMessage.attacks).includes("/abilities/dragonbreath"));
        });
    }
}
