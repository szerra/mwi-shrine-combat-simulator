// Match the party-wide supply selectors in initLabyrinth. Tea stays fixed.
const kinds = ["coffee", "food"];
const cratesByKind = Object.fromEntries(kinds.map(kind => [
    kind, ["expert", "advanced", "basic"].map(tier => `/items/${tier}_${kind}_crate`),
]));

export function crateTrials(labyrinth, kind) {
    if (!labyrinth || !kinds.includes(kind)) return [];
    const items = cratesByKind[kind];
    const current = labyrinth.crates?.find(id => items.includes(id)) ?? "";
    return [...items, ""].filter(id => id !== current).map(id => ({
        key: "crate:" + kind + ":" + (id || "none"),
        slot: kind, kind, changes: [], requirements: [], inactive: {},
        setup: { [kind + "Crate"]: id },
    }));
}

// An omitted field leaves the supply unchanged. An explicit empty field
// removes it, including when the other supply is replaced in the same trial.
export function replaceCrates(crates, setup) {
    const next = [...(crates ?? [])];
    for (const kind of kinds) {
        const id = setup?.[kind + "Crate"];
        if (id === undefined) continue;
        const items = cratesByKind[kind];
        if (id !== "" && !items.includes(id)) throw new RangeError("Invalid " + kind + " crate");
        const index = next.findIndex(item => items.includes(item));
        if (index !== -1) next.splice(index, 1, ...(id ? [id] : []));
        else if (id) {
            // The game lists tea, coffee and food in that order.
            const food = kind === "coffee" ? next.findIndex(item => cratesByKind.food.includes(item)) : -1;
            next.splice(food < 0 ? next.length : food, 0, id);
        }
    }
    return next;
}
