// All scores refer to an actual worker run. Keep full precision for ranking
// and do not turn an unavailable price, clear time or rate into zero.
export const lowerBetter = new Set(["deaths", "teamDeaths", "cost", "wipes", "clearMinutes", "oom"]);
export const skills = ["attack", "melee", "defense", "ranged", "magic", "stamina", "intelligence"];
export function metricsFor(mode) {
    const field = mode === "maze" ? ["success", "attempts"]
        : mode === "dungeon" ? ["clears", "wipes", "clearMinutes", "wave"] : ["kills", "encounters"];
    return ["dps", "teamDps", "xp", ...(mode === "maze" ? [] : ["profit", "cost"]),
        "deaths", "teamDeaths", ...field, "hp", "mp", ...skills];
}

export function diff(a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    const delta = b - a;
    return { delta, percent: a > 0 ? 100 * delta / a : null };
}

export function compare(base, row, key) {
    const direction = lowerBetter.has(key) ? -1 : 1;
    const change = diff(base.stats[key], row.stats[key]);
    if (!change) return { gain: null, wins: null, range: null };
    const values = row.samples.map((s, i) => diff(base.samples[i]?.[key], s[key])?.delta);
    const paired = values.length && values.length === base.samples.length && values.every(Number.isFinite);
    return { gain: direction * change.delta,
        wins: paired ? values.filter(d => d * direction > 0).length : null,
        range: paired ? [Math.min(...values), Math.max(...values)] : null };
}

// Conservative selection rule for the available round counts, not a confidence
// interval. Require a meaningful gain both on average and in individual pairs
// so one lucky run plus several tiny changes cannot earn a recommendation.
const requiredRounds = new Map([[5,5], [10,9], [20,15]]);
export const requiredWins = rounds => requiredRounds.get(rounds);

function meaningful(key, before, improvement) {
    return improvement >= (key === "success" ? 1 : Math.max(0.01, Math.abs(before) * 0.01));
}

// Screening and final ranking must use exactly the same paired threshold.
export function meetsGoal(key, before, after) {
    if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
    return meaningful(key, before, lowerBetter.has(key) ? before - after : after - before);
}

function assess(base, row, key, {gain, wins}) {
    if (gain == null || wins == null) return "noData";
    const needed = requiredWins(row.samples.length);
    if (!needed) return "preview";
    if (gain <= 0) return "noGain";
    if (!meaningful(key, base.stats[key], gain)) return "small";
    const count = row.samples.filter((s,i) => meetsGoal(key, base.samples[i][key], s[key])).length;
    return count >= needed ? "stable" : "uncertain";
}

// Keep every measured delta available to explore, even in preview mode.
export function rankRows(base, rows, key, budget = null) {
    return rows.filter(r => budget == null || (Number.isFinite(r.quote.cost) && r.quote.cost <= budget))
        .map(r => {
            const change = compare(base, r, key);
            return { ...r, ...change, verdict: assess(base, r, key, change) };
        })
        .sort((a,b) => Number(a.gain == null) - Number(b.gain == null)
            || b.gain - a.gain || b.wins - a.wins || a.candidate.key.localeCompare(b.candidate.key));
}

export function payback(base, row) {
    const gain = diff(base.stats.profit, row.stats.profit)?.delta;
    return Number.isFinite(row.quote.net) && gain > 0 ? Math.max(0, row.quote.net) / gain : null;
}

export function combine(candidates) {
    if (candidates.length < 2 || candidates.some(c => c.parts)) return null;
    const slots = new Set();
    for (const candidate of candidates) {
        if (slots.has(candidate.slot)) return null;
        slots.add(candidate.slot);
    }
    const changes = candidates.flatMap(c => c.changes);
    if (new Set(changes.map(c => c.slot)).size !== changes.length) return null;
    if (changes.some(c => c.slot === "two_hand" && c.after) &&
        changes.some(c => ["main_hand", "off_hand"].includes(c.slot) && c.after)) return null;
    const setup = Object.assign({}, ...candidates.map(c=>c.setup));
    const pouch = candidates.find(c => c.slot === "pouch");
    // A new supply might fill a previously empty slot that a smaller pouch
    // would hide. Apply the same compatibility check to manual and auto picks.
    if (pouch && (setup.food || setup.drinks)) {
        if (pouch.inactive?.food || pouch.inactive?.drinks) return null;
        for (const key of ["food", "drinks"]) {
            if (setup[key]?.slice(pouch.capacity?.[key] ?? 3).some(Boolean)) return null;
        }
    }
    return {
        parts: candidates, changes, slot: "combo", kind: "combo",
        setup, requiresUse: candidates.flatMap(c => c.requiresUse ?? []),
        key: "set:" + candidates.map(c => c.key).sort().join("|"),
        unmet: candidates.some(c => c.unmet), unknownTotal: candidates.some(c => c.unknownTotal),
        requirements: candidates.flatMap(c => c.requirements),
        inactive: Object.fromEntries(["talismans", "food", "drinks"].map(key =>
            [key, candidates.reduce((sum,c) => sum + (c.inactive?.[key] ?? 0), 0)])),
    };
}

export function shortlist(ranked, budget = null) {
    const selected = [];
    let cost = 0;
    for (const { candidate, gain, quote, verdict } of ranked) {
        if (verdict !== "stable" || !(gain > 0) || candidate.parts || candidate.unmet) continue;
        if (budget != null && (quote.cost == null || cost + quote.cost > budget)) continue;
        if (selected.length && !combine([...selected, candidate])) continue;
        selected.push(candidate);
        cost += quote.cost ?? 0;
    }
    return selected;
}

// Simulator exports use item_locations, whereas the worker uses equipment_types.
// Check the old item as well as the level, including on undo. Never clobber edits.
export function changeLoadout(equipment, changes) {
    const slots = new Map(equipment.map(item => [item.itemLocationHrid, item]));
    for (const { slot, before, after } of changes) {
        const key = "/item_locations/" + slot;
        const old = slots.get(key);
        if ((old?.itemHrid || null) !== (before?.hrid || null)
            || Number(old?.enhancementLevel ?? 0) !== Number(before?.enhancementLevel ?? 0)) return null;
        if (after) slots.set(key, { itemLocationHrid: key, itemHrid: after.hrid, enhancementLevel: after.enhancementLevel });
        else slots.delete(key);
    }
    const has = s => !!slots.get("/item_locations/" + s)?.itemHrid;
    if (has("two_hand") && (has("main_hand") || has("off_hand"))) return null;
    return Array.from(slots.values());
}

export function toCSV(rows) {
    const cell = v => {
        if (v == null || (typeof v === "number" && !Number.isFinite(v))) return "";
        const safe = typeof v === "string" && /^[\s]*[=+@-]/.test(v) ? "'" + v : String(v);
        return '"' + safe.replaceAll('"', '""') + '"';
    };
    return "\uFEFF" + rows.map(row => row.map(cell).join(",")).join("\r\n");
}
