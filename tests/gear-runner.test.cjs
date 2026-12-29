const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const { Worker: Thread, isMainThread, parentPort, workerData } = require("node:worker_threads");

// Run the actual classic entry, webpack chunks and combat engine on separate
// threads. The only shims are the browser worker's globals and message channel.
if (!isMainThread) {
    const target = new EventTarget();
    globalThis.self = globalThis;
    globalThis.location = new URL(workerData);
    globalThis.onmessage = null;
    globalThis.addEventListener = target.addEventListener.bind(target);
    globalThis.postMessage = message => parentPort.postMessage(message);
    globalThis.importScripts = url => {
        const file = new URL(url, location);
        vm.runInThisContext(readFileSync(file, "utf8"), { filename: file.pathname });
    };
    importScripts(location);
    target.addEventListener("message", event => self.onmessage(event));
    parentPort.on("message", data => target.dispatchEvent(new MessageEvent("message", { data })));
} else {
    const { test, before, afterEach } = require("node:test");
    const living = new Set();
    class Worker {
        constructor(url) {
            this.worker = new Thread(__filename, { workerData: url.href });
            this.worker.on("message", data => this.onmessage({ data }));
            this.worker.on("error", error => this.onerror(error));
            living.add(this);
            assert.ok(living.size <= 4);
        }
        postMessage(request) {
            assert.equal(request.extra.enableHpMpVisualization, false);
            this.worker.postMessage(request);
        }
        terminate() {
            living.delete(this);
            this.worker.terminate();
        }
    }

    let runGear;
    before(async () => {
        ({ runGear } = await import("../js/gear-runner.js"));
        globalThis.Worker = Worker;
    });
    afterEach(() => assert.equal(living.size, 0));

    const player = hrid => ({
        hrid, staminaLevel: 155, intelligenceLevel: 155, attackLevel: 155,
        defenseLevel: 155, meleeLevel: 155, rangedLevel: 155, magicLevel: 155,
        equipment: {}, food: [], drinks: [], abilities: [], debuffOnLevelGap: 0,
        guildBuffs: { "/guild_buffs/rarity_combat": 10 },
    });
    const options = () => ({
        request: {
            type: "start_simulation", simulationTimeLimit: 600e9,
            players: [player("player2"), player("player5")],
            zone: { zoneHrid: "/actions/combat/gobo_planet", difficultyTier: 0 },
            extra: { enableHpMpVisualization: true, mooPass: true, comExp: 2, comDrop: 2 },
        },
        playerId: "player5",
        candidates: [{ key: "weapon" }, { key: "same" }],
        rounds: 3,
        combatDetails: p => ({ maxHitpoints: p.hrid === "player5" ? 1500 : 1100, maxManapoints: 1800 }),
        swap(p, candidate) {
            if (candidate.key === "weapon") {
                p.equipment["/equipment_types/two_hand"] = { hrid: "/items/taurus_slasher", enhancementLevel: 18 };
            }
            return p;
        },
        economy(result, id) {
            assert.equal(result.numberOfPlayers, 2);
            assert.equal(result.wipeEvents, undefined);
            assert.deepEqual(result.timeSeriesData.timestamps, []);
            const hours = result.simulatedTime / 3.6e12;
            return { noRngTotal: (id === "player5" ? 810 : 400) * hours, expenses: 110 * hours };
        },
    });

    test("paired gear trials benchmark first, preserve party slots and replay the same seeds", async () => {
        const settings = options();
        const input = structuredClone(settings.request);
        const progress = [];
        const rows = [];
        const random = Math.random;
        await runGear({ ...settings, onProgress: p => progress.push(p), onResult: row => rows.push(row) });
        assert.equal(Math.random, random);
        assert.deepEqual(settings.request, input);
        assert.deepEqual(progress, Array.from({ length: 10 }, (_, done) => ({ done, total: 9 })));
        assert.equal(rows.length, 3);
        const [base] = rows;
        assert.equal(base.candidate, null);
        assert.equal(base.samples.length, 3);
        assert.equal(base.stats.hp, 1500);
        assert.ok(Math.abs(base.stats.profit - 700) < 1e-8);
        assert.ok(base.stats.teamDps > base.stats.dps);
        assert.ok(base.stats.kills > 0);
        assert.equal(base.stats.dps, base.samples.reduce((sum, s) => sum + s.dps, 0) / 3);
        assert.notDeepEqual(base.samples[0], base.samples[1]);
        assert.deepEqual(rows.find(r => r.candidate?.key === "same").samples, base.samples);
        assert.ok(rows.find(r => r.candidate?.key === "weapon").stats.dps > base.stats.dps);
    });

    test("gear comparisons default to ten paired rounds for the baseline and candidate", async () => {
        const settings = options();
        delete settings.rounds;
        const rows = [];
        await runGear({ ...settings, candidates: [{ key: "same" }], onResult: row => rows.push(row) });
        assert.deepEqual(rows.map(row => row.samples.length), [10, 10]);
        assert.deepEqual(rows[1].samples, rows[0].samples);
    });

    test("dungeon results keep missing costs and incomplete clear times unknown", async () => {
        const settings = options();
        settings.request.zone = { zoneHrid: "/actions/combat/pirate_cove", difficultyTier: 0 };
        const rows = [];
        let quote = 0;
        await runGear({
            ...settings, rounds: 2, candidates: [], onResult: row => rows.push(row),
            economy: (result, id) => ({ noRngTotal: 10, expenses: id === "player5" && ++quote === 2 ? null : 1 }),
        });
        const [{ stats }] = rows;
        assert.equal(stats.cost, null);
        assert.equal(stats.profit, null);
        assert.equal(stats.clears, 0);
        assert.equal(stats.clearMinutes, null);
        assert.ok(stats.wipes >= 0);
    });

    test("labyrinth comparisons show attempts and success without inventing profit", async () => {
        const settings = options();
        delete settings.request.zone;
        settings.request.labyrinth = { labyrinthHrid: "/monsters/dryad", roomLevel: 40, crates: [] };
        const rows = [];
        await runGear({
            ...settings, rounds: 1, onResult: row => rows.push(row),
            economy: () => assert.fail("no market in a labyrinth room"),
        });
        assert.equal(rows.length, 3);
        for (const { stats } of rows) {
            assert.ok(stats.attempts > 0);
            assert.ok(stats.success >= 0 && stats.success <= 100);
            assert.equal(stats.profit, undefined);
        }
    });

    test("party-wide crate changes reach the engine and match separately configured runs", async () => {
        const { crateTrials } = await import("../js/crate-candidates.js");
        const { combine } = await import("../js/gear-analysis.js");
        const tea = "/items/basic_tea_crate";
        const food = "/items/expert_food_crate";
        const coffee = "/items/basic_coffee_crate";
        async function simulate(crates, candidates) {
            const settings = options();
            delete settings.request.zone;
            settings.request.labyrinth = { labyrinthHrid: "/monsters/dryad", roomLevel: 40, crates };
            const original = structuredClone(settings.request);
            const rows = {};
            await runGear({
                ...settings, rounds: 1, candidates,
                onResult: row => { rows[row.candidate?.key ?? "base"] = row.stats; },
            });
            assert.deepEqual(settings.request, original);
            return rows;
        }
        const initial = { crates: [tea, coffee] };
        const upgraded = "/items/expert_coffee_crate";
        const replace = crateTrials(initial, "coffee").find(c => c.setup.coffeeCrate === upgraded);
        const add = crateTrials(initial, "food").find(c => c.setup.foodCrate === food);
        const both = combine([replace, add]);
        const sweep = await simulate(initial.crates, [both, replace, { key: "same", setup: {} }]);
        assert.deepEqual(sweep.base, sweep.same);
        assert.deepEqual(sweep[both.key], (await simulate([tea, upgraded, food], [])).base);
        assert.deepEqual(sweep[replace.key], (await simulate([tea, upgraded], [])).base);
        assert.notDeepEqual(sweep[both.key], sweep.base);
    });

    test("cancelling a live pool releases workers and prevents late result callbacks", async () => {
        const controller = new AbortController();
        const rows = [];
        await assert.rejects(runGear({
            ...options(), signal: controller.signal, onResult: row => rows.push(row),
            onProgress: ({ done }) => { if (done === 1) controller.abort(); },
        }), { name: "AbortError" });
        assert.deepEqual(rows, []);
        await assert.rejects(runGear({ ...options(), signal: controller.signal }), { name: "AbortError" });
    });

    test("reject invalid input and surface setup errors from the worker", async () => {
        await assert.rejects(runGear({ ...options(), rounds: 0 }), /duration or rounds/);
        await assert.rejects(runGear({ ...options(), playerId: "player4" }), /comparison player/);
        const settings = options();
        settings.request.zone.zoneHrid = "/actions/combat/not_a_zone";
        await assert.rejects(runGear({ ...settings, rounds: 1, candidates: [] }), Error);
    });
}
