const { before, test } = require("node:test");
const assert = require("node:assert/strict");

let quoteGear, createEconomyPanel, loadMarket;
before(async () => {
    ({ quoteGear } = await import("../js/gear-market.js"));
    ({ createEconomyPanel, loadMarket } = await import("../js/economy-panel.js"));
});

const gear = (hrid, enhancementLevel) => ({ hrid, enhancementLevel });
const candidate = (before, after) => ({ changes: [{ before, after }] });
const items = {
    sword: { isTradable: true }, shield: { isTradable: true }, staff: { isTradable: true },
    cape: { sellPrice: 100 }, tea: { sellPrice: 1 },
};
const marketData = {
    sword: { 0: { a: 10, b: 9 }, 3: { a: 140, b: 101 }, 4: { a: 230, b: -1 } },
    shield: { 0: { a: 120, b: 102 } },
    staff: { 11: { a: 4000000000, b: 3500000000 }, 12: { a: -1, b: 2000000000 } },
    cape: { 0: { a: 200, b: 180 } }, tea: { 0: { a: 31, b: 20 } },
};
const upgrade = candidate(gear("sword", 3), gear("sword", 4));

test("gear replacement uses the exact enhancement, asking price and taxed bids", () => {
    assert.deepEqual(quoteGear(upgrade, marketData, items), { cost: 230, resale: 96, net: 134 });
    const twoHand = { changes: [
        { before: gear("sword", 3), after: null },
        { before: gear("shield", 0), after: null },
        { before: null, after: gear("staff", 11) },
    ] };
    // Each piece rounds independently to 96 and 97, not floor(203 * 0.96).
    assert.deepEqual(quoteGear(twoHand, marketData, items),
        { cost: 4000000000, resale: 193, net: 3999999807 });
    assert.deepEqual(quoteGear(candidate(gear("staff", 11), gear("sword", 0)), marketData, items),
        { cost: 10, resale: 3360000000, net: -3359999990 });
    assert.deepEqual(quoteGear(candidate(null, gear("staff", 11)), marketData, items),
        { cost: 4000000000, resale: 0, net: 4000000000 });
});

test("missing exact orders and untradeable items only invalidate the affected side", () => {
    for (const after of [gear("sword", 8), gear("sword", null), gear("staff", 12), gear("cape", 0)]) {
        assert.deepEqual(quoteGear(candidate(gear("shield", 0), after), marketData, items),
            { cost: null, resale: 97, net: null });
    }
    for (const before of [gear("sword", 4), gear("cape", 0)]) {
        assert.deepEqual(quoteGear(candidate(before, gear("shield", 0)), marketData, items),
            { cost: 120, resale: null, net: null });
    }
    const multi = { changes: [{ before: gear("sword", 4), after: null }, ...upgrade.changes] };
    assert.deepEqual(quoteGear(multi, marketData, items), { cost: 230, resale: null, net: null });
    assert.deepEqual(quoteGear(upgrade, {}, items), { cost: null, resale: null, net: null });
});

test("a sparse order book can contain only enhanced items", async () => {
    const data = { marketData: { staff: marketData.staff } };
    assert.deepEqual(await loadMarket(async () => ({ ok: true, json: async () => data })), data);
});

test("a comparison keeps the original prices, side settings and overrides across later edits", async t => {
    const nodes = new Map();
    const element = id => {
        if (!nodes.has(id)) nodes.set(id, { classList: { toggle() {} }, addEventListener() {} });
        return nodes.get(id);
    };
    global.window = {};
    global.document = { getElementById: element };
    t.after(() => { delete global.window; delete global.document; });
    element("selectPrices_drops").value = "bid";
    element("selectPrices_consumables").value = "ask";
    let payload = { marketData, timestamp: 1798369560 };
    t.mock.method(global, "fetch", async () => ({ ok: true, json: async () => payload }));
    const monsters = { rat: { dropTable: [{ itemHrid: "sword", minCount: 1, maxCount: 1, dropRate: 1 }] } };
    const panel = createEconomyPanel({ items, monsters }, { on() {}, t: s => s }, () => {});
    const result = { deaths: { rat: 2 }, consumablesUsed: { player1: { tea: 3 } }, simulatedTime: 3.6e12 };
    await panel.fetchPrices();
    const original = panel.snapshot();
    assert.deepEqual(original.basis, panel.basis());
    assert.deepEqual(original.evaluate(result, "player1"), panel.evaluate(result, "player1"));
    window.prices.tea.manualCost = 4;
    const edited = panel.snapshot();
    window.prices.tea.manualCost = 60;
    element("selectPrices_drops").value = "ask";
    element("selectPrices_consumables").value = "bid";
    assert.equal(panel.evaluate(result, "player1").hourly, 18 - 180);
    assert.equal(original.evaluate(result, "player1").hourly, 16 - 93);
    assert.equal(edited.evaluate(result, "player1").hourly, 16 - 12);
    payload = { marketData: { sword: { 4: { a: 275 } }, tea: { 0: { b: 3 } } }, timestamp: 1798369975 };
    await panel.fetchPrices(true);
    assert.deepEqual(panel.snapshot().quote(upgrade), { cost: 275, resale: null, net: null });
    assert.deepEqual(original.quote(upgrade), { cost: 230, resale: 96, net: 134 });
    assert.equal(original.basis.quoteTime, 1798369560000);
    assert.equal(edited.evaluate(result, "player1").hourly, 4);
    assert.equal(original.evaluate({ ...result, isLabyrinth: true }, "player1"), null);
});
