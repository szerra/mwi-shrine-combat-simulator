const { before, test } = require("node:test");
const assert = require("node:assert/strict");

let metricsFor, diff, compare, rankRows, payback, combine, shortlist, changeLoadout, toCSV;
before(async () => {
    ({ metricsFor, diff, compare, rankRows, payback, combine, shortlist, changeLoadout, toCSV } =
        await import("../js/gear-analysis.js"));
});

const gear = (name, level = 0) => ({ hrid: "/items/" + name, enhancementLevel: level });
const change = (slot, before, after) => ({ slot, before, after });
const item = (slot, key) => ({
    key, slot, changes: [change(slot, null, gear(key))], requirements: [],
});
const series = (key, value, samples) => ({
    stats: { [key]: value }, samples: samples.map(n => ({ [key]: n })),
});
const sword = gear("sword", 8), shield = gear("shield", 6), staff = gear("staff", 9);
const switchToStaff = {
    key: "staff", slot: "weapon", requirements: [],
    changes: [change("two_hand", null, staff), change("main_hand", sword, null), change("off_hand", shield, null)],
};

test("only presents metrics applicable to the chosen combat mode", () => {
    const regular = metricsFor("zone"), dungeon = metricsFor("dungeon"), maze = metricsFor("maze");
    for (const list of [regular, dungeon, maze]) {
        for (const name of ["dps", "teamDps", "xp", "deaths", "teamDeaths", "hp", "mp", "magic"]) {
            assert.ok(list.includes(name));
        }
        assert.equal(new Set(list).size, list.length);
    }
    assert.ok(regular.includes("kills") && !regular.includes("clears"));
    assert.ok(dungeon.includes("profit") && dungeon.includes("clearMinutes") && !dungeon.includes("kills"));
    assert.ok(maze.includes("success") && maze.includes("attempts"));
    assert.ok(!maze.includes("profit") && !maze.includes("cost") && !maze.includes("wave"));
});

test("signed deltas preserve precision and suppress invalid percentages", () => {
    assert.deepEqual(diff(2, 2.125), { delta: 0.125, percent: 6.25 });
    assert.deepEqual(diff(80, 60), { delta: -20, percent: -25 });
    assert.deepEqual(diff(-40, -20), { delta: 20, percent: null });
    assert.deepEqual(diff(0, 0), { delta: 0, percent: null });
    for (const value of [undefined, null, NaN, Infinity]) {
        assert.equal(diff(value, 1), null);
        assert.equal(diff(1, value), null);
    }
});

test("paired rounds count only strict improvements and retain signed ranges for lower-is-better metrics", () => {
    for (const key of ["deaths", "teamDeaths", "cost", "wipes", "clearMinutes"]) {
        const base = series(key, 5, [7, 3, 8, 2]);
        const row = series(key, 4, [3, 3, 7, 3]);
        assert.deepEqual(compare(base, row, key), { gain: 1, wins: 2, range: [-4, 1] });
    }
    const base = series("dps", 50, [25, 75]);
    assert.deepEqual(compare(base, series("dps", 51, [31, 71]), "dps"), { gain: 1, wins: 1, range: [-4, 6] });
    for (const samples of [[], [51], [null, 71]]) {
        assert.deepEqual(compare(base, series("dps", 51, samples), "dps"), { gain: 1, wins: null, range: null });
    }
    assert.deepEqual(compare(base, series("dps", null, []), "dps"), { gain: null, wins: null, range: null });
});

test("ranks by unrounded gain, wins, then stable key, and budgets by cash needed before resale", () => {
    const base = series("dps", 100, [100, 100]);
    const row = (key, value, samples, cost) => ({
        candidate: item("head", key), ...series("dps", value, samples), quote: { cost, net: 1 },
    });
    const rows = [
        row("unstable", 105, [99, 111], 30), row("b", 105, [104, 106], 20),
        row("unknown", null, [], 5), row("a", 105, [105, 105], null),
        row("loss", 90, [80, 100], 0), row("precise", 105.0001, [99, 111.0002], 50),
    ];
    const original = structuredClone(rows);
    const keys = budget => rankRows(base, rows, "dps", budget).map(r => r.candidate.key);
    assert.deepEqual(keys(), ["precise", "a", "b", "unstable", "loss", "unknown"]);
    assert.deepEqual(keys(20), ["b", "loss", "unknown"]);
    assert.deepEqual(keys(0), ["loss"]);
    assert.deepEqual(rows, original);
});

