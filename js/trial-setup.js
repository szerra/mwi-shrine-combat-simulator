import { changeLoadout } from "./gear-analysis.js?v=20261229-2";
import { swapGear } from "./gear-candidates.js?v=20261228-2";

const combat = "/action_types/combat";
function keepsSupplies(player, setup) {
    return ["food", "drinks"].every(key => !(key in setup) || (Array.isArray(setup[key]) &&
        !player[key]?.some((entry, i) => entry && !setup[key][i]?.hrid))) &&
        ["foodCrate", "coffeeCrate"].every(key => !(key in setup) || !!setup[key]);
}

export function changePlayer(player, candidate, items) {
    if (!keepsSupplies(player, candidate.setup ?? {})) throw new RangeError("Cannot remove active supplies");
    const { abilities, food, drinks } = candidate.setup ?? {};
    const configured = { ...player };
    if (abilities) configured.abilities = abilities;
    // Skills and supplies are selected against the original character. Apply
    // pouch limits last, including a combined pouch + food or drink comparison.
    for (const [key, entries, remembered] of [["food", food, "configuredFood"], ["drinks", drinks, "configuredDrinks"]]) {
        if (!entries) continue;
        configured[key] = entries;
        configured[remembered] = (player[remembered] ?? entries).map((x,i) => entries[i] ?? x);
    }
    const next = swapGear(configured, candidate, items);
    if ((food || drinks) && !keepsSupplies(configured, next)) throw new RangeError("Insufficient pouch capacity");
    return next;
}

function cleanTriggers(triggers) {
    return triggers.map(({dependencyHrid,conditionHrid,comparatorHrid,value=0}) =>
        ({dependencyHrid,conditionHrid,comparatorHrid,value}));
}

// Persist only slots participating in the trial. A disabled slot may still
// hold a configured item or ability, so an inactive null isn't a delete.
export function editProfile(source, candidate, original) {
    if (!keepsSupplies(original, candidate.setup ?? {})) return null;
    const profile = structuredClone(source);
    const equipment = changeLoadout(profile.player.equipment, candidate.changes);
    if (!equipment) return null;
    profile.player.equipment = equipment;
    const setup = candidate.setup ?? {};
    for (const key of ["abilities","food","drinks"]) {
        if (!setup[key]) continue;
        const skills = key === "abilities";
        const slots = skills ? profile.abilities : profile[key][combat];
        setup[key].forEach((entry,i) => {
            if (!entry && (!skills || !original[key][i])) return;
            if (skills) slots[i] = { abilityHrid:entry?.hrid ?? "", level:String(entry?.level ?? 1) };
            else slots[i] = { itemHrid:entry.hrid };
            if (entry) profile.triggerMap[entry.hrid] = cleanTriggers(entry.triggers);
        });
    }
    return profile;
}

export function describeSetup(c, player, maze, translate, t) {
    const setup = c.setup ?? {};
    const short = (a,skills) => !a ? t("empty") : translate(a.hrid) + (skills ? " Lv."+a.level : "");
    const triggers = a => !a ? "" : a.triggers.map(r => {
        const comparison = translate(r.comparatorHrid);
        const value = /_equal$/.test(r.comparatorHrid) ? " " + r.value : "";
        return [translate(r.dependencyHrid),translate(r.conditionHrid),comparison+value].join(" ");
    }).join(" ∧ ") || t("ready");
    const changes = [];
    for (const [key, label] of [["abilities","skill"],["food","food"],["drinks","coffee"]]) {
        const skills = key === "abilities";
        if (!setup[key]) continue;
        setup[key].forEach((entry,i)=>{
            const old = player[key][i];
            const oldText = short(old,skills), newText = short(entry,skills);
            const a = triggers(old), b = triggers(entry);
            if (oldText === newText && a === b) return;
            changes.push({ slot:t(label)+" "+(skills?i:i+1), before:oldText, after:newText, oldTrigger:a, trigger:b });
        });
    }
    for (const k of ["food","coffee"]) {
        if (!(k+"Crate" in setup)) continue;
        const old = maze.crates.find(id=>id.endsWith("_"+k+"_crate"));
        const next = setup[k+"Crate"];
        changes.push({slot:t(k+"Crate"),before:old?translate(old):t("empty"),after:next?translate(next):t("empty")});
    }
    return changes;
}
