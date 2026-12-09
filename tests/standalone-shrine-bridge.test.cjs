const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const scriptPath = path.join(root, "MWI-Shrine-Simulator-Bridge.user.js");
const source = fs.readFileSync(scriptPath, "utf8");

assert.match(source, /@version\s+1\.0\.5\b/);
assert.match(source, /characterGuildBuffLevelMap/);
assert.match(source, /神龕戰鬥模擬器/);
assert.match(source, /https:\/\/szerra\.github\.io\/mwi-shrine-combat-simulator\//);
assert.doesNotMatch(source, /mwi-guild-data-bridge:/);
assert.doesNotMatch(source, /script\.google\.com/);
assert.doesNotMatch(source, /MWI_INTEGRATED/);

const storage = new Map();
const openedWindows = [];
const intervalCallbacks = [];
const cachedClientData = {
  type: "init_client_data",
  actionDetailMap: { "/actions/combat/fly": { type: "/action_types/combat" } },
  itemDetailMap: { "/items/test": { name: "Test Item" } },
  abilityDetailMap: {},
};

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = "";
    this.style = {};
    this.textContent = "";
  }

  get firstChild() {
    return this.children[0] || null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) || null;
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  insertBefore(child, before) {
    const index = before ? this.children.indexOf(before) : -1;
    if (index >= 0) this.children.splice(index, 0, child);
    else this.children.push(child);
  }

  querySelector(selector) {
    if (selector === '[data-mwi-shrine-bridge-entry="true"]') {
      return this.children.find(
        (child) => child.getAttribute("data-mwi-shrine-bridge-entry") === "true",
      ) || null;
    }
    if (selector.includes('NavigationBar_minorNavigationLink')) {
      return this.children.find(
        (child) => child.className.includes("NavigationBar_minorNavigationLink"),
      ) || null;
    }
    return null;
  }
}

function makeNavigation() {
  const navigation = new FakeElement("div");
  const nativeLink = new FakeElement("div");
  nativeLink.className = "NavigationBar_minorNavigationLink__native";
  nativeLink.textContent = "原生連結";
  navigation.children.push(nativeLink);
  return navigation;
}

let currentNavigation = makeNavigation();
class FakeMessageEvent {}
Object.defineProperty(FakeMessageEvent.prototype, "data", {
  configurable: true,
  get() {
    return this._data;
  },
});
const pageWindow = {
  __MWI_SHRINE_BRIDGE_TEST__: true,
  MessageEvent: FakeMessageEvent,
  open: (url, target) => openedWindows.push([url, target]),
  localStorage: {
    getItem: (key) => key === "initClientData" ? "cached" : null,
  },
  localStorageUtil: {
    getInitClientData: () => cachedClientData,
  },
};
const context = {
  console,
  window: pageWindow,
  unsafeWindow: pageWindow,
  MessageEvent: FakeMessageEvent,
  navigator: { language: "zh-TW" },
  location: { hostname: "www.milkywayidle.com" },
  document: {
    querySelector: (selector) => selector.includes("NavigationBar_minorNavigationLinks")
      ? currentNavigation
      : null,
    createElement: (tagName) => new FakeElement(tagName),
  },
  setInterval: (callback, delay) => {
    intervalCallbacks.push({ callback, delay });
    return intervalCallbacks.length;
  },
  clearInterval: () => {},
  setTimeout,
  Event,
  WeakSet,
  GM_getValue: (key, fallback) => storage.has(key) ? storage.get(key) : fallback,
  GM_setValue: (key, value) => storage.set(key, value),
  GM_registerMenuCommand: () => {},
};
vm.createContext(context);
vm.runInContext(source, context, { filename: scriptPath });

const api = pageWindow.__mwiShrineBridgeTestAPI;
assert.ok(api, "應公開測試介面");
assert.deepEqual(
  JSON.parse(storage.get("mwiShrineBridge_init_client_data")),
  cachedClientData,
  "應在遊戲沒有重送 init_client_data 時從官方快取補抓",
);

const entrySelector = '[data-mwi-shrine-bridge-entry="true"]';
let gameEntry = currentNavigation.querySelector(entrySelector);
assert.ok(gameEntry, "應在遊戲左側導覽列加入神龕模擬器入口");
assert.equal(gameEntry.className, "NavigationBar_minorNavigationLink__native");
assert.equal(gameEntry.textContent, "神龕戰鬥模擬器");
assert.equal(gameEntry.style.color, "#2e9d8f");
assert.equal(gameEntry, currentNavigation.firstChild, "入口應排在次要連結區最前面");
const entryCount = currentNavigation.children.length;
api.ensureGameSimulatorEntry();
assert.equal(currentNavigation.children.length, entryCount, "重複檢查不得加入第二個入口");
gameEntry.listeners.get("click")();
assert.deepEqual(openedWindows.pop(), [
  "https://szerra.github.io/mwi-shrine-combat-simulator/",
  "_blank",
]);
assert.equal(intervalCallbacks.length, 1);
assert.equal(intervalCallbacks[0].delay, 500);
currentNavigation = makeNavigation();
intervalCallbacks[0].callback();
gameEntry = currentNavigation.querySelector(entrySelector);
assert.ok(gameEntry, "遊戲重新繪製導覽列後應自動補回入口");

