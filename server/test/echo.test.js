// PARTS A.3 tests 5-15 (echo timing, strength, terrain, cooldown, Doppler).
import test from "node:test";
import assert from "node:assert/strict";
import { withOverrides } from "../../shared/config.js";
import { bearing, dist } from "../../shared/math.js";
import { cfg, placed, run, echoesOf, near, approx, DT } from "./helpers.js";

const P0 = { x: 300, y: 400, h: 0 };

function pingAndListen(place, seconds = 4) {
  const sim = placed(place);
  const t0 = sim.time;
  assert.equal(sim.ping(0), true);
  const rec = run(sim, seconds);
  return { sim, t0, echoes: echoesOf(rec[0]), rec };
}

test("5. stationary target at 200: echo at t0 + 1.0 s, strength 0.40", () => {
  const { t0, echoes } = pingAndListen({ subs: [P0, { x: 500, y: 400, h: 0 }] });
  const hit = near(echoes, { x: 500, y: 400 }, 0.5);
  assert.equal(hit.length, 1);
  approx(hit[0].time - t0, 1.0, DT + 1e-9, "delay");
  approx(hit[0].strength, 0.9 * Math.exp(-0.002 * 400), 0.01, "strength");
  approx(hit[0].strength, 0.4, 0.01);
});

test("6. echo position is where the ping hit the target, not where it is at arrival", () => {
  const { sim, echoes } = pingAndListen({ subs: [P0, { x: 500, y: 400, h: Math.PI / 2, speed: 50 }] }, 0);
  // Tick until the target's echo arrives, then compare with the target's position.
  let echo = null;
  run(sim, 2, (sm, a) => {
    for (const m of a) for (const e of m.echoes) if (Math.abs(e.x - 500) < 1) echo = e;
    return echo === null;
  });
  assert.ok(echo, "echo arrived");
  assert.equal(echoes.length, 0);
  const target = sim.debug.subs[1];
  approx(dist(echo, target), 25, 2, "displacement at arrival");
  approx(echo.y, 400 + 50 * 0.5, 1, "hit about 0.5 s after the ping");
});

test("7. omnidirectional: targets ahead, behind, left, right return at the same delay", () => {
  const C = { x: 600, y: 400, h: 0.3 };
  const sim = placed({ subs: [C, { x: 1150, y: 760, h: 0 }] });
  const pts = [
    { x: 800, y: 400 },
    { x: 400, y: 400 },
    { x: 600, y: 200 },
    { x: 600, y: 600 },
  ];
  for (const p of pts) sim.addReflector({ kind: "target", ...p, R: 0.9, radius: 3 });
  const t0 = sim.time;
  sim.ping(0);
  const echoes = echoesOf(run(sim, 2)[0]);
  for (const p of pts) {
    const e = near(echoes, p, 0.5);
    assert.equal(e.length, 1, `echo from ${p.x},${p.y}`);
    approx(e[0].time - t0, 1.0, DT + 1e-9);
  }
});

test("8. range limits: sub ~720, rock ~660, fish ~520", () => {
  const thr = (R) => Math.log(R / cfg.ECHO_THRESHOLD) / (2 * cfg.ALPHA);
  approx(thr(0.9), 720, 3);
  approx(thr(0.7), 660, 3);
  approx(thr(0.4), 520, 3);

  for (const [d, expect] of [
    [700, 1],
    [740, 0],
  ]) {
    const { echoes } = pingAndListen({ subs: [{ x: 50, y: 400, h: 0 }, { x: 50 + d, y: 400, h: 0 }] });
    assert.equal(near(echoes, { x: 50 + d, y: 400 }, 0.5).length, expect, `sub at ${d}`);
  }
  for (const [surface, expect] of [
    [645, 1],
    [675, 0],
  ]) {
    const rock = { x: 50 + surface + 20, y: 400, r: 20 };
    const { echoes } = pingAndListen({ subs: [{ x: 50, y: 400, h: 0 }, { x: 60, y: 60, h: 0 }], rocks: [rock] });
    assert.equal(near(echoes, { x: 50 + surface, y: 400 }, 0.5).length, expect, `rock surface at ${surface}`);
  }
  for (const [d, expect] of [
    [505, 1],
    [535, 0],
  ]) {
    const { echoes } = pingAndListen({
      subs: [{ x: 50, y: 400, h: 0 }, { x: 60, y: 60, h: 0 }],
      fish: [{ x: 50 + d, y: 400 }],
    });
    assert.equal(near(echoes, { x: 50 + d, y: 400 }, 0.5).length, expect, `fish at ${d}`);
  }
});

