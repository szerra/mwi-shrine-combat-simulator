const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { before, test } = require("node:test");

let Ability, CombatSimulator, CombatUtilities, Monster, Player, monsters, abilities, workerMath;
const second = 1e9;
const maxTier = new Map();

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
    context.webpackChunkmwicombatsimulator.push([["monster-actions"], {}, requireModule => {
        [Ability, CombatSimulator, CombatUtilities, Monster, Player] =
            ["ability", "combatSimulator", "combatUtilities", "monster", "player"].map(
                name => requireModule("./src/combatsimulator/" + name + ".js").default
            );
        monsters = requireModule("./src/combatsimulator/data/combatMonsterDetailMap.json");
        abilities = requireModule("./src/combatsimulator/data/abilityDetailMap.json");
        // T2 dungeons can spawn enemies with an inherent +4 tier. Include those on top of T0–T5.
        const actions = requireModule("./src/combatsimulator/data/actionDetailMap.json");
        for (const id of Object.keys(monsters)) maxTier.set(id, 5);
        for (const { combatZoneInfo: zone, maxDifficulty } of Object.values(actions)) {
            if (!zone?.isDungeon) continue;
            const waves = zone.dungeonInfo;
            const spawns = Object.values(waves.randomSpawnInfoMap).flatMap(pool => pool.spawns);
            for (const spawn of spawns.concat(Object.values(waves.fixedSpawnsMap).flat())) {
                const id = spawn.combatMonsterHrid;
                maxTier.set(id, Math.max(maxTier.get(id), spawn.difficultyTier + maxDifficulty));
            }
        }
    }]);
    // Force successful hits, CC and pierce rolls in this worker only.
    workerMath = vm.runInContext("Math", context);
    workerMath.random = () => 0.001;
});

function player(hrid) {
    const target = Player.createFromDTO({
        hrid, equipment: {}, houseRooms: {}, achievements: {}, abilities: [], food: [], drinks: [],
        staminaLevel: 10000, intelligenceLevel: 160, attackLevel: 160, defenseLevel: 0,
        meleeLevel: 160, rangedLevel: 160, magicLevel: 160,
    });
    target.reset();
    return target;
}

function monster(hrid, tier = 0, roomLevel = 0) {
    const unit = new Monster(hrid, tier, roomLevel);
    unit.reset();
    return unit;
}

// Test the scaling function over its whole input range, including combinations
// a particular zone does not spawn. The test client rounds HP/MP and floors ns.
test("every monster uses the test client's attack stats, timing, style and element including dungeon offsets", t => {
    const target = player("player1");
    t.mock.method(CombatUtilities, "randomInt", (min, max) => max);
    for (const {hrid, combatDetails: base} of Object.values(monsters)) {
        const stats = base.combatStats;
        for (let tier = 0; tier <= maxTier.get(hrid); tier++) {
            const label = hrid + " T" + tier;
            const source = monster(hrid, tier);
            const actual = source.combatDetails;
            const level = (name, rate = 0.25) => (base[name + "Level"] + 20 * tier) * (1 + rate * tier);
            const attack = level("attack");
            assert.equal(actual.maxHitpoints, Math.round(10 * (10 + level("stamina", 0.5)) * (1 + (stats.maxHitpointsRatio || 0))), label);
            assert.equal(actual.maxManapoints, Math.round(10 * (10 + level("intelligence")) * (1 + (stats.maxManapointsRatio || 0))), label);
            const interval = Math.floor(stats.attackInterval / (1 + attack / 2000));
            assert.equal(actual.combatStats.attackInterval, interval, label);
            assert.equal(actual.combatStats.castSpeed, attack / 2000 + (stats.castSpeed || 0), label);
            assert.equal(actual.combatStats.combatStyleHrid, stats.combatStyleHrids[0], label);
            assert.equal(actual.combatStats.damageType, stats.damageType, label);
            for (const style of ["stab", "smash", "slash", "magic", "ranged"]) {
                const skill = ["magic", "ranged"].includes(style) ? style : "melee";
                assert.equal(actual[style + "AccuracyRating"], (10 + attack) * (1 + (stats[style + "Accuracy"] || 0)), label);
                assert.equal(actual[style + "MaxDamage"], (10 + level(skill)) * (1 + (stats[style + "Damage"] || 0)), label);
                assert.equal(actual[style + "EvasionRating"], (10 + level("defense", 0.15)) * (1 + (stats[style + "Evasion"] || 0)), label);
            }
            // Resolve a max roll against zero resistance, including reduced auto damage on casters.
            const style = stats.combatStyleHrids[0].split("/").at(-1);
            const element = stats.damageType.split("/").at(-1);
            const max = actual[style + "MaxDamage"] * (1 + (stats[element + "Amplify"] || 0));
            target.combatDetails.currentHitpoints = target.combatDetails.maxHitpoints;
            const hit = CombatUtilities.processAttack(source, target);
            assert.equal(hit.damageDone, Math.ceil(max * (1 + (stats.autoAttackDamage || 0))), label);
        }
    }
});

