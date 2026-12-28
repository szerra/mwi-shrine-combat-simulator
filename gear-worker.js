// Classic worker beside the existing webpack entry so its relative imports
// resolve to the exact same combat engine as a normal single-area simulation.
"use strict";

// Mulberry32. Restart the stream for every round, independent of which
// worker ran the previous loadout. Only this dedicated worker uses the PRNG.
function roundRandom(round) {
    let state = Math.imul(round + 1, 0x9e3779b9);
    return () => {
        let x = state = (state + 0x6d2b79f5) | 0;
        x = Math.imul(x ^ (x >>> 15), x | 1);
        x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
}

const sink = {
    postMessage(message) {
        if (message.type === "simulation_progress") return;
        // Neither the results table nor pricing uses wipe logs. In a long
        // dungeon benchmark these can dwarf the rest of the result.
        if (message.simResult) delete message.simResult.wipeEvents;
        self.postMessage(message);
    },
};

// The webpack entry installs onmessage after its chunks load. Intercept the
// event before normal dispatch, then invoke that handler exactly once. Catch
// failures in DTO/zone construction too, before the engine's own try/catch.
self.addEventListener("message", async event => {
    event.stopImmediatePropagation();
    const previous = Math.random;
    try {
        Math.random = roundRandom(event.data.gearRound + (event.data.seedOffset ?? 0));
        await self.onmessage.call(sink, event);
    } catch (error) {
        self.postMessage({ type: "simulation_error", error });
    } finally {
        Math.random = previous;
    }
}, true);
importScripts("./2.bundle.js?v=20261227-1");
