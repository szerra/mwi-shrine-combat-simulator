const test = require("node:test");
const assert = require("node:assert/strict");
const api = import("../js/trial-setup.js");
const gear = import("../js/gear-analysis.js");
const combat = "/action_types/combat";
const trial = (slot,setup) => ({ slot, setup, key:slot, changes:[], inactive:{}, requirements:[] });
const buff = {dependencyHrid:"/combat_trigger_dependencies/self",conditionHrid:"/combat_trigger_conditions/missing_hp",
    comparatorHrid:"/combat_trigger_comparators/greater_than_equal",value:300};
const slot = (hrid,level=1,triggers=[]) => ({hrid,level,triggers});
const old = slot("/items/marsberry_cake",1,[buff]);
const food = slot("/items/spaceberry_cake",1,[{...buff,value:420,expectedStrength:null}]);
const coffee = slot("/items/super_attack_coffee");
const heal = slot("/abilities/heal",40,[buff]);
const cleave = slot("/abilities/cleave",60);
const player = {equipment:{},food:[old,null,null],drinks:[coffee,null,null],abilities:[null,heal,cleave,null,null],
    configuredFood:[old,food,null],configuredDrinks:[coffee,null,null]};
const profile = {
    player:{equipment:[],attackLevel:110}, guildBuffs:{"/guild_buffs/force_combat":18},
    food:{[combat]:[old,food,null].map(x=>({itemHrid:x?.hrid || ""}))},
    drinks:{[combat]:[coffee,null,null].map(x=>({itemHrid:x?.hrid || ""}))},
    abilities:[null,heal,cleave,null,slot("/abilities/sweep",24)].map(x=>({abilityHrid:x?.hrid||"",level:String(x?.level||1)})),
    triggerMap:{[old.hrid]:[buff],[heal.hrid]:[buff]},
};

test("a combined skill, food and coffee trial keeps levels and replaces a drink without editing the baseline",async()=>{
    const {combine} = await gear;
    const {editProfile,changePlayer} = await api;
    const before = structuredClone({player,profile});
    const next = slot("/items/lucky_coffee");
    const set = combine([trial("skill",{abilities:[null,cleave,heal,null,null]}),
        trial("coffee",{drinks:[next,null,null]}),trial("food",{food:[food,null,null]})]);
    const dto = changePlayer(player,set,{});
    assert.deepEqual(dto.abilities[1],cleave);
    assert.deepEqual(dto.abilities[2],heal);
    assert.deepEqual(dto.drinks[0],next);
    assert.equal(dto.food[0].triggers[0].value,420);
    const edited=editProfile(profile,set,player);
    assert.equal(edited.abilities[1].level,"60");
    assert.equal(edited.abilities[2].level,"40");
    assert.deepEqual(edited.abilities[4],profile.abilities[4]);
    assert.deepEqual(edited.food[combat][1],profile.food[combat][1]);
    assert.equal(edited.drinks[combat][0].itemHrid,next.hrid);
    assert.deepEqual(edited.triggerMap[food.hrid],[{...buff,value:420}]);
    assert.deepEqual(edited.guildBuffs,profile.guildBuffs);
    assert.deepEqual({player,profile},before);
});

test("applying only a trigger trial preserves every unselected category",async()=>{
    const {editProfile,describeSetup}=await api;
    const changed = trial("food",{food:[{...old,triggers:[{...buff,value:480}]},null,null]});
    const edited=editProfile(profile,changed,player);
    assert.deepEqual({...edited,triggerMap:profile.triggerMap},profile);
    const [note]=describeSetup(changed,player,null,k=>k,k=>k);
    assert.equal(note.before,note.after);
    assert.match(note.oldTrigger,/300/);
    assert.match(note.trigger,/480/);
});

test("reject full, partial or crate removals in simulation and on apply",async()=>{
    const {changePlayer,editProfile}=await api;
    for (const setup of [{food:[null,null,null]}, {food:[null,food,null]}, {drinks:[]},
        {drinks:[{hrid:""},null,null]}, {coffeeCrate:""}, {foodCrate:""}]) {
        const c = trial("food",setup);
        assert.throws(()=>changePlayer(player,c,{}),RangeError);
        assert.equal(editProfile(profile,c,player),null);
    }
});

test("a combined pouch and supply trial retains both the active item and the newly unlocked one",async()=>{
    const {changePlayer}=await api;
    const items = {bag:{equipmentDetail:{type:"/equipment_types/pouch",combatStats:{foodSlots:1,drinkSlots:0}}}};
    const changes = [{slot:"pouch",before:null,after:{hrid:"bag",enhancementLevel:0}}];
    const dto=changePlayer(player,{changes,setup:{food:[old,null,null]}},items);
    assert.deepEqual(dto.food,[old,food,null]);
    assert.deepEqual(dto.drinks,[coffee,null,null]);
    assert.throws(()=>changePlayer(player,{changes,setup:{food:[old,null,food]}},items),RangeError);
});