test("Mimic has the new base interval, stab damage and HP at room level 100", () => {
    const id = "/monsters/mimic";
    const details = monster(id, 0, 100).combatDetails;
    assert.equal(monsters[id].combatDetails.combatStats.attackInterval, 1.5 * second);
    assert.equal(details.stabMaxDamage, 110);
    assert.equal(details.maxHitpoints, 4400);
});

test("first monster cooldowns use 30–70% or 10–40% after haste, even in labyrinth and trial fights", t => {
    const special = new Set(["critical_aura", "fierce_aura", "guardian_aura", "mystic_aura", "speed_aura",
        "insanity", "invincible", "promote", "revive"].map(name => "/abilities/" + name));
    const now = 119 * second;
    let roll = 0;
    t.mock.method(workerMath, "random", () => roll);
    for (const entry of Object.values(monsters)) {
        const unit = monster(entry.hrid, entry.isLabyrinthMonster || entry.isGuildMonster ? 0 : 5,
            entry.isLabyrinthMonster ? 120 : 0);
        for (roll of [0, 0.5, 0.999999999]) {
            unit.reset(now);
            for (const skill of unit.abilities.filter(Boolean)) {
                const cooldown = skill.cooldownDuration * 100 / (100 + unit.combatDetails.combatStats.abilityHaste);
                const fraction = special.has(skill.hrid) ? 0.1 + 0.3 * roll : 0.3 + 0.4 * roll;
                assert.ok(Math.abs(skill.lastUsed + cooldown - now - cooldown * fraction) <= 1.001,
                    entry.hrid + " " + skill.hrid + " roll " + roll);
            }
        }
    }
});

function compareFields(actual, expected, keys, label) {
    for (const key of keys) assert.equal(actual[key], expected[key], label + " " + key);
}

test("all monster skill slots respect unlock tiers, order, level, default triggers and scaled effects", () => {
    const checked = new Set();
    for (const entry of Object.values(monsters)) {
        for (let tier = 0; tier <= maxTier.get(entry.hrid); tier++) {
            const source = monster(entry.hrid, tier);
            const unlocked = entry.abilities.filter(a => a.minDifficultyTier <= tier);
            const slots = source.abilities.filter(Boolean);
            assert.equal(slots.length, unlocked.length, entry.hrid);
            for (const [i, skill] of slots.entries()) {
                const expected = abilities[unlocked[i].abilityHrid];
                const label = entry.hrid + " T" + tier + " " + expected.hrid;
                checked.add(expected.hrid);
                assert.equal(skill.level, unlocked[i].level, label);
                compareFields(skill, expected, ["hrid", "isCharged", "isSpecialAbility", "manaCost", "castDuration", "cooldownDuration"], label);
                assert.equal(skill.triggers.length, expected.defaultCombatTriggers.length, label);
                skill.triggers.forEach((trigger, j) => compareFields(trigger, expected.defaultCombatTriggers[j],
                    ["dependencyHrid", "conditionHrid", "comparatorHrid", "value"], label));
                assert.equal(skill.abilityEffects.length, expected.abilityEffects.length, label);
                skill.abilityEffects.forEach((effect, j) => {
                    const data = expected.abilityEffects[j];
                    compareFields(effect, data, ["targetType", "effectType", "combatStyleHrid", "damageType",
                        "damageOverTimeRatio", "damageOverTimeDuration", "hpDrainRatio", "pierceChance", "spendHpRatio",
                        "blindChance", "blindDuration", "stunChance", "stunDuration", "silenceChance", "silenceDuration"], label);
                    for (const key of ["bonusAccuracyRatio", "armorDamageRatio", "overallResistanceDamageRatio", "baseDamageFlat", "baseDamageRatio"]) {
                        const name = key.replace(/^baseD/, "d");
                        assert.equal(effect[name], data[key] + (skill.level - 1) * data[key + "LevelBonus"], label + " " + key);
                    }
                    assert.equal(effect.buffs?.length, data.buffs?.length, label);
                    effect.buffs?.forEach((buff, k) => {
                        const base = data.buffs[k];
                        compareFields(buff, base, ["typeHrid", "uniqueHrid", "duration"], label);
                        for (const field of ["ratioBoost", "flatBoost"]) {
                            assert.equal(buff[field], base[field] + (skill.level - 1) * base[field + "LevelBonus"], label);
                        }
                    });
                });
            }
        }
        if (entry.isLabyrinthMonster) {
            for (const [i, skill] of monster(entry.hrid, 0, 1).abilities.entries()) {
                if (skill) assert.equal(skill.level, Math.max(1, Math.trunc(entry.abilities[i].level / 100)), entry.hrid);
            }
        }
    }
    assert.deepEqual([...checked].sort(), Object.keys(abilities).sort());
});

