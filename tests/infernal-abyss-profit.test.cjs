const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Fixed three-player run, 24 hours. Hold combat constant when valuing the
// two shrine settings against the 2026-12-27 19:06 (Taiwan) order book.
const bids = {
    umbral_leather: 2600, red_tea_leaf: 49, emp_tea_leaf: 83, soul_fragment: 369600,
    abyssal_essence: 111, silencing_shot: 148000, flame_arrow: 33000, infernal_ember: 364800,
    firestorm: 141500, flame_blast: 32760, quick_aid: 177000, fireball: 8430,
    demonic_core: 564000, toughness: 68000, pearl: 11800, amber: 19120,
    garnet: 26400, jade: 26300, amethyst: 26400, moonstone: 37920,
};

test("Infernal Abyss T0 reconciles after-tax chest contents, vendor floors and supply costs", async () => {
    const { createEconomy } = await import("../js/simulation-economy.js");
    const { buildPrices } = await import("../js/market-economy.js");
    const src = fs.readFileSync(path.join(__dirname, "../bundle.js"), "utf8");
    const load = vm.runInNewContext(src.slice(0, src.indexOf("__webpack_require__.m =")) + "return __webpack_require__;})()");
    const data = key => load("./src/combatsimulator/data/" + key + ".json");
    const items = data("itemDetailMap"), loot = data("openableLootDropMap");
    const evaluate = createEconomy({ items, loot, monsters: data("combatMonsterDetailMap") });
    const market = Object.fromEntries(Object.entries(bids).map(([k, b]) => ["/items/" + k, { 0: { b } }]));
    market["/items/marsberry_cake"] = { 0: { a: 2430 } };
    const prices = buildPrices(market, items, loot);
    for (const [rare, quantity, hourly] of [
        [1, 0, 344509.90], [1.3, 0, 360395.90], [1, 0.295, 461492.98], [1.3, 0.295, 477378.98],
    ]) {
        const result = evaluate({
            numberOfPlayers: 3, difficultyTier: 0, simulatedTime: 24 * 3.6e12,
            deaths: { "/monsters/soul_hunter": 3266, "/monsters/infernal_warlock": 3128,
                "/monsters/abyssal_imp": 3510, "/monsters/demonic_overlord": 385, player1: 145 },
            consumablesUsed: { player1: { "/items/marsberry_cake": 1037 } },
            rareFindMultiplier: { player1: rare }, combatDropQuantity: { player1: quantity },
        }, "player1", { prices });
        assert.equal(result.expenses, 1037 * 2430);
        assert.equal(Number(result.hourly.toFixed(2)), hourly);
        const chest = result.rewards.rows.find(r => r.name === "/items/large_treasure_chest");
        assert.equal(chest.price, 178368.2);
        assert.ok(Math.abs(chest.amount - 7.125038888889 * rare) < 1e-9);
    }
});
