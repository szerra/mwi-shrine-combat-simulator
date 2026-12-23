const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

let Ability, CombatSimulator, CombatUtilities, Monster, Player, workerMath;

before(async () => {
    const worker = vm.createContext({
        console, EventTarget, Event, CustomEvent, structuredClone, onmessage: null,
        location: "https://simulator.invalid/0.bundle.js",
    });
    worker.self = worker;
    const load = name => vm.runInContext(fs.readFileSync(path.join(__dirname, "..", name), "utf8"), worker);
    worker.importScripts = url => load(new URL(url).pathname.slice(1));
    load("0.bundle.js");
    await new Promise(resolve => setImmediate(resolve));
    worker.webpackChunkmwicombatsimulator.push([["reflect-test"], {}, get => {
        [Ability, CombatSimulator, CombatUtilities, Monster, Player] =
            ["ability", "combatSimulator", "combatUtilities", "monster", "player"].map(
                name => get("./src/combatsimulator/" + name + ".js").default
            );
    }]);
    workerMath = vm.runInContext("Math", worker);
    workerMath.random = () => 0.01;
});

function battle() {
    const player = Player.createFromDTO({
        hrid: "player1", equipment: {}, houseRooms: {}, achievements: {}, abilities: [], food: [], drinks: [],
        staminaLevel: 160, intelligenceLevel: 160, attackLevel: 160, meleeLevel: 160,
        defenseLevel: 160, rangedLevel: 160, magicLevel: 160,
    });
    const enemy = new Monster("/monsters/skunk");
    for (const unit of [player, enemy]) {
        unit.reset();
        Object.assign(unit.combatDetails, {
            currentHitpoints: 5000, maxHitpoints: 5000, totalArmor: 0,
            totalFireResistance: 0, totalNatureResistance: 0, totalWaterResistance: 0,
            defensiveMaxDamage: 100, smashMaxDamage: 100,
        });
    }
    player.combatDetails.combatStats.combatStyleHrid = "/combat_styles/smash";
    Object.assign(enemy.combatDetails.combatStats, {
        physicalAmplify: 0.5, waterAmplify: 1, natureAmplify: 0.25, fireAmplify: 0.75,
        physicalThorns: 0.8, elementalThorns: 0.8, retaliation: 0.5,
        criticalRate: 1, criticalDamage: 0.5,
    });
    const sim = new CombatSimulator([player], { isDungeon: true, encountersKilled: 2 }, null);
    sim.enemies = [enemy];
    sim.simulationTime = 1e9;
    return { player, enemy, sim };
}

test("thorns use the owner's matching amplify and retaliation always uses the owner's physical amplify", t => {
    t.mock.method(CombatUtilities, "randomInt", (_, max) => max);
    for (const [type, thorns] of [["physical", 120], ["water", 160], ["nature", 100], ["fire", 140]]) {
        for (const critical of [false, true]) {
            const { player, enemy } = battle();
            player.combatDetails.combatStats.damageType = "/damage_types/" + type;
            enemy.combatDetails.combatStats.criticalRate = Number(critical);
            const hit = CombatUtilities.processAttack(player, enemy);
            assert.equal(hit.isCrit, false);
            assert.equal(hit.thornsIsCrit, critical);
            assert.equal(hit.retaliationIsCrit, critical);
            assert.equal(hit.thornDamageDone, thorns * (critical ? 1.5 : 1));
            assert.equal(hit.retaliationDamageDone, critical ? 225 : 150);
            assert.equal(player.combatDetails.currentHitpoints, 5000 - hit.thornDamageDone - hit.retaliationDamageDone);
        }
    }
});

test("incoming attack, thorns and retaliation can roll different critical outcomes", t => {
    const { player, enemy } = battle();
    t.mock.method(CombatUtilities, "randomInt", (_, max) => max);
    // Incoming crit and hit, thorns crit, retaliation hit and crit.
    const rolls = [0.8, 0.01, 0.8, 0.01, 0.2];
    t.mock.method(workerMath, "random", () => rolls.shift());
    enemy.combatDetails.combatStats.criticalRate = 0.5;
    const hit = CombatUtilities.processAttack(player, enemy);
    assert.equal(hit.thornsIsCrit, false);
    assert.equal(hit.retaliationIsCrit, true);
    assert.equal(hit.thornDamageDone, 120);
    assert.equal(hit.retaliationDamageDone, 225);
});

for (const action of ["attack", "spell", "parry"]) {
    test("dungeon logs retain both reflected criticals exactly once on " + action, () => {
        const { player, enemy, sim } = battle();
        if (action === "attack") {
            sim.processAutoAttackEvent({ source: player });
        } else {
            const cast = new Ability("/abilities/aqua_arrow", 1);
            if (action === "parry") player.combatDetails.combatStats.parry = 1;
            sim.processAbilityDamageEffect(action === "parry" ? enemy : player, cast, cast.abilityEffects[0]);
        }
        const logs = sim.getOrderedWipeLogs();
        const thorns = action === "spell" ? "elementalThorns" : "physicalThorns";
        assert.deepEqual(Array.from(logs, log => log.ability), [thorns, "retaliation"]);
        assert.equal(logs[0].beforeHp, 5000);
        assert.equal(logs[0].afterHp, logs[1].beforeHp);
        assert.equal(logs[1].afterHp, player.combatDetails.currentHitpoints);
        for (const log of logs) {
            assert.equal(log.isCrit, true);
            assert.equal(log.target, player.hrid);
            assert.equal(log.source, enemy.hrid);
            assert.equal(log.playersHp[0].current, log.afterHp);
            assert.equal(log.beforeHp - log.afterHp, log.damage);
            const hits = sim.simResult.attacks[enemy.hrid][player.hrid][log.ability];
            assert.deepEqual(Object.entries(hits), [[String(log.damage), 1]]);
        }
    });
}

test("the last reflected hit is logged before the attacker's life steal", t => {
    t.mock.method(CombatUtilities, "randomInt", (_, max) => max);
    const { player, sim } = battle();
    player.combatDetails.combatStats.lifeSteal = 0.5;
    sim.processAutoAttackEvent({ source: player });
    const [thorns, retaliation] = sim.getOrderedWipeLogs();
    assert.equal(thorns.beforeHp, 5000);
    assert.equal(thorns.afterHp, 4820);
    assert.equal(retaliation.beforeHp, 4820);
    assert.equal(retaliation.afterHp, 4595);
    assert.equal(player.combatDetails.currentHitpoints, 4645);

    const ui = fs.readFileSync(path.join(__dirname, "..", "bundle.js"), "utf8");
    const start = ui.indexOf("function groupLogsByTime(");
    const groupLogs = vm.runInNewContext(ui.slice(start, ui.indexOf("// #endregion", start)) + "groupLogsByTime");
    const logs = sim.getOrderedWipeLogs();
    const original = structuredClone(logs);
    const groups = groupLogs(logs);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].logs.at(-1).playersHp[0].current, 4595);
    assert.deepEqual(structuredClone(logs), original);
});
