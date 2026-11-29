// PARTS A.3 tests 28-30, 32, 33 (map, rounds, shrink, fish, reflector registry).
import test from "node:test";
import assert from "node:assert/strict";
import { dist } from "../../shared/math.js";
import { generateMap } from "../world.js";
import { createSim } from "../sim.js";
import { makeFish } from "../entities.js";
import { cfg, placed, run, echoesOf, near, approx, drain, DT } from "./helpers.js";

test("28. map: deterministic, mirrored, spawns clear of rocks and >= 400 apart", () => {
  for (let seed = 1; seed <= 50; seed++) {
    const a = generateMap(seed, cfg);
    assert.deepEqual(generateMap(seed, cfg), a, "same seed, same map");
    const n = a.rocks.length;
    assert.ok(n >= cfg.ROCK_COUNT[0] - 2, `seed ${seed}: ${n} rocks`);
    for (const r of a.rocks) {
      const twin = a.rocks.find(
        (o) => o.kind === r.kind && Math.abs(o.x - (cfg.ARENA_W - r.x)) < 1e-9 && Math.abs(o.y - (cfg.ARENA_H - r.y)) < 1e-9 && o.r === r.r,
      );
      assert.ok(twin, `seed ${seed}: ${r.id} has a mirrored twin`);
    }
    const [s0, s1] = a.spawns;
    approx(s1.x, cfg.ARENA_W - s0.x, 1e-9);
    approx(s1.y, cfg.ARENA_H - s0.y, 1e-9);
    assert.ok(dist(s0, s1) >= cfg.SPAWN_MIN_DIST);
    for (const s of a.spawns) for (const r of a.rocks) assert.ok(dist(s, r) > r.r + cfg.SUB_RADIUS);
  }
  assert.notDeepEqual(generateMap(1, cfg), generateMap(2, cfg));
});

function connectedSim(seed = 3) {
  const sim = createSim({ seed, config: cfg });
  sim.setConnected(0, true);
  sim.setConnected(1, true);
  sim.setReady(0, true); // the lobby starts a match once everyone is ready
  sim.setReady(1, true);
  return sim;
}

function killRound(sim, killer = 0) {
  // Line the subs up and fire so the round ends with a kill.
  const victim = 1 - killer;
  const subs = [];
  subs[killer] = { x: 300, y: 400, h: 0 };
  subs[victim] = { x: 450, y: 400, h: 0 };
  sim.debugPlace({ subs });
  sim.fire(killer);
  let result = null;
  run(sim, 3, (sm, a, b) => {
    result ??= a.find((m) => m.t === "result") ?? null;
    return !result;
  });
  return result;
}

