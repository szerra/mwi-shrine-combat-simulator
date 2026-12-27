const { before, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

let dungeonRewardRates, dungeonEconomy, items, actions;
before(async () => {
    ({ dungeonRewardRates, dungeonEconomy } = await import("../js/dungeon-economy.js"));
    const bundle = fs.readFileSync(path.join(__dirname, "../bundle.js"), "utf8");
    const runtime = bundle.indexOf("__webpack_require__.m =");
    assert.ok(runtime > 0);
    const data = vm.runInNewContext(bundle.slice(0, runtime) + "return __webpack_require__;})()");
    items = data("./src/combatsimulator/data/itemDetailMap.json");
    actions = data("./src/combatsimulator/data/actionDetailMap.json");
});

const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-10, value + " != " + expected);
const info = name => actions["/actions/combat/" + name].combatZoneInfo.dungeonInfo;
const run = { numberOfPlayers: 5, difficultyTier: 1, dungeonsCompleted: 10, dungeonsFailed: 4 };

test("all five dungeons charge entry only for normal chests and opening keys for both types", () => {
    const dungeons = Object.values(actions).filter(action => action.combatZoneInfo?.isDungeon);
    assert.equal(dungeons.length, 5);
    for (const action of dungeons) {
        const dungeon = action.combatZoneInfo.dungeonInfo;
        const [normal, refined] = dungeon.rewardDropTable.map(drop => drop.itemHrid);
        const key = items[normal].openKeyItemHrid;
        assert.ok(key);
        assert.equal(items[refined].openKeyItemHrid, key);
        for (const [difficultyTier, count] of [[0, 0], [1, 3.6], [2, 10]]) {
            const { drops, costs } = dungeonEconomy({ ...run, difficultyTier }, "player2", dungeon, items);
            assert.equal(drops.get(normal), 10);
            close(drops.get(refined) ?? 0, count);
            assert.equal(costs.size, 2);
            assert.equal(costs.get(dungeon.keyItemHrid), 10);
            close(costs.get(key), 10 + count);
            assert.equal(drops.has("/items/purity_rune"), difficultyTier > 0);
        }
    }
});

test("solo chest quantity keeps fractional expectations while direct rewards roll once per clear", () => {
    const battle = { ...run, numberOfPlayers: 1, combatDropQuantity: { player3: 0.295 } };
    const dungeon = info("constellation_temple");
    const [normal, refined, rune] = dungeonRewardRates(battle, "player3", dungeon);
    assert.equal(normal.chance, 1);
    close(normal.perClear, 6.475);
    close(refined.chance, 0.36);
    close(refined.perClear, 2.331);
    close(rune.chance, 0.036);
    close(rune.quantity, 0.36);
    const { costs } = dungeonEconomy(battle, "player3", dungeon, items);
    close(costs.get("/items/constellation_entry_key"), 64.75);
    close(costs.get("/items/constellation_chest_key"), 88.06);
});

test("party members pay for their own chests with their own bonuses and level penalty", () => {
    const party = {
        ...run, numberOfPlayers: 2, difficultyTier: 2,
        combatDropQuantity: { player1: 0.2, player5: 0.1 },
        debuffOnLevelGap: { player1: 0, player5: -0.3 },
    };
    const dungeon = info("pirate_cove");
    const leader = dungeonEconomy(party, "player1", dungeon, items);
    const member = dungeonEconomy(party, "player5", dungeon, items);
    close(leader.costs.get(dungeon.keyItemHrid), 30);
    close(member.costs.get(dungeon.keyItemHrid), 19.25);
    close(member.costs.get("/items/pirate_chest_key"), 38.5);
    close(member.drops.get("/items/purity_rune"), 0.784);
    assert.equal(leader.drops.get("/items/purity_rune"), member.drops.get("/items/purity_rune"));
});

test("wipes and unfinished attempts yield no rewards or key costs", () => {
    const battle = { ...run, dungeonsCompleted: 0 };
    const { drops, costs } = dungeonEconomy(battle, "player1", info("chimerical_den"), items);
    assert.equal(drops.size, 0);
    assert.equal(costs.size, 0);
});
