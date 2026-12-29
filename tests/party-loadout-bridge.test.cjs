const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = path.resolve(__dirname, "..", "MWI-Shrine-Simulator-Bridge.user.js");
const source = readFileSync(script, "utf8");
const combat = "/action_types/combat";
const zone = "/actions/combat/enchanted_fortress";
const hand = "/item_locations/main_hand";
const head = "/item_locations/head";
const names = { 11: "Leader", 22: "Teammate A", 33: "Teammate B" };
const food = "/items/star_fruit_yogurt";
const drink = "/items/critical_coffee";
const cake = "/items/spaceberry_cake";
const haste = "/talisman_modifiers/ability_haste";
const stone = { slotIndex: 1, talismanTypeHrid: "/talisman_types/combat", modifiers: [{ hrid: haste, grade: 5 }] };
const trigger = {
  dependencyHrid: "/combat_trigger_dependencies/self",
  conditionHrid: "/combat_trigger_conditions/missing_mp",
  comparatorHrid: "/combat_trigger_comparators/greater_than_equal", value: 600,
};
const skills = characterID => ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]
  .map(skill => ({ characterID, skillHrid: "/skills/" + skill, level: 100 + characterID }));
const ability = (characterID, slotNumber, name) =>
  ({ characterID, slotNumber, abilityHrid: "/abilities/" + name, level: 50 + slotNumber });
const item = (characterID, itemLocationHrid, itemHrid, enhancementLevel = 0) =>
  ({ characterID, itemLocationHrid, itemHrid, enhancementLevel, count: 1 });

function party(...members) {
  return {
    party: { id: 99, actionHrid: zone, difficultyTier: 0 },
    partySlotMap: Object.fromEntries(members.map((characterID, i) =>
      [i + 1, { characterID, characterLoadoutID: characterID + 700, isReady: true }])),
    sharableCharacterMap: Object.fromEntries(members.map(id => [id, { name: names[id] }])),
  };
}

function profile(id) {
  return {
    sharableCharacter: { name: names[id] }, characterSkills: skills(id),
    wearableItemMap: {
      [hand]: item(id, hand, "/items/cheese_sword", 8),
      [head]: item(id, head, "/items/red_culinary_hat", 9),
    },
    equippedAbilities: [ability(id, 2, "heal")],
    abilityCombatTriggersMap: { "/abilities/heal": [trigger] },
    consumableCombatTriggersMap: { [food]: [{ ...trigger, value: 250 }] },
    slottedTalismans: [{ ...stone, slotIndex: 2 }],
    characterInfo: { labyrinthCriticalRateLevel: 4 },
    characterHouseRoomMap: { dojo: { houseRoomHrid: "/house_rooms/dojo", level: 7 } },
    characterAchievements: [{ achievementHrid: "/achievements/fly", isCompleted: true }],
    guildBuffLevelMap: { "/guild_buffs/force_combat": 13 },
  };
}

function loadout(id = 22, weapon = "/items/rainbow_sword") {
  return {
    sharableCharacter: { name: names[id] }, hasLoadout: true, actionTypeHrid: combat,
    wearableItemMap: {
      [hand]: item(id, hand, weapon, 17),
      "/item_locations/belt": item(id, "/item_locations/belt", "/items/dragon_belt", 12),
    },
    missingItemLocationHridMap: {},
    equippedAbilities: [ability(id, 5, "cleave"), ability(id, 1, "speed_aura"),
      ability(id, 4, "sweep"), ability(id, 2, "frenzy")],
    slottedTalismans: [{ ...stone, characterID: id }],
    combatConsumables: [drink, food].map(hrid => ({ ...item(id, "/item_locations/inventory", hrid), count: 521 })),
    abilityCombatTriggersMap: { "/abilities/sweep": null },
    consumableCombatTriggersMap: { [food]: [trigger], [drink]: null },
  };
}

