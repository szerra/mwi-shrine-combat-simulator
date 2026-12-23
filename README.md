# MWI Shrine Combat Simulator

加入公會戰鬥神龕設定的 MWI 戰鬥模擬器，並提供不依賴 MWITools 的獨立即時匯入橋接器。

- 模擬器：<https://szerra.github.io/mwi-shrine-combat-simulator/>
- [安裝／更新神龕模擬器橋接器](https://szerra.github.io/mwi-shrine-combat-simulator/MWI-Shrine-Simulator-Bridge.user.js)

## 建議使用方式

測試服資料包含五座地下城與星座神殿的 50 波戰鬥。新舊符石格式都可以匯入，若兩者同時存在，優先採用最外層的 `slottedTalismans`。舊版一、二、三槽腰帶依序轉成 `talisman_belt`、`dragon_belt`、`orions_belt`，保留原強化等級。

地下城結果按通關次數列出一般箱、精煉箱和純淨符文的機率與每小時期望數量，未換算成市場利潤。一般地區掉落物沒有市場報價時，沿用物品的商店售價。末名玩家和末隻怪物同時倒下時，模擬器按一次團滅處理。這些細節仍需以伺服器實戰紀錄校準。

1. 安裝「MWI 神龕模擬器橋接器」。
2. 重新整理 Milky Way Idle，等待角色資料載入完成。
3. 組隊時，逐一打開隊友的遊戲內角色資料頁，讓橋接器保存隊友配裝與技能。
4. 在遊戲左側導覽列點「神龕戰鬥模擬器」，它會在新分頁開啟模擬器。
5. 在模擬器按「單人／組隊匯入」。
6. 橋接器 1.0.5 會匯入角色、裝備、技能、房屋、成就、戰鬥區域、五項戰鬥神龕，以及腰帶、符石和迷宮升級。隊友名片未提供的迷宮等級會留空。

神龕面板會保留每位隊員匯入時的等級，可以調整測試等級，再單獨還原。新版與舊版匯入格式都適用。兩者同時存在時，以新版 `guildBuffs` 為準。生活神龕不計入戰鬥，迷宮升級只套用到迷宮。

橋接器只被動讀取遊戲本來就收到的 WebSocket 資料，存放在它自己的 Tampermonkey 儲存區。它不依賴 MWITools，也不讀寫 `MWI Guild Data Bridge` 的資料、API 網址、試算表或任何公會管理設定。

若遊戲沒有在重新整理時重送共用物品／技能資料，橋接器會從遊戲自己的 `initClientData` 快取補讀，因此不需要反覆重新整理。

如果角色、隊友配裝或神龕剛更新，請重新整理遊戲並重新開啟有變更的隊友資料頁，再回模擬器匯入。

## 比較模擬紀錄

每次完成模擬會新增一筆紀錄。按右上角「模擬紀錄比較」，從 A、B 各選一場與一名隊員。預設比較最近兩次，勾選「固定基準」後，下一次模擬只會更新 B。批次跑圖可在同一筆紀錄中切換區域與難度。

- 表格顯示 B 減 A 的差異。基準值為零或負數時只顯示差額。每小時期望淨利依完成時的價格估算，無市場報價時使用商店售價。地下城和迷宮另列通關或挑戰表現。
- 角色面板與紀錄的 HP、MP 上限包括裝備、符石、房屋、成就與戰鬥神龕。區域、迷宮和戰鬥中的臨時效果在實際模擬時套用。
- 紀錄只存在目前分頁的記憶體中。重新整理、關閉分頁或點「清空紀錄」就會清除。已儲存的裝備方案和橋接器的匯入資料不受影響。

## 2026 年 12 月 24 日測試服日誌核對

依[測試服](https://test.milkywayidle.com/)的「符石、巨龍星球與星座神殿」[更新日誌](https://test.milkywayidle.com/static/js/9.32a34758.chunk.js)與[難度公式](https://test.milkywayidle.com/static/js/main.1f01ca44.chunk.js)核對裝備、怪物和技能。普通怪物技能在冷卻時間的 30% 到 70% 後首次可用，光環等特殊技能為 10% 到 40%。實際出手仍受觸發條件與當前動作影響。迷宮模擬單間戰鬥，不估算整層出口獎勵。

地下城團滅紀錄中的荊棘與反傷各自標記暴擊，依序列出扣血前後的 HP，並補記格擋技能後反擊時受到的反射傷害。這項修正不改變傷害或暴擊機率。

## 2026 年 12 月 23 日測試服資料

以 [12 月 21 日完整資料](https://github.com/wow121/mwi-fastsim/blob/2fdcc95b4bc2dfe6944dc5c965958b7b1344797b/web/public/data/gamedata-test.json) 為基準，採用 [12 月 22 日戰鬥資料](https://github.com/c12597259/MWICombatSimulatorTest/blob/c945e842f5df4c1cb935452a259933bcaf6231d2/src/combatsimulator/testdata/testServerCombatData.json) 及[腰帶與戰鬥符石資料](https://github.com/c12597259/MWICombatSimulatorTest/blob/c945e842f5df4c1cb935452a259933bcaf6231d2/src/combatsimulator/testdata/talismans.json)，並用[另一份同日資料](https://github.com/Metzlii/metz-combat-simulator/blob/116c4d1e837be8a402a4f195eba75132ab156ec0/server/zoneTestServerData.mjs)核對掉落與通關獎勵。

依[測試服](https://test.milkywayidle.com/)詞條說明，終結只在目標 HP 低於 50% 時生效。暴亂和穿刺的額外效果只套用到對最後一名存活敵人的普攻。格擋治療按實際回復量統計，單人可自補。模擬器允許試配高等級裝備，不會依穿戴需求限制選擇。成就階級增益需完成該階級所有成就，舊設定可能需要重新匯入。

## 與公會資料插件的關係

- 公會資料插件保持原樣，現有上傳、公告、試煉配置與試算表功能不會改變。
- 沒有公會橋接整合時，只是兩個插件不互相交換資料；不會讓公會資料插件少掉功能。
- 本橋接器沒有公會後端網址，也沒有公會資料儲存鍵。

## 舊版 MWITools 相容包

`MWITools-Shrine-Simulator.user.js` 仍留在儲存庫，供已安裝舊方案的人繼續使用，但新架構不需要啟用它。原作者的 MWITools 可以獨立安裝並依原作者版本更新。

## Hit Tracker 相容修正版

- [安裝 Hit Tracker 相容修正版](https://szerra.github.io/mwi-shrine-combat-simulator/MWI-Hit-Tracker-Canvas-Szerra.user.js)

這版修正與舊 MWITools 相容包同時使用時的角色／怪物圖卡縮放與 HP 扣血殘影位置。若不再使用舊 MWITools 相容包，可優先改回原作者版本。

## 重新建置橋接器

橋接器匯入格式沿用 MWITools 的模擬器匯入邏輯，因此建置時需要指定相符版本的 `external-tools.js`：

```powershell
node .\scripts\build-standalone-shrine-bridge.mjs "C:\path\to\MWITools\src\features\external-tools.js"
node --check .\MWI-Shrine-Simulator-Bridge.user.js
node .\tests\standalone-shrine-bridge.test.cjs
```

## Credits

- Combat simulator based on the MWI Combat Simulator project by AmVoidGuy and contributors.
- UI, data and combat engine updated from [shykai Test](https://github.com/shykai/MWICombatSimulatorTest/tree/810632e4c9ff74328fe91642c47689ef3e0f24bf/Test) under the [MIT license](LICENSE).
- Live importer based on MWITools by bot7420, shykai and Stella, under `CC-BY-NC-SA-4.0`.
