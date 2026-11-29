// PARTS A.3 tests 21-27 (torpedoes, forward only).
import test from "node:test";
import assert from "node:assert/strict";
import { wrapAngle } from "../../shared/math.js";
import { withOverrides } from "../../shared/config.js";
import { cfg, placed, run, heardOf, approx, DT } from "./helpers.js";

const far = { x: 1100, y: 100, h: 0 };

test("21. torpedo spawns at the nose, flies along h at TORP_SPEED (even when reversing), dies at TORP_RANGE", () => {
  const h = 0.3;
  const sim = placed({ subs: [{ x: 300, y: 400, h, speed: -20 }, far] });
  assert.equal(sim.fire(0), true);
  const [t] = sim.debug.torpedoes;
  approx(t.x, 300 + Math.cos(h) * cfg.SUB_RADIUS, 1e-9);
  approx(t.y, 400 + Math.sin(h) * cfg.SUB_RADIUS, 1e-9);
  const sx = t.x;
  const sy = t.y;
  run(sim, 1);
  approx(t.x - sx, Math.cos(h) * cfg.TORP_SPEED, 1e-6);
  approx(t.y - sy, Math.sin(h) * cfg.TORP_SPEED, 1e-6);
  let gone = null;
  run(sim, 6, (sm) => {
    if (gone === null && sm.debug.torpedoes.length === 0) gone = sm.time;
  });
  approx(gone, cfg.TORP_RANGE / cfg.TORP_SPEED, DT + 1e-9, "lifetime");
});

test("22. turning after firing does not change the torpedo's path", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, far] });
  sim.fire(0);
  sim.setInput(0, { turn: 1, thrust: 1 });
  run(sim, 2);
  const [t] = sim.debug.torpedoes;
  assert.equal(t.h, 0);
  approx(t.y, 400, 1e-9);
  assert.ok(Math.abs(wrapAngle(sim.debug.subs[0].h)) > 1, "the sub did turn");
});

test("23. a torpedo within TORP_BLAST of the enemy kills them, ends the round, scores", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }] });
  sim.fire(0);
  let result = null;
  run(sim, 3, (sm, a) => {
    result ??= a.find((m) => m.t === "result") ?? null;
  });
  assert.ok(result);
  assert.equal(result.winner, 0);
  assert.equal(sim.phase, "over");
  assert.deepEqual(sim.scores.slice(0, 2), [1, 0]);
  assert.ok(sim.scores.slice(2).every((x) => x === 0), "one score per seat");
  assert.equal(sim.debug.subs[1].hp, 0);
  assert.equal(result.truth.torpedoes.length, 1);
  assert.ok(result.truth.torpedoes[0].path.length >= 2);
});

test("24. a point-blank torpedo kills (TORP_ARM_DIST 0); the launcher is never hurt", () => {
  // The enemy is almost touching the nose: the shot still counts.
  const close = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 300 + 2 * cfg.SUB_RADIUS + 2, y: 400, h: 0 }] });
  close.fire(0);
  run(close, 0.5);
  assert.equal(close.debug.subs[1].hp, 0, "enemy sunk at point-blank range");
  assert.equal(close.debug.subs[0].hp, 1, "launcher unharmed");
  assert.equal(close.phase, "over");
  assert.equal(close.lastResult.winner, 0);

  // The arming distance is still a working setting if a room turns it back on.
  const armed = placed(
    { subs: [{ x: 300, y: 400, h: 0 }, { x: 300 + cfg.SUB_RADIUS + 20, y: 400, h: 0 }] },
    { config: withOverrides({ TORP_ARM_DIST: 30 }, cfg) },
  );
  armed.fire(0);
  run(armed, 1);
  assert.equal(armed.debug.torpedoes.length, 0, "torpedo gone");
  assert.equal(armed.debug.subs[1].hp, 1, "a dud inside TORP_ARM_DIST");
  assert.equal(armed.phase, "play");
});

test("25. rocks and fish stop torpedoes and protect the enemy behind them", () => {
  const rock = placed({
    subs: [{ x: 300, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }],
    rocks: [{ x: 420, y: 400, r: 20 }],
  });
  rock.fire(0);
  run(rock, 3);
  assert.equal(rock.debug.torpedoes.length, 0);
  assert.equal(rock.debug.subs[1].hp, 1);
  assert.equal(rock.phase, "play");

  const fish = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }], fish: [{ x: 420, y: 400 }] });
  fish.fire(0);
  run(fish, 3);
  assert.equal(fish.debug.torpedoes.length, 0);
  assert.equal(fish.debug.registry.ofKind("fish").length, 0, "the fish is destroyed");
  assert.equal(fish.debug.subs[1].hp, 1);
  assert.equal(fish.phase, "play");
});

test("26. fire before TORP_COOLDOWN is ignored", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: Math.PI / 2 }, far] });
  assert.equal(sim.fire(0), true);
  assert.equal(sim.fire(0), false);
  run(sim, cfg.TORP_COOLDOWN - 1);
  assert.equal(sim.fire(0), false);
  run(sim, 1);
  assert.equal(sim.fire(0), true);
});

