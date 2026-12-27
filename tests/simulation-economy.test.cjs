const { before, test } = require("node:test");
const assert = require("node:assert/strict");

let createEconomy, calcDropMaps, levelPenalty, buildPrices, loadMarket, parseOverride;
before(async () => {
    ({ createEconomy, calcDropMaps, levelPenalty } = await import("../js/simulation-economy.js"));
    ({ buildPrices } = await import("../js/market-economy.js"));
    ({ loadMarket, parseOverride } = await import("../js/economy-panel.js"));
});

const hour = 3.6e12;
const coin = "/items/coin";
const drop = (itemHrid, dropRate, n = 1) => ({ itemHrid, dropRate, minCount: n, maxCount: n });
const items = { [coin]: { sellPrice: 0 }, ore: { sellPrice: 5 }, tea: { sellPrice: 1 } };
const monsters = { slime: { dropTable: [drop(coin, 1, 10), drop("ore", 1, 3)] } };
const marketData = { ore: { 0: { b: 101, a: 120 } }, tea: { 0: { b: 11, a: 17 } } };
const battle = {
    simulatedTime: 2 * hour, lastEncounterFinishTime: 1.5 * hour,
    deaths: { slime: 4, player2: 1 }, consumablesUsed: { player2: { tea: 2 } },
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + " != " + expected);

test("net income taxes each sold item, keeps coins intact and uses the full simulation duration", () => {
    const calculate = createEconomy({ items, monsters });
    const options = { prices: buildPrices(marketData, items) };
    const result = calculate(battle, "player2", options);
    // Four kills yield 40 coins and twelve ore. Each ore nets 96, not 101.
    assert.equal(result.noRngTotal, 40 + 12 * 96);
    assert.equal(result.expenses, 34);
    assert.equal(result.noRngProfit, 1158);
    assert.equal(result.hourly, 579);
    assert.equal(result.profit, null);
    assert.equal(calculate({ ...battle, simulatedTime: 0 }, "player2", options).hourly, null);
    assert.equal(calculate({ ...battle, isLabyrinth: true }, "player2", options), null);
    const listed = calculate(battle, "player2", { ...options, dropSide: "ask", costSide: "bid" });
    assert.equal(listed.noRngProfit, 40 + 12 * 115 - 2 * 11);
});

test("an empty buy book uses the vendor floor while an unpriced supply blocks both profit figures", () => {
    const calculate = createEconomy({ items, monsters });
    const prices = buildPrices({ ore: { 0: { a: 500, b: -1 } }, tea: { 0: { a: -1, b: 11 } } }, items);
    const result = calculate(battle, "player2", { prices }, true);
    assert.equal(result.noRngTotal, 40 + 12 * 5);
    assert.equal(result.rewards.rows.find(row => row.name === "ore").source, "vendor");
    assert.equal(result.spending.rows[0].source, "missing");
    for (const key of ["expenses", "noRngProfit", "profit", "hourly"]) assert.equal(result[key], null);
    prices.tea.manualCost = 60;
    const loss = calculate(battle, "player2", { prices }, true);
    assert.equal(loss.noRngProfit, -20);
    assert.equal(loss.profit, -20);
    assert.equal(loss.hourly, -10);
    // Missing quotes for unused supplies do not suppress known revenue.
    const offline = calculate({ ...battle, consumablesUsed: { player2: { tea: 0 } } }, "player2", {});
    assert.equal(offline.noRngProfit, 100);
});