test("29. round flow wait -> countdown -> play -> over -> next; best of 3; forfeit", () => {
  const sim = createSim({ seed: 3, config: cfg });
  sim.tick();
  assert.equal(sim.phase, "wait");
  run(sim, 2);
  assert.equal(sim.phase, "wait", "waits for two players");
  sim.setConnected(0, true);
  sim.setConnected(1, true);
  run(sim, 1);
  assert.equal(sim.phase, "wait", "connected is not enough: everyone must click Ready");
  sim.setReady(0, true);
  run(sim, 1);
  assert.equal(sim.phase, "wait", "one of two ready is not enough");
  sim.setReady(1, true);
  sim.tick();
  assert.equal(sim.phase, "countdown");
  assert.equal(sim.ping(0), false, "no pinging during the countdown");
  run(sim, cfg.COUNTDOWN);
  assert.equal(sim.phase, "play");

  const r1 = killRound(sim, 0);
  assert.equal(r1.winner, 0);
  assert.equal(sim.phase, "over");
  run(sim, cfg.OVER_TIME);
  assert.equal(sim.phase, "countdown");
  assert.equal(sim.roundNumber, 2);
  run(sim, cfg.COUNTDOWN);
  assert.equal(sim.phase, "play");
  const r2 = killRound(sim, 0);
  assert.equal(r2.matchOver, true);
  assert.deepEqual(sim.scores.slice(0, 2), [2, 0], "best of 3 ends at 2");
  run(sim, cfg.OVER_TIME);
  assert.equal(sim.phase, "wait", "after a match: back to the lobby, not straight into the next match");
  assert.ok(sim.scores.every((x) => x === 0));
  assert.equal(sim.roundNumber, 1);
  run(sim, 2);
  assert.equal(sim.phase, "wait", "the lobby waits for everyone to click Ready again");
  sim.setReady(0, true);
  sim.setReady(1, true);
  sim.tick();
  assert.equal(sim.phase, "countdown");

  // Disconnect forfeit: the one who left sinks, and with one player left the match is over.
  run(sim, cfg.COUNTDOWN);
  assert.equal(sim.phase, "play");
  sim.setConnected(1, false);
  run(sim, cfg.DISCONNECT_FORFEIT - 1);
  assert.equal(sim.phase, "play", "not before the timeout");
  let res = null;
  run(sim, 2, (sm, a) => {
    res ??= a.find((m) => m.t === "result") ?? null;
  });
  assert.ok(res);
  assert.equal(res.winner, 0);
  assert.equal(res.matchOver, true);
  run(sim, cfg.OVER_TIME + 0.1);
  assert.equal(sim.phase, "wait", "back to waiting for a second player");

  // Reconnecting before the timeout keeps the round going.
  const s2 = connectedSim();
  run(s2, cfg.COUNTDOWN + 0.1);
  s2.setConnected(1, false);
  run(s2, cfg.DISCONNECT_FORFEIT / 2);
  s2.setConnected(1, true);
  run(s2, cfg.DISCONNECT_FORFEIT);
  assert.equal(s2.phase, "play");

  // A round with no kill ends in a draw at ROUND_TIME.
  const s3 = connectedSim();
  let draw = null;
  run(s3, cfg.COUNTDOWN + 200, (sm, a) => {
    draw ??= a.find((m) => m.t === "result") ?? null;
    return !draw;
  });
  assert.ok(draw);
  assert.equal(draw.winner, null);
});

test("30. shrink: bounds shrink after SHRINK_START, subs pushed in, rays use the new bounds", () => {
  const sim = placed({ subs: [{ x: 20, y: 300, h: 0 }, { x: 600, y: 400, h: 0 }] });
  let mismatch = 0;
  const check = (sm, a) => {
    for (const m of a) if (m.t === "state" && JSON.stringify(m.round.bounds) !== JSON.stringify(sm.bounds)) mismatch++;
  };
  run(sim, cfg.SHRINK_START, check);
  assert.deepEqual(sim.bounds, { x0: 0, y0: 0, x1: cfg.ARENA_W, y1: cfg.ARENA_H }, "full arena before shrinking");
  run(sim, 10, check);
  approx(sim.bounds.x0, 10 * cfg.SHRINK_RATE, cfg.SHRINK_RATE * DT + 1e-6);
  approx(sim.bounds.y1, cfg.ARENA_H - 10 * cfg.SHRINK_RATE, cfg.SHRINK_RATE * DT + 1e-6);
  const s0 = sim.debug.subs[0];
  assert.ok(s0.x >= sim.bounds.x0 + cfg.SUB_RADIUS - 1e-9, "pushed inside");

  // A ping now reflects off the shrunk left edge.
  const t0 = sim.time;
  sim.ping(1);
  const x0 = sim.bounds.x0;
  const echoes = echoesOf(run(sim, 3, check)[1]);
  const wall = echoes.filter((e) => Math.abs(e.y - 400) < 0.5 && e.x < 100);
  assert.equal(wall.length, 1);
  approx(wall[0].x, x0, 1e-6);
  approx(wall[0].time - t0, (2 * (600 - x0)) / cfg.C, DT + 1e-9);

  // Stops at the minimum size (fully shrunk ~140 s in, before ROUND_TIME).
  run(sim, 70, check);
  approx(sim.bounds.x1 - sim.bounds.x0, cfg.SHRINK_MIN_W, 1e-6);
  approx(sim.bounds.y1 - sim.bounds.y0, cfg.SHRINK_MIN_H, 1e-6);
  assert.equal(mismatch, 0, "state.round.bounds always matches the server");
});

