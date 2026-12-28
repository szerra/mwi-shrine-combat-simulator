const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

const second = 1e9;
let Ability, CombatSimulator, Monster, Player, Zone;

before(async () => {
    const worker = vm.createContext({
        console: { ...console, log() {} }, EventTarget, Event, CustomEvent, structuredClone, onmessage: null,
        location: "https://simulator.invalid/0.bundle.js",
    });
    worker.self = worker;
    const load = name => vm.runInContext(fs.readFileSync(path.join(__dirname, "..", name), "utf8"), worker);
    worker.importScripts = url => load(new URL(url).pathname.slice(1));
    load("0.bundle.js");
    await new Promise(resolve => setImmediate(resolve));
    worker.webpackChunkmwicombatsimulator.push([["combat-status-test"], {}, requireModule => {
        [Ability, CombatSimulator, Monster, Player, Zone] = ["ability", "combatSimulator", "monster", "player", "zone"].map(
            name => requireModule("./src/combatsimulator/" + name + ".js").default
        );
    }]);
    vm.runInContext("Math", worker).random = () => 0.25;
});

function battle(zone = null) {
    const player = Player.createFromDTO({
        hrid: "player1", equipment: {}, houseRooms: {}, achievements: {}, abilities: [], food: [], drinks: [],
        staminaLevel: 160, intelligenceLevel: 160, attackLevel: 160, meleeLevel: 160,
        defenseLevel: 160, rangedLevel: 160, magicLevel: 160,
    });
    player.reset();
    const sim = new CombatSimulator([player], zone, null);
    sim.simulationTime = 0;
    return sim;
}

test("events at the same time stay FIFO after removal and after clearing the queue", () => {
    const queue = battle().eventQueue;
    const add = (type, time = second) => queue.addEvent({ type, time });
    const take = count => Array.from({ length: count }, () => queue.getNextEvent().type);
    add("first");
    add("removed");
    add("later", 2 * second);
    add("second");
    add("earlier", 0);
    add("third");
    add("fourth");
    queue.clearEventsOfType("removed");
    assert.deepEqual(take(6), ["earlier", "first", "second", "third", "fourth", "later"]);

    add("discarded", 0);
    queue.clear();
    add("one");
    add("two");
    add("three");
    add("four");
    assert.deepEqual(take(4), ["one", "two", "three", "four"]);
    assert.equal(queue.getNextEvent(), undefined);
});

function manaTick(source, time, manapointRestore, totalTicks = 1) {
    return {
        type: "consumableTick", source, time, currentTick: 1, totalTicks,
        consumable: { hrid: "/items/star_fruit_yogurt", manapointRestore },
    };
}

test("simulation includes every tick at the deadline, excludes later ticks and uses the requested duration", async () => {
    for (const [limit, restored] of [[2 * second, 7], [2 * second - 1, 1]]) {
        const sim = battle();
        const [player] = sim.players;
        // Replace only this battle's opening encounter with a known timeline.
        sim.processCombatStartEvent = () => {
            player.combatDetails.currentManapoints = 0;
            sim.eventQueue.addEvent(manaTick(player, second, 1));
            sim.eventQueue.addEvent(manaTick(player, 2 * second, 2));
            sim.eventQueue.addEvent(manaTick(player, 2 * second, 4));
            sim.eventQueue.addEvent(manaTick(player, 2 * second + 1, 8));
        };
        const result = await sim.simulate(limit);
        assert.equal(result.simulatedTime, limit);
        assert.equal(result.manapointsGained.player1["/items/star_fruit_yogurt"], restored);
    }
});

function blindedCaster() {
    const sim = battle();
    const [player] = sim.players;
    sim.enemies = [new Monster("/monsters/orion")];
    sim.enemies[0].reset();
    const spell = new Ability("/abilities/firestorm", 1, []);
    player.abilities = [spell];
    player.isBlinded = true;
    return { sim, player, spell };
}

