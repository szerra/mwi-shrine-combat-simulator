import traditional from "./gear-zh.js?v=20261228-1";

// A run contains the selected loadouts once, plus small summaries for each area.
// Never retain a worker result (damage histograms, graphs or wipe logs).
const HOUR = 3.6e12;
const skills = ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"];
const shrines = ["force", "tempo", "spirit", "rarity", "scholar"];
const sum = obj => Object.values(obj ?? {}).reduce((n, v) => n + v, 0);
const entries = obj => Object.entries(obj ?? {});
const pairs = (keys, fn) => Object.fromEntries(keys.map(k => [k, fn(k)]));

// Compare only the rules the engine actually reads. Runtime fields such as
// expectedStrength, or a stale numeric value on a status check, are not settings.
function triggeredSlot({ hrid, level, triggers }) {
    const rules = triggers?.map(({ dependencyHrid, conditionHrid, comparatorHrid, value = 0 }) => {
        const parts = [dependencyHrid, conditionHrid, comparatorHrid];
        if (comparatorHrid.endsWith("_equal")) parts.push(String(Number(value)));
        return parts;
    });
    return { hrid, level, rules };
}

function loadout(player, request) {
    const { personalBuffs, mooPass, comExp, comDrop } = request.extra;
    const supplies = request.labyrinth ?? request.labyrinths?.[0];
    const buffs = personalBuffs?.mode === "personal"
        ? personalBuffs.byPlayer?.[player.hrid.replace("player", "")]
        : personalBuffs?.buffs;
    const values = {
        ...pairs(shrines, name => player.guildBuffs?.["/guild_buffs/" + name + "_combat"] || 0),
        ...pairs(skills, skill => player[skill + "Level"]),
    };
    for (const [slot, item] of entries(player.equipment)) {
        if (item?.hrid) values[slot] = [item.hrid, "+" + item.enhancementLevel];
    }
    player.abilities.forEach((a, i) => {
        if (a) values["ability." + (i + 1)] = triggeredSlot(a);
    });
    for (const [key, level] of entries(player.houseRooms)) if (level) values[key] = level;
    for (const talisman of player.slottedTalismans ?? []) {
        values["talisman." + talisman.slotIndex] = talisman.modifiers.map(m => [m.hrid, "G" + m.grade]);
    }
    if (supplies) {
        values.crates = supplies.crates ?? [];
        for (const [key, level] of entries(player.labyrinthUpgrades)) if (level) values[key] = level;
    } else {
        for (const kind of ["food", "drinks"]) {
            player[kind].forEach((item, i) => {
                if (item) values[kind + "." + (i + 1)] = triggeredSlot(item);
            });
        }
    }
    values.buffs = buffs ?? [];
    for (const [id, done] of entries(player.achievements)) if (done) values[id] = true;
    values.mooPass = !!mooPass;
    values.comExp = Number(comExp || 0);
    values.comDrop = Number(comDrop || 0);
    return values;
}

export function captureRun(request, activeId, nameFor, combatDetails) {
    const players = request.players.map(player => {
        const { maxHitpoints, maxManapoints } = combatDetails(player);
        return {
            id: player.hrid, name: nameFor(player.hrid) || player.hrid,
            hp: maxHitpoints, mp: maxManapoints,
            settings: loadout(player, request),
        };
    });
    return structuredClone({
        players, hours: request.simulationTimeLimit / HOUR,
        fixedSeed: request.fixedSeed === true,
        activeId: players.some(p => p.id === activeId) ? activeId : players[0].id,
    });
}

function damageDone(attacks) {
    let total = 0;
    for (const target of Object.values(attacks ?? {})) {
        for (const ability of Object.values(target)) {
            for (const [damage, count] of entries(ability)) {
                if (damage !== "miss") total += Number(damage) * count;
            }
        }
    }
    return total;
}