// Fresh prototypes per test so the userscript wraps the real call path only once.
// All inputs go through WebSocket.send and the MessageEvent.data getter.
function setup(ids = [11, 22], shared = ids.slice(1)) {
  class FakeWebSocket {
    constructor() { this.url = "wss://api.milkywayidle.com/ws"; this.sent = []; }
    send(data) { this.sent.push(data); }
  }
  class FakeMessageEvent {
    constructor(socket, data) { this.currentTarget = this.target = socket; this.raw = data; }
    get data() { return this.raw; }
  }
  const storage = new Map();
  const page = { __MWI_SHRINE_BRIDGE_TEST__: true, WebSocket: FakeWebSocket, MessageEvent: FakeMessageEvent };
  vm.runInNewContext(source, {
    ...page, window: page, unsafeWindow: page, console: { ...console, info() {}, log() {} },
    location: { hostname: "www.milkywayidle.com" }, navigator: { language: "zh-TW" },
    document: { querySelector: () => null }, URL, Event, structuredClone,
    setInterval: () => 1, clearInterval() {}, setTimeout, clearTimeout,
    GM_getValue: (key, fallback) => storage.get(key) ?? fallback,
    GM_setValue: (key, value) => storage.set(key, value), GM_registerMenuCommand() {},
  }, { filename: script });
  const socket = new FakeWebSocket();
  function receive(message, target = socket) {
    const raw = JSON.stringify(message);
    const event = new FakeMessageEvent(target, raw);
    assert.equal(event.data, raw);
    assert.equal(event.data, raw, "multiple listeners see the same original message");
  }
  const request = (characterId, context = "party", target = socket) => {
    const raw = JSON.stringify({ type: "view_loadout",
      viewLoadoutData: { characterId, context, kind: context === "party" ? "" : "combat" } });
    const sent = target.sent.length;
    target.send(raw);
    assert.deepEqual(target.sent.slice(sent), [raw], "native send receives the original request exactly once");
  };
  const reply = (data, target = socket) => receive({ type: "loadout_shared", loadout: data }, target);
  const group = () => page.__mwiShrineBridgeTestAPI.constructGroupExportObj();
  const member = (position = 2) => JSON.parse(group()[0][position]);
  const show = (data = loadout(), id = 22) => { request(id); reply(data); };
  const changeParty = partyInfo => receive({ type: "party_updated", partyInfo });
  receive({
    type: "init_client_data",
    actionDetailMap: { [zone]: { combatZoneInfo: { isDungeon: true } } },
    itemDetailMap: {
      [food]: { categoryHrid: "/item_categories/food" },
      [cake]: { categoryHrid: "/item_categories/food" },
      [drink]: { categoryHrid: "/item_categories/drink" },
    },
    abilityDetailMap: Object.fromEntries(["heal", "frenzy", "sweep", "cleave", "speed_aura"]
      .map(name => ["/abilities/" + name, { isSpecialAbility: name === "speed_aura" }])),
    talismanModifierDetailMap: { [haste]: { talismanTypeHrid: stone.talismanTypeHrid } },
  });
  receive({
    type: "init_character_data", character: { id: 11, name: names[11] },
    characterSkills: skills(11), characterActions: [],
    characterItems: [item(11, head, "/items/red_culinary_hat", 5)],
    characterGuildBuffLevelMap: { "/guild_buffs/tempo_combat": 11 },
    actionTypeFoodSlotsMap: { [combat]: [] }, actionTypeDrinkSlotsMap: { [combat]: [] },
    combatUnit: { combatAbilities: [] }, abilityCombatTriggersMap: {}, consumableCombatTriggersMap: {},
    characterHouseRoomMap: {}, characterAchievements: {}, partyInfo: party(...ids),
  });
  for (const id of shared) receive({ type: "profile_shared", profile: profile(id) });
  assert.equal(socket.sent.length, 0, "import must not send any automatic requests");
  return { socket, receive, request, reply, show, group, member, changeParty, otherSocket: () => new FakeWebSocket() };
}

const weapon = player => player.player.equipment.find(e => e.itemLocationHrid === hand)?.itemHrid;
const slots = player => player.abilities.map(a => a?.abilityHrid || "");
const equipped = list => list.map(entry => entry?.itemHrid).filter(Boolean);

test("party loadout replaces current gear and previous battle supplies but keeps the teammate's personal data", () => {
  const { socket, receive, show, group, member } = setup();
  const self = member(1);
  const current = member();
  assert.equal(weapon(current), "/items/cheese_sword");
  receive({ type: "new_battle", players: [11, 22].map(id => ({
    character: { id }, combatConsumables: [{ itemHrid: "/items/wisdom_coffee" }, { itemHrid: "/items/marsberry_cake" }],
  })) });
  assert.deepEqual(equipped(member().drinks[combat]), ["/items/wisdom_coffee"]);
  show();
  receive({ type: "profile_shared", profile: profile(22) });
  const [, namesOut, positions, area, tier, dungeon, isParty] = group();
  assert.deepEqual([namesOut[0], namesOut[1], positions[0], positions[1], area, tier, dungeon, isParty],
    ["Leader", "Teammate A", true, true, zone, 0, true, true]);
  assert.deepEqual(member(1), self);
  const p = member();
  assert.equal(weapon(p), "/items/rainbow_sword");
  assert.equal(p.player.equipment.find(e => e.itemLocationHrid === hand).enhancementLevel, 17);
  assert.equal(p.player.equipment.some(e => e.itemLocationHrid === head), false);
  assert.deepEqual(slots(p), ["/abilities/speed_aura", "/abilities/frenzy", "", "/abilities/sweep", "/abilities/cleave"]);
  assert.equal(Number(p.abilities[4].level), 55);
  assert.deepEqual(p.player.slottedTalismans, [stone]);
  assert.deepEqual(equipped(p.food[combat]), [food]);
  assert.deepEqual(equipped(p.drinks[combat]), [drink]);
  assert.deepEqual(p.triggerMap[food], [trigger]);
  assert.deepEqual(p.triggerMap[drink], []);
  assert.deepEqual(p.triggerMap["/abilities/sweep"], []);
  assert.equal(p.triggerMap["/abilities/heal"], undefined);
  assert.equal(p.player.staminaLevel, 122);
  assert.equal(p.guildBuffs["/guild_buffs/force_combat"], 13);
  assert.equal(p.houseRooms["/house_rooms/dojo"], 7);
  assert.equal(p.achievements["/achievements/fly"], true);
  assert.equal(p.labyrinth.labyrinthCriticalRateLevel, 4);
  assert.ok(group()[7][1].loadoutTime > 0);
  assert.ok(group()[7][1].profileTime > 0);
  assert.equal(socket.sent.length, 1);
});

