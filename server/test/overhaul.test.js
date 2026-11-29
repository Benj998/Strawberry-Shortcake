// Playtest fixes: drag, border stop, fish over the shrinking edge, reflections,
// replay, live settings. (PARTS A.3 covers the original spec.)
import test from "node:test";
import assert from "node:assert/strict";
import { withOverrides } from "../../shared/config.js";
import { validateServerMsg } from "../../shared/protocol.js";
import { createSim } from "../sim.js";
import { cfg, placed, run, echoesOf, near, approx, drain, DT } from "./helpers.js";

const far = { x: 1100, y: 700, h: Math.PI };
const dragCfg = withOverrides({ SUB_DRAG: 30 }, cfg);

test("released thrust coasts to a stop at SUB_DRAG", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0, speed: 50 }, far] }, { config: dragCfg });
  run(sim, 1);
  approx(sim.debug.subs[0].speed, 50 - 30, 0.01, "after 1 s");
  run(sim, 1);
  assert.equal(sim.debug.subs[0].speed, 0, "stopped, not reversed");
  // Reversing coasts back to 0 too.
  const rev = placed({ subs: [{ x: 300, y: 400, h: 0, speed: -20 }, far] }, { config: dragCfg });
  run(rev, 1);
  assert.equal(rev.debug.subs[0].speed, 0);
  // Holding thrust still accelerates.
  const sim2 = placed({ subs: [{ x: 300, y: 400, h: 0 }, far] }, { config: dragCfg });
  sim2.setInput(0, { turn: 0, thrust: 1 });
  run(sim2, 1);
  approx(sim2.debug.subs[0].speed, cfg.SUB_ACCEL, 0.01);
});

test("driving into the arena edge stops the sub instead of grinding against it", () => {
  const sim = placed({ subs: [{ x: 1150, y: 400, h: 0, speed: 50 }, { x: 100, y: 400, h: 0 }] });
  sim.setInput(0, { turn: 0, thrust: 1 });
  const xs = [];
  run(sim, 2, (sm) => xs.push(sm.debug.subs[0].x));
  const edge = cfg.ARENA_W - cfg.SUB_RADIUS;
  assert.ok(xs.every((x) => x <= edge + 1e-9), "never outside");
  // Pinned at the edge without jitter: every tick after contact is exactly the edge.
  const first = xs.findIndex((x) => x === edge);
  assert.ok(first >= 0 && xs.slice(first).every((x) => x === edge));
  assert.ok(sim.debug.subs[0].speed <= cfg.SUB_ACCEL * DT + 1e-9, "speed reset by the wall");
  // Turning away and driving off works.
  sim.debug.subs[0].h = Math.PI;
  run(sim, 1);
  assert.ok(sim.debug.subs[0].x < edge - 5);
});

test("fish swim freely across the shrinking edge (no pile-up)", () => {
  // Real wandering fish from a full round.
  const real = createSim({ seed: 11, config: cfg });
  real.setConnected(0, true);
  real.setConnected(1, true);
  real.setReady(0, true); // the lobby starts a match once everyone is ready
  real.setReady(1, true);
  run(real, cfg.COUNTDOWN + 0.1);
  const fish = real.debug.registry.ofKind("fish");
  run(real, cfg.SHRINK_START + 70); // ~fully shrunk
  const b = real.bounds;
  const outside = fish.filter((f) => f.alive && (f.x < b.x0 || f.x > b.x1 || f.y < b.y0 || f.y > b.y1));
  assert.ok(outside.length > fish.length / 4, `${outside.length}/${fish.length} fish outside the shrunk bounds`);
  for (const f of fish) {
    assert.ok(f.x >= 0 && f.x <= cfg.ARENA_W && f.y >= 0 && f.y <= cfg.ARENA_H, "still inside the full arena");
  }
});

test("full.reflections: where and when a ping hit the other sub", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }] });
  const t0 = sim.time;
  sim.ping(0);
  sim.tick();
  const full = sim.snapshot();
  assert.deepEqual(validateServerMsg(full, sim.config), []);
  const r = full.reflections.find((x) => x.kind === "sub");
  assert.ok(r, "reflection off the enemy sub");
  approx(r.x, 500, 1e-6);
  approx(r.t0 - t0, 200 / cfg.C, 1e-9, "when the ping reached it");
  assert.equal(r.owner, 0);
  run(sim, 6);
  assert.equal(sim.snapshot().reflections.length, 0, "pruned after a few seconds");
});

test("result.replay: frames at REPLAY_FPS covering the round, bounded, with pings and reflections", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 700, y: 400, h: 0 }], fish: [{ x: 500, y: 600 }] });
  sim.ping(0);
  run(sim, 4);
  sim.fire(0);
  let result = null;
  run(sim, 6, (sm, a) => {
    result ??= a.find((m) => m.t === "result") ?? null;
    return !result;
  });
  assert.ok(result, "round ended");
  const rp = result.replay;
  assert.equal(rp.fps, cfg.REPLAY_FPS);
  approx(rp.frames.length / rp.duration, cfg.REPLAY_FPS, 1, "frame rate");
  assert.ok(rp.frames.every((f, k) => k === 0 || f.t >= rp.frames[k - 1].t), "ordered");
  assert.equal(rp.frames[0].s.length, 2);
  assert.ok(rp.frames.some((f) => f.tp.length === 1), "torpedo recorded");
  assert.ok(rp.frames.some((f) => Array.isArray(f.f)), "fish recorded");
  assert.equal(rp.rings.length, 1);
  assert.ok(rp.reflections.some((r) => r.kind === "sub"));
  assert.ok(Array.isArray(rp.rocks));
  // A full-length round stays small: 150 s at 10 fps with 40 fish.
  const perFrame = JSON.stringify(rp.frames.at(-1)).length + 40 * 12 / 2;
  assert.ok(perFrame * 150 * cfg.REPLAY_FPS < 600_000, "a full round replay stays under ~600 KB");
});

test("settings: a REFLECT override changes echoes mid-round, and the room config reaches both players", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }] });
  sim.ping(0);
  const before = near(echoesOf(run(sim, 2)[0]), { x: 500, y: 400 }, 0.5)[0].strength;
  sim.setConfig({ REFLECT: { ...cfg.REFLECT, sub: 0.45 }, PING_COOLDOWN: 1 });
  run(sim, cfg.PING_COOLDOWN);
  sim.ping(0);
  const [p0, p1] = run(sim, 2);
  const after = near(echoesOf(p0), { x: 500, y: 400 }, 0.5)[0].strength;
  approx(after / before, 0.5, 1e-6, "half the reflectivity, half the echo");
  // Every player sees the room config right after the change, then once a second.
  for (const rec of [p0, p1]) {
    const withCfg = rec.filter((r) => r.msg.t === "state" && r.msg.config);
    assert.ok(withCfg.length >= 1);
    assert.equal(withCfg[0].msg.config.PING_COOLDOWN, 1);
  }
  assert.equal(sim.snapshot().config.REFLECT.sub, 0.45);
  sim.resetConfig();
  sim.tick();
  const [[st]] = drain(sim);
  assert.deepEqual(st.config, {});
  assert.equal(sim.config.REFLECT.sub, cfg.REFLECT.sub);
});