test("payback in hours uses the net cost and requires a positive hourly gain", () => {
    const hours = (net, profit) => payback({ stats: { profit: -20 } }, { quote: { net }, stats: { profit } });
    assert.equal(hours(250, 80), 2.5);
    assert.equal(hours(-10, 10), 0);
    assert.equal(hours(null, 80), null);
    for (const profit of [-20, -100, null]) assert.equal(hours(250, profit), null);
});

test("combinations preserve requirements, disabled slots and an order-independent identity", () => {
    const belt = { ...item("belt", "belt"), unknownTotal: true, inactive: { talismans: 2 },
        requirements: [{ skillHrid: "/skills/total_level", level: 1500, actual: null }] };
    const pouch = { ...item("pouch", "pouch"), unmet: true, inactive: { food: 1, drinks: 1 },
        requirements: [{ skillHrid: "/skills/stamina", level: 90, actual: 80 }] };
    const result = combine([belt, pouch]);
    assert.equal(result.key, combine([pouch, belt]).key);
    assert.deepEqual(result.changes, [...belt.changes, ...pouch.changes]);
    assert.deepEqual(result.requirements, [...belt.requirements, ...pouch.requirements]);
    assert.ok(result.unmet && result.unknownTotal);
    assert.deepEqual(result.inactive, { talismans: 2, food: 1, drinks: 1 });
    assert.equal(combine([belt]), null);
    assert.equal(combine([result, switchToStaff]), null);
    assert.equal(combine([belt, item("belt", "other")]), null);
});

test("manual and automatic combinations keep every new supply within pouch capacity", () => {
    const pouch = {...item("pouch","small"),capacity:{food:2,drinks:1}};
    const coffee = { ...item("coffee","boss"),changes:[],setup:{drinks:[gear("one"),gear("two"),null]},requiresUse:["/items/two"] };
    const food = { ...item("food","early"),changes:[],setup:{food:[gear("cake"),null,gear("pear")]} };
    for (const trial of [coffee,food]) {
        assert.equal(combine([pouch,trial]),null);
        assert.equal(combine([trial,pouch]),null);
        assert.deepEqual(shortlist([trial,pouch].map(candidate=>({candidate,gain:1,verdict:"stable",quote:{cost:0}}))),[trial]);
    }
    const good = combine([coffee,food,{...pouch,capacity:{food:3,drinks:2}}]);
    assert.deepEqual(good.requiresUse,coffee.requiresUse);
    assert.equal(combine([coffee,{...pouch,capacity:{food:1,drinks:3},inactive:{food:1}}]),null);
});

test("conflicting hand changes cannot form a set even when the off-hand was empty", () => {
    const off = item("off_hand", "orb");
    assert.equal(combine([switchToStaff, off]), null);
    const newStaff = { ...switchToStaff, changes: [change("two_hand", null, staff)] };
    assert.equal(combine([newStaff, off]), null);
    assert.ok(combine([item("main_hand", "dagger"), off]));
});

function assessment(key, before, values) {
    const base = series(key, before, Array(values.length).fill(before));
    const mean = values.reduce((total, n) => total + n, 0) / values.length;
    const option = { ...series(key, mean, values), candidate: item("head", "hat"), quote: {cost:1} };
    return rankRows(base, [option], key)[0];
}

test("single runs and small or inconsistent gains remain visible but never auto-selected", () => {
    for (const [values, verdict] of [
        [[150], "preview"], [[120,120,120], "preview"], [[100,100,100,100,100], "noGain"],
        [[100.7,100.7,100.7,100.7,100.7], "small"],
        [[100.1,100.1,100.1,100.1,140], "uncertain"],
        [[...Array(7).fill(103.8), ...Array(13).fill(99)], "small"],
        [[110,110,110,110,50], "noGain"],
    ]) {
        const row = assessment("dps", 100, values);
        assert.equal(row.verdict, verdict);
        assert.deepEqual(shortlist([row]), []);
    }
});

test("screening follows the paired threshold for gains, reductions and unavailable values", async () => {
    const { requiredWins, meetsGoal } = await import("../js/gear-analysis.js");
    assert.deepEqual([1,3,5,10,20].map(requiredWins), [undefined,undefined,5,9,15]);
    for (const [key, before, after, met] of [
        ["dps",100,101,true], ["dps",100,100.999,false], ["dps",0,0.0099,false],
        ["success",30,30.99,false], ["success",30,31,true],
        ["deaths",1,0,true], ["cost",200,199,false], ["cost",200,198,true],
        ["profit",-100,-99,true], ["profit",-100,-101,false],
        ["profit",null,22,null], ["cost",2,null,null], ["deaths",0,NaN,null],
    ]) assert.equal(meetsGoal(key, before, after), met);
});

