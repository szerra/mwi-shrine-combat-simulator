import { buildPrices } from "./market-economy.js?v=20261227-1";
import { createEconomy } from "./simulation-economy.js?v=20261227-1";
import { quoteGear } from "./gear-market.js?v=20261228-1";

const sources = [
    "https://www.milkywayidle.com/game_data/marketplace.json",
    "https://www.milkywayidlecn.com/game_data/marketplace.json",
];

export async function loadMarket(request = fetch) {
    for (const url of sources) {
        try {
            const response = await request(url, { mode: "cors", cache: "no-store", signal: AbortSignal.timeout(6000) });
            if (!response.ok) continue;
            const json = await response.json();
            if (json?.marketData && Object.values(json.marketData).some(row =>
                Object.values(row ?? {}).some(order => order?.a > 0 || order?.b > 0))) return json;
        } catch {
            // Network errors, invalid JSON and HTTP failures all try the mirror.
        }
    }
    return null;
}

export function parseOverride(input) {
    const value = input.trim();
    if (!value) return undefined;
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null;
    const number = Number(value.replaceAll(",", ""));
    return number <= Number.MAX_SAFE_INTEGER ? number : null;
}

const el = id => document.getElementById(id);
const format = (n, digits = 2) => Number.isFinite(n)
    ? n.toLocaleString("en-US", { maximumFractionDigits: digits }) : "—";

