const COIN = "/items/coin";
const COWBELL_BAG = "/items/bag_of_10_cowbells";

// Marketplace snapshots use -1 for an empty order book. Only manual prices
// and vendor values can be zero (including non-tradable rewards).
function valueOfPrice(value) {
    if (typeof value === "string" && value.trim() !== "") value = Number(value);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

export function buildPrices(marketData, items, loot) {
    const names = new Set([...Object.keys(items ?? {}), ...Object.keys(loot ?? {}), COIN]);
    const prices = {};
    for (const name of names) {
        const listing = marketData?.[name]?.[0];
        prices[name] = {
            ask: valueOfPrice(listing?.a) || -1,
            bid: valueOfPrice(listing?.b) || -1,
            vendor: valueOfPrice(items?.[name]?.sellPrice) ?? -1,
        };
    }
    prices[COIN] = { ask: 1, bid: 1, vendor: 1 };
    return prices;
}

// Raw market prices stay unchanged. Manual values are already the amount a
// player receives or pays. A missing cost must not silently turn into zero.
export function quoteItem(name, side, purpose, prices, items, loot) {
    const missing = { price: null, source: "missing" };
    function quote(id, parents) {
        if (id === COIN) return { price: 1, source: "coin" };
        const row = prices?.[id];
        const manual = valueOfPrice(purpose === "cost" ? row?.manualCost : row?.manualDrop);
        if (manual !== null) return { price: manual, source: "manual" };

        const ask = valueOfPrice(row?.ask);
        const bid = valueOfPrice(row?.bid);
        if (purpose === "cost") {
            if (side === "bid" && bid > 0) return { price: bid, source: "bid" };
            return ask > 0 ? { price: ask, source: "ask" } : missing;
        }

        // Dungeon chests can contain treasure chests, with separate rolls for
        // the same reward. The caller accounts for opening keys separately.
        const contents = loot?.[id];
        if (contents?.length && !items?.[id]?.isTradable) {
            if (parents.includes(id)) return missing;
            const path = parents.concat(id);
            let price = 0;
            for (const drop of contents) {
                const amount = drop.dropRate * (drop.minCount + drop.maxCount) / 2;
                if (amount === 0) continue;
                const reward = quote(drop.itemHrid, path);
                if (reward.price === null) return missing;
                price += reward.price * amount;
            }
            return { price, source: "chest" };
        }

        const vendor = valueOfPrice(row?.vendor) ?? valueOfPrice(items?.[id]?.sellPrice);
        const source = side === "ask" && ask > 0 ? "ask" : "bid";
        const gross = source === "ask" ? ask : bid;
        if (gross > 0) {
            // The marketplace rounds the seller's proceeds down per unit.
            const price = Math.floor(gross * (id === COWBELL_BAG ? 0.82 : 0.96));
            if (vendor === null || price > vendor) return { price, source };
        }
        return vendor === null ? missing : { price: vendor, source: "vendor" };
    }
    return quote(name, []);
}