const levels = api.extractGuildCombatBuffLevels({
  characterGuildBuffLevelMap: {
    "/guild_buffs/force_combat": { level: 7 },
    "/guild_buffs/tempo_combat": 6,
    "/guild_buffs/spirit_combat": { currentLevel: 5 },
    "/guild_buffs/rarity_combat": { guildBuffLevel: 4 },
    "/guild_buffs/scholar_combat": 3,
  },
});
assert.deepEqual(
  JSON.parse(JSON.stringify(levels)),
  { force: 7, tempo: 6, spirit: 5, rarity: 4, scholar: 3 },
);
const sharedProfileShrines = api.inspectGuildCombatBuffLevels({
  guildBuffLevelMap: {
    "/guild_buffs/force_combat": 13,
    "/guild_buffs/force_skilling": 20,
    "/guild_buffs/rarity_skilling": 20,
    "/guild_buffs/tempo_combat": 12,
    "/guild_buffs/spirit_combat": 10,
    "/guild_buffs/scholar_combat": 4,
  },
});
assert.deepEqual(JSON.parse(JSON.stringify(sharedProfileShrines)), {
  levels: { force: 13, tempo: 12, spirit: 10, rarity: 0, scholar: 4 },
  missing: false,
  source: "guildBuffLevelMap",
  foundAnyLevel: true,
});
assert.deepEqual(
  JSON.parse(JSON.stringify(api.inspectGuildCombatBuffLevels({}))),
  {
    levels: { force: 0, tempo: 0, spirit: 0, rarity: 0, scholar: 0 },
    missing: true,
    source: "missing",
    foundAnyLevel: false,
  },
);

const combatType = "/talisman_types/combat";
const speed = { hrid: "/talisman_modifiers/attack_speed", grade: 4 };
const haste = { hrid: "/talisman_modifiers/ability_haste", grade: 5 };
const activeStone = { talismanTypeHrid: combatType, slotIndex: 2, modifiers: [speed] };
const belt = { itemLocationHrid: "/item_locations/belt", itemHrid: "/items/large_talisman_belt", enhancementLevel: 12 };
api.handleGamePayload({
  type: "init_client_data",
  actionDetailMap: {
    "/actions/combat/fly": { combatZoneInfo: { isDungeon: false } },
  },
  abilityDetailMap: {},
  talismanInfo: { maxGrade: 6, maxSlotCount: 3, maxModifierCount: 4 },
  talismanModifierDetailMap: {
    [speed.hrid]: { talismanTypeHrid: combatType },
    [haste.hrid]: { talismanTypeHrid: combatType },
  },
});
api.handleGamePayload({
  type: "init_character_data",
  character: { id: "233068", name: "SZERRA" },
  characterSkills: [
    { skillHrid: "/skills/stamina", level: 100 },
    { skillHrid: "/skills/intelligence", level: 100 },
    { skillHrid: "/skills/attack", level: 100 },
    { skillHrid: "/skills/melee", level: 100 },
    { skillHrid: "/skills/defense", level: 100 },
    { skillHrid: "/skills/ranged", level: 100 },
    { skillHrid: "/skills/magic", level: 100 },
  ],
  characterItems: [{ ...belt, hash: "old-belt", count: 1 }],
  characterTalismans: [
    { ...activeStone, id: 101, characterID: 233068, pendingModifiers: [haste] },
    { ...activeStone, id: 102, slotIndex: 0 },
    { ...activeStone, id: 103, slotIndex: 3, characterID: "teammate-1" },
    { ...activeStone, id: 104, slotIndex: 1, talismanTypeHrid: "/talisman_types/skilling" },
    { ...activeStone, id: 105, slotIndex: 1, modifiers: [{ ...speed, grade: 7 }] },
  ],
  characterInfo: { labyrinthAttackSpeedLevel: 8, labyrinthExperienceLevel: 4, labyrinthSkillingSuccessLevel: 10 },
  actionTypeFoodSlotsMap: { "/action_types/combat": [null, null, null] },
  actionTypeDrinkSlotsMap: { "/action_types/combat": [null, null, null] },
  combatUnit: { combatAbilities: [] },
  abilityCombatTriggersMap: {},
  consumableCombatTriggersMap: {},
  characterHouseRoomMap: {},
  characterAchievements: {},
  characterActions: [{ actionHrid: "/actions/combat/fly", difficultyTier: 0 }],
  characterGuildBuffLevelMap: {
    "/guild_buffs/force_combat": { level: 2 },
  },
});
api.handleGamePayload({
  type: "guild_updated",
  nested: {
    characterGuildBuffLevelMap: {
      "/guild_buffs/force_combat": { level: 9 },
    },
  },
});
const saved = JSON.parse(storage.get("mwiShrineBridge_init_character_data"));
assert.equal(saved.characterGuildBuffLevelMap["/guild_buffs/force_combat"].level, 9);
assert.equal(storage.has("mwi-guild-data-bridge:api-url"), false);

