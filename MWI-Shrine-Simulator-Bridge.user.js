// ==UserScript==
// @name         MWI 神龕模擬器橋接器
// @namespace    https://github.com/szerra/mwi-shrine-combat-simulator
// @version      1.0.6
// @description  神龕模擬器優先匯入隊伍戰鬥配裝、符石、技能與補給，保留個人等級、房屋和神龕。
// @author       Szerra adaptation; importer based on MWITools by bot7420, shykai, Stella
// @license      CC-BY-NC-SA-4.0
// @icon         https://www.milkywayidle.com/favicon.svg
// @homepageURL  https://szerra.github.io/mwi-shrine-combat-simulator/
// @supportURL   https://github.com/szerra/mwi-shrine-combat-simulator/issues
// @updateURL    https://szerra.github.io/mwi-shrine-combat-simulator/MWI-Shrine-Simulator-Bridge.user.js
// @downloadURL  https://szerra.github.io/mwi-shrine-combat-simulator/MWI-Shrine-Simulator-Bridge.user.js
// @match        https://www.milkywayidle.com/*
// @match        https://milkywayidle.com/*
// @match        https://test.milkywayidle.com/*
// @match        https://www.milkywayidlecn.com/*
// @match        https://milkywayidlecn.com/*
// @match        https://test.milkywayidlecn.com/*
// @match        https://szerra.github.io/mwi-shrine-combat-simulator/*
// @match        https://amvoidguy.github.io/MWICombatSimulatorTest/*
// @match        http://127.0.0.1/*
// @match        http://localhost/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @noframes
// ==/UserScript==

