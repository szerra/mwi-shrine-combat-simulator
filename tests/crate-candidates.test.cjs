const assert = require("node:assert/strict");
const { before, test } = require("node:test");

let crateTrials, replaceCrates;
before(async () => {
    ({ crateTrials, replaceCrates } = await import("../js/crate-candidates.js"));
});

const tea = "/items/advanced_tea_crate";
const coffee = "/items/expert_coffee_crate";
const food = "/items/basic_food_crate";
const crates = Object.freeze([tea, coffee, food]);

test("offer the other two tiers for occupied crates, all three for empty slots, and preserve tea", () => {
    const fromFull = ["food", "coffee"].flatMap(kind => crateTrials({ crates }, kind));
    assert.equal(new Set(fromFull.map(c => c.key)).size, 4);
    for (const kind of ["food", "coffee"]) {
        const field = kind + "Crate";
        const choices = fromFull.filter(c => c.slot === kind);
        const values = choices.map(c => c.setup[field]);
        assert.equal(values.length, 2);
        assert.ok(values.every(Boolean));
        assert.ok(!values.includes(kind === "food" ? food : coffee));
        for (const candidate of choices) {
            assert.deepEqual(candidate.changes, []);
            assert.deepEqual(Object.keys(candidate.setup), [field]);
            const next = replaceCrates(crates, candidate.setup);
            assert.equal(next[0], tea);
            assert.ok(next.includes(kind === "food" ? coffee : food));
            assert.equal(next.length, 3);
        }
        const empty = crateTrials({ crates: [tea] }, kind);
        assert.equal(empty.length, 3);
        assert.ok(empty.every(c => c.setup[field].endsWith("_" + kind + "_crate")));
    }
    assert.deepEqual(crateTrials({ crates }, "tea"), []);
    assert.deepEqual(crateTrials(null, "coffee"), []);
});

test("compose both changes, preserve unrelated supplies, and reject clearing a crate", () => {
    const upgraded = "/items/expert_food_crate";
    assert.deepEqual(replaceCrates([tea, food], { coffeeCrate: coffee }), crates);
    assert.throws(() => replaceCrates(crates, { foodCrate: "" }), RangeError);
    assert.throws(() => replaceCrates(crates, { foodCrate: upgraded, coffeeCrate: "" }), RangeError);
    assert.deepEqual(replaceCrates(crates, { foodCrate: upgraded }), [tea, coffee, upgraded]);
    assert.deepEqual(replaceCrates([], { foodCrate: food, coffeeCrate: coffee }), [coffee, food]);
    assert.deepEqual(replaceCrates([tea, "other", food], { coffeeCrate: coffee }), [tea, "other", coffee, food]);
    assert.deepEqual(replaceCrates(crates, { food: [] }), crates);
    assert.notEqual(replaceCrates(crates, {}), crates);
    assert.throws(() => replaceCrates(crates, { coffeeCrate: food }), RangeError);
});
