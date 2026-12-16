const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

let Ability, CombatSimulator, CombatUtilities, Consumable, Monster, Player, Trigger, workerMath;
const second = 1e9;

before(async () => {
    const context = vm.createContext({
        console, EventTarget, Event, CustomEvent, structuredClone, onmessage: null,
        location: "https://simulator.invalid/0.bundle.js",
    });
    context.self = context;
    const load = name => vm.runInContext(fs.readFileSync(path.join(__dirname, "..", name), "utf8"), context);
    context.importScripts = url => load(new URL(url).pathname.slice(1));
    load("0.bundle.js");
    await new Promise(resolve => setImmediate(resolve));
    context.webpackChunkmwicombatsimulator.push([["charge-test"], {}, requireModule => {
        [Ability, CombatSimulator, CombatUtilities, Consumable, Monster, Player, Trigger] =
            ["ability", "combatSimulator", "combatUtilities", "consumable", "monster", "player", "trigger"].map(
                name => requireModule("./src/combatsimulator/" + name + ".js").default
            );
    }]);
    // Exercise successful hits and control procs deterministically.
    workerMath = vm.runInContext("Math", context);
    workerMath.random = () => 0.01;
});

function startCast(playerIsCaster = false) {
    const player = Player.createFromDTO({
        hrid: "player1", equipment: {}, houseRooms: {}, achievements: {}, abilities: [], food: [], drinks: [],
        staminaLevel: 160, intelligenceLevel: 160, attackLevel: 160, meleeLevel: 160,
        defenseLevel: 160, rangedLevel: 160, magicLevel: 160,
    });
    const dragon = new Monster("/monsters/sky_dragon");
    player.reset();
    dragon.reset();
    const sim = new CombatSimulator([player], null, null);
    sim.enemies = [dragon];
    sim.simulationTime = 0;
    const caster = playerIsCaster ? player : dragon;
    const opponent = playerIsCaster ? dragon : player;
    const ability = playerIsCaster ? new Ability("/abilities/fireball", 1) :
        dragon.abilities.find(a => a?.hrid === "/abilities/dragonbreath");
    caster.abilities = [ability];
    caster.combatDetails.combatStats.castSpeed = 0;
    ability.lastUsed = Number.MIN_SAFE_INTEGER;
    sim.addNextAttackEvent(caster);
    const findCast = () => sim.eventQueue.getMatching(event => event.source === caster && event.ability === ability);
    assert.equal(findCast()?.time, ability.castDuration);
    return { sim, caster, opponent, ability, findCast };
}

function checkCharge({ caster, opponent, sim }, expected) {
    for (const [comparator, result] of [["is_active", expected], ["is_inactive", !expected]]) {
        const trigger = new Trigger("/combat_trigger_dependencies/targeted_enemy",
            "/combat_trigger_conditions/charging_status", "/combat_trigger_comparators/" + comparator);
        assert.equal(trigger.isActive(opponent, caster, [opponent], [caster], sim.simulationTime), result);
    }
}

function hitWith({ sim, opponent }, hrid) {
    const control = new Ability("/abilities/" + hrid, 1);
    sim.simulationTime = second / 2;
    sim.processAbilityDamageEffect(opponent, control, control.abilityEffects[0]);
}

test("Finisher applies at half health and below, before resistance", t => {
    const { caster, opponent } = startCast();
    caster.combatDetails.combatStats.finisher = 0.3;
    const target = opponent.combatDetails;
    const effect = new Ability("/abilities/dragonbreath", 1).abilityEffects[0];
    t.mock.method(CombatUtilities, "randomInt", () => 400);
    target.maxHitpoints = 2000;
    target.totalOverallResistance = 100;
    for (const [hp, expected] of [[1001, 200], [1000, 260], [999, 260]]) {
        target.currentHitpoints = hp;
        assert.equal(CombatUtilities.processAttack(caster, opponent, effect).damageDone, expected);
    }
});