test("a blinded player waiting for a cooldown is not woken by mana recovery", async () => {
    const { sim, player, spell } = blindedCaster();
    player.combatDetails.currentManapoints = spell.manaCost;
    spell.lastUsed = 0;
    sim.addNextAttackEvent(player);
    await sim.processEvent(manaTick(player, spell.cooldownDuration, 1));
    assert.equal(player.combatDetails.currentManapoints, spell.manaCost + 1);
    assert.equal(sim.eventQueue.getNextEvent()?.type, undefined);
    assert.equal(player.isOutOfMana, false);
});

test("a blinded player short of mana retries the spell only after an effective recovery tick", async () => {
    const { sim, player, spell } = blindedCaster();
    player.combatDetails.currentManapoints = spell.manaCost - 1;
    sim.addNextAttackEvent(player);
    assert.equal(player.isOutOfMana, true);
    // One MP over two ticks rounds down to zero on the first tick.
    await sim.processEvent(manaTick(player, second, 1, 2));
    assert.equal(player.combatDetails.currentManapoints, spell.manaCost - 1);
    const next = sim.eventQueue.getNextEvent();
    assert.equal(next.type, "consumableTick");
    await sim.processEvent(next);
    assert.equal(player.combatDetails.currentManapoints, spell.manaCost);
    const retry = sim.eventQueue.getNextEvent();
    assert.equal(retry.type, "awaitCooldownEvent");
    assert.equal(retry.time, next.time);
    await sim.processEvent(retry);
    assert.equal(player.isOutOfMana, false);
    const cast = sim.eventQueue.getNextEvent();
    assert.equal(cast.type, "abilityCastEndEvent");
    assert.equal(cast.source, player);
    assert.equal(cast.ability, spell);
    assert.equal(sim.eventQueue.getNextEvent(), undefined);
});

test("simultaneous deaths on the last dungeon wave cause one wipe and no clear", async () => {
    const zone = new Zone("/actions/combat/constellation_temple", 0);
    zone.encountersKilled = zone.dungeonSpawnInfo.maxWaves;
    const sim = battle(zone);
    sim.startNewEncounter();
    assert.deepEqual(Array.from(sim.enemies, unit => unit.hrid), ["/monsters/orion"]);

    // Resolve a fatal hit and fatal reflected damage at the same timestamp.
    sim.simulationTime = second;
    sim.enemies[0].combatDetails.currentHitpoints = 0;
    sim.players[0].combatDetails.currentHitpoints = 0;
    assert.equal(sim.checkEncounterEnd(), true);
    assert.equal(sim.simResult.encounters, 0);
    assert.equal(sim.simResult.lastDungeonFinishTime, 0);
    assert.equal(sim.simResult.wipeEvents.length, 1);
    assert.equal(sim.simResult.wipeEvents[0].wave, zone.dungeonSpawnInfo.maxWaves);
    assert.equal(sim.eventQueue.containsEventOfType("enemyRespawn"), false);

    const restart = sim.eventQueue.getNextEvent();
    assert.equal(restart.type, "combatStart");
    assert.equal(sim.eventQueue.containsEventOfType("combatStart"), false);
    sim.simulationTime = restart.time;
    await sim.processEvent(restart);
    assert.equal(zone.dungeonsFailed, 1);
    assert.equal(zone.dungeonsCompleted, 0);
    assert.equal(zone.encountersKilled - 1, 1);
    assert.ok(sim.players[0].combatDetails.currentHitpoints > 0);
});