function manaShortagePercent(result, id) {
    const state = result.playerRanOutOfManaTime?.[id];
    if (!state) return result.playerRanOutOfMana?.[id] === false ? 0 : null;
    // A simulation may end before the last out-of-mana interval closes.
    const elapsed = result.simulatedTime;
    const { totalTimeForOutOfMana, startTimeForOutOfMana, isOutOfMana } = state;
    if (!Number.isFinite(totalTimeForOutOfMana) || (isOutOfMana && !Number.isFinite(startTimeForOutOfMana))) return null;
    const duration = totalTimeForOutOfMana + (isOutOfMana ? elapsed - startTimeForOutOfMana : 0);
    return duration >= 0 && duration <= elapsed ? 100 * duration / elapsed : null;
}

function memberStats(result, player, hours, economy) {
    const id = player.id;
    const xp = result.experienceGained[id];
    const stats = {
        dps: damageDone(result.attacks[id]) / (hours * 3600),
        xp: sum(xp) / hours,
        deaths: (result.deaths[id] ?? 0) / hours,
        hp: player.hp, mp: player.mp,
        mana: result.manaUsed?.[id] == null ? null : sum(result.manaUsed[id]) / hours,
        casts: result.abilityCasts ? (result.abilityCasts[id] ?? 0) / hours : null,
        oom: manaShortagePercent(result, id),
        ...pairs(skills, name => (xp?.[name] ?? 0) / hours),
    };
    if (!result.isLabyrinth && economy) {
        const { noRngTotal, expenses } = economy(result, id);
        stats.profit = noRngTotal == null || expenses == null ? null : (noRngTotal - expenses) / hours;
        stats.cost = expenses == null ? null : expenses / hours;
    }
    return stats;
}

export function summarizeArea(result, players, economy) {
    const hours = result.simulatedTime / HOUR;
    if (!(hours > 0)) throw new Error("Missing simulation time");
    const byPlayer = Object.fromEntries(players.map(p => [p.id, memberStats(result, p, hours, economy)]));
    // Include late wipes and unfinished runs in the dungeon reward denominator.
    const finish = result.isDungeon ? 0 : result.lastEncounterFinishTime;
    const encounterHours = finish > 0 ? finish / HOUR : hours;
    const shared = {};
    if (result.isDungeon) {
        shared.clears = result.dungeonsCompleted / encounterHours;
        shared.wipes = result.dungeonsFailed / hours;
        shared.clearMinutes = result.dungeonsCompleted ? 60 / shared.clears : null;
        shared.wave = result.maxWaveReached;
    } else if (result.isLabyrinth) {
        shared.attempts = result.labyAttemptCount / encounterHours;
        shared.success = result.labyAttemptCount ? 100 * result.encounters / result.labyAttemptCount : null;
    } else {
        shared.encounters = result.encounters / encounterHours;
        shared.kills = entries(result.deaths).reduce((n, [id, count]) =>
            id.startsWith("/monsters/") ? n + count : n, 0) / encounterHours;
    }
    const team = Object.values(byPlayer);
    shared.teamDps = team.reduce((n, stats) => n + stats.dps, 0);
    shared.teamDeaths = team.reduce((n, stats) => n + stats.deaths, 0);
    const hrid = result.isLabyrinth ? result.labyrinthName : result.zoneName;
    const tier = result.isLabyrinth ? result.roomLevel : result.difficultyTier;
    return { key: hrid + "#" + tier, hrid, tier, shared, byPlayer };
}

// Keep raw values for deltas, including sub-unit changes and zero baselines.
export function change(a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return { diff: b - a, percent: a > 0 ? 100 * (b - a) / a : null };
}