(function () {
  "use strict";

  const VERSION = "1.0.6";
  const PREFIX = "mwiShrineBridge_";
  const SIMULATOR_URL = "https://szerra.github.io/mwi-shrine-combat-simulator/";
  const GAME_SOCKET_HOSTS = [
    "api.milkywayidle.com/ws",
    "api-test.milkywayidle.com/ws",
    "api.milkywayidlecn.com/ws",
    "api-test.milkywayidlecn.com/ws",
  ];
  const pageWindow = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const runtime = {
    config: {
      isZH: String(navigator.language || "").toLowerCase().startsWith("zh"),
      SCRIPT_COLOR_MAIN: "#2e9d8f",
    },
  };

const LIVE_IMPORT_GUILD_KEYS = [
  "force",
  "tempo",
  "spirit",
  "rarity",
  "scholar",
];

function formatLiveImportSavedAt(timestamp) {
  const numericTimestamp = Number(timestamp);
  if (!Number.isFinite(numericTimestamp) || numericTimestamp <= 0) return "";
  return new Date(numericTimestamp).toLocaleString(
    runtime.config.isZH ? "zh-TW" : undefined,
    {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    },
  );
}

function getPersistentImportStatus() {
  const characterSavedAt =
    Number(GM_getValue("mwiShrineBridge_init_character_data_saved_at", 0)) || 0;
  const battleSavedAt = Number(GM_getValue("mwiShrineBridge_new_battle_saved_at", 0)) || 0;
  let oldestPartyProfileSavedAt = 0;
  try {
    const characterObj = JSON.parse(GM_getValue("mwiShrineBridge_init_character_data", ""));
    const selfCharacterID = String(characterObj?.character?.id ?? "");
    const partyCharacterIDs = Object.values(
      characterObj?.partyInfo?.partySlotMap ?? {},
    )
      .map((member) => String(member?.characterID ?? ""))
      .filter((characterID) => characterID && characterID !== selfCharacterID);
    const storedProfileList = JSON.parse(
      GM_getValue("mwiShrineBridge_profile_export_list", "[]"),
    );
    const profileTimes = partyCharacterIDs
      .map((characterID) => {
        const profile = Array.isArray(storedProfileList)
          ? storedProfileList.find(
              (item) => String(item?.characterID ?? "") === characterID,
            )
          : null;
        return Number(profile?.timestamp) || 0;
      })
      .filter((timestamp) => timestamp > 0);
    if (profileTimes.length)
      oldestPartyProfileSavedAt = Math.min(...profileTimes);
  } catch {
    oldestPartyProfileSavedAt = 0;
  }
  return { characterSavedAt, oldestPartyProfileSavedAt, battleSavedAt };
}

function updatePersistentImportButton(button, prefix) {
  const status = getPersistentImportStatus();
  const characterTime = formatLiveImportSavedAt(status.characterSavedAt);
  const profileTime = formatLiveImportSavedAt(status.oldestPartyProfileSavedAt);
  const battleTime = formatLiveImportSavedAt(status.battleSavedAt);
  button.style.backgroundColor = runtime.config.SCRIPT_COLOR_MAIN;
  button.textContent = characterTime
    ? runtime.config.isZH
      ? `${prefix}｜角色 ${characterTime}`
      : `${prefix} | Character ${characterTime}`
    : prefix;
  button.title = runtime.config.isZH
    ? `資料不會自動過期。角色：${characterTime || "尚未載入"}；隊友最舊：${profileTime || "無隊友快取"}；戰鬥快照：${battleTime || "無"}。重新整理遊戲頁面才更新角色與隊伍；在我的隊伍分別查看個人資料和配裝後再匯入。`
    : `Data does not expire automatically. Character: ${characterTime || "not loaded"}; oldest teammate: ${profileTime || "no teammate cache"}; battle snapshot: ${battleTime || "none"}. Refresh the game to update the character and party; open each teammate's profile and party loadout before importing.`;
}

function readGuildBuffLevelValue(value) {
  const rawLevel =
    value && typeof value === "object"
      ? (value.level ?? value.currentLevel ?? value.guildBuffLevel)
      : value;
  const level = Number(rawLevel);
  return Number.isFinite(level)
    ? Math.max(0, Math.min(20, Math.floor(level)))
    : 0;
}

function findGuildBuffLevelEntry(source, key) {
  if (!source || typeof source !== "object") {
    return { found: false, level: 0 };
  }
  const expectedHrids = [
    `/guild_buffs/${key}_combat`,
    `/guild_buffs/combat_${key}`,
  ];
  if (Array.isArray(source)) {
    const exact = source.find((entry) =>
      expectedHrids.includes(entry?.guildBuffHrid ?? entry?.hrid),
    );
    if (exact) {
      return { found: true, level: readGuildBuffLevelValue(exact) };
    }
    const fuzzy = source.find((entry) => {
      const hrid = String(
        entry?.guildBuffHrid ?? entry?.hrid ?? "",
      ).toLowerCase();
      return (
        hrid.includes(key) &&
        (hrid.includes("combat") || hrid.includes("battle")) &&
        !hrid.includes("skilling")
      );
    });
    return fuzzy
      ? { found: true, level: readGuildBuffLevelValue(fuzzy) }
      : { found: false, level: 0 };
  }
  for (const hrid of expectedHrids) {
    if (Object.prototype.hasOwnProperty.call(source, hrid)) {
      return { found: true, level: readGuildBuffLevelValue(source[hrid]) };
    }
  }
  const fuzzyKey = Object.keys(source).find((hrid) => {
    const normalized = hrid.toLowerCase();
    return (
      normalized.includes(key) &&
      (normalized.includes("combat") || normalized.includes("battle")) &&
      !normalized.includes("skilling")
    );
  });
  return fuzzyKey
    ? { found: true, level: readGuildBuffLevelValue(source[fuzzyKey]) }
    : { found: false, level: 0 };
}

function inspectGuildCombatBuffLevels(source) {
  const candidates = [
    ["guildBuffLevelMap", source?.guildBuffLevelMap],
    ["characterGuildBuffLevelMap", source?.characterGuildBuffLevelMap],
    ["characterGuildBuffMap", source?.characterGuildBuffMap],
    ["characterGuildBuffDict", source?.characterGuildBuffDict],
    ["characterGuildBuffs", source?.characterGuildBuffs],
    ["characterGuildBuffLevelDict", source?.characterGuildBuffLevelDict],
    ["guildBuffLevelDict", source?.guildBuffLevelDict],
  ];
  const presentCandidates = candidates.filter(([property, candidate]) =>
    Object.prototype.hasOwnProperty.call(source ?? {}, property) &&
    candidate &&
    typeof candidate === "object",
  );
  const levels = {};
  let foundAnyLevel = false;
  for (const key of LIVE_IMPORT_GUILD_KEYS) {
    let match = { found: false, level: 0 };
    for (const [, candidate] of presentCandidates) {
      match = findGuildBuffLevelEntry(candidate, key);
      if (match.found) break;
    }
    levels[key] = match.level;
    foundAnyLevel ||= match.found;
  }
  return {
    levels,
    missing: presentCandidates.length === 0,
    source: presentCandidates[0]?.[0] ?? "missing",
    foundAnyLevel,
  };
}

function extractGuildCombatBuffLevels(source) {
  return inspectGuildCombatBuffLevels(source).levels;
}

const LABYRINTH_COMBAT_LEVELS = [
  "labyrinthAttackSpeedLevel",
  "labyrinthCastSpeedLevel",
  "labyrinthCombatDamageLevel",
  "labyrinthCriticalRateLevel",
  "labyrinthExperienceLevel",
];

function exportCombatTalismans(talismans, characterID, client) {
  const { maxSlotCount = 3, maxModifierCount = 4, maxGrade = 6 } = client.talismanInfo ?? {};
  const type = "/talisman_types/combat";
  const slots = new Map();
  for (const talisman of talismans) {
    if (talisman?.talismanTypeHrid !== type || !Array.isArray(talisman.modifiers)) continue;
    if (talisman.characterID != null && String(talisman.characterID) !== String(characterID)) continue;
    const slotIndex = Number(talisman.slotIndex);
    if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > maxSlotCount) continue;
    const modifiers = [];
    for (const modifier of talisman.modifiers.slice(0, maxModifierCount)) {
      const hrid = modifier?.hrid;
      const grade = Number(modifier?.grade);
      if (typeof hrid !== "string" || !hrid.startsWith("/talisman_modifiers/")) continue;
      if (!Number.isInteger(grade) || grade < 1 || grade > maxGrade) continue;
      if (client.talismanModifierDetailMap && client.talismanModifierDetailMap[hrid]?.talismanTypeHrid !== type) continue;
      modifiers.push({ hrid, grade });
    }
    if (modifiers.length) slots.set(slotIndex, { talismanTypeHrid: type, slotIndex, modifiers });
  }
  return [...slots.values()].sort((a, b) => a.slotIndex - b.slotIndex);
}

function applyCombatProfile(playerObj, source, client, characterID) {
  const shrineData = inspectGuildCombatBuffLevels(source);
  playerObj.guildCombatBuffLevels = shrineData.levels;
  playerObj.guildCombatBuffLevelsMissing = shrineData.missing;
  playerObj.guildCombatBuffLevelsSource = shrineData.source;
  if (shrineData.foundAnyLevel) {
    playerObj.guildBuffs = Object.fromEntries(
      Object.entries(shrineData.levels)
        .filter(([, level]) => level > 0)
        .map(([key, level]) => [`/guild_buffs/${key}_combat`, level]),
    );
  }

  const talismans = source.characterTalismans ?? source.slottedTalismans;
  if (Array.isArray(talismans)) {
    playerObj.player.slottedTalismans = exportCombatTalismans(talismans, characterID, client);
  }

  const labyrinth = {};
  for (const key of LABYRINTH_COMBAT_LEVELS) {
    const level = Number(source.characterInfo?.[key] ?? source.labyrinth?.[key]);
    if (Number.isInteger(level) && level > 0 && level <= 12) labyrinth[key] = level;
  }
  if (Object.keys(labyrinth).length) playerObj.labyrinth = labyrinth;
}

function getStoredBattleForRoster(partyCharacterIDs) {
  if (!(Number(GM_getValue("mwiShrineBridge_new_battle_saved_at", 0)) > 0)) return null;
  try {
    const battleObj = JSON.parse(GM_getValue("mwiShrineBridge_new_battle", ""));
    const battleCharacterIDs = (battleObj?.players ?? [])
      .map((player) => String(player?.character?.id ?? ""))
      .filter(Boolean);
    const expected = new Set(partyCharacterIDs.map(String));
    if (
      battleCharacterIDs.length !== expected.size ||
      !battleCharacterIDs.every((id) => expected.has(id))
    ) {
      return null;
    }
    return battleObj;
  } catch {
    return null;
  }
}

/* 为 https://amvoidguy.github.io/MWICombatSimulatorTest/ 添加导入按钮 */
// Parts of code regarding group export are by Ratatatata (https://greasyfork.org/en/scripts/507255).
function addImportButtonForAmvoidguy() {
  const checkElem = () => {
    const selectedElement = document.querySelector(`button#buttonImportExport`);
    if (selectedElement) {
      clearInterval(timer);
      let button = document.createElement("button");
      selectedElement.parentNode.parentElement.parentElement.insertBefore(
        button,
        selectedElement.parentElement.parentElement.nextSibling,
      );
      button.id = "buttonMWIShrineBridgeImport";
      updatePersistentImportButton(
        button,
        runtime.config.isZH ? "單人/組隊匯入" : "Import solo/group",
      );
      button.style.padding = "5px";
      button.onclick = async function () {
        console.log(
          runtime.config.isZH
            ? "[MWI 神龕橋接器] 已點擊戰鬥模擬器匯入按鈕。"
            : "[MWI 神龕橋接器] Combat simulator import button clicked.",
        );
        const getPriceButton = document.querySelector(`button#buttonGetPrices`);
        if (getPriceButton) {
          console.log(
            runtime.config.isZH
              ? "[MWI 神龕橋接器] 正在重新整理戰鬥模擬器價格。"
              : "[MWI 神龕橋接器] Refreshing combat simulator prices.",
          );
          getPriceButton.click();
        }
        if (
          !GM_getValue("mwiShrineBridge_init_character_data", "") ||
          !GM_getValue("mwiShrineBridge_init_client_data", "")
        ) {
          button.textContent = runtime.config.isZH
            ? "請先重新整理遊戲頁面"
            : "Refresh the game page first";
          button.style.backgroundColor = "#b02a37";
          return false;
        }
        try {
          await importDataForAmvoidguy(button);
        } catch (error) {
          console.error(
            runtime.config.isZH
              ? "MWI 神龕橋接器匯入失敗"
              : "MWI Shrine Bridge import failed",
            error,
          );
          button.textContent = runtime.config.isZH
            ? "匯入失敗，請重新整理遊戲後再試"
            : "Import failed; refresh the game and retry";
          button.style.backgroundColor = "#b02a37";
        }
        return false;
      };
    }
  };
  let timer = setInterval(checkElem, 200);
}

async function importDataForAmvoidguy(button) {
  const [
    exportObj,
    playerIDs,
    importedPlayerPositions,
    zone,
    difficultyTier,
    isZoneDungeon,
    isParty,
    partySources,
  ] = constructGroupExportObj();

  document.querySelector(`a#group-combat-tab`).click();
  const importInputElem = document.querySelector(
    `input#inputSetGroupCombatAll`,
  );
  importInputElem.value = JSON.stringify(exportObj);
  document.querySelector(`button#buttonImportSet`).click();

  document.querySelector(`a#player1-tab`).textContent = playerIDs[0];
  document.querySelector(`a#player2-tab`).textContent = playerIDs[1];
  document.querySelector(`a#player3-tab`).textContent = playerIDs[2];
  document.querySelector(`a#player4-tab`).textContent = playerIDs[3];
  document.querySelector(`a#player5-tab`).textContent = playerIDs[4];

  // Select zone or dungeon
  if (zone) {
    if (isZoneDungeon) {
      document.querySelector(`input#simDungeonToggle`).checked = true;
      document
        .querySelector(`input#simDungeonToggle`)
        .dispatchEvent(new Event("change"));
      const selectDungeon = document.querySelector(`select#selectDungeon`);
      for (let i = 0; i < selectDungeon.options.length; i++) {
        if (selectDungeon.options[i].value === zone) {
          selectDungeon.options[i].selected = true;
          break;
        }
      }
    } else {
      document.querySelector(`input#simDungeonToggle`).checked = false;
      document
        .querySelector(`input#simDungeonToggle`)
        .dispatchEvent(new Event("change"));
      const selectZone = document.querySelector(`select#selectZone`);
      for (let i = 0; i < selectZone.options.length; i++) {
        if (selectZone.options[i].value === zone) {
          selectZone.options[i].selected = true;
          break;
        }
      }
    }

    if (difficultyTier != null && difficultyTier !== "") {
      const selectDifficulty = document.querySelector(
        `select#selectDifficulty`,
      );
      for (let i = 0; i < selectDifficulty.options.length; i++) {
        if (selectDifficulty.options[i].value === String(difficultyTier)) {
          selectDifficulty.options[i].selected = true;
          break;
        }
      }
    }
  }

  // Select sim players
  for (let i = 0; i < 5; i++) {
    if (importedPlayerPositions[i]) {
      if (
        document.querySelector(
          `input#player${i + 1}.form-check-input.player-checkbox`,
        )
      ) {
        document.querySelector(
          `input#player${i + 1}.form-check-input.player-checkbox`,
        ).checked = true;
        document
          .querySelector(
            `input#player${i + 1}.form-check-input.player-checkbox`,
          )
          .dispatchEvent(new Event("change"));
      }
    } else {
      if (
        document.querySelector(
          `input#player${i + 1}.form-check-input.player-checkbox`,
        )
      ) {
        document.querySelector(
          `input#player${i + 1}.form-check-input.player-checkbox`,
        ).checked = false;
        document
          .querySelector(
            `input#player${i + 1}.form-check-input.player-checkbox`,
          )
          .dispatchEvent(new Event("change"));
      }
    }
  }

  // Input simulation time
  document.querySelector(`input#inputSimulationTime`).value = 24;

  updatePersistentImportButton(
    button,
    runtime.config.isZH ? "已匯入" : "Imported",
  );
  renderPartySources(button, partySources);
  if (!isParty) {
    setTimeout(() => {
      document.querySelector(`button#buttonStartSimulation`).click();
    }, 500);
  }
}

function constructGroupExportObj() {
  const characterObj = JSON.parse(GM_getValue("mwiShrineBridge_init_character_data", ""));
  const clientObj = JSON.parse(GM_getValue("mwiShrineBridge_init_client_data", ""));
  const activePartyMembers = Object.values(
    characterObj?.partyInfo?.partySlotMap ?? {},
  ).filter((member) => member?.characterID);
  const activePartyCharacterIDs = activePartyMembers.map((member) =>
    String(member.characterID),
  );
  const battleObj = getStoredBattleForRoster(activePartyCharacterIDs);
  // console.log(battleObj);
  const storedProfileList = JSON.parse(
    GM_getValue("mwiShrineBridge_profile_export_list", "[]"),
  );
  // console.log(storedProfileList);

  const BLANK_PLAYER_JSON = `{\"player\":{\"attackLevel\":1,\"magicLevel\":1,\"meleeLevel\":1,\"rangedLevel\":1,\"defenseLevel\":1,\"staminaLevel\":1,\"intelligenceLevel\":1,\"equipment\":[]},\"food\":{\"/action_types/combat\":[{\"itemHrid\":\"\"},{\"itemHrid\":\"\"},{\"itemHrid\":\"\"}]},\"drinks\":{\"/action_types/combat\":[{\"itemHrid\":\"\"},{\"itemHrid\":\"\"},{\"itemHrid\":\"\"}]},\"abilities\":[{\"abilityHrid\":\"\",\"level\":\"1\"},{\"abilityHrid\":\"\",\"level\":\"1\"},{\"abilityHrid\":\"\",\"level\":\"1\"},{\"abilityHrid\":\"\",\"level\":\"1\"},{\"abilityHrid\":\"\",\"level\":\"1\"}],\"triggerMap\":{},\"zone\":\"/actions/combat/fly\",\"simulationTime\":\"100\",\"houseRooms\":{\"/house_rooms/dairy_barn\":0,\"/house_rooms/garden\":0,\"/house_rooms/log_shed\":0,\"/house_rooms/forge\":0,\"/house_rooms/workshop\":0,\"/house_rooms/sewing_parlor\":0,\"/house_rooms/kitchen\":0,\"/house_rooms/brewery\":0,\"/house_rooms/laboratory\":0,\"/house_rooms/observatory\":0,\"/house_rooms/dining_room\":0,\"/house_rooms/library\":0,\"/house_rooms/dojo\":0,\"/house_rooms/gym\":0,\"/house_rooms/armory\":0,\"/house_rooms/archery_range\":0,\"/house_rooms/mystical_study\":0}}`;

  const exportObj = {};
  exportObj[1] = BLANK_PLAYER_JSON;
  exportObj[2] = BLANK_PLAYER_JSON;
  exportObj[3] = BLANK_PLAYER_JSON;
  exportObj[4] = BLANK_PLAYER_JSON;
  exportObj[5] = BLANK_PLAYER_JSON;

  let isParty = false;
  const partySources = [];
  const playerIDs = [
    "Player 1",
    "Player 2",
    "Player 3",
    "Player 4",
    "Player 5",
  ];
  const importedPlayerPositions = [false, false, false, false, false];
  let zone = "/actions/combat/fly";
  let isZoneDungeon = false;
  let difficultyTier;

  if (!characterObj?.partyInfo?.partySlotMap) {
    exportObj[1] = JSON.stringify(
      constructSelfPlayerExportObjFromInitCharacterData(
        characterObj,
        clientObj,
      ),
    );
    playerIDs[0] = characterObj.character.name;
    importedPlayerPositions[0] = true;
    // Zone
    for (const action of characterObj.characterActions) {
      if (action && action.actionHrid.includes("/actions/combat/")) {
        zone = action.actionHrid;
        difficultyTier = action.difficultyTier;
        isZoneDungeon =
          clientObj.actionDetailMap[action.actionHrid]?.combatZoneInfo
            ?.isDungeon;
        break;
      }
    }
  } else {
    isParty = true;
    importPartyMembers(characterObj, clientObj, storedProfileList, battleObj,
      exportObj, playerIDs, importedPlayerPositions, partySources);

    // Zone
    zone = characterObj.partyInfo?.party?.actionHrid;
    difficultyTier = characterObj.partyInfo?.party?.difficultyTier;
    isZoneDungeon = clientObj.actionDetailMap[zone]?.combatZoneInfo?.isDungeon;
  }

  return [
    exportObj,
    playerIDs,
    importedPlayerPositions,
    zone,
    difficultyTier,
    isZoneDungeon,
    isParty,
    partySources,
  ];
}

function constructSelfPlayerExportObjFromInitCharacterData(
  characterObj,
  clientObj,
  fromParty = false,
) {
  const playerObj = {};
  playerObj.player = {};

  // Levels
  for (const skill of characterObj.characterSkills) {
    if (skill.skillHrid.includes("stamina")) {
      playerObj.player.staminaLevel = skill.level;
    } else if (skill.skillHrid.includes("intelligence")) {
      playerObj.player.intelligenceLevel = skill.level;
    } else if (skill.skillHrid.includes("attack")) {
      playerObj.player.attackLevel = skill.level;
    } else if (skill.skillHrid.includes("melee")) {
      playerObj.player.meleeLevel = skill.level;
    } else if (skill.skillHrid.includes("defense")) {
      playerObj.player.defenseLevel = skill.level;
    } else if (skill.skillHrid.includes("ranged")) {
      playerObj.player.rangedLevel = skill.level;
    } else if (skill.skillHrid.includes("magic")) {
      playerObj.player.magicLevel = skill.level;
    }
  }

  if (!fromParty) useWornCombat(playerObj, characterObj, clientObj);

  // HouseRooms
  playerObj.houseRooms = {};
  for (const house of Object.values(characterObj.characterHouseRoomMap)) {
    playerObj.houseRooms[house.houseRoomHrid] = house.level;
  }

  // Achievements
  playerObj.achievements = {};
  for (const achievement of Object.values(characterObj.characterAchievements)) {
    playerObj.achievements[achievement.achievementHrid] =
      achievement.isCompleted;
  }

  applyCombatProfile(playerObj, characterObj, clientObj, characterObj.character.id);

  return playerObj;
}

function constructPlayerExportObjFromStoredProfile(
  profile,
  clientObj,
  battlePlayer,
  fromParty = false,
) {
  const playerObj = {};
  playerObj.player = {};

  // Levels
  for (const skill of profile.profile.characterSkills) {
    if (skill.skillHrid.includes("stamina")) {
      playerObj.player.staminaLevel = skill.level;
    } else if (skill.skillHrid.includes("intelligence")) {
      playerObj.player.intelligenceLevel = skill.level;
    } else if (skill.skillHrid.includes("attack")) {
      playerObj.player.attackLevel = skill.level;
    } else if (skill.skillHrid.includes("melee")) {
      playerObj.player.meleeLevel = skill.level;
    } else if (skill.skillHrid.includes("defense")) {
      playerObj.player.defenseLevel = skill.level;
    } else if (skill.skillHrid.includes("ranged")) {
      playerObj.player.rangedLevel = skill.level;
    } else if (skill.skillHrid.includes("magic")) {
      playerObj.player.magicLevel = skill.level;
    }
  }

  if (!fromParty) useProfileCombat(playerObj, profile, clientObj, battlePlayer);

  // HouseRooms
  playerObj.houseRooms = {};
  for (const house of Object.values(profile.profile.characterHouseRoomMap ?? {})) {
    playerObj.houseRooms[house.houseRoomHrid] = house.level;
  }

  // Achievements
  playerObj.achievements = {};
  for (const achievement of Object.values(
    profile.profile.characterAchievements ?? [],
  )) {
    playerObj.achievements[achievement.achievementHrid] =
      achievement.isCompleted;
  }

  // Only the matching profile_shared record can supply this teammate's bonuses.
  applyCombatProfile(playerObj, profile.profile, clientObj, profile.characterID);

  return playerObj;
}

function useWornCombat(playerObj, characterObj, clientObj) {
  // Items
  playerObj.player.equipment = [];
  for (const item of characterObj.characterItems) {
    if (item?.itemLocationHrid && item.count !== 0 && !item.itemLocationHrid.includes("/item_locations/inventory")) {
      playerObj.player.equipment.push({
        itemLocationHrid: item.itemLocationHrid,
        itemHrid: item.itemHrid,
        enhancementLevel: item.enhancementLevel,
      });
    }
  }

  // Food
  playerObj.food = {};
  playerObj.food["/action_types/combat"] = [];
  for (const food of characterObj.actionTypeFoodSlotsMap[
    "/action_types/combat"
  ]) {
    if (food) {
      playerObj.food["/action_types/combat"].push({
        itemHrid: food.itemHrid,
      });
    } else {
      playerObj.food["/action_types/combat"].push({
        itemHrid: "",
      });
    }
  }

  // Drinks
  playerObj.drinks = {};
  playerObj.drinks["/action_types/combat"] = [];
  for (const drink of characterObj.actionTypeDrinkSlotsMap[
    "/action_types/combat"
  ]) {
    if (drink) {
      playerObj.drinks["/action_types/combat"].push({
        itemHrid: drink.itemHrid,
      });
    } else {
      playerObj.drinks["/action_types/combat"].push({
        itemHrid: "",
      });
    }
  }

  // Abilities
  playerObj.abilities = [
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
  ];
  let normalAbillityIndex = 1;
  for (const ability of characterObj.combatUnit.combatAbilities) {
    if (
      ability &&
      clientObj.abilityDetailMap[ability.abilityHrid].isSpecialAbility
    ) {
      playerObj.abilities[0] = {
        abilityHrid: ability.abilityHrid,
        level: ability.level,
      };
    } else if (ability) {
      playerObj.abilities[normalAbillityIndex++] = {
        abilityHrid: ability.abilityHrid,
        level: ability.level,
      };
    }
  }

  // TriggerMap
  playerObj.triggerMap = {
    ...characterObj.abilityCombatTriggersMap,
    ...characterObj.consumableCombatTriggersMap,
  };
}

function useProfileCombat(playerObj, profile, clientObj, battlePlayer) {
  // Items
  playerObj.player.equipment = [];
  if (profile.profile.wearableItemMap) {
    for (const key in profile.profile.wearableItemMap) {
      const item = profile.profile.wearableItemMap[key];
      if (!item?.itemHrid || item.count === 0) continue;
      playerObj.player.equipment.push({
        itemLocationHrid: item.itemLocationHrid || key,
        itemHrid: item.itemHrid,
        enhancementLevel: item.enhancementLevel,
      });
    }
  }

  // Food and drinks
  playerObj.food = {};
  playerObj.food["/action_types/combat"] = [];
  playerObj.drinks = {};
  playerObj.drinks["/action_types/combat"] = [];

  if (battlePlayer?.combatConsumables) {
    for (const foodOrDrink of battlePlayer.combatConsumables) {
      if (foodOrDrink.itemHrid.includes("coffee")) {
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: foodOrDrink.itemHrid,
        });
      } else {
        playerObj.food["/action_types/combat"].push({
          itemHrid: foodOrDrink.itemHrid,
        });
      }
    }
  } else {
    // Assume food and drinks based on equipped weapon
    const weapon =
      profile.profile.wearableItemMap &&
      (profile.profile.wearableItemMap["/item_locations/main_hand"]?.itemHrid ||
        profile.profile.wearableItemMap["/item_locations/two_hand"]?.itemHrid);
    if (weapon) {
      if (weapon.includes("shooter") || weapon.includes("bow")) {
        // 远程
        // xp,超远,暴击
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/wisdom_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/super_ranged_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/critical_coffee",
        });
        // 2红1蓝
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/spaceberry_donut",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/spaceberry_cake",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/star_fruit_yogurt",
        });
      } else if (
        weapon.includes("boomstick") ||
        weapon.includes("staff") ||
        weapon.includes("trident")
      ) {
        // 法师
        // xp,超魔,吟唱
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/wisdom_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/super_magic_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/channeling_coffee",
        });
        // 1红2蓝
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/spaceberry_cake",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/star_fruit_gummy",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/star_fruit_yogurt",
        });
      } else if (weapon.includes("bulwark")) {
        // 双手盾 精暮光
        // xp,超防,超耐
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/wisdom_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/super_defense_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/super_stamina_coffee",
        });
        // 2红1蓝
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/spaceberry_donut",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/spaceberry_cake",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/star_fruit_yogurt",
        });
      } else {
        // 战士
        // xp,超力,迅捷
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/wisdom_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/super_melee_coffee",
        });
        playerObj.drinks["/action_types/combat"].push({
          itemHrid: "/items/swiftness_coffee",
        });
        // 2红1蓝
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/spaceberry_donut",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/spaceberry_cake",
        });
        playerObj.food["/action_types/combat"].push({
          itemHrid: "/items/star_fruit_yogurt",
        });
      }
    }
  }

  // Abilities
  playerObj.abilities = [
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
    {
      abilityHrid: "",
      level: "1",
    },
  ];
  if (profile.profile.equippedAbilities) {
    let normalAbillityIndex = 1;
    for (const ability of profile.profile.equippedAbilities) {
      if (
        ability &&
        clientObj.abilityDetailMap[ability.abilityHrid].isSpecialAbility
      ) {
        playerObj.abilities[0] = {
          abilityHrid: ability.abilityHrid,
          level: ability.level,
        };
      } else if (ability) {
        playerObj.abilities[normalAbillityIndex++] = {
          abilityHrid: ability.abilityHrid,
          level: ability.level,
        };
      }
    }
  }

  // TriggerMap
  if (
    profile.profile.abilityCombatTriggersMap &&
    profile.profile.consumableCombatTriggersMap
  ) {
    playerObj.triggerMap = {
      ...profile.profile.abilityCombatTriggersMap,
      ...profile.profile.consumableCombatTriggersMap,
    };
  }
}