test("27. launch heard after d/C; engine noise heard where the torpedo is now, pitch sliding as it passes", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 700, y: 400, h: Math.PI }] });
  const t0 = sim.time;
  sim.fire(0);
  const rec = run(sim, 4);
  const launch = heardOf(rec[1], "launch");
  assert.equal(launch.length, 1);
  approx(launch[0].time - t0, (400 - cfg.SUB_RADIUS) / cfg.C, DT + 1e-9);
  approx(wrapAngle(launch[0].bearing - Math.PI), 0, 1e-6, "launch bearing");
  assert.equal(heardOf(rec[0], "launch").length, 0);

  // No travel delay: the first noise arrives one interval after firing, then on cadence.
  const noise = heardOf(rec[1], "torpedo");
  assert.ok(noise.length >= 20, `got ${noise.length} torpedo sounds`);
  approx(noise[0].time - t0, cfg.TORP_NOISE_INTERVAL, DT + 1e-9, "first noise");
  const gaps = noise.slice(1).map((n, k) => n.time - noise[k].time);
  approx(gaps.reduce((a, b) => a + b, 0) / gaps.length, cfg.TORP_NOISE_INTERVAL, DT / 2, "cadence");
  for (const n of noise) approx(n.pitch, cfg.C / (cfg.C - cfg.TORP_SPEED), 1e-6, "head-on pitch");
  assert.ok(noise.at(-1).strength > noise[0].strength, "louder as it closes");

  // A pass-by: the bearing sweeps across the listener and the pitch goes from
  // above 1 to below 1, with no lag (each bearing points at the torpedo's position then).
  const pass = placed({ subs: [{ x: 300, y: 300, h: 0 }, { x: 600, y: 340, h: 0 }] });
  pass.fire(0);
  const heard = [];
  run(pass, 5, (sm, a, b) => {
    const t = sm.debug.torpedoes[0];
    for (const m of b) for (const h of m.heard) if (h.kind === "torpedo") heard.push({ h, at: t && { x: t.x, y: t.y } });
  });
  assert.ok(heard.length > 40);
  assert.ok(heard[0].h.pitch > 1.2, `approaching sharp, got ${heard[0].h.pitch}`);
  assert.ok(heard.at(-1).h.pitch < 0.85, `receding flat, got ${heard.at(-1).h.pitch}`);
  for (const { h, at } of heard) {
    if (!at) continue;
    approx(wrapAngle(h.bearing - Math.atan2(at.y - 340, at.x - 600)), 0, 1e-6, "points at the torpedo now");
  }
});

test("27b. torpedo speed tracks the speed of sound: min(TORP_SPEED, TORP_SPEED_RATIO * C)", () => {
  for (const C of [400, 100, 60]) {
    const config = withOverrides({ C }, cfg);
    const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, far] }, { config });
    sim.fire(0);
    const [t] = sim.debug.torpedoes;
    const expected = Math.min(config.TORP_SPEED, config.TORP_SPEED_RATIO * C);
    approx(Math.hypot(t.vx, t.vy), expected, 1e-9, `C = ${C}`);
    assert.ok(expected < C, "slower than sound");
  }
});

test("27c. torpedo noise is much louder close by than far away", () => {
  // A torpedo flying straight at a listener 500 units away: compare far and near.
  const sim = placed({ subs: [{ x: 100, y: 400, h: 0 }, { x: 600, y: 400, h: Math.PI }] });
  sim.fire(0);
  const noise = heardOf(run(sim, 5)[1], "torpedo");
  const ref = cfg.TORP_NOISE_REF_DIST;
  const at = (d) => 0.6 * (ref / (ref + d)) * Math.exp(-cfg.ALPHA * d);
  const far = noise[0];
  const near = noise.at(-1);
  approx(far.strength, at(500 - cfg.SUB_RADIUS - cfg.TORP_SPEED * cfg.TORP_NOISE_INTERVAL), 1e-3, "far");
  assert.ok(near.strength / far.strength > 5, `near/far = ${(near.strength / far.strength).toFixed(1)}`);
  for (let k = 1; k < noise.length; k++) assert.ok(noise[k].strength > noise[k - 1].strength, "rises steadily as it closes");
});

test("27d. a raw torpedo speed (TORP_SPEED_RATIO null) can be supersonic, and its noise stays finite", () => {
  const config = withOverrides({ C: 100, TORP_SPEED: 250, TORP_SPEED_RATIO: null }, cfg);
  const sim = placed({ subs: [{ x: 100, y: 400, h: 0 }, { x: 900, y: 400, h: Math.PI }] }, { config });
  sim.fire(0);
  approx(Math.hypot(sim.debug.torpedoes[0].vx, sim.debug.torpedoes[0].vy), 250, 1e-9);
  const noise = heardOf(run(sim, 3)[1], "torpedo");
  assert.ok(noise.length > 10);
  for (const n of noise) assert.ok(Number.isFinite(n.pitch) && n.pitch <= config.DOPPLER_CLAMP[1] + 1e-9);
});