export function createEconomyPanel(data, i18n, repriceBatch) {
    const { items, loot } = data;
    const calculate = createEconomy(data);
    const t = key => i18n.t("common:economy." + key);
    const overrides = new Map();
    let loadedAt = 0, quoteTime = 0, pending, state = "idle";
    let active, overrideVersion = 0;
    let marketData = {};
    let prices = buildPrices(marketData, items, loot);
    window.prices = prices;

    function evaluate(result, id, roll = false) {
        return calculate(result, id, {
            prices, dropSide: el("selectPrices_drops").value, costSide: el("selectPrices_consumables").value,
        }, roll);
    }

    function basis() {
        return { state, quoteTime, custom: overrides.size ? overrideVersion : 0,
            sides: [el("selectPrices_drops").value, el("selectPrices_consumables").value] };
    }

    function snapshot() {
        // A comparison may last several minutes. Refreshes replace the order
        // book, whereas overrides mutate individual rows in the live prices.
        const book = marketData;
        const captured = basis();
        const [dropSide, costSide] = captured.sides;
        const options = { prices: structuredClone(prices), dropSide, costSide };
        return {
            basis: captured,
            evaluate: (result, id, roll = false) => calculate(result, id, options, roll),
            quote: candidate => quoteGear(candidate, book, items),
        };
    }

    function status() {
        const button = el("buttonGetPrices");
        button.disabled = state === "loading";
        button.classList.toggle("btn-success", state === "ready");
        button.classList.toggle("btn-primary", state !== "ready");
        const stamp = quoteTime ? " · " + new Date(quoteTime).toLocaleString() : "";
        const label = t(state) + stamp + (overrides.size ? " · " + t("custom") : "");
        for (const id of ["marketStatus", "priceModalStatus", "batchMarketStatus"]) {
            const node = el(id);
            node.textContent = label;
            node.classList.toggle("text-danger", state === "offline" || state === "stale");
        }
        el("resetPrices").disabled = !overrides.size;
    }

    function refresh() {
        status();
        if (active) show(...active);
        repriceBatch();
    }

    function fetchPrices(force = false) {
        if (pending) return pending;
        if (!force && state === "ready" && Date.now() - loadedAt < 15 * 60 * 1000) return Promise.resolve();
        state = "loading";
        status();
        pending = loadMarket().then(json => {
            if (json) {
                const next = buildPrices(json.marketData, items, loot);
                for (const [name, values] of overrides) Object.assign(next[name], values);
                marketData = json.marketData;
                prices = next;
                window.prices = prices;
                loadedAt = Date.now();
                quoteTime = Number(json.timestamp) * 1000 || loadedAt;
                state = "ready";
            } else {
                state = loadedAt ? "stale" : "offline";
            }
            refresh();
        }).finally(() => { pending = null; });
        return pending;
    }

    function setOverride(name, kind, input) {
        const key = kind === "cost" ? "manualCost" : "manualDrop";
        const value = parseOverride(input.value);
        if (value === null) {
            input.value = input.defaultValue;
            input.setCustomValidity(t("invalid"));
            input.reportValidity();
            input.setCustomValidity("");
            return;
        }
        const override = overrides.get(name) ?? {};
        if (value === undefined) {
            delete override[key];
            delete prices[name][key];
        } else {
            override[key] = value;
            prices[name][key] = value;
        }
        overrideVersion++;
        if (Object.keys(override).length) overrides.set(name, override);
        else overrides.delete(name);
        refresh();
    }

    function renderTable(id, group, kind) {
        const body = el(id).tBodies[0];
        body.replaceChildren();
        const header = body.insertRow();
        for (const key of ["marketplacePanel.item", "common:economy." + kind, "common:amount", "common:total"]) {
            const cell = document.createElement("th");
            cell.textContent = i18n.t(key);
            header.append(cell);
        }
        for (const { name, price, amount, value, source } of group?.rows ?? []) {
            const row = body.insertRow();
            row.className = name;
            const label = i18n.t("itemNames." + name, { defaultValue: items[name]?.name ?? name });
            const nameCell = row.insertCell();
            nameCell.textContent = label;
            const badge = document.createElement("small");
            badge.className = "d-block " + (source === "missing" ? "text-danger" : "opacity-75");
            badge.textContent = t(source);
            if (source !== "coin") nameCell.append(badge);
            const cell = row.insertCell();
            if (source === "coin") cell.textContent = "1";
            else {
                const input = document.createElement("input");
                input.type = "text";
                input.inputMode = "decimal";
                input.className = "form-control form-control-sm";
                input.setAttribute("aria-label", label + " · " + t(kind));
                input.defaultValue = price == null ? "" : String(Number(price.toFixed(6)));
                input.placeholder = t("missing");
                input.addEventListener("change", () => setOverride(name, kind, input));
                input.addEventListener("keydown", e => { if (e.key === "Enter") input.blur(); });
                cell.append(input);
            }
            row.insertCell().textContent = format(amount, 6);
            row.insertCell().textContent = format(value);
        }
    }

    function show(result, id) {
        active = [result, id];
        const value = evaluate(result, id, true);
        const sample = !!value?.sample;
        for (const key of ["samplePreview", "sampleProfit", "sampleRevenue", "sampleDrops"]) el(key).hidden = !sample;
        el("noRngDropsAccordion").classList.toggle("d-none", !value);
        const summary = {
            profit: value?.profit, noRngProfit: value?.noRngProfit,
            revenue: value?.sample?.total, noRngRevenue: value?.noRngTotal, expenses: value?.expenses,
        };
        for (const [name, amount] of Object.entries(summary)) {
            window[name] = amount ?? null;
            el(name + "Span").textContent = format(amount);
            if (el(name + "Preview")) el(name + "Preview").textContent = format(amount);
        }
        for (const key of ["hourlyProfit", "hourlyProfitModal"]) el(key).textContent = format(value?.hourly);
        const notes = [];
        if (!value) notes.push(t("maze"));
        else {
            if (value.noRngProfit == null) notes.push(t("unpriced"));
            if (state === "offline" || state === "stale") notes.push(t(state));
            if (overrides.size) notes.push(t("custom"));
            if (result.isDungeon) notes.push(t("dungeon"));
            else if (result.combatDropQuantity?.[id]) notes.push(t("regular"));
        }
        el("economyNotice").textContent = notes.join(" ");
        el("priceNotice").textContent = notes.filter(note => note !== t("custom") && note !== t(state)).join(" ");
        renderTable("expensesTable", value?.spending, "cost");
        renderTable("revenueTable", value?.sample, "drop");
        renderTable("noRngRevenueTable", value?.rewards, "drop");
        for (const [key, group] of [["simulationResultDrops", value?.sample], ["noRngDrops", value?.rewards]]) {
            const list = el(key);
            list.replaceChildren();
            for (const row of group?.rows ?? []) {
                const div = document.createElement("div");
                div.className = "d-flex justify-content-between gap-2";
                const label = document.createElement("span");
                label.textContent = i18n.t("itemNames." + row.name, { defaultValue: items[row.name]?.name ?? row.name });
                div.append(label, format(row.amount, 6));
                list.append(div);
            }
        }
    }

    el("buttonGetPrices").onclick = () => fetchPrices(true);
    for (const id of ["selectPrices_drops", "selectPrices_consumables"]) el(id).addEventListener("change", refresh);
    el("resetPrices").onclick = () => {
        for (const name of overrides.keys()) {
            delete prices[name].manualCost;
            delete prices[name].manualDrop;
        }
        overrides.clear();
        refresh();
    };
    i18n.on("languageChanged", refresh);
    if (i18n.isInitialized) status();
    return {
        evaluate, show, fetchPrices, basis, snapshot,
        async settled() { while (pending) await pending; },
    };
}