// Official party and guild-trial views return the same loadout_shared envelope.
// Observe the game's own request only. Nothing here requests or equips a loadout.
const COMBAT_ACTION = "/action_types/combat";
let pendingViews = new WeakMap();
const activeViews = new Set();
const VIEW_WINDOW_MS = 30000;

function isGameSocket(socket) {
  const url = socket?.url?.split?.("?")[0];
  return GAME_SOCKET_HOSTS.some(host => url === "wss://" + host);
}

function partySlotKey(character, id) {
  const info = character?.partyInfo;
  const slot = Object.values(info?.partySlotMap ?? {}).find(m => String(m?.characterID) === id);
  if (!slot || !info.party || !character.character?.id) return null;
  const { party } = info;
  return JSON.stringify([String(character.character.id), String(party.id ?? ""),
    party.actionHrid, party.difficultyTier, id, String(slot.characterLoadoutID ?? "")]);
}

function resetPartyLoadouts() {
  pendingViews = new WeakMap();
  activeViews.clear();
  saveJson("party_loadouts", []);
}

function prunePartyLoadouts(character) {
  const records = readJson("party_loadouts", []);
  const active = records.filter(r => r.key === partySlotKey(character, r.id));
  if (records.length !== active.length) saveJson("party_loadouts", active);
  // Discard in-flight views for removed or changed slots, even if rejoined
  // before a reply arrives. Keep requests for unaffected party members.
  for (const view of activeViews) {
    if (view.key !== partySlotKey(character, view.id)) view.valid = false;
  }
}

