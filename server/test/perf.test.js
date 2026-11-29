// PARTS A.5 performance budget.
import test from "node:test";
import assert from "node:assert/strict";
import { withOverrides } from "../../shared/config.js";
import { rng } from "../../shared/math.js";
import { createSim } from "../sim.js";
import { cfg, placed } from "./helpers.js";

test("A.5 tick with 2 subs, 40 fish, 2 torpedoes and a fresh 180-ray ping: p99 < 5 ms", () => {
  // Cooldowns off so every measured tick includes a fresh ping (the worst case).
  const config = withOverrides({ PING_COOLDOWN: 0, TORP_COOLDOWN: 0, TORP_RANGE: 1e9 }, cfg);
  const R = rng(5);
  const fish = Array.from({ length: 40 }, () => ({
    x: 100 + R() * 1000,
    y: 100 + R() * 600,
    vx: (R() - 0.5) * 30,
    vy: (R() - 0.5) * 30,
  }));
  const sim = placed(
    {
      subs: [{ x: 300, y: 300, h: 0.1 }, { x: 900, y: 500, h: Math.PI + 0.1 }],
      rocks: [
        { x: 600, y: 200, r: 50 },
        { x: 600, y: 600, r: 50 },
        { x: 400, y: 500, r: 30 },
        { x: 800, y: 300, r: 30 },
        { x: 600, y: 400, r: 70, kind: "wreck" },
      ],
      fish,
    },
    { config },
  );
  const fireAt = (i, h) => {
    sim.debug.subs[i].h = h;
    sim.fire(i);
  };
  const times = [];
  for (let k = 0; k < 1000; k++) {
    // Keep two torpedoes in flight, fired away from the other sub.
    if (sim.debug.torpedoes.filter((t) => t.owner === 0).length === 0) fireAt(0, -Math.PI / 2 + 0.01);
    if (sim.debug.torpedoes.filter((t) => t.owner === 1).length === 0) fireAt(1, Math.PI / 2 - 0.01);
    const t = performance.now();
    sim.ping(k % 2);
    sim.tick();
    sim.messagesFor(0);
    sim.messagesFor(1);
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const p99 = times[Math.floor(times.length * 0.99)];
  const p50 = times[Math.floor(times.length * 0.5)];
  console.log(`# tick p50 ${p50.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms, events in flight ${sim.debug.eventCount}`);
  assert.ok(p99 < 5, `p99 ${p99.toFixed(2)} ms`);
});

test("A.5 no unbounded growth over a 10-minute simulated match", () => {
  const sim = createSim({ seed: 8, config: cfg });
  sim.setConnected(0, true);
  sim.setConnected(1, true);
  sim.setReady(0, true); // the lobby starts a match once everyone is ready
  sim.setReady(1, true);
  const R = rng(17);
  let maxEvents = 0;
  let maxSnap = 0;
  for (let k = 0; k < 10 * 60 * cfg.TICK_HZ; k++) {
    for (let i = 0; i < 2; i++) {
      if (R() < 0.05) sim.setInput(i, { turn: Math.floor(R() * 3) - 1, thrust: Math.floor(R() * 3) - 1 });
      if (R() < 0.05) sim.ping(i);
      if (R() < 0.01) sim.fire(i);
    }
    sim.tick();
    // One player never drains: its outbox must still be capped.
    sim.messagesFor(0);
    maxEvents = Math.max(maxEvents, sim.debug.eventCount);
    if (k % 300 === 0) maxSnap = Math.max(maxSnap, JSON.stringify(sim.snapshot()).length);
  }
  const [a, b] = sim.debug.outboxSizes;
  assert.equal(a, 0);
  assert.ok(b <= 600, `undrained outbox capped (${b})`);
  // At most ~2 pings in flight per player (3 s cooldown, < 4 s echo delay), ~185 events each.
  assert.ok(maxEvents < 1000, `event queue bounded (${maxEvents})`);
  assert.ok(maxSnap < 50_000, `spectator snapshot bounded (${maxSnap} bytes)`);
});
