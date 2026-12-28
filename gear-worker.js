// Classic worker beside the existing webpack entry so its relative imports
// resolve to the exact same combat engine as a normal single-area simulation.
"use strict";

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
    try {
        await self.onmessage.call(sink, event);
    } catch (error) {
        self.postMessage({ type: "simulation_error", error });
    }
}, true);
importScripts("./2.bundle.js?v=20261228-4");