function recentViews(socket) {
  const cutoff = Date.now() - VIEW_WINDOW_MS;
  for (const view of activeViews) if (view.time < cutoff) activeViews.delete(view);
  return (pendingViews.get(socket) ?? []).filter(v => activeViews.has(v));
}

function noteView(socket, data) {
  const id = String(data.characterId ?? "");
  if (!id) return;
  const character = readJson("init_character_data");
  const key = partySlotKey(character, id);
  if (!key) return;
  const name = character.partyInfo.sharableCharacterMap?.[id]?.name;
  const views = recentViews(socket);
  const view = { id, key, name, time: Date.now(), context: data.context, valid: true };
  // No response context is provided. If two contexts overlap for the same
  // character, accepting either response could mislabel a guild-trial setup.
  for (const existing of views) {
    if (existing.id === id && (existing.context !== view.context || existing.key !== key)) {
      existing.valid = view.valid = false;
    }
  }
  activeViews.add(view);
  views.push(view);
  pendingViews.set(socket, views);
}

function observePartyRequests() {
  const prototype = pageWindow.WebSocket?.prototype;
  const send = prototype?.send;
  if (typeof send !== "function") return;
  prototype.send = function (message) {
    const result = Reflect.apply(send, this, arguments);
    try {
      if (typeof message === "string" && message.includes('"view_loadout"') && isGameSocket(this)) {
        const request = JSON.parse(message);
        if (request.type === "view_loadout" && request.viewLoadoutData) noteView(this, request.viewLoadoutData);
      }
    } catch {
      // A bridge storage or parser failure must never break the native send.
    }
    return result;
  };
}