test("own party loadout replaces worn items without losing own levels and shrine", () => {
  const { member, group, show } = setup();
  const other = member();
  assert.equal(member(1).player.equipment[0].itemHrid, "/items/red_culinary_hat");
  show(loadout(11), 11);
  const me = member(1);
  assert.equal(weapon(me), "/items/rainbow_sword");
  assert.equal(me.player.equipment.some(e => e.itemLocationHrid === head), false);
  assert.deepEqual(me.player.slottedTalismans, [stone]);
  assert.equal(me.player.intelligenceLevel, 111);
  assert.deepEqual(me.guildBuffs, { "/guild_buffs/tempo_combat": 11 });
  assert.equal(group()[7][0].self, true);
  assert.ok(group()[7][0].loadoutTime > 0);
  assert.deepEqual(member(), other);
});

test("valid party setup bypasses stale profile combat fields even with sparse personal data", () => {
  const { show, member, receive } = setup();
  const sparse = profile(22);
  delete sparse.characterHouseRoomMap;
  delete sparse.characterAchievements;
  sparse.equippedAbilities = [ability(22, 2, "obsolete_skill")];
  receive({ type: "profile_shared", profile: sparse });
  show();
  const p = member();
  assert.equal(weapon(p), "/items/rainbow_sword");
  assert.equal(p.player.staminaLevel, 122);
  assert.deepEqual(p.houseRooms, {});
  assert.deepEqual(p.achievements, {});
  assert.deepEqual(p.triggerMap["/abilities/frenzy"], []);
});

test("a party view is invalidated when the party changes map and when it returns", () => {
  const { show, changeParty, member } = setup();
  const baseline = member();
  show();
  const other = party(11, 22);
  other.party.actionHrid = "/actions/combat/fly";
  changeParty(other);
  assert.deepEqual(member(), baseline);
  changeParty(party(11, 22));
  assert.deepEqual(member(), baseline);
});

test("unrelated sockets and mixed-owner replies cannot supply a party loadout", () => {
  const { otherSocket, request, reply, show, member } = setup();
  const baseline = member();
  const unrelated = otherSocket();
  unrelated.url = "wss://unrelated.invalid/api.milkywayidle.com/ws";
  request(22, "party", unrelated);
  reply(loadout(), unrelated);
  assert.deepEqual(member(), baseline);
  const mixed = loadout();
  mixed.combatConsumables[0].characterID = 33;
  show(mixed);
  assert.deepEqual(member(), baseline);
});

test("a loadout alone never supplies missing character levels or shifts the next party member", () => {
  const { show, group, member, receive } = setup([11, 22, 33], [33]);
  show();
  const [, people, selected, , , , , sources] = group();
  assert.equal(selected[1], false);
  assert.equal(sources[1].needsProfile, true);
  assert.equal(selected[2], true);
  assert.equal(people[2], names[33]);
  assert.equal(member(3).player.staminaLevel, 133);
  receive({ type: "profile_shared", profile: profile(22) });
  assert.equal(group()[2][1], true);
  assert.equal(weapon(member()), "/items/rainbow_sword");
  assert.equal(member().player.staminaLevel, 122);
});

test("missing gear, empty supplies, talismans and ability gaps do not pull in current or guessed items", () => {
  const { show, member } = setup();
  show({ ...loadout(), missingItemLocationHridMap: { [head]: true },
    equippedAbilities: [ability(22, 3, "sweep")], slottedTalismans: [],
    combatConsumables: [], abilityCombatTriggersMap: {}, consumableCombatTriggersMap: {} });
  const p = member();
  assert.equal(weapon(p), "/items/rainbow_sword");
  assert.equal(p.player.equipment.some(e => e.itemLocationHrid === head), false);
  assert.deepEqual(slots(p), ["", "", "/abilities/sweep", "", ""]);
  assert.deepEqual(p.player.slottedTalismans ?? [], []);
  assert.deepEqual(equipped(p.food[combat]), []);
  assert.deepEqual(equipped(p.drinks[combat]), []);
});