test("32. fish wander, stay in bounds, bounce off walls, echo weakly with small Doppler", () => {
  const sim = connectedSim(11);
  run(sim, cfg.COUNTDOWN + 0.1);
  const fish = sim.debug.registry.ofKind("fish");
  assert.ok(fish.length >= cfg.FISH_SCHOOLS[0] * cfg.FISH_PER_SCHOOL[0]);
  const start = fish.map((f) => ({ x: f.x, y: f.y, h: f.h }));
  run(sim, 30, (sm) => {
    const b = sm.bounds;
    for (const f of fish) assert.ok(f.x >= b.x0 && f.x <= b.x1 && f.y >= b.y0 && f.y <= b.y1, "fish in bounds");
  });
  const moved = fish.filter((f, k) => dist(f, start[k]) > 50).length;
  assert.ok(moved > fish.length / 2, "fish wander");
  assert.ok(fish.some((f, k) => Math.abs(f.h - start[k].h) > 0.3), "headings change");

  // Bounce: a fish swimming into the left wall turns back.
  let r = 0.5;
  const f = makeFish(cfg, { x: 10, y: 400, h: Math.PI, school: { cx: 10, cy: 400, h: Math.PI }, rand: () => r });
  const ctx = { bounds: { x0: 0, y0: 0, x1: 1200, y1: 800 }, rocks: [], rand: () => r };
  for (let k = 0; k < 30; k++) f.update(DT, ctx);
  assert.ok(f.x >= cfg.FISH_RADIUS && f.vx > 0, "bounced off the wall");

  // Echo: R = 0.4 at 200 units; a fish swimming at FISH_SPEED gives a small shift.
  const s2 = placed({
    subs: [{ x: 300, y: 400, h: 0 }, { x: 1150, y: 760, h: 0 }],
    fish: [{ x: 500, y: 400, vx: -cfg.FISH_SPEED, vy: 0 }],
  });
  s2.ping(0);
  const e = near(echoesOf(run(s2, 2)[0]), { x: 500, y: 400 }, 10);
  assert.equal(e.length, 1);
  approx(e[0].strength, 0.4 * Math.exp(-0.002 * 2 * 200), 0.01);
  assert.ok(e[0].pitch > 1 && e[0].pitch < 1.1, `small Doppler, got ${e[0].pitch}`);
});

test("33. registry: addReflector gives a sub-like echo and absorbs torpedoes, no sim changes", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 600, y: 400, h: 0 }] });
  const d = sim.addReflector({ kind: "testdecoy", x: 500, y: 400, R: 0.9, radius: 4, absorbsTorpedo: true });
  sim.ping(0);
  const e = near(echoesOf(run(sim, 2)[0]), { x: 500, y: 400 }, 0.5);
  assert.equal(e.length, 1);
  approx(e[0].strength, 0.9 * Math.exp(-0.002 * 400), 0.01, "same as a sub at 200");
  assert.equal(e[0].pitch, 1);

  sim.fire(0);
  run(sim, 4);
  assert.equal(d.alive, false, "decoy absorbed the torpedo");
  assert.equal(sim.debug.subs[1].hp, 1, "enemy behind it survives");
  assert.equal(sim.phase, "play");
  // Unknown kinds are never sent in `visible` (decoy is reserved).
  const s2 = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 1100, y: 700, h: 0 }] });
  s2.addReflector({ kind: "testdecoy", x: 320, y: 400, R: 0.9 });
  s2.tick();
  const [[st]] = drain(s2);
  assert.equal(st.visible.length, 0);
});