function savePartyLoadout(socket, payload) {
  const l = payload.loadout;
  if (!socket || !l) return;
  const name = l.sharableCharacter?.name;
  const parts = [...Object.values(l.wearableItemMap ?? {}), ...(l.equippedAbilities ?? []),
    ...(l.combatConsumables ?? []), ...(l.slottedTalismans ?? [])];
  const owners = new Set(parts.map(p => p?.characterID).filter(Boolean).map(String).filter(id => id !== "0"));
  const [owner] = owners;
  const views = recentViews(socket);
  const view = views.find(v => owner ? owner === v.id : name && name === v.name);
  if (!view) return;
  activeViews.delete(view);
  if (!view.valid || view.context !== "party" || owners.size > 1 || (view.name && name !== view.name)) return;
  if ((payload.context ?? l.context ?? "party") !== "party") return;
  const { id, key } = view;
  if (key !== partySlotKey(readJson("init_character_data"), id)) return;
  const records = readJson("party_loadouts", []).filter(r => r.id !== id);
  if (l.hasLoadout && l.actionTypeHrid === COMBAT_ACTION && l.wearableItemMap) {
    // Only keep the fields needed for this player's combat setup.
    const { wearableItemMap, missingItemLocationHridMap, equippedAbilities, slottedTalismans,
      combatConsumables, abilityCombatTriggersMap, consumableCombatTriggersMap } = l;
    records.push({ id, key, name, timestamp: Date.now(), wearableItemMap, missingItemLocationHridMap,
      equippedAbilities, slottedTalismans, combatConsumables, abilityCombatTriggersMap, consumableCombatTriggersMap });
  }
  // An explicit empty or noncombat selection supersedes an older combat view.
  saveJson("party_loadouts", records);
}