test("reported missing items and zero stock are excluded with a warning and no slot compaction", () => {
  const { show, group, member } = setup();
  const data = loadout();
  data.wearableItemMap[head] = item(22, head, "/items/rainbow_helmet", 16);
  data.wearableItemMap[hand].count = 0;
  data.missingItemLocationHridMap[head] = true;
  data.combatConsumables.find(c => c.itemHrid === food).count = 0;
  data.combatConsumables.push(item(22, "/item_locations/inventory", cake));
  show(data);
  const p = member();
  assert.deepEqual(p.player.equipment.map(e => e.itemHrid), ["/items/dragon_belt"]);
  assert.deepEqual(p.food[combat].slice(0, 2).map(c => c.itemHrid), ["", cake]);
  assert.deepEqual(equipped(p.drinks[combat]), [drink]);
  assert.equal(p.triggerMap[food], undefined);
  const lost = group()[7][1].missing;
  for (const key of [head, hand, food]) assert.ok(lost.includes(key), "missing warning for " + key);
});

test("unsolicited, different socket, non-combat and guild trial replies cannot replace a party profile", () => {
  const { socket, member, request, reply, show, otherSocket } = setup();
  const baseline = member();
  const trial = loadout(22, "/items/azure_mace");
  reply(trial);
  assert.deepEqual(member(), baseline);
  request(22, "guild_trial");
  reply(trial);
  assert.deepEqual(member(), baseline);
  show({ ...trial, actionTypeHrid: "/action_types/mining" });
  assert.deepEqual(member(), baseline);
  request(22);
  reply(trial, otherSocket());
  assert.deepEqual(member(), baseline);
  reply(loadout());
  assert.equal(weapon(member()), "/items/rainbow_sword");
  request(22, "guild_trial");
  reply(trial);
  assert.equal(weapon(member()), "/items/rainbow_sword");
  assert.equal(socket.sent.length, 4);
});

test("a matching name cannot authorize another character's equipment", () => {
  const { show, member } = setup();
  const baseline = member();
  show({ ...loadout(33), sharableCharacter: { name: names[22] } });
  assert.deepEqual(member(), baseline);
});

test("ambiguous party and guild views for one character are rejected in either order", () => {
  for (const first of ["party", "guild_trial"]) {
    const { request, reply, member, show } = setup();
    const baseline = member();
    request(22, first);
    request(22, first === "party" ? "guild_trial" : "party");
    reply(loadout(22, "/items/azure_mace"));
    assert.deepEqual(member(), baseline);
    reply(loadout());
    assert.deepEqual(member(), baseline);
    show();
    assert.equal(weapon(member()), "/items/rainbow_sword");
  }
});

test("two rapid party requests remain associated with their characters even with reversed replies", () => {
  const { request, reply, member } = setup([11, 22, 33]);
  request(22);
  request(33);
  reply(loadout(33, "/items/rainbow_mace"));
  reply(loadout(22));
  assert.equal(weapon(member(2)), "/items/rainbow_sword");
  assert.equal(weapon(member(3)), "/items/rainbow_mace");
});

test("a confirmed empty selection clears the prior party snapshot and restores profile fallback", () => {
  const { show, member } = setup();
  const baseline = member();
  show();
  assert.equal(weapon(member()), "/items/rainbow_sword");
  show({ sharableCharacter: { name: names[22] }, hasLoadout: false });
  assert.deepEqual(member(), baseline);
});

test("a changed loadout ID invalidates saved and pending data, including delayed responses", () => {
  const { member, show, request, reply, changeParty } = setup();
  const baseline = member();
  show();
  assert.equal(weapon(member()), "/items/rainbow_sword");
  request(22);
  const updated = party(11, 22);
  updated.partySlotMap[2].characterLoadoutID++;
  changeParty(updated);
  assert.deepEqual(member(), baseline);
  reply(loadout());
  assert.deepEqual(member(), baseline);
  show(loadout(22, "/items/rainbow_mace"));
  assert.equal(weapon(member()), "/items/rainbow_mace");
});

test("leaving and rejoining does not resurrect a previously viewed party loadout", () => {
  const { group, member, show, changeParty } = setup();
  const baseline = member();
  show();
  assert.equal(weapon(member()), "/items/rainbow_sword");
  changeParty(null);
  assert.equal(group()[6], false);
  changeParty(party(11, 22));
  assert.deepEqual(member(), baseline);
});