const [exportObj, playerNames, importedPositions] = api.constructGroupExportObj();
const selfExport = JSON.parse(exportObj[1]);
assert.equal(playerNames[0], "SZERRA");
assert.equal(importedPositions[0], true);
assert.equal(selfExport.guildCombatBuffLevels.force, 9);
assert.deepEqual(selfExport.guildBuffs, { "/guild_buffs/force_combat": 9 });
assert.deepEqual(selfExport.player.equipment, [belt]);
assert.deepEqual(selfExport.player.slottedTalismans, [activeStone]);
assert.deepEqual(selfExport.labyrinth, { labyrinthAttackSpeedLevel: 8, labyrinthExperienceLevel: 4 });

api.handleGamePayload({
  type: "talismans_updated",
  deletedTalismanIds: ["101"],
  endCharacterTalismans: [{ ...activeStone, id: 102, slotIndex: 1, modifiers: [haste] }],
});
api.handleGamePayload({ type: "character_info_updated", characterInfo: {
  labyrinthCombatDamageLevel: 12, labyrinthCriticalRateLevel: 2, labyrinthCastSpeedLevel: 5,
} });
api.handleGamePayload({ type: "items_updated", endCharacterItems: [
  { hash: "old-belt", count: 0 }, { ...belt, hash: "new-belt", enhancementLevel: 15, count: 1 },
] });
const updatedSelf = JSON.parse(api.constructGroupExportObj()[0][1]);
assert.deepEqual(updatedSelf.player.slottedTalismans, [{ ...activeStone, slotIndex: 1, modifiers: [haste] }]);
assert.deepEqual(updatedSelf.labyrinth, {
  labyrinthCombatDamageLevel: 12, labyrinthCriticalRateLevel: 2, labyrinthCastSpeedLevel: 5,
});
assert.deepEqual(updatedSelf.player.equipment, [{ ...belt, enhancementLevel: 15 }]);

saved.partyInfo = {
  party: { actionHrid: "/actions/combat/fly", difficultyTier: 0 },
  partySlotMap: {
    1: { characterID: "233068" },
    2: { characterID: "teammate-1" },
  },
};
api.handleGamePayload({ type: "party_updated", partyInfo: saved.partyInfo });
api.handleGamePayload({
  type: "profile_shared",
  profile: {
    characterSkills: [
      { characterID: "teammate-1", skillHrid: "/skills/stamina", level: 90 },
      { characterID: "teammate-1", skillHrid: "/skills/intelligence", level: 90 },
      { characterID: "teammate-1", skillHrid: "/skills/attack", level: 90 },
      { characterID: "teammate-1", skillHrid: "/skills/melee", level: 90 },
      { characterID: "teammate-1", skillHrid: "/skills/defense", level: 90 },
      { characterID: "teammate-1", skillHrid: "/skills/ranged", level: 90 },
      { characterID: "teammate-1", skillHrid: "/skills/magic", level: 90 },
    ],
    sharableCharacter: { name: "TEAMMATE" },
    wearableItemMap: { "/item_locations/belt": { itemHrid: belt.itemHrid, enhancementLevel: 10 } },
    slottedTalismans: [{ ...activeStone, slotIndex: 3, modifiers: [haste, speed] }],
    characterInfo: { labyrinthCriticalRateLevel: 6 },
    equippedAbilities: [],
    abilityCombatTriggersMap: {},
    consumableCombatTriggersMap: {},
    characterHouseRoomMap: {},
    characterAchievements: {},
    guildBuffLevelMap: {
      "/guild_buffs/force_combat": 13,
      "/guild_buffs/force_skilling": 20,
      "/guild_buffs/rarity_skilling": 20,
      "/guild_buffs/tempo_combat": 12,
      "/guild_buffs/spirit_combat": 10,
      "/guild_buffs/scholar_combat": 4,
    },
  },
});
const [partyExports, partyNames, partyPositions] = api.constructGroupExportObj();
assert.equal(partyNames[1], "TEAMMATE");
assert.equal(partyPositions[1], true);
const teammateExport = JSON.parse(partyExports[2]);
assert.deepEqual(teammateExport.guildCombatBuffLevels, {
  force: 13,
  tempo: 12,
  spirit: 10,
  rarity: 0,
  scholar: 4,
});
assert.equal(teammateExport.guildCombatBuffLevelsMissing, false);
assert.equal(teammateExport.guildCombatBuffLevelsSource, "guildBuffLevelMap");
assert.deepEqual(teammateExport.guildBuffs, {
  "/guild_buffs/force_combat": 13, "/guild_buffs/tempo_combat": 12,
  "/guild_buffs/spirit_combat": 10, "/guild_buffs/scholar_combat": 4,
});
assert.deepEqual(teammateExport.player.equipment, [{ ...belt, enhancementLevel: 10 }]);
assert.deepEqual(teammateExport.player.slottedTalismans, [{ ...activeStone, slotIndex: 3, modifiers: [haste, speed] }]);
assert.deepEqual(teammateExport.labyrinth, { labyrinthCriticalRateLevel: 6 });
assert.deepEqual(JSON.parse(partyExports[1]), updatedSelf);