test("9. a rock between pinger and target blocks the target's echo", () => {
  const { echoes } = pingAndListen({
    subs: [P0, { x: 500, y: 400, h: 0 }],
    rocks: [{ x: 400, y: 400, r: 20 }],
  });
  assert.equal(near(echoes, { x: 500, y: 400 }, 1).length, 0);
  assert.ok(near(echoes, { x: 380, y: 400 }, 1).length >= 1, "the rock itself echoes");
});

test("10. wall echo returns at t0 + 2d/C, and terrain rays cover 360 degrees", () => {
  const { t0, echoes } = pingAndListen({ subs: [P0, { x: 1150, y: 760, h: 0 }] });
  const wall = near(echoes, { x: 0, y: 400 }, 0.5);
  assert.equal(wall.length, 1);
  approx(wall[0].time - t0, (2 * 300) / cfg.C, DT + 1e-9);

  const centre = pingAndListen({ subs: [{ x: 600, y: 400, h: 0 }, { x: 1190, y: 790, h: 0 }] });
  const sectors = new Set(
    centre.echoes.map((e) => Math.floor(((bearing({ x: 600, y: 400 }, e) + Math.PI) / (2 * Math.PI)) * 8) % 8),
  );
  assert.equal(sectors.size, 8, "echoes from every 45-degree sector");
});

test("11. terrain echo from a rock's near surface at the right delay; terrain pitch === 1", () => {
  const { t0, echoes } = pingAndListen({
    subs: [P0, { x: 1150, y: 760, h: 0 }],
    rocks: [{ x: 500, y: 400, r: 30 }],
  });
  const face = near(echoes, { x: 470, y: 400 }, 0.5);
  assert.ok(face.length >= 1);
  approx(face[0].time - t0, (2 * 170) / cfg.C, DT + 1e-9);
  assert.ok(echoes.length > 50, "many terrain echoes");
  for (const e of echoes) assert.equal(e.pitch, 1);
});

test("12. ping cooldown: a second ping is ignored and cdPing reports the remaining time", () => {
  const sim = placed({ subs: [P0, { x: 1150, y: 760, h: 0 }] });
  assert.equal(sim.ping(0), true);
  const rec = run(sim, 1);
  assert.equal(sim.ping(0), false);
  const last = rec[0].at(-1).msg;
  approx(last.you.cdPing, cfg.PING_COOLDOWN - 1, DT + 1e-9);
  run(sim, cfg.PING_COOLDOWN - 1);
  assert.equal(sim.ping(0), true);
});

// --- Doppler ---

function targetPitch(h, speed) {
  const { echoes } = pingAndListen({ subs: [P0, { x: 500, y: 400, h, speed }] });
  const e = echoes.filter((x) => Math.abs(x.y - 400) < 40 && x.x > 400 && x.x < 600);
  assert.equal(e.length, 1);
  return e[0].pitch;
}

test("13. closing at 50 gives pitch 1.29; receding gives 0.78", () => {
  approx(targetPitch(Math.PI, 50), 1.29, 0.01);
  approx(targetPitch(0, 50), 0.78, 0.01);
});

test("14. perpendicular motion gives ~1.00; stationary is exactly 1", () => {
  approx(targetPitch(Math.PI / 2, 50), 1.0, 0.02);
  assert.equal(targetPitch(0, 0), 1);
});

test("15. pitch is clamped to DOPPLER_CLAMP for extreme speeds", () => {
  const config = withOverrides({ DOPPLER_CLAMP: [0.6, 1.6] }, cfg);
  for (const [vx, expected] of [
    [-300, 1.6],
    [300, 0.6],
  ]) {
    const sim = placed({ subs: [P0, { x: 1150, y: 760, h: 0 }] }, { config });
    sim.addReflector({ kind: "fast", x: 500, y: 400, vx, vy: 0, R: 0.9 });
    sim.ping(0);
    const echoes = echoesOf(run(sim, 3)[0]).filter((e) => e.pitch !== 1);
    assert.equal(echoes.length, 1);
    assert.equal(echoes[0].pitch, expected);
  }
});