test("a revived knight loses Frenzy at its original expiry time", async () => {
    const sim = battle();
    const knight = new Monster("/monsters/enchanted_knight");
    const bishop = new Monster("/monsters/enchanted_bishop");
    sim.enemies = [knight, bishop];
    knight.reset();
    bishop.reset();
    const interval = () => knight.combatDetails.combatStats.attackInterval;
    const original = interval();
    const frenzy = knight.abilities.find(a => a?.hrid === "/abilities/frenzy");
    const revive = bishop.abilities.find(a => a?.hrid === "/abilities/revive");
    sim.simulationTime = second;
    const expiresAt = sim.simulationTime + frenzy.abilityEffects[0].buffs[0].duration;
    sim.processAbilityBuffEffect(knight, frenzy, frenzy.abilityEffects[0]);
    assert.ok(interval() < original);

    sim.simulationTime = 2 * second;
    knight.combatDetails.currentHitpoints = 0;
    sim.eventQueue.clearEventsForUnit(knight);
    sim.simulationTime = 4 * second;
    sim.processAbilityReviveEffect(bishop, revive, revive.abilityEffects[0]);
    assert.ok(knight.combatDetails.currentHitpoints > 0);
    assert.ok(interval() < original);
    const expiry = sim.eventQueue.getMatching(e => e.type === "checkBuffExpiration" && e.source === knight);
    assert.equal(expiry?.time, expiresAt);
    sim.simulationTime = expiresAt;
    await sim.processEvent(expiry);
    assert.equal(interval(), original);
});

test("ending blindness during a stun cannot queue an early monster swing", () => {
    const sim = battle();
    const monster = new Monster("/monsters/orion");
    monster.reset();
    sim.enemies = [monster];
    monster.isBlinded = true;
    monster.isStunned = true;
    monster.blindExpireTime = second;
    monster.stunExpireTime = 3 * second;
    sim.simulationTime = monster.blindExpireTime;
    sim.processBlindExpirationEvent({ source: monster });
    assert.equal(monster.isBlinded, false);
    assert.equal(monster.isStunned, true);
    assert.equal(sim.eventQueue.getMatching(e => e.source === monster), null);

    sim.simulationTime = monster.stunExpireTime;
    sim.processStunExpirationEvent({ source: monster });
    const swing = sim.eventQueue.getNextEvent();
    assert.equal(swing.type, "autoAttack");
    assert.equal(swing.source, monster);
    assert.equal(swing.time, sim.simulationTime + monster.combatDetails.combatStats.attackInterval);
    assert.equal(sim.eventQueue.getMatching(e => e.source === monster), null);
});

test("promotion finishes the pawn's timer and starts a separate timer until the new form dies", () => {
    const sim = battle();
    const pawn = new Monster("/monsters/enchanted_pawn", 2);
    pawn.reset();
    sim.enemies = [pawn];
    sim.enrageBeginTime = second;
    sim.simResult.updateTimeSpentAlive(pawn.hrid, true, second);
    const record = unit => sim.simResult.timeSpentAlive.find(row => row.name === unit.hrid);

    sim.simulationTime = 20 * second;
    const promote = pawn.abilities.find(a => a?.hrid === "/abilities/promote");
    assert.equal(sim.tryUseAbility(pawn, promote), true);
    const promoted = sim.enemies[0];
    assert.equal(promoted.hrid, "/monsters/enchanted_rook");
    assert.equal(promoted.difficultyTier, pawn.difficultyTier);
    assert.equal(record(pawn).alive, false);
    assert.equal(record(pawn).timeSpentAlive, 19 * second);
    assert.equal(sim.simResult.deaths[pawn.hrid], undefined);
    assert.equal(record(promoted).alive, true);
    assert.equal(record(promoted).spawnedAt, sim.simulationTime);

    sim.simulationTime += second;
    sim.processDamageOverTimeTickEvent({
        sourceRef: sim.players[0], target: promoted, damage: promoted.combatDetails.currentHitpoints,
        currentTick: 1, totalTicks: 1,
    });
    assert.equal(sim.simResult.deaths[promoted.hrid], 1);
    assert.equal(record(promoted).alive, false);
    assert.equal(record(promoted).timeSpentAlive, second);
    assert.equal(record(pawn).timeSpentAlive, 19 * second);
});
