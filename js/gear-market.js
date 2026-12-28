// Gear is bought outright at the ask and liquidated at the bid for the
// exact enhancement level. An empty order book is not a free upgrade.
function orderPrice(item, side, marketData, items) {
    const { hrid, enhancementLevel } = item;
    if (!items[hrid]?.isTradable) return null;
    if (!Number.isInteger(enhancementLevel) || enhancementLevel < 0) return null;
    const value = marketData?.[hrid]?.[enhancementLevel]?.[side];
    const price = typeof value === "string" ? Number(value) : value;
    if (!Number.isSafeInteger(price) || price <= 0) return null;
    return side === "b" ? Math.floor(price * 0.96) : price;
}

export function quoteGear({ changes }, marketData, items) {
    let cost = 0, resale = 0;
    for (const { before, after } of changes) {
        if (before?.hrid === after?.hrid && before?.enhancementLevel === after?.enhancementLevel) continue;
        if (after && cost !== null) {
            const ask = orderPrice(after, "a", marketData, items);
            cost = ask === null ? null : cost + ask;
        }
        if (before && resale !== null) {
            const payout = orderPrice(before, "b", marketData, items);
            resale = payout === null ? null : resale + payout;
        }
    }
    return { cost, resale, net: cost === null || resale === null ? null : cost - resale };
}