const metrics = [
    ["dps", 2], ["xp", 0], ["deaths", 2, -1], ["profit", 0], ["cost", 0, -1],
    ["hp", 0], ["mp", 0], ["mana", 0, 0], ["casts", 2, 0], ["oom", 2, -1], ["teamDps", 2], ["teamDeaths", 2, -1],
    ["encounters", 1], ["kills", 1], ["clears", 2], ["wipes", 2, -1],
    ["clearMinutes", 2, -1], ["wave", 0], ["attempts", 1], ["success", 1],
];
const lookup = {
    items: "itemNames", abilities: "abilityNames", equipment_types: "equipmentTypeNames",
    achievements: "achievementNames", house_rooms: "houseRoomNames", talisman_modifiers: "talismanModifierNames",
    actions: "actionNames", monsters: "monsterNames",
    combat_trigger_dependencies: "combatTriggerDependencyNames",
    combat_trigger_conditions: "combatTriggerConditionNames",
    combat_trigger_comparators: "combatTriggerComparatorNames",
};

function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (className) el.className = className;
    return el;
}

const formatters = [0, 1, 2].map(digits => new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
}));
const number = (n, digits) => Number.isFinite(n) ? formatters[digits].format(n) : "—";
const signed = (n, digits) => (n > 0 ? "+" : "") + number(n, digits);

