// Shared helpers for Part A tests (not a test file itself).
// Tests run against PLAN_CONFIG (the spec's numbers), not the team's current tuning.
import assert from "node:assert/strict";
import { PLAN_CONFIG as CONFIG } from "../../shared/config.js";
import { validateServerMsg } from "../../shared/protocol.js";
import { dist } from "../../shared/math.js";
import { createSim } from "../sim.js";

export const cfg = CONFIG;
export const DT = 1 / CONFIG.TICK_HZ;

/** A sim already in "play" with the given placement. Inputs default to zero. */
export function placed(place, { seed = 1, config = CONFIG } = {}) {
  const sim = createSim({ seed, config });
  sim.debugPlace(place);
  return sim;
}

/** Drains and validates every message for both players. */
export function drain(sim) {
  const out = [sim.messagesFor(0), sim.messagesFor(1)];
  for (const list of out)
    for (const m of list) {
      const errs = validateServerMsg(m, sim.config);
      assert.deepEqual(errs, [], `invalid ${m.t}: ${errs.join("; ")}`);
    }
  return out;
}

/**
 * Ticks for `seconds`, validating everything. Returns per-player arrays of
 * { time, msg } in order.
 */
export function run(sim, seconds, each) {
  const rec = [[], []];
  const n = Math.round(seconds / DT);
  for (let k = 0; k < n; k++) {
    sim.tick();
    const [a, b] = drain(sim);
    for (const m of a) rec[0].push({ time: sim.time, msg: m });
    for (const m of b) rec[1].push({ time: sim.time, msg: m });
    if (each && each(sim, a, b) === false) break;
  }
  return rec;
}

/** All echoes received by a player, each with its arrival time. */
export function echoesOf(rec) {
  const out = [];
  for (const { time, msg } of rec) if (msg.t === "state") for (const e of msg.echoes) out.push({ ...e, time });
  return out;
}

export function heardOf(rec, kind) {
  const out = [];
  for (const { time, msg } of rec)
    if (msg.t === "state") for (const h of msg.heard) if (!kind || h.kind === kind) out.push({ ...h, time });
  return out;
}

/** Echoes within `r` units of point p. */
export function near(echoes, p, r = 3) {
  return echoes.filter((e) => dist(e, p) <= r);
}

export const approx = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ""} expected ${expected} ±${tol}, got ${actual}`);
