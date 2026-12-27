const { before, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

let buildPrices, quoteItem;
before(async () => {
    ({ buildPrices, quoteItem } = await import("../js/market-economy.js"));
});

const coin = "/items/coin";
const items = {
    [coin]: { sellPrice: 0 },
    rune: { sellPrice: 350000 },
    cake: { sellPrice: 20 },
    skill: { sellPrice: 1000 },
    leaf: { sellPrice: 48 },
};
const market = {
    rune: { 0: { a: 3348000, b: 3324000 }, 1: { a: 1, b: 1 } },
    cake: { 0: { a: 1560, b: 1310 } },
    skill: { 0: { a: 147000, b: -1 } },
    leaf: { 0: { a: -1, b: 49 } },
};

test("keeps raw level-zero orders separate from net sale prices and purchase costs", () => {
    const prices = buildPrices(market, items);
    const quote = (id, side, purpose) => quoteItem(id, side, purpose, prices, items);
    assert.deepEqual(quote("rune", "bid", "drop"), { price: 3191040, source: "bid" });
    assert.deepEqual(quote("rune", "ask", "drop"), { price: 3214080, source: "ask" });
    assert.deepEqual(quote("cake", "ask", "drop"), { price: 1497, source: "ask" });
    assert.deepEqual(quote("cake", "ask", "cost"), { price: 1560, source: "ask" });
    assert.deepEqual(quote("cake", "bid", "cost"), { price: 1310, source: "bid" });
    assert.deepEqual(prices.rune, { ask: 3348000, bid: 3324000, vendor: 350000 });
});

test("never treats another seller as a buyer or a vendor payout as a replacement cost", () => {
    const prices = buildPrices(market, items);
    const quote = (id, side, purpose) => quoteItem(id, side, purpose, prices, items);
    assert.deepEqual(quote("skill", "bid", "drop"), { price: 1000, source: "vendor" });
    assert.deepEqual(quote("leaf", "bid", "drop"), { price: 48, source: "vendor" });
    assert.deepEqual(quote("leaf", "ask", "cost"), { price: null, source: "missing" });
    assert.deepEqual(quote("skill", "bid", "cost"), { price: 147000, source: "ask" });
    assert.deepEqual(quoteItem("cake", "ask", "cost", undefined, items), { price: null, source: "missing" });
    assert.deepEqual(quoteItem("rune", "bid", "drop", undefined, items), { price: 350000, source: "vendor" });
    const absent = buildPrices({ cake: { 0: { a: 0, b: null } } }, items);
    assert.deepEqual(absent.cake, { ask: -1, bid: -1, vendor: 20 });
});

test("coins stay at par offline and manual prices apply only to their own purpose", () => {
    const prices = buildPrices(undefined, items);
    assert.deepEqual(prices[coin], { ask: 1, bid: 1, vendor: 1 });
    assert.deepEqual(quoteItem(coin, "bid", "drop"), { price: 1, source: "coin" });
    prices.cake.manualCost = "0";
    prices.cake.manualDrop = 105;
    assert.deepEqual(quoteItem("cake", "ask", "cost", prices), { price: 0, source: "manual" });
    assert.deepEqual(quoteItem("cake", "bid", "drop", prices), { price: 105, source: "manual" });
    prices.cake.manualCost = " ";
    assert.deepEqual(quoteItem("cake", "ask", "cost", prices), { price: null, source: "missing" });
});

test("tradable cowbell bags use their own sale tax, not the contents of an opened bag", () => {
    const bag = "/items/bag_of_10_cowbells";
    const details = { [bag]: { isTradable: true, sellPrice: 0 } };
    const loot = { [bag]: [{ itemHrid: "/items/cowbell", dropRate: 1, minCount: 10, maxCount: 10 }] };
    const prices = buildPrices({ [bag]: { 0: { b: 1310000 } } }, details, loot);
    assert.deepEqual(quoteItem(bag, "ask", "drop", prices, details, loot), { price: 1074200, source: "bid" });
});

test("nested chests sum all independent rolls using the current item prices, excluding key cost", () => {
    const drop = (itemHrid, dropRate, minCount, maxCount) => ({ itemHrid, dropRate, minCount, maxCount });
    const loot = {
        dungeon: [drop("treasure", 0.5, 1, 2), drop("rune", 0.05, 1, 1)],
        treasure: [drop(coin, 1, 5, 15), drop(coin, 0.1, 25, 35), drop("cake", 0.5, 1, 3)],
        cycle: [drop("cycle", 1, 1, 1)],
    };
    const prices = buildPrices(market, items, loot);
    const quote = (id, data) => quoteItem(id, "bid", "drop", data, items, loot);
    assert.deepEqual(quote("treasure"), { price: 33, source: "chest" });
    assert.deepEqual(quote("dungeon", prices), { price: 0.75 * (13 + 1257) + 0.05 * 3191040, source: "chest" });
    prices.treasure.manualDrop = 100;
    assert.equal(quote("dungeon", prices).price, 75 + 0.05 * 3191040);
    assert.deepEqual(quote("cycle", prices), { price: null, source: "missing" });
});

test("the packaged treasure and five pairs of dungeon chests have offline floor values", () => {
    const code = fs.readFileSync(path.join(__dirname, "../bundle.js"), "utf8");
    const load = vm.runInNewContext(code.slice(0, code.indexOf("__webpack_require__.m =")) + "return __webpack_require__;})()");
    const details = load("./src/combatsimulator/data/itemDetailMap.json");
    const loot = load("./src/combatsimulator/data/openableLootDropMap.json");
    const prices = buildPrices(null, details, loot);
    const quote = name => quoteItem("/items/" + name, "bid", "drop", prices, details, loot);
    for (const size of ["small", "medium", "large"]) {
        assert.ok(quote(size + "_treasure_chest").price > 0);
    }
    for (const dungeon of ["chimerical", "sinister", "enchanted", "pirate", "constellation"]) {
        const ordinary = quote(dungeon + "_chest");
        assert.equal(ordinary.source, "chest");
        assert.ok(ordinary.price > 0);
        const shard = details["/items/" + dungeon + "_refinement_shard"];
        assert.deepEqual(quote(dungeon + "_refinement_chest"), { price: 1.875 * shard.sellPrice, source: "chest" });
    }
});
