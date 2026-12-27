// The game's dungeon panel shows the base probability per roll. The personal
// chest count also depends on party size, drop quantity and the level penalty.
// https://milkywayidle.wiki.gg/wiki/Pirate_Cove#Rewards
// Estimate direct rewards (Purity Rune) once per clear, independently of
// chest count, following https://greasyfork.org/en/scripts/574037-mwi-sunrishe-toolkit/code
export function dungeonRewardRates(result, playerId, dungeonInfo) {
    const tier = result.difficultyTier ?? 0;
    const party = Math.max(1, result.numberOfPlayers ?? 1);
    const bonus = result.combatDropQuantity?.[playerId] ?? 0;
    const penalty = result.debuffOnLevelGap?.[playerId] ?? 0;
    const chestShare = 5 / party * (1 + bonus) * (1 + penalty);
    return dungeonInfo.rewardDropTable.filter(drop => (drop.minDifficultyTier ?? 0) <= tier).map(drop => {
        const item = drop.itemHrid;
        const base = drop.dropRate + (drop.dropRatePerDifficultyTier ?? 0) * tier;
        const chance = Math.max(0, Math.min(1, (1 + 0.2 * tier) * base));
        const perClear = chance * (drop.minCount + drop.maxCount) / 2 * (item.endsWith("_chest") ? chestShare : 1);
        return { item, chance, perClear, quantity: perClear * (result.dungeonsCompleted ?? 0) };
    });
}

// Whole-run personal expectations. Each ordinary chest consumes an entry
// key. A wipe costs no keys. Opening either chest consumes its listed key.
// The caller values contents (including any returned keys) and supplies.
export function dungeonEconomy(result, playerId, dungeonInfo, items) {
    const drops = new Map();
    const costs = new Map();
    const regularChest = dungeonInfo.keyItemHrid.replace(/_entry_key$/, "_chest");
    for (const { item, quantity } of dungeonRewardRates(result, playerId, dungeonInfo)) {
        if (quantity === 0) continue;
        drops.set(item, (drops.get(item) ?? 0) + quantity);
        const openKey = items[item].openKeyItemHrid;
        if (openKey) costs.set(openKey, (costs.get(openKey) ?? 0) + quantity);
    }
    if (drops.has(regularChest)) costs.set(dungeonInfo.keyItemHrid, drops.get(regularChest));
    return { drops, costs };
}