test("Dragonbreath uses Attack versus Defense, Overall Resistance and Dragon Scale Coffee", t => {
    const { caster, opponent } = startCast();
    const effect = new Ability("/abilities/dragonbreath", 1).abilityEffects[0];
    const defender = opponent.combatDetails;
    caster.combatDetails.attackLevel = 90;
    // The Test engine derives Overall Resistance while updating combat details.
    function setDefenses(level, armor, water, nature, fire) {
        opponent.defenseLevel = level;
        const resistances = { armor, water_resistance: water, nature_resistance: nature, fire_resistance: fire };
        for (const [name, total] of Object.entries(resistances)) {
            opponent.combatBuffs[name] = {
                typeHrid: "/buff_types/" + name, flatBoost: total - 0.2 * level, ratioBoost: 0,
            };
        }
        opponent.updateCombatDetails();
    }
    setDefenses(90, 170, 60, 30, 0);
    assert.equal(defender.totalOverallResistance, 100);
    let hitRoll = 0.4999;
    t.mock.method(workerMath, "random", () => hitRoll);
    t.mock.method(CombatUtilities, "randomInt", (min, max) => {
        assert.equal(min, 200);
        assert.equal(max, 400);
        return max;
    });
    function cast() {
        defender.currentHitpoints = defender.maxHitpoints;
        return CombatUtilities.processAttack(caster, opponent, effect);
    }

    // 400 maximum damage against (170 + (60 + 30 + 0) / 3) / 2 = 100 resistance.
    assert.equal(cast().damageDone, 200);
    hitRoll = 0.5001;
    assert.equal(cast().didHit, false);
    hitRoll = 0.4999;

    const coffee = new Consumable("/items/dragon_scale_coffee");
    const shouldDrink = () => coffee.triggers[0].isActive(opponent, caster, [opponent], [caster], 0);
    assert.equal(shouldDrink(), true);
    const buff = coffee.buffs[0];
    opponent.combatBuffs[buff.uniqueHrid] = buff;
    assert.equal(buff.flatBoost, 400);
    assert.equal(cast().damageDone, 67); // 400 damage against 100 base + 400 from the coffee.
    assert.equal(shouldDrink(), false);
    delete opponent.combatBuffs[buff.uniqueHrid];

    setDefenses(190, -100, 0, 0, 0);
    assert.equal(defender.totalOverallResistance, -50);
    const hitChance = 100 ** 1.4 / (100 ** 1.4 + 200 ** 1.4);
    hitRoll = hitChance - 0.0001;
    assert.equal(cast().damageDone, 600);
    hitRoll = hitChance + 0.0001;
    assert.equal(cast().didHit, false);
});

test("Dragonbreath charges for its full cast and resolves once", async () => {
    const battle = startCast();
    assert.equal(battle.ability.isCharged, true);
    assert.equal(battle.findCast().time, 5 * second);
    assert.equal(battle.ability.lastUsed, 0);
    checkCharge(battle, true);
    const event = battle.sim.eventQueue.getNextEvent();
    battle.sim.simulationTime = event.time;
    await battle.sim.processEvent(event);
    checkCharge(battle, false);
    // The cooldown starts when the dragon starts charging and is not restarted on impact.
    assert.equal(battle.ability.lastUsed, 0);
    assert.equal(battle.findCast(), null);
    assert.ok(battle.sim.simResult.attacks[battle.caster.hrid][battle.opponent.hrid][battle.ability.hrid]);
});

test("a player's configured charging trigger schedules an interrupt before Dragonbreath lands", async () => {
    const battle = startCast();
    const trigger = new Trigger("/combat_trigger_dependencies/targeted_enemy",
        "/combat_trigger_conditions/charging_status", "/combat_trigger_comparators/is_active");
    const stun = new Ability("/abilities/stunning_blow", 1, [trigger]);
    battle.opponent.abilities = [stun];
    battle.sim.addNextAttackEvent(battle.opponent);
    const event = battle.sim.eventQueue.getNextEvent();
    assert.equal(event.ability, stun);
    assert.ok(event.time < 5 * second);
    battle.sim.simulationTime = event.time;
    await battle.sim.processEvent(event);
    assert.equal(battle.caster.isStunned, true);
    assert.equal(battle.findCast(), null);
    checkCharge(battle, false);
});

for (const [hrid, status] of [["stunning_blow", "isStunned"], ["silencing_shot", "isSilenced"]]) {
    test(hrid + " interrupts Dragonbreath and retains ordinary player casting behavior", () => {
        for (const playerIsCaster of [false, true]) {
            const battle = startCast(playerIsCaster);
            checkCharge(battle, !playerIsCaster);
            hitWith(battle, hrid);
            assert.equal(battle.caster[status], true);
            assert.equal(battle.findCast(), null);
            assert.equal(battle.ability.lastUsed, playerIsCaster ? Number.MIN_SAFE_INTEGER : 0);
            if (!playerIsCaster) {
                battle.caster.isStunned = false;
                battle.caster.isSilenced = false;
                battle.caster.combatDetails.combatStats.abilityHaste = 0;
                const canCast = time => battle.ability.shouldTrigger(time, battle.caster, battle.opponent,
                    [battle.caster], [battle.opponent]);
                assert.equal(canCast(20 * second - 1), false);
                assert.equal(canCast(20 * second), true);
            }
            checkCharge(battle, false);
        }
    });
}

test("blind allows the pending charge to finish and a cleared encounter drops its charge", () => {
    const battle = startCast();
    const pending = battle.findCast();
    hitWith(battle, "natures_veil");
    assert.equal(battle.caster.isBlinded, true);
    assert.equal(battle.findCast(), pending);
    checkCharge(battle, true);
    battle.sim.eventQueue.clear();
    checkCharge(battle, false);
});
