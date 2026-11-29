// PARTS A.3 tests 1-4 (movement and controls) and 31 (sub vs rock).
import test from "node:test";
import assert from "node:assert/strict";
import { wrapAngle } from "../../shared/math.js";
import { applyClientMsg } from "../sim.js";
import { cfg, placed, run, heardOf, approx } from "./helpers.js";

const far = { x: 1100, y: 700, h: Math.PI };

test("1. thrust +1 for 2 s reaches min(80, SUB_MAX_SPEED) = 50, then speed holds", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, far] });
  sim.setInput(0, { turn: 0, thrust: 1 });
  run(sim, 2);
  approx(sim.debug.subs[0].speed, Math.min(80, cfg.SUB_MAX_SPEED), 1e-9);
  sim.setInput(0, { turn: 0, thrust: 0 });
  const x0 = sim.debug.subs[0].x;
  run(sim, 1);
  assert.equal(sim.debug.subs[0].speed, 50);
  approx(sim.debug.subs[0].x - x0, 50, 0.01, "moved 50 in 1 s");
});

test("2. thrust -1 reverses and moves backwards; from +50 it brakes through 0", () => {
  const sim = placed({ subs: [{ x: 600, y: 400, h: 0.5 }, far] });
  sim.setInput(0, { turn: 0, thrust: -1 });
  run(sim, 2);
  const s = sim.debug.subs[0];
  assert.equal(s.speed, -cfg.SUB_MAX_REVERSE);
  // Moved along -(cos h, sin h).
  const dx = s.x - 600;
  const dy = s.y - 400;
  assert.ok(dx * Math.cos(0.5) + dy * Math.sin(0.5) < 0, "moved backwards");
  approx(Math.atan2(-dy, -dx), 0.5, 1e-6, "straight back along heading");

  const sim2 = placed({ subs: [{ x: 300, y: 400, h: 0, speed: 50 }, far] });
  sim2.setInput(0, { turn: 0, thrust: -1 });
  const speeds = [];
  run(sim2, 2.5, (sm) => speeds.push(sm.debug.subs[0].speed));
  assert.ok(speeds.some((v) => v > 0) && speeds.some((v) => v < 0), "passes through 0");
  assert.equal(speeds.at(-1), -cfg.SUB_MAX_REVERSE);
});

test("3. turn ±1 changes h at SUB_TURN_RATE, including while stationary", () => {
  for (const turn of [1, -1]) {
    const sim = placed({ subs: [{ x: 600, y: 400, h: 0 }, far] });
    sim.setInput(0, { turn, thrust: 0 });
    run(sim, 1);
    const s = sim.debug.subs[0];
    approx(wrapAngle(s.h - turn * cfg.SUB_TURN_RATE), 0, 1e-9);
    assert.equal(s.speed, 0);
    assert.equal(s.x, 600);
  }
});

test("4. unknown input fields are ignored; out-of-range values are clamped", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, far] });
  assert.doesNotThrow(() => applyClientMsg(sim, 0, { t: "input", throttle: 0.7, turn: 0, thrust: 0 }));
  run(sim, 0.5);
  assert.equal(sim.debug.subs[0].speed, 0, "old throttle field does nothing");
  applyClientMsg(sim, 0, { t: "input", turn: 7, thrust: 99 });
  assert.equal(sim.debug.subs[0].turn, 1);
  assert.equal(sim.debug.subs[0].thrust, 1);
  applyClientMsg(sim, 0, { t: "input", turn: -3.5, thrust: "abc" });
  assert.equal(sim.debug.subs[0].turn, -1);
  assert.equal(sim.debug.subs[0].thrust, 0);
  for (const junk of [null, 5, "x", [], {}, { t: "decoy" }, { t: "input" }, { t: "input", turn: NaN }]) {
    assert.doesNotThrow(() => applyClientMsg(sim, 0, junk));
  }
  run(sim, 0.1);
});

test("31. sub vs rock: pushed out, speed 0, one thump for each player", () => {
  const sim = placed({
    subs: [{ x: 300, y: 400, h: 0, speed: 50 }, { x: 600, y: 400, h: Math.PI }],
    rocks: [{ x: 340, y: 400, r: 20 }],
  });
  let hitSpeed = null;
  const rec = run(sim, 2, (sm) => {
    const s = sm.debug.subs[0];
    if (hitSpeed === null && s.x >= 340 - 20 - cfg.SUB_RADIUS - 1e-6) hitSpeed = s.speed;
  });
  const s = sim.debug.subs[0];
  assert.ok(Math.hypot(s.x - 340, s.y - 400) >= 20 + cfg.SUB_RADIUS - 1e-9, "outside the rock");
  assert.equal(hitSpeed, 0);
  assert.equal(s.speed, 0);
  const hits = heardOf(rec[1], "collision");
  assert.equal(hits.length, 1);
  // Bearing from the listener points west, toward the rock.
  approx(Math.abs(wrapAngle(hits[0].bearing - Math.PI)), 0, 0.01);
  const own = heardOf(rec[0], "collision");
  assert.equal(own.length, 1, "the colliding sub hears its own hull hit the rock, once");
  approx(own[0].bearing, 0, 0.01, "from the rock, dead ahead");

  // Pushing against the rock afterwards makes no more thumps.
  sim.setInput(0, { turn: 0, thrust: 1 });
  const more = run(sim, 3);
  assert.equal(heardOf(more[0], "collision").length, 0, "no repeat while touching");
  assert.equal(heardOf(more[1], "collision").length, 0);

  // Backing off and hitting it again is a new thump.
  sim.setInput(0, { turn: 0, thrust: -1 });
  run(sim, 1);
  sim.setInput(0, { turn: 0, thrust: 1 });
  const again = run(sim, 3);
  assert.equal(heardOf(again[0], "collision").length, 1, "a new hit after backing off");
});

test("31b. a harder hit is a louder thump; a gentle nudge is silent", () => {
  const hit = (speed) => {
    const sim = placed({ subs: [{ x: 300, y: 400, h: 0, speed }, { x: 600, y: 400, h: Math.PI }], rocks: [{ x: 340, y: 400, r: 20 }] });
    const rec = run(sim, 2);
    return { own: heardOf(rec[0], "collision"), other: heardOf(rec[1], "collision") };
  };
  const fast = hit(50);
  const slow = hit(12);
  assert.ok(fast.own[0].strength > slow.own[0].strength, `${fast.own[0].strength} > ${slow.own[0].strength}`);
  assert.ok(fast.other[0].strength > slow.other[0].strength);
  assert.equal(hit(2).own.length, 0, "a 2 u/s touch makes no sound");
});

test("31c. two subs bumping: one thump each, heard by both", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0, speed: 30 }, { x: 330, y: 400, h: Math.PI, speed: 30 }] });
  const rec = run(sim, 2);
  assert.equal(heardOf(rec[0], "collision").length, 1);
  assert.equal(heardOf(rec[1], "collision").length, 1);
});