test("history is deterministic and repricing or revisiting a player never rerolls their sample", t => {
    const rng = t.mock.method(Math, "random", () => 0.1);
    const calculate = createEconomy({ items, monsters: { slime: { dropTable: [drop("ore", 0.5)] } } });
    const options = { prices: buildPrices(marketData, items) };
    const party = { ...battle, numberOfPlayers: 2 };
    const history = calculate(party, "player2", options);
    assert.equal(history.sample, null);
    assert.equal(history.noRngTotal, 96);
    assert.equal(rng.mock.callCount(), 0);
    assert.equal(calculate(party, "player2", options, true).sample.total, 4 * 96);
    rng.mock.mockImplementation(() => 0.9);
    assert.equal(calculate(party, "player5", options, true).sample.total, 0);
    const previousCalls = rng.mock.callCount();
    options.prices.ore.manualDrop = 30;
    assert.equal(calculate(party, "player2", options, true).sample.total, 4 * 30);
    assert.equal(calculate(party, "player2", options).sample, null);
    assert.equal(rng.mock.callCount(), previousCalls);
    assert.equal(history.noRngTotal, 96);
    assert.equal(calculate({ ...party }, "player2", options, true).sample.total, 0);
});

test("level penalty starts only when both thresholds are reached and never exceeds 90%", () => {
    assert.equal(levelPenalty(0, 0), 0);
    assert.equal(levelPenalty(40, 31), 0);
    assert.equal(levelPenalty(100, 80), 0);
    close(levelPenalty(40, 30), -0.15);
    close(levelPenalty(100, 79.5), -0.015);
    close(levelPenalty(100, 10), -0.9);
});

test("loot uses kill-time bonuses, separates Rare Find and caps chances before sharing", () => {
    const enemy = {
        dropTable: [drop("ore", 0.9), drop("ore", 0.25), { ...drop("locked", 1), minDifficultyTier: 2 }],
        rareDropTable: [drop("treasure", 0.1)],
    };
    const group = (count, rate, rare, quantity, gap) => ({
        count, byPlayer: { player2: { rate, rare, quantity, gap } },
    });
    const run = {
        ...battle, difficultyTier: 1, numberOfPlayers: 2,
        lootBuckets: { slime: [group(1, 2, 3, 0.5, -0.2), group(3, 1, 1, 0, 0)] },
    };
    const { expected } = calcDropMaps(run, "player2", { slime: enemy });
    close(expected.get("ore"), ((1 + 0.6) * 1.5 * 0.8 + 3 * (1 + 0.3)) / 2);
    close(expected.get("treasure"), (0.3 * 0.8 + 3 * 0.1) / 2);
    assert.equal(expected.has("locked"), false);
});

test("market loading retries the mirror on network, HTTP, JSON and unusable data failures", async () => {
    const snapshot = { marketData, timestamp: 1798369560 };
    const ok = data => ({ ok: true, json: async () => data });
    const failures = [
        () => { throw new TypeError("offline"); },
        () => ({ ok: false, status: 503, json: async () => snapshot }),
        () => ({ ok: true, json: async () => { throw new SyntaxError("invalid JSON"); } }),
        () => ok({ marketData: {} }),
        () => ok({ marketData: { ore: { 0: { a: -1, b: -1 } } } }),
    ];
    for (const fail of failures) {
        const hosts = [];
        const result = await loadMarket(async url => {
            hosts.push(new URL(url).hostname);
            return hosts.length === 1 ? fail() : ok(snapshot);
        });
        assert.deepEqual(hosts, ["www.milkywayidle.com", "www.milkywayidlecn.com"]);
        assert.deepEqual(result, snapshot);
    }
    assert.equal(await loadMarket(async () => { throw new Error("offline"); }), null);
    let calls = 0;
    assert.deepEqual(await loadMarket(async () => { calls++; return ok(snapshot); }), snapshot);
    assert.equal(calls, 1);
});

test("manual prices distinguish clearing, zero, valid grouped amounts and malformed entries", () => {
    assert.equal(parseOverride("   "), undefined);
    assert.equal(parseOverride("0"), 0);
    assert.equal(parseOverride(" 1,234,567.50 "), 1234567.5);
    assert.equal(parseOverride("0.125"), 0.125);
    for (const input of ["-1", "1e6", "12,34", "1,000,00", "5k", "Infinity", "9007199254740992"]) {
        assert.equal(parseOverride(input), null, input);
    }
});