test("recommendations check paired thresholds, lower-is-better goals, losses and percentage points", () => {
    for (const [n, required] of [[5,5], [10,9], [20,15]]) {
        const option = wins => assessment("dps", 100, [...Array(wins).fill(104), ...Array(n-wins).fill(100)]);
        assert.equal(option(required-1).verdict, "uncertain");
        const best = option(required);
        assert.equal(best.verdict, "stable");
        assert.deepEqual(shortlist([best]), [best.candidate]);
    }
    for (const [key,a,b,expected] of [
        ["profit",-100,-99,"stable"], ["profit",-100,-99.9,"small"],
        ["deaths",2,1,"stable"], ["cost",100,101,"noGain"],
        ["success",20,20.9,"small"], ["success",20,21,"stable"],
        ["dps",0,0.001,"small"], ["dps",0,1,"stable"],
    ]) assert.equal(assessment(key,a,Array(5).fill(b)).verdict,expected);
    const invalid = assessment("dps",100,[120,120,120,120,null]);
    assert.equal(invalid.verdict, "noData");
    assert.deepEqual(shortlist([invalid]), []);
});

test("shortlisting skips conflicts, known level failures, non-gains and sets while respecting cumulative cost", () => {
    const row = (candidate, cost, gain) => ({ candidate, quote: { cost }, gain, verdict:"stable" });
    const hat = item("head", "hat"), ring = item("ring", "ring"), pouch = item("pouch", "pouch");
    const rows = [
        row(combine([hat, ring]), 5, 12), row({ ...hat, unmet: true }, 1, 11),
        row(switchToStaff, 8, 10), row(item("off_hand", "orb"), 1, 9),
        row(hat, 3, 8), row(ring, null, 7), row(pouch, 2, 6),
        row(item("feet", "boots"), 0, 0), row(item("body", "coat"), 0, -1),
    ];
    assert.deepEqual(shortlist(rows, 10), [switchToStaff, pouch]);
    assert.deepEqual(shortlist(rows), [switchToStaff, hat, ring, pouch]);
});

const exported = (slot, g) => ({
    itemLocationHrid: "/item_locations/" + slot, itemHrid: g.hrid, enhancementLevel: g.enhancementLevel,
});
const equipped = [exported("head", gear("hat")), exported("main_hand", sword), exported("off_hand", shield)];
const undo = switchToStaff.changes.map(c => change(c.slot, c.after, c.before));

test("applying and undoing a two-handed switch preserves unrelated edits and leaves the input untouched", () => {
    const original = structuredClone(equipped);
    const next = changeLoadout(equipped, switchToStaff.changes);
    assert.deepEqual(next, [equipped[0], exported("two_hand", staff)]);
    assert.deepEqual(changeLoadout(next, undo), original);
    const edited = exported("head", gear("helm", 13));
    assert.deepEqual(changeLoadout([edited, next[1]], undo), [edited, ...original.slice(1)]);
    assert.deepEqual(equipped, original);
});

test("apply and undo are atomic when old gear, enhancement, or a formerly free hand has changed", () => {
    const modified = [equipped[0], equipped[1], exported("off_hand", gear("orb", 6))];
    const copy = structuredClone(modified);
    assert.equal(changeLoadout(modified, switchToStaff.changes), null);
    assert.deepEqual(modified, copy);
    assert.equal(changeLoadout(equipped, [switchToStaff.changes[0]]), null);
    assert.equal(changeLoadout([exported("two_hand", gear("staff", 10))], undo), null);
    assert.equal(changeLoadout([exported("two_hand", staff), equipped[2]], undo), null);
    assert.equal(changeLoadout([], undo), null);
});

test("CSV escapes quotes, newlines and spreadsheet formulas without corrupting signed numeric deltas", () => {
    const csv = toCSV([['換裝, "試算"\n明細', null, NaN, Infinity, -1.25], ["=1+1", "+2", "-3", " \t@name"]]);
    assert.equal(csv, '\uFEFF"換裝, ""試算""\n明細",,,,"-1.25"\r\n' + `"'=1+1","'+2","'-3","' \t@name"`);
});