function applyPartyCombat(player, record, client) {
  const missing = new Set(Object.keys(record.missingItemLocationHridMap ?? {})
    .filter(key => record.missingItemLocationHridMap[key]));
  const equipment = [];
  for (const [slot, item] of Object.entries(record.wearableItemMap)) {
    if (!item?.itemHrid) continue;
    const location = item.itemLocationHrid || slot;
    if (missing.has(slot) || missing.has(location)) continue;
    if (item.count === 0) {
      missing.add(slot);
      continue;
    }
    equipment.push({ itemLocationHrid: location, itemHrid: item.itemHrid,
      enhancementLevel: item.enhancementLevel ?? 0 });
  }
  player.player.equipment = equipment;
  player.player.slottedTalismans = exportCombatTalismans(record.slottedTalismans ?? [], record.id, client);

  // Slot 1 is the special ability. Neither gaps nor a different order in the
  // server response may move an ability or inherit a current-profile trigger.
  const triggers = {};
  const setTrigger = (map, hrid) => {
    if (map) {
      triggers[hrid] = Array.isArray(map[hrid]) ? map[hrid] : [];
    }
  };
  player.abilities = Array.from({ length: 5 }, () => ({ abilityHrid: "", level: "1" }));
  for (const ability of record.equippedAbilities ?? []) {
    if (!ability?.abilityHrid) continue;
    const index = Number(ability.slotNumber) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= 5) {
      missing.add(ability.abilityHrid);
      continue;
    }
    player.abilities[index] = { abilityHrid: ability.abilityHrid, level: ability.level };
    setTrigger(record.abilityCombatTriggersMap, ability.abilityHrid);
  }

  // Both kinds use /item_locations/inventory. The official client separates
  // them by item category and keeps the order within each category.
  const food = [], drinks = [];
  for (const item of record.combatConsumables ?? []) {
    if (!item?.itemHrid) continue;
    const category = client.itemDetailMap?.[item.itemHrid]?.categoryHrid;
    const group = category === "/item_categories/food" ? food :
      category === "/item_categories/drink" ? drinks : null;
    if (!group || group.length >= 3 || item.count === 0) {
      missing.add(item.itemHrid);
      if (group && group.length < 3) group.push({ itemHrid: "" });
      continue;
    }
    group.push({ itemHrid: item.itemHrid });
    setTrigger(record.consumableCombatTriggersMap, item.itemHrid);
  }
  player.food = { [COMBAT_ACTION]: food };
  player.drinks = { [COMBAT_ACTION]: drinks };
  player.triggerMap = triggers;
  return [...missing];
}

function importPartyMembers(character, client, profiles, battle, exports, names, selected, sources) {
  const party = character.partyInfo;
  const records = readJson("party_loadouts", []);
  for (const [index, slot] of Object.values(party.partySlotMap).slice(0, 5).entries()) {
    if (!slot?.characterID) continue;
    const id = String(slot.characterID);
    const self = id === String(character.character.id);
    const profile = profiles.find(p => String(p?.characterID) === id);
    const name = self ? character.character.name :
      party.sharableCharacterMap?.[id]?.name || profile?.characterName || id;
    const source = { name, self, profileTime: self ? GM_getValue(PREFIX + "init_character_data_saved_at", 0)
      : profile?.timestamp, missing: [] };
    sources.push(source);
    if (!self && !profile) {
      source.needsProfile = true;
      names[index] = runtime.config.isZH ? "請查看個人資料" : "Open profile in game";
      continue;
    }
    const record = records.find(r => r.id === id && r.key === partySlotKey(character, id)
      && (!r.name || r.name === name));
    const previous = battle?.players?.find(p => String(p?.character?.id) === id);
    const player = self
      ? constructSelfPlayerExportObjFromInitCharacterData(character, client, !!record)
      : constructPlayerExportObjFromStoredProfile(profile, client, previous, !!record);
    if (record) {
      source.loadoutTime = record.timestamp;
      source.missing = applyPartyCombat(player, record, client);
    }
    exports[index + 1] = JSON.stringify(player);
    selected[index] = true;
    names[index] = name;
  }
}

function missingLabel(key, zh) {
  const part = key.split("/").pop();
  const slots = { main_hand: "主手", off_hand: "副手", two_hand: "雙手", head: "頭部", body: "上衣",
    legs: "腿部", feet: "鞋子", hands: "手套", back: "背部", belt: "腰帶", pouch: "補給袋",
    charm: "護符", trinket: "徽章", neck: "項鍊", earrings: "耳環", ring: "戒指" };
  return (zh && slots[part]) || part.replaceAll("_", " ");
}

