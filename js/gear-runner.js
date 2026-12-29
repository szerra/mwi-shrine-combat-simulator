import { summarizeArea } from "./simulation-history.js?v=20261228-4";
import { replaceCrates } from "./crate-candidates.js?v=20261228-2";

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
    rounds = DEFAULT_GEAR_ROUNDS, seedOffset = 0, signal, onProgress = () => {}, onResult = () => {},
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
    const total = (plans.length + 1) * rounds;
    const size = Math.min(total, 4, Math.max(1, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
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
            const group = { candidate, samples: [], usage: {}, count: 0 };
            for (let gearRound = 0; gearRound < rounds; gearRound++) {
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

        // Benchmark the original party first. It must be available for every
        // live row, including a partially completed list if the user stops.
        let queue = jobs([null]);
        function dispatch(worker) {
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
                    group.samples[job.request.gearRound] = { ...shared, ...byPlayer[playerId],
                        restored:rate("hitpointsGained") };
                    if (++group.count === rounds) {
                        const { candidate, samples } = group;
                        onResult({ candidate, samples, stats: meanStats(samples), usage:group.usage });
                    }
                    if (closed) return;
                    onProgress({ done: ++done, total });
                    if (done === total) finish();
                    else if (done === rounds) {
                        queue = jobs(plans);
                        pool.forEach(dispatch);
                    } else dispatch(worker);
                } catch (error) {
                    finish(error);
                }
            };
            worker.postMessage(job.request);
        }

        signal?.addEventListener("abort", cancel, { once: true });
        try {
            onProgress({ done, total });
            for (let i = 0; i < size && !closed; i++) {
                const worker = new Worker(new URL("../gear-worker.js?v=20261228-4", import.meta.url));
                pool.push(worker);
                worker.onerror = event => finish(new Error(event.message || "Gear worker failed"));
                worker.onmessageerror = () => finish(new Error("Invalid gear simulation response"));
            }
            pool.forEach(dispatch);
        } catch (error) {
            finish(error);
        }
    });
}