function encounter(source, players) {
    const sim = new CombatSimulator(players, null, null);
    sim.enemies = [source];
    sim.simulationTime = 0;
    return sim;
}

function* monsterSkills() {
    for (const owner of Object.values(monsters)) {
        for (const slot of owner.abilities) {
            for (let tier = slot.minDifficultyTier; tier <= maxTier.get(owner.hrid); tier++) {
                yield { hrid: owner.hrid, id: slot.abilityHrid, tier };
            }
        }
    }
}

test("every unlocked monster skill can trigger and resolve on its intended targets including dungeon offsets", async () => {
    for (const {hrid, id, tier} of monsterSkills()) {
        const data = abilities[id];
        const label = hrid + " T" + tier + " " + id;
        const source = monster(hrid, tier);
        const skill = source.abilities.find(a => a?.hrid === id);
        source.abilities = [skill];
        skill.lastUsed = Number.MIN_SAFE_INTEGER;
        const sim = encounter(source, [player("player1"), player("player2")]);
        const ally = monster(source.hrid === "/monsters/taurus" ? "/monsters/orion" : "/monsters/taurus");
        const dead = monster(source.hrid === "/monsters/leo" ? "/monsters/pegasus" : "/monsters/leo");
        sim.enemies.push(ally, dead);
        // Heals and revival should not trigger until there is a suitable target.
        if (data.abilityEffects.some(effect => ["/ability_effect_types/heal", "/ability_effect_types/revive"].includes(effect.effectType))) {
            assert.equal(skill.shouldTrigger(0, source, sim.players[0], sim.enemies, sim.players), false, label);
        }
        const hp = source.combatDetails.currentHitpoints = Math.floor(0.8 * source.combatDetails.maxHitpoints);
        const allyHp = ally.combatDetails.currentHitpoints = Math.floor(0.25 * ally.combatDetails.maxHitpoints);
        dead.combatDetails.currentHitpoints = 0;
        sim.addNextAttackEvent(source);
        const cast = sim.eventQueue.getNextEvent();
        assert.equal(cast?.ability?.hrid, id, label);
        assert.equal(cast.time, data.castDuration / (1 + source.combatDetails.combatStats.castSpeed), label);
        sim.simulationTime = cast.time;
        await sim.processEvent(cast);
        for (const effect of data.abilityEffects) {
            const kind = effect.effectType.split("/").at(-1);
            let targets = [source];
            if (effect.targetType === "allAllies") targets = [source, ally];
            if (effect.targetType === "lowestHpAlly") targets = [ally];
            if (kind === "damage") {
                targets = effect.targetType === "allEnemies" || effect.pierceChance === 1 ? sim.players : [sim.players[0]];
                const hits = sim.simResult.attacks[source.hrid] ?? {};
                for (const unit of sim.players) {
                    assert.equal(Boolean(hits[unit.hrid]?.[id]), targets.includes(unit), label + " " + unit.hrid);
                }
                for (const target of targets) {
                    assert.ok(target.combatDetails.currentHitpoints < target.combatDetails.maxHitpoints, label);
                    if (effect.damageOverTimeRatio) {
                        assert.ok(sim.eventQueue.getMatching(e => e.type === "damageOverTime" && e.target === target), label);
                    }
                    if (effect.stunChance) assert.ok(target.isStunned, label);
                    if (effect.silenceChance) assert.ok(target.isSilenced, label);
                    if (effect.blindChance) assert.ok(target.isBlinded, label);
                }
            }
            for (const target of targets) {
                for (const buff of effect.buffs ?? []) {
                    assert.ok(Object.values(target.combatBuffs).some(b => b.uniqueHrid === buff.uniqueHrid && b.typeHrid === buff.typeHrid), label);
                }
                if (kind === "heal") assert.ok(target.combatDetails.currentHitpoints > (target === ally ? allyHp : hp), label);
            }
            if (kind === "spend_hp") assert.ok(source.combatDetails.currentHitpoints < hp, label);
            if (kind === "revive") assert.ok(dead.combatDetails.currentHitpoints > 0, label);
            if (kind === "promote") assert.notEqual(sim.enemies[0], source, label);
        }
    }
});