function renderPartySources(button, sources) {
  if (!button.parentNode) return;
  document.querySelector("#mwiShrinePartySources")?.remove();
  if (!sources.length) return;
  const zh = runtime.config.isZH;
  const panel = document.createElement("details");
  panel.id = "mwiShrinePartySources";
  panel.className = "border rounded py-1 px-2 my-1 small";
  const heading = document.createElement("summary");
  const total = sources.filter(s => s.loadoutTime).length;
  const warn = sources.some(s => s.needsProfile || s.missing.length || (!s.self && !s.loadoutTime));
  panel.open = warn;
  if (warn) panel.classList.add("border-warning");
  heading.className = "fw-bold";
  heading.textContent = (zh ? "隊伍戰鬥配裝 " : "Party combat loadouts ") + total + "/" + sources.length
    + (warn ? (zh ? " · 請確認匯入來源" : " · Check import sources") : (zh ? " · 查看來源" : " · Show sources"));
  panel.append(heading);
  for (const s of sources) {
    const row = document.createElement("div");
    row.className = "border-top py-1 mt-1";
    const labels = [s.name];
    if (s.needsProfile) {
      labels.push(zh ? "未匯入，請先查看個人資料" : "Skipped, open profile first");
    } else {
      const source = s.loadoutTime ? (zh ? "隊伍配裝" : "Party loadout")
        : s.self ? (zh ? "本人現穿" : "Current gear") : (zh ? "名片現穿，可能是生活裝" : "Profile gear, possibly skilling");
      labels.push(source + " " + formatLiveImportSavedAt(s.loadoutTime || s.profileTime));
      if (s.loadoutTime && !s.self) labels.push((zh ? "個人資料 " : "Profile ") + formatLiveImportSavedAt(s.profileTime));
      if (s.missing.length) labels.push((zh ? "缺件或無法使用，已略過 " : "Missing or unavailable, skipped ")
        + s.missing.map(k => missingLabel(k, zh)).join(", "));
    }
    row.textContent = labels.join(" · ");
    panel.append(row);
  }
  const hint = document.createElement("div");
  hint.className = "border-top pt-1";
  hint.textContent = zh
    ? "變更配裝後，請在「我的隊伍」點角色 →「查看配裝」，再重新匯入。隊友另需開啟「個人資料」。"
    : "After a change, open View Loadout in My Party and import again. Teammates also need a profile.";
  panel.append(hint);
  button.after(panel);
}

  function saveJson(key, value) {
    GM_setValue(PREFIX + key, JSON.stringify(value));
  }

  function readJson(key, fallback = null) {
    try {
      return JSON.parse(GM_getValue(PREFIX + key, "")) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function loadCachedClientData() {
    try {
      const storage = pageWindow.localStorage;
      const storageUtil = pageWindow.localStorageUtil;
      if (
        !storage?.getItem?.("initClientData") ||
        typeof storageUtil?.getInitClientData !== "function"
      ) {
        return false;
      }
      const clientData = storageUtil.getInitClientData();
      if (!clientData?.actionDetailMap || !clientData?.itemDetailMap) {
        return false;
      }
      saveJson("init_client_data", clientData);
      return true;
    } catch (error) {
      console.warn(
        "[MWI 神龕橋接器 " + VERSION + "] 無法讀取遊戲共用資料快取",
        error,
      );
      return false;
    }
  }

  function installClientDataBootstrap() {
    if (loadCachedClientData()) return;
    if (typeof pageWindow.__mwiShrineBridgeClientDataTimerV1 !== "undefined") {
      return;
    }
    const timer = setInterval(() => {
      if (!loadCachedClientData()) return;
      clearInterval(timer);
      pageWindow.__mwiShrineBridgeClientDataTimerV1 = null;
    }, 250);
    pageWindow.__mwiShrineBridgeClientDataTimerV1 = timer;
  }

  function updateCharacter(mutator) {
    const current = readJson("init_character_data");
    if (!current || typeof current !== "object") return;
    mutator(current);
    saveJson("init_character_data", current);
    GM_setValue(PREFIX + "init_character_data_saved_at", Date.now());
  }

  function mergeByHrid(current, updates, keys) {
    if (!Array.isArray(updates)) return current;
    const result = Array.isArray(current) ? [...current] : [];
    for (const update of updates) {
      const identity = keys.map((key) => update?.[key]).find(Boolean);
      if (!identity) continue;
      const index = result.findIndex((item) =>
        keys.some((key) => item?.[key] && item[key] === identity),
      );
      if (index >= 0) result[index] = { ...result[index], ...update };
      else result.push(update);
    }
    return result;
  }

  function findGuildBuffMap(payload) {
    const preferredKeys = [
      "characterGuildBuffMap",
      "characterGuildBuffDict",
      "characterGuildBuffs",
      "characterGuildBuffLevelMap",
      "characterGuildBuffLevelDict",
    ];
    const fallbackKeys = [
      "guildBuffLevelMap",
      "guildBuffLevelDict",
      "guildBuffLevels",
      "guildBuffMap",
      "guildBuffDict",
    ];
    const queue = [{ value: payload, depth: 0 }];
    const visited = new Set();
    let fallback = null;
    while (queue.length && visited.size < 400) {
      const { value, depth } = queue.shift();
      if (!value || typeof value !== "object" || visited.has(value) || depth > 6) continue;
      visited.add(value);
      for (const key of preferredKeys) {
        if (value[key] && typeof value[key] === "object") return value[key];
      }
      for (const key of fallbackKeys) {
        if (!fallback && value[key] && typeof value[key] === "object") fallback = value[key];
      }
      for (const child of Object.values(value)) {
        if (child && typeof child === "object") queue.push({ value: child, depth: depth + 1 });
      }
    }
    return fallback;
  }

  function saveProfile(payload) {
    const profile = payload?.profile;
    const characterID = profile?.characterSkills?.[0]?.characterID;
    if (!profile || !characterID) return;
    const record = JSON.parse(JSON.stringify(payload));
    record.characterID = characterID;
    record.characterName = profile.sharableCharacter?.name || String(characterID);
    record.timestamp = Date.now();
    const profiles = (readJson("profile_export_list", []) || [])
      .filter((item) => String(item?.characterID) !== String(characterID));
    profiles.unshift(record);
    saveJson("profile_export_list", profiles.slice(0, 20));
  }

  function handleGamePayload(payload, socket) {
    if (!payload?.type) return;
    switch (payload.type) {
      case "init_client_data":
        saveJson("init_client_data", payload);
        break;
      case "init_character_data":
        resetPartyLoadouts();
        saveJson("init_character_data", payload);
        GM_setValue(PREFIX + "init_character_data_saved_at", Date.now());
        GM_setValue(PREFIX + "init_character_data_character_id", String(payload.character?.id || ""));
        GM_setValue(PREFIX + "new_battle", "");
        GM_setValue(PREFIX + "new_battle_saved_at", 0);
        break;
      case "new_battle":
        saveJson("new_battle", payload);
        GM_setValue(PREFIX + "new_battle_saved_at", Date.now());
        break;
      case "profile_shared":
        saveProfile(payload);
        break;
      case "loadout_shared":
        savePartyLoadout(socket, payload);
        break;
      case "character_info_updated":
        if (payload.characterInfo) {
          updateCharacter((character) => {
            character.characterInfo = payload.characterInfo;
          });
        }
        break;
      case "talismans_updated":
        updateCharacter((character) => {
          const talismans = new Map(
            (character.characterTalismans ?? []).map(item => [String(item.id), item]),
          );
          for (const id of payload.deletedTalismanIds ?? []) talismans.delete(String(id));
          for (const item of payload.endCharacterTalismans ?? []) {
            if (item?.id != null) talismans.set(String(item.id), item);
          }
          character.characterTalismans = [...talismans.values()];
        });
        break;
      case "items_updated":
        updateCharacter((character) => {
          const updates = payload.endCharacterItems || payload.characterItems;
          character.characterItems = mergeByHrid(
            character.characterItems ?? [],
            updates,
            ["hash", "id", "characterItemID"],
          ).filter(item => item.count !== 0);
        });
        break;
      case "skills_updated":
      case "action_completed":
        updateCharacter((character) => {
          const updates = payload.endCharacterSkills || payload.characterSkills;
          character.characterSkills = mergeByHrid(
            character.characterSkills,
            updates,
            ["skillHrid"],
          );
        });
        break;
      case "party_updated":
      case "actions_updated":
        updateCharacter((character) => {
          if (Array.isArray(payload.characterActions)) {
            character.characterActions = payload.characterActions;
          }
          if ("partyInfo" in payload) {
            character.partyInfo = payload.partyInfo;
            prunePartyLoadouts(character);
          }
        });
        break;
      case "house_rooms_updated":
        updateCharacter((character) => {
          if (payload.characterHouseRoomMap) {
            character.characterHouseRoomMap = payload.characterHouseRoomMap;
          }
        });
        break;
      case "abilities_updated":
      case "character_abilities_updated":
        updateCharacter((character) => {
          for (const key of [
            "characterAbilities",
            "abilityCombatTriggersMap",
            "consumableCombatTriggersMap",
            "combatUnit",
          ]) {
            if (payload[key] != null) character[key] = payload[key];
          }
        });
        break;
      case "guild_updated":
      case "guild_buffs_updated": {
        const levels = findGuildBuffMap(payload);
        if (levels) {
          updateCharacter((character) => {
            character.characterGuildBuffLevelMap = levels;
            if (payload.characterGuildBuffMap) character.characterGuildBuffMap = levels;
          });
        }
        break;
      }
    }
  }

  function handleSocketValue(value, socket) {
    if (typeof value !== "string") return;
    try {
      handleGamePayload(JSON.parse(value), socket);
    } catch {
      // 非 JSON 遊戲訊息不屬於橋接資料。
    }
  }

  function installSocketHook() {
    if (pageWindow.__mwiShrineBridgeSocketHookV1) return;
    const descriptor = Object.getOwnPropertyDescriptor(pageWindow.MessageEvent.prototype, "data");
    if (!descriptor?.get) {
      console.warn("[MWI 神龕橋接器 " + VERSION + "] 找不到 MessageEvent.data getter");
      return;
    }
    const previousGet = descriptor.get;
    const seen = new WeakSet();
    Object.defineProperty(pageWindow.MessageEvent.prototype, "data", {
      ...descriptor,
      get() {
        const value = previousGet.call(this);
        if (!seen.has(this)) {
          seen.add(this);
          const socket = this.currentTarget;
          if (isGameSocket(socket)) handleSocketValue(value, socket);
        }
        return value;
      },
    });
    try {
      observePartyRequests();
    } catch (error) {
      console.warn("[MWI 神龕橋接器] 無法辨識配裝來源，保留個人資料匯入。", error);
    }
    pageWindow.__mwiShrineBridgeSocketHookV1 = true;
  }

  function clearBridgeCache() {
    resetPartyLoadouts();
    for (const key of [
      "init_client_data",
      "init_character_data",
      "init_character_data_saved_at",
      "init_character_data_character_id",
      "new_battle",
      "new_battle_saved_at",
      "profile_export_list",
    ]) {
      GM_setValue(PREFIX + key, key === "profile_export_list" ? "[]" : "");
    }
    console.info("[MWI 神龕橋接器] 已清除橋接器自己的快取；公會資料未變更。");
  }

  function openShrineSimulator() {
    if (typeof pageWindow.open === "function") {
      pageWindow.open(SIMULATOR_URL, "_blank");
    }
  }

  function ensureGameSimulatorEntry() {
    if (typeof document?.querySelector !== "function") return false;
    const container = document.querySelector(
      'div[class*="NavigationBar_minorNavigationLinks"]',
    );
    if (!container) return false;
    if (container.querySelector('[data-mwi-shrine-bridge-entry="true"]')) {
      return true;
    }

    const nativeLink = container.querySelector(
      'div[class*="NavigationBar_minorNavigationLink"]',
    );
    const link = document.createElement("div");
    link.className = nativeLink?.className || "NavigationBar_minorNavigationLink__31K7Y";
    link.setAttribute("data-mwi-shrine-bridge-entry", "true");
    link.title = runtime.config.isZH
      ? "組隊時先在「我的隊伍」點隊友，分別查看「個人資料」和「查看配裝」，再到模擬器匯入。"
      : "Open each teammate's profile and View Loadout in My Party before importing.";
    link.setAttribute("role", "button");
    link.setAttribute("tabindex", "0");
    link.style.color = runtime.config.SCRIPT_COLOR_MAIN;
    link.style.cursor = "pointer";
    link.textContent = runtime.config.isZH
      ? "神龕戰鬥模擬器"
      : "Shrine Combat Simulator";
    link.addEventListener("click", openShrineSimulator);
    link.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openShrineSimulator();
    });
    container.insertBefore(link, container.firstChild);
    return true;
  }

  function installGameSimulatorEntry() {
    ensureGameSimulatorEntry();
    if (typeof pageWindow.__mwiShrineBridgeEntryTimerV1 === "undefined") {
      pageWindow.__mwiShrineBridgeEntryTimerV1 = setInterval(
        ensureGameSimulatorEntry,
        500,
      );
    }
  }

  if (pageWindow.__MWI_SHRINE_BRIDGE_TEST__) {
    pageWindow.__mwiShrineBridgeTestAPI = {
      importDataForAmvoidguy,
      constructGroupExportObj,
      extractGuildCombatBuffLevels,
      inspectGuildCombatBuffLevels,
      handleGamePayload,
      findGuildBuffMap,
      ensureGameSimulatorEntry,
      loadCachedClientData,
    };
  }

  GM_registerMenuCommand(
    runtime.config.isZH ? "開啟神龕戰鬥模擬器" : "Open Shrine Combat Simulator",
    openShrineSimulator,
  );
  GM_registerMenuCommand("清除神龕模擬器橋接快取", clearBridgeCache);

  const host = location.hostname.toLowerCase();
  const isGame = host.includes("milkywayidle");
  if (isGame) {
    installClientDataBootstrap();
    installSocketHook();
    installGameSimulatorEntry();
    console.info("[MWI 神龕橋接器] " + VERSION + " 已開始讀取遊戲資料");
  } else {
    addImportButtonForAmvoidguy();
  }
})();
