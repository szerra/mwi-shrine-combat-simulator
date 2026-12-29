import { summarizeArea } from "./simulation-history.js?v=20261228-4";
import { replaceCrates } from "./crate-candidates.js?v=20261228-2";
import { requiredWins, meetsGoal } from "./gear-analysis.js?v=20261229-2";

export const DEFAULT_GEAR_ROUNDS = 10;

// Preserve missing prices and undefined rates. Averaging only the profitable
// or completed rounds would give a biased comparison.
function meanStats(samples) {
    return Object.fromEntries(Object.keys(samples[0]).map(key => {
        const values = samples.map(sample => sample[key]);
        return [key, values.every(Number.isFinite)
            ? values.reduce((sum, value) => sum + value, 0) / samples.length
            : null];
    }));
}

export async function runGear({
    request, playerId, candidates, swap, combatDetails, economy,
    rounds = DEFAULT_GEAR_ROUNDS, seedOffset = 0, signal, quickGoal, resume,
    onProgress = () => {}, onResult = () => {}, onSkip = () => {},
}) {
    const index = request.players.findIndex(player => player.hrid === playerId);
    if (index < 0) throw new Error("Missing comparison player");
    if (!!request.zone === !!request.labyrinth) throw new Error("Select a single combat area");
    if (!Number.isFinite(request.simulationTimeLimit) || request.simulationTimeLimit <= 0
        || !Number.isSafeInteger(rounds) || rounds < 1) throw new Error("Invalid comparison duration or rounds");
    signal?.throwIfAborted();

    const snapshot = structuredClone(request);
    snapshot.type = "start_simulation";
    snapshot.seedOffset = seedOffset;
    snapshot.extra = { ...snapshot.extra, enableHpMpVisualization: false };
    const plans = [...candidates];
    const partial = resume ? new Map(resume.map(row => [row.candidate, row])) : null;
    let total = (plans.length + 1) * rounds;
    if (partial) {
        total = 0;
        for (const candidate of plans) {
            const row = partial.get(candidate);
            if (!row || row.completed !== row.samples?.length || !(row.completed > 0 && row.completed < rounds)
                || row.completed + row.skipped !== rounds) throw new Error("Invalid partial comparison");
            total += row.skipped;
        }
    }
    const size = Math.min(total, 4, Math.max(1, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
    const needed = !partial && quickGoal ? requiredWins(rounds) : undefined;
    let baseline = null;
    let done = 0;

    // Queue lazily to avoid cloning a party for every item in the catalog.
    // Samples are indexed by round, never by worker completion order.
    function* jobs(options) {
        for (const candidate of options) {
            const players = snapshot.players.slice();
            if (candidate) players[index] = swap(structuredClone(players[index]), candidate);
            let labyrinth = snapshot.labyrinth;
            const setup = candidate?.setup;
            if (labyrinth && (setup?.foodCrate !== undefined || setup?.coffeeCrate !== undefined)) {
                labyrinth = { ...labyrinth, crates: replaceCrates(labyrinth.crates, setup) };
            }
            const members = players.map(player => {
                const { maxHitpoints, maxManapoints } = combatDetails(player);
                return { id: player.hrid, hp: maxHitpoints, mp: maxManapoints };
            });
            // Usage contributions already use the full round count as denominator.
            const prior = partial?.get(candidate);
            const samples = prior ? structuredClone(prior.samples) : [];
            const group = { candidate, samples, usage: { ...prior?.usage }, count: samples.length, missed: 0, skipped: 0 };
            for (let gearRound = group.count; gearRound < rounds && !group.skipped; gearRound++) {
                yield { group, members, request: { ...snapshot, players, labyrinth, gearRound } };
            }
        }
    }

    return new Promise((resolve, reject) => {
        const pool = [];
        let closed = false;
        const cancel = () => finish(signal.reason);
        function finish(error) {
            if (closed) return;
            closed = true;
            signal?.removeEventListener("abort", cancel);
            for (const worker of pool) worker.terminate();
            if (error) reject(error);
            else resolve();
        }

        // Full runs share individual jobs. During screening, workers share
        // only the candidate iterator, so each candidate has one round in
        // flight and its next round can be skipped without speculative work.
        function start(options) {
            const candidates = options.values();
            const shared = baseline ? null : jobs(candidates);
            for (const worker of pool) dispatch(worker, shared ?? jobs(candidates));
        }
        function dispatch(worker, queue) {
            if (closed) return;
            const job = queue.next().value;
            if (!job) return;
            worker.onmessage = ({ data }) => {
                if (closed) return;
                if (data.type !== "simulation_result") {
                    finish(data.error || new Error("Unexpected gear simulation response"));
                    return;
                }
                try {
                    const { shared, byPlayer } = summarizeArea(data.simResult, job.members, economy);
                    const { group } = job;
                    const hours = data.simResult.simulatedTime / 3.6e12;
                    const rate = field => Object.values(data.simResult[field]?.[playerId] ?? {})
                        .reduce((sum,n) => sum + n, 0) / hours;
                    for (const [id, amount] of Object.entries(data.simResult.consumablesUsed?.[playerId] ?? {})) {
                        group.usage[id] = (group.usage[id] || 0) + amount / hours / rounds;
                    }
                    const { gearRound } = job.request;
                    group.samples[gearRound] = { ...shared, ...byPlayer[playerId],
                        restored:rate("hitpointsGained") };
                    if (++group.count === rounds) {
                        const { candidate, samples } = group;
                        if (!candidate && needed) {
                            const values = samples.map(s => s[quickGoal]);
                            if (values.every(Number.isFinite)) baseline = values;
                        }
                        onResult({ candidate, samples, stats: meanStats(samples), usage:group.usage });
                    } else if (baseline && group.missed !== null) {
                        const met = meetsGoal(quickGoal, baseline[gearRound], group.samples[gearRound][quickGoal]);
                        // Missing measurements disable screening for this candidate.
                        if (met == null) group.missed = null;
                        else if (!met && ++group.missed > rounds - needed) {
                            group.skipped = rounds - group.count;
                            done += group.skipped;
                            onSkip({ candidate: group.candidate, completed: group.count, missed: group.missed,
                                skipped: group.skipped, samples: group.samples, usage: group.usage });
                        }
                    }
                    if (closed) return;
                    onProgress({ done: ++done, total });
                    if (closed) return;
                    if (done === total) finish();
                    else if (!partial && done === rounds) start(plans);
                    else dispatch(worker, queue);
                } catch (error) {
                    finish(error);
                }
            };
            worker.postMessage(job.request);
        }

        signal?.addEventListener("abort", cancel, { once: true });
        try {
            onProgress({ done, total });
            if (!total) return finish();
            for (let i = 0; i < size && !closed; i++) {
                const worker = new Worker(new URL("../gear-worker.js?v=20261228-4", import.meta.url));
                pool.push(worker);
                worker.onerror = event => finish(new Error(event.message || "Gear worker failed"));
                worker.onmessageerror = () => finish(new Error("Invalid gear simulation response"));
            }
            start(partial ? plans : [null]);
        } catch (error) {
            finish(error);
        }
    });
}