test("Constellation Temple monsters try ready skills in slot order before returning to auto attacks", async () => {
    for (const name of ["leo", "taurus", "gemini", "pegasus", "draco", "orion"]) {
        for (let tier = 0; tier <= 2; tier++) {
            const source = monster("/monsters/" + name, tier);
            const sim = encounter(source, [player("player1"), player("player2")]);
            // Control initial availability, then let the real queue schedule subsequent actions.
            for (const skill of source.abilities) if (skill) skill.lastUsed = Number.MIN_SAFE_INTEGER;
            sim.addNextAttackEvent(source);
            const expected = monsters[source.hrid].abilities.map(slot => slot.abilityHrid);
            expected.push("autoAttack");
            for (let count = 0; count < 50 && expected.length; count++) {
                const event = sim.eventQueue.getNextEvent();
                if (event.source === source && (event.ability || event.type === "autoAttack")) {
                    assert.equal(event.ability?.hrid ?? event.type, expected.shift(), name + " T" + tier);
                }
                sim.simulationTime = event.time;
                await sim.processEvent(event);
            }
            assert.equal(expected.length, 0, name + " T" + tier);
        }
    }
});

test("Orion charges Meteor Shower, hits every living player once and keeps the original cooldown on interruption", async () => {
    for (const interrupt of [null, "stunning_blow", "silencing_shot"]) {
        const orion = monster("/monsters/orion");
        const sim = encounter(orion, Array.from({ length: 5 }, (_, i) => player("player" + (i + 1))));
        sim.players[2].combatDetails.currentHitpoints = 0;
        const meteor = orion.abilities.find(a => a?.hrid === "/abilities/meteor_shower");
        // Isolate the base charge duration. The all-skills test covers cast speed.
        orion.combatDetails.combatStats.castSpeed = 0;
        meteor.lastUsed = Number.MIN_SAFE_INTEGER;
        sim.addNextAttackEvent(orion);
        const pending = () => sim.eventQueue.getMatching(e => e.source === orion && e.ability === meteor);
        assert.equal(pending()?.time, 5 * second);
        assert.equal(orion.isCharged, true);
        assert.equal(meteor.lastUsed, 0);
        assert.equal(meteor.cooldownDuration, 30 * second);
        if (interrupt) {
            const control = new Ability("/abilities/" + interrupt, 1);
            sim.simulationTime = second;
            sim.processAbilityDamageEffect(sim.players[0], control, control.abilityEffects[0]);
            assert.equal(orion.isStunned || orion.isSilenced, true);
            assert.equal(sim.simResult.attacks[orion.hrid], undefined);
        } else {
            const event = sim.eventQueue.getNextEvent();
            sim.simulationTime = event.time;
            await sim.processEvent(event);
            const hits = sim.simResult.attacks[orion.hrid];
            for (const target of sim.players) {
                const rolls = Object.values(hits[target.hrid]?.[meteor.hrid] ?? {});
                assert.deepEqual(rolls, target === sim.players[2] ? [] : [1]);
            }
        }
        assert.equal(pending(), null);
        assert.equal(orion.isCharged, false);
        assert.equal(meteor.lastUsed, 0);
        orion.clearCCs();
        const ready = time => meteor.shouldTrigger(time, orion, sim.players[0], sim.enemies, sim.players);
        assert.equal(ready(30 * second - 1), false);
        assert.equal(ready(30 * second), true);
    }
});
