import { quoteItem } from "./market-economy.js?v=20261227-1";
import { dungeonEconomy } from "./dungeon-economy.js?v=20261227-1";

const HOUR = 3.6e12;
const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n);

// The guide measures the gap relative to the highest combat level. Both
// conditions must be met. Use the same unrounded levels in JSON and UI runs.
export function levelPenalty(highest, level) {
    const gap = highest - level;
    if (highest <= 0 || gap < 10 - 1e-9 || gap <= highest * 0.2) return 0;
    return -Math.min(0.9, 3 * (gap / highest - 0.2));
}

function randomAmount(drop, multiplier, random) {
    const base = drop.minCount + Math.floor(random() * (drop.maxCount - drop.minCount + 1));
    const amount = base * multiplier;
    const whole = Math.floor(amount);
    return whole + (amount > whole && random() < amount - whole ? 1 : 0);
}

export function calcDropMaps(result, id, monsters, roll = false, random = Math.random) {
    const expected = new Map();
    const rolled = new Map();
    const tier = result.difficultyTier ?? 0;
    const party = Math.max(1, result.numberOfPlayers ?? 1);
    const fallback = {
        rate: result.dropRateMultiplier?.[id] ?? 1,
        rare: result.rareFindMultiplier?.[id] ?? 1,
        quantity: result.combatDropQuantity?.[id] ?? 0,
        gap: result.debuffOnLevelGap?.[id] ?? 0,
    };
    for (const [name, kills] of Object.entries(result.deaths)) {
        const monster = monsters[name];
        if (!monster || kills <= 0) continue;
        // Older worker responses contain only end-of-run stats.
        const buckets = result.lootBuckets?.[name];
        const groups = buckets?.length ? buckets : [{ count: kills }];
        for (const group of groups) {
            const stats = group.byPlayer?.[id] ?? fallback;
            for (const rare of [false, true]) {
                const table = rare ? monster.rareDropTable : monster.dropTable;
                // Combat Drop Quantity is for regular loot. Treasure chests
                // instead use Rare Find. Both types share the level penalty.
                const amount = (1 + stats.gap) * (rare ? 1 : 1 + stats.quantity);
                for (const drop of table ?? []) {
                    if ((drop.minDifficultyTier ?? 0) > tier) continue;
                    const base = drop.dropRate + (drop.dropRatePerDifficultyTier ?? 0) * tier;
                    const rate = rare ? base * stats.rare
                        : Math.min(1, (1 + 0.2 * tier) * base) * stats.rate;
                    const chance = Math.min(1, rate) / party;
                    if (!(chance > 0)) continue;
                    const average = (drop.minCount + drop.maxCount) / 2;
                    add(expected, drop.itemHrid, group.count * chance * amount * average);
                    if (!roll) continue;
                    let count = 0;
                    for (let i = 0; i < group.count; i++) {
                        if (random() < chance) count += randomAmount(drop, amount, random);
                    }
                    add(rolled, drop.itemHrid, count);
                }
            }
        }
    }
    return { expected, rolled };
}

function lineItems(amounts, side, purpose, prices, items, loot) {
    const rows = [];
    let total = 0;
    for (const [name, amount] of amounts) {
        const { price, source } = quoteItem(name, side, purpose, prices, items, loot);
        const value = price == null ? null : price * amount;
        rows.push({ name, price, amount, value, source });
        if (value == null && amount > 0) total = null;
        else if (total != null) total += value ?? 0;
    }
    return { rows, total };
}

// Keep only the drawn quantities. A new quote, edit, or player tab must
// never reroll the same simulation. Histories do not request random drops.
export function createEconomy({ monsters, items, actions, loot }) {
    const draws = new WeakMap();
    return (result, id, { prices, dropSide = "bid", costSide = "ask" }, roll = false) => {
        if (result.isLabyrinth) return null;
        const costs = new Map(Object.entries(result.consumablesUsed?.[id] ?? {}));
        let expected, rolled;
        if (result.isDungeon) {
            const dungeon = actions[result.zoneName].combatZoneInfo.dungeonInfo;
            const rewards = dungeonEconomy(result, id, dungeon, items);
            expected = rewards.drops;
            for (const [key, n] of rewards.costs) if (n > 0) add(costs, key, n);
        } else {
            let cached = draws.get(result)?.get(id);
            if (!cached) {
                cached = calcDropMaps(result, id, monsters, roll);
                if (roll) {
                    if (!draws.has(result)) draws.set(result, new Map());
                    draws.get(result).set(id, cached);
                }
            }
            expected = cached.expected;
            if (roll) rolled = cached.rolled;
        }
        const rewards = lineItems(expected, dropSide, "drop", prices, items, loot);
        const spending = lineItems(costs, costSide, "cost", prices, items, loot);
        const sample = rolled ? lineItems(rolled, dropSide, "drop", prices, items, loot) : null;
        const net = value => value == null || spending.total == null ? null : value - spending.total;
        const profit = net(rewards.total);
        return {
            rewards, spending, sample, expenses: spending.total, noRngTotal: rewards.total,
            noRngProfit: profit, profit: net(sample?.total),
            hourly: profit == null || !(result.simulatedTime > 0) ? null : profit * HOUR / result.simulatedTime,
        };
    };
}
