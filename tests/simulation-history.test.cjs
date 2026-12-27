const { before, test } = require("node:test");
const assert = require("node:assert/strict");
let captureRun, summarizeArea, change;
const hour = 3.6e12;
const fixture = () => ({
    simulationTimeLimit: hour * 2,
    players: [{
        hrid: "player3", guildBuffs: { "/guild_buffs/spirit_combat": 6 },
        equipment: { "/equipment_types/head": { hrid: "/items/magicians_hat", enhancementLevel: 12 } },
        food: [null], drinks: [], abilities: [{ hrid: "/abilities/fireball", level: 45 }],
        slottedTalismans: [{ slotIndex: 2, modifiers: [{ hrid: "/talisman_modifiers/armor", grade: 3 }] }],
    }],
    extra: { personalBuffs: { mode: "personal", byPlayer: { 3: ["/items/seal_of_attack_speed"] } } },
});
const players = [{ id: "player3", hp: 1500, mp: 1900 }, { id: "player5", hp: 2300, mp: 1800 }];
const battle = {
    zoneName: "/actions/combat/infernal_abyss", difficultyTier: 4, simulatedTime: hour * 2,
    lastEncounterFinishTime: hour * 1.5, encounters: 90,
    deaths: { player3: 3, player5: 5, "/monsters/abyssal_imp": 120 },
    experienceGained: { player3: { stamina: 800, magic: 4000 } },
    attacks: {
        player3: { "/monsters/abyssal_imp": {
            autoAttack: { 600: 120, miss: 10 }, damageOverTime: { 120: 60 },
        } },
        player5: { "/monsters/abyssal_imp": { autoAttack: { 900: 80 } } },
    },
};
before(async () => {
    ({ captureRun, summarizeArea, change } = await import("../js/simulation-history.js"));
});

test("capture keeps a small independent loadout for a non-contiguous party slot", () => {
    const request = fixture();
    const record = captureRun(request, "player1", () => "Mage", () => ({ maxHitpoints: 1500, maxManapoints: 1900 }));
    const member = request.players[0];
    member.equipment["/equipment_types/head"].enhancementLevel = 20;
    member.guildBuffs["/guild_buffs/spirit_combat"] = 12;
    member.slottedTalismans[0].modifiers[0].grade = 6;
    request.extra.personalBuffs.byPlayer[3].length = 0;
    assert.equal(record.hours, 2);
    assert.equal(record.activeId, "player3");
    const [original] = record.players;
    assert.equal(original.name, "Mage");
    assert.equal(original.settings.spirit, 6);
    assert.deepEqual(original.settings.buffs, ["/items/seal_of_attack_speed"]);
    assert.deepEqual(original.settings["/equipment_types/head"], ["/items/magicians_hat", "+12"]);
    assert.deepEqual(original.settings["talisman.2"], [["/talisman_modifiers/armor", "G3"]]);
    assert.equal(original.hp, 1500);
    assert.equal(original.mp, 1900);
});

test("DPS, XP, deaths, encounters and net profit use the appropriate per-player time bases", () => {
    const area = summarizeArea(battle, players, (_, id) => ({
        noRngTotal: id === "player3" ? 5000 : 2000, expenses: 2400,
    }));
    assert.equal(area.key, "/actions/combat/infernal_abyss#4");
    assert.equal(area.shared.kills, 80);
    assert.equal(area.shared.encounters, 60);
    assert.equal(area.shared.teamDeaths, 4);
    assert.equal(area.shared.teamDps, 21);
    assert.equal(area.byPlayer.player3.dps, 11);
    assert.equal(area.byPlayer.player3.deaths, 1.5);
    assert.equal(area.byPlayer.player3.xp, 2400);
    assert.equal(area.byPlayer.player3.magic, 2000);
    assert.equal(area.byPlayer.player3.profit, 1300);
    assert.equal(area.byPlayer.player5.profit, -200);
    assert.equal(area.byPlayer.player5.xp, 0);
    assert.ok(!("attacks" in area));
});

test("dungeons include late wipes, keys and chest profits while labyrinths only show battle stats", () => {
    const dungeon = { ...battle, isDungeon: true, dungeonsCompleted: 4, dungeonsFailed: 1,
        maxWaveReached: 50, lastDungeonFinishTime: hour };
    const first = summarizeArea(dungeon, players, () => ({ noRngTotal: 9000, expenses: 7000 }));
    assert.equal(first.shared.clears, 2);
    assert.equal(first.shared.clearMinutes, 30);
    assert.equal(first.shared.wipes, 0.5);
    assert.equal(first.shared.wave, 50);
    assert.equal(first.byPlayer.player3.profit, 1000);
    assert.equal(first.byPlayer.player3.cost, 3500);
    const missing = summarizeArea(dungeon, players, () => ({ noRngTotal: 9000, expenses: null }));
    assert.equal(missing.byPlayer.player3.profit, null);
    assert.equal(missing.byPlayer.player3.cost, null);
    assert.equal(summarizeArea({ ...dungeon, dungeonsCompleted: 0 }, players).shared.clearMinutes, null);
    const maze = { ...battle, isLabyrinth: true, labyrinthName: "/monsters/dryad", roomLevel: 60,
        labyAttemptCount: 120 };
    const second = summarizeArea(maze, players);
    assert.equal(second.key, "/monsters/dryad#60");
    assert.equal(second.shared.success, 75);
    assert.equal(second.shared.attempts, 80);
    assert.equal(summarizeArea({ ...maze, labyAttemptCount: 0 }, players).shared.success, null);
});

test("comparison keeps signed differences and hides invalid percentage changes", () => {
    assert.deepEqual(change(100, 110), { diff: 10, percent: 10 });
    assert.deepEqual(change(3, 0), { diff: -3, percent: -100 });
    assert.deepEqual(change(0, 10), { diff: 10, percent: null });
    assert.deepEqual(change(-5, 10), { diff: 15, percent: null });
    assert.equal(change(null, 0), null);
});

test("expected profit never rerolls drops or rewrites the run when browsing history", async t => {
    const { createEconomy } = await import("../js/simulation-economy.js");
    const calculate = createEconomy({ items: {}, monsters: {
        "/monsters/abyssal_imp": { dropTable: [{ itemHrid: "reward", dropRate: 0.4, minCount: 1, maxCount: 1 }] },
    } });
    t.mock.method(Math, "random", () => assert.fail("Unexpected random drop roll"));
    const prices = { reward: { bid: 70 }, coffee: { ask: 25 } };
    const input = Object.freeze({ ...battle, difficultyTier: 0, numberOfPlayers: 2,
        dropRateMultiplier: { player3: 1 }, rareFindMultiplier: { player3: 1 }, combatDropQuantity: { player3: 0 },
        debuffOnLevelGap: { player3: 0 }, consumablesUsed: { player3: { coffee: 4 } } });
    const calc = (result, id) => calculate(result, id, { prices });
    const first = summarizeArea(input, players, calc);
    assert.equal(first.byPlayer.player3.profit, (24 * 67 - 100) / 2);
    prices.reward.bid = 125;
    assert.equal(summarizeArea(input, players, calc).byPlayer.player3.profit, (24 * 120 - 100) / 2);
    assert.equal(first.byPlayer.player3.profit, 754);
});