const missingShrineProfile = JSON.parse(JSON.stringify(
  JSON.parse(storage.get("mwiShrineBridge_profile_export_list"))[0],
));
delete missingShrineProfile.profile.guildBuffLevelMap;
delete missingShrineProfile.profile.characterInfo;
delete missingShrineProfile.profile.slottedTalismans;
storage.set(
  "mwiShrineBridge_profile_export_list",
  JSON.stringify([missingShrineProfile]),
);
const [missingShrineExports] = api.constructGroupExportObj();
const missingShrineTeammate = JSON.parse(missingShrineExports[2]);
assert.deepEqual(missingShrineTeammate.guildCombatBuffLevels, {
  force: 0,
  tempo: 0,
  spirit: 0,
  rarity: 0,
  scholar: 0,
});
assert.equal(missingShrineTeammate.guildCombatBuffLevelsMissing, true);
assert.equal(missingShrineTeammate.guildCombatBuffLevelsSource, "missing");
assert.equal(missingShrineTeammate.guildBuffs, undefined);
assert.equal(missingShrineTeammate.labyrinth, undefined);
assert.equal(missingShrineTeammate.player.slottedTalismans, undefined);
api.handleGamePayload({ type: "party_updated", partyInfo: null });
assert.equal(api.constructGroupExportObj()[6], false);

async function checkDifficultyImport() {
  const zone = "/actions/combat/fly";
  let selectedTier;
  const difficultySelect = {
    options: ["0", "1", "2", "3", "4", "5"].map(value => ({
      value,
      set selected(selected) { if (selected) selectedTier = value; },
    })),
  };
  const otherControl = { options: [{ value: zone }], click() {}, dispatchEvent() {} };
  context.document.querySelector = selector =>
    selector === "select#selectDifficulty" ? difficultySelect : otherControl;
  context.console = { ...console, log() {} };
  context.setTimeout = () => {};

  for (const isParty of [false, true]) {
    for (const [tier, expected] of [[0, "0"], ["0", "0"], [2, "2"], [undefined, "3"], [null, "3"], ["", "3"], [9, "3"]]) {
      const character = structuredClone(saved);
      const action = { actionHrid: zone, difficultyTier: tier };
      if (isParty) character.partyInfo.party = action;
      else {
        delete character.partyInfo;
        character.characterActions = [action];
      }
      storage.set("mwiShrineBridge_init_character_data", JSON.stringify(character));
      selectedTier = "3";
      await api.importDataForAmvoidguy({ style: {} });
      assert.equal(selectedTier, expected, `party=${isParty}, tier=${JSON.stringify(tier)}`);
    }
  }

  const idleCharacter = { ...saved, characterActions: [] };
  delete idleCharacter.partyInfo;
  storage.set("mwiShrineBridge_init_character_data", JSON.stringify(idleCharacter));
  selectedTier = "3";
  await api.importDataForAmvoidguy({ style: {} });
  assert.equal(selectedTier, "3", "沒有戰鬥行動時應保留目前選擇的難度");
}

checkDifficultyImport().then(() => console.log("standalone shrine bridge checks passed"))
  .catch(error => { console.error(error); process.exitCode = 1; });