export function createRunHistory({ i18n, combatDetails, economy }) {
    const el = id => document.getElementById(id);
    const t = key => i18n.t("common:history." + key);
    const translate = id => {
        const [, group, key] = id.split("/");
        if (i18n.language?.startsWith("zh") && traditional[id]) return traditional[id];
        if (group === "buff_uniques" && key.startsWith("labyrinth_upgrade_")) {
            const stat = key.slice("labyrinth_upgrade_".length);
            const buff = ({ combat_damage: "damage", experience: "wisdom" })[stat] ?? stat;
            return t("maze") + " · " + i18n.t("buffTypeNames./buff_types/" + buff);
        }
        const fallback = key.replaceAll("_", " ");
        return lookup[group] ? i18n.t(lookup[group] + "." + id, { defaultValue: fallback }) : fallback;
    };
    const modal = el("simulationHistoryModal");
    const controls = el("historySelectors");
    const comparison = el("historyComparison");
    const runs = [];
    let a, b, pinned = false;

    function selection(run, previous) {
        const area = run.areas.find(z => z.key === previous?.area.key) ?? run.areas[0];
        const sameName = run.players.filter(p => p.name === previous?.member.name);
        const member = sameName.length === 1 ? sameName[0]
            : run.players.find(p => p.id === run.activeId);
        return { run, area, member };
    }

    function zoneLabel(z) {
        return translate(z.hrid) + " · " + (z.hrid.startsWith("/monsters/") ? "Lv." : "T") + z.tier;
    }

    function runLabel(run) {
        const place = run.areas.length > 1 ? run.areas.length + " " + t("areas") : zoneLabel(run.areas[0]);
        return "#" + run.id + "   " + run.time + "  ·  " + place + "  ·  " + run.hours + " h"
            + (run.fixedSeed ? "  ·  " + t("fixed") : "");
    }

    function updateCount() {
        el("historyCount").textContent = runs.length;
        el("buttonCompareRuns").hidden = !runs.length;
        el("historyClear").disabled = !runs.length;
        el("historyEmpty").hidden = !!runs.length;
        el("historyContent").hidden = !runs.length;
    }

    function picker(id, label, choices, selected, describe, onChange) {
        const select = node("select", null, "form-select form-select-sm");
        select.id = id;
        select.setAttribute("aria-label", label);
        for (const item of choices) select.add(new Option(describe(item), item.id ?? item.key, false, item === selected));
        select.addEventListener("change", () => {
            onChange(choices[select.selectedIndex]);
            render(id);
        });
        return select;
    }

    function card(side, current) {
        const box = node("div", null, "history-side history-side-" + side);
        const heading = node("div", null, "history-heading");
        const label = t(side === "A" ? "base" : "target");
        heading.append(node("b", side, "history-letter"), node("strong", label));
        if (side === "A") {
            const pin = node("label", null, "history-pin");
            const input = node("input");
            input.type = "checkbox";
            input.checked = pinned;
            input.addEventListener("change", () => { pinned = input.checked; });
            pin.append(input, t("pin"));
            heading.append(pin);
        }
        box.append(heading);
        if (!current) {
            box.append(node("div", t("another"), "history-sub"));
            return box;
        }
        const { run, area, member } = current;
        box.append(picker("historyRun" + side, label, [...runs].reverse(), run, runLabel, selected => {
            if (side === "A") a = selection(selected, a);
            else b = selection(selected, b);
        }));
        if (run.areas.length > 1) {
            box.append(picker("historyZone" + side, side + " " + t("area"), run.areas, area, zoneLabel,
                zone => { current.area = zone; }));
        }
        const who = node("div", null, "history-who");
        who.append(picker("historyMember" + side, side + " " + t("member"), run.players, member, p => p.name,
            player => { current.member = player; }));
        who.append(node("span", run.players.length + " " + t("members"), "history-sub"));
        box.append(who);
        const market = run.market;
        if (market && market.state !== "idle" && !("attempts" in area.shared)) {
            const parts = [i18n.t("common:economy." + market.state)];
            if (market.quoteTime) parts.push(new Date(market.quoteTime).toLocaleString());
            if (market.custom) parts.push(i18n.t("common:economy.custom"));
            box.append(node("div", parts.join(" · "), "history-sub"));
        }
        return box;
    }

    function keyLabel(key) {
        if (key === "mana") return i18n.t("common:gear.mana");
        if (key.startsWith("/")) return translate(key);
        if (shrines.includes(key)) return i18n.t("common:guildCombatBuffs." + key);
        if (skills.includes(key)) return i18n.t("skillNames./skills/" + key);
        const [kind, slot] = key.split(".");
        return t(kind) + (slot ? " " + slot : "");
    }

    function settingLabel(value) {
        if (value == null) return "—";
        if (typeof value === "boolean") return t(value ? "on" : "off");
        if (!Array.isArray(value)) return String(value);
        if (!value.length) return "—";
        if (Array.isArray(value[0])) return value.map(settingLabel).join(" / ");
        return value.map(x => x.startsWith("/") ? translate(x) : x).join(" · ");
    }

    function settingCell(value) {
        if (!value?.hrid) return node("td", settingLabel(value));
        const label = translate(value.hrid) + (value.level == null ? "" : " · Lv." + value.level);
        const cell = node("td", label);
        if (value.rules) {
            const text = value.rules.map(rule => rule.map(part => part.startsWith("/") ? translate(part) : part)
                .join(" ")).join(" ∧ ");
            cell.append(node("div", text || i18n.t("common:gear.ready"), "history-sub"));
        }
        return cell;
    }

    function table(headers) {
        const wrap = node("div", null, "history-grid");
        const grid = node("table");
        const head = grid.createTHead().insertRow();
        for (const label of headers) head.append(node("th", label));
        grid.createTBody();
        wrap.append(grid);
        return { wrap, body: grid.tBodies[0] };
    }

    function settingsTable() {
        const left = a.member.settings;
        const right = b?.member.settings;
        const keys = new Set([...Object.keys(left), ...Object.keys(right ?? {})]);
        const { wrap, body } = table([b ? t("changes") : t("settings"), "A", ...(b ? ["B"] : [])]);
        wrap.classList.add("history-settings");
        for (const key of keys) {
            if (b && JSON.stringify(left[key]) === JSON.stringify(right[key])) continue;
            if (!b && (key.startsWith("/achievements/") || !left[key] || left[key].length === 0)) continue;
            const row = body.insertRow();
            row.append(node("th", keyLabel(key)), settingCell(left[key]));
            if (b) row.append(settingCell(right[key]));
        }
        if (!body.rows.length) return null;
        const details = node("details", null, "history-settings-box");
        details.open = !!b && body.rows.length <= 4;
        details.append(node("summary", (b ? t("changes") : t("settings")) + " (" + body.rows.length + ")"), wrap);
        return details;
    }

    function resultTable() {
        const { wrap, body } = table([t("metric"), "A · " + a.member.name,
            ...(b ? ["B · " + b.member.name, t("delta")] : [])]);
        const stats = side => ({ ...side.area.shared, ...side.area.byPlayer[side.member.id] });
        const left = stats(a);
        const right = b ? stats(b) : {};
        const team = a.run.players.length > 1 || b?.run.players.length > 1;
        for (const [key, digits, better = 1] of [...metrics, ...skills.map(s => [s, 0])]) {
            if (key.startsWith("team") && !team) continue;
            if (!(key in left) && !(key in right)) continue;
            if (skills.includes(key) && !left[key] && !right[key]) continue;
            const row = body.insertRow();
            row.dataset.metric = key;
            const suffix = key === "success" || key === "oom" ? "%" : "";
            const display = v => number(v, digits) + (Number.isFinite(v) ? suffix : "");
            row.append(node("th", keyLabel(key) + (skills.includes(key) ? t("skillSuffix") : "")),
                node("td", display(left[key])));
            if (!b) continue;
            row.append(node("td", display(right[key])));
            const delta = row.insertCell();
            const result = change(left[key], right[key]);
            if (!result) {
                delta.textContent = "—";
                continue;
            }
            const diff = Number(result.diff.toFixed(digits)) || 0;
            delta.textContent = signed(diff, digits) + (suffix ? t("points") : "");
            if (diff !== 0) {
                if (better) delta.className = diff * better > 0 ? "history-up" : "history-down";
                if (result.percent != null && !suffix) {
                    delta.append(node("small", signed(result.percent, 1) + "%"));
                }
            }
        }
        return wrap;
    }

    function render(focusId) {
        controls.replaceChildren();
        comparison.replaceChildren();
        if (!a) return;
        controls.append(card("A", a), card("B", b));
        const hint = [];
        if (b) {
            if (a.run !== b.run) hint.push(t(a.run.fixedSeed && b.run.fixedSeed ? "paired" : "independent"));
            if (JSON.stringify(a.run.market) !== JSON.stringify(b.run.market)) hint.push(t("quoteChange"));
            if (a.area.key !== b.area.key) hint.push(t("differentArea"));
            if (a.member.name !== b.member.name) hint.push(t("differentPlayer"));
            if (a.run.players.length !== b.run.players.length ||
                a.run.players.some((player, i) => player.name !== b.run.players[i].name)) {
                hint.push(t("differentTeam"));
            }
            if (a.run === b.run && a.area === b.area && a.member === b.member) hint.push(t("same"));
        }
        const settings = settingsTable();
        if (settings) comparison.append(settings);
        el("historyHint").textContent = hint.join(" ");
        comparison.append(resultTable(), node("p", t("note"), "history-sub mt-2 mb-0"));
        if (focusId) el(focusId)?.focus({ preventScroll: true });
    }

    function clear() {
        runs.length = 0;
        a = b = null;
        pinned = false;
        el("historyHint").textContent = "";
        updateCount();
        render();
    }

    el("historyClear").addEventListener("click", () => {
        if (window.confirm(t("confirm"))) clear();
    });
    modal.addEventListener("show.bs.modal", () => render());
    i18n.on("languageChanged", () => { if (modal.classList.contains("show")) render(); });
    window.addEventListener("pagehide", clear);
    updateCount();

    return {
        capture(request, activeId) {
            return captureRun(request, activeId, id => el(id + "-tab")?.textContent.trim(), combatDetails);
        },
        record(snapshot, results) {
            const run = {
                ...snapshot, id: runs.length + 1,
                time: new Date().toTimeString().slice(0, 8),
                areas: results.map(r => summarizeArea(r, snapshot.players, economy)),
            };
            const previous = runs.at(-1);
            runs.push(run);
            if (!previous) {
                a = selection(run);
            } else {
                b = selection(run, pinned ? a : null);
                if (!pinned) a = selection(previous, b);
            }
            updateCount();
            if (modal.classList.contains("show")) render();
        },
    };
}
