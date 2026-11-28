import { test } from "node:test";
import assert from "node:assert/strict";
import {
  wrapAngle, relAngle, bearing, dist, clamp, fromAngle, normalize,
  segmentCircle, rayCircle, rayRectInside, rng, hashString,
} from "../math.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const PI = Math.PI;

test("wrapAngle wraps into [-PI, PI)", () => {
  close(wrapAngle(0), 0);
  close(wrapAngle(3 * PI), -PI);
  close(wrapAngle(-3 * PI), -PI);
  close(wrapAngle(PI / 2 + 4 * PI), PI / 2);
  for (let a = -20; a < 20; a += 0.37) {
    const w = wrapAngle(a);
    assert.ok(w >= -PI && w < PI);
    close(Math.cos(w), Math.cos(a), 1e-9);
    close(Math.sin(w), Math.sin(a), 1e-9);
  }
});

test("relAngle: positive is to the RIGHT (y down), 0 is dead ahead", () => {
  // Contract example (PARTS B.5 test 2): you at (100,100), h = 0.
  close(relAngle(100, 0, 0), 0); // echo at (200,100): ahead
  close(relAngle(0, 100, 0), PI / 2); // echo at (100,200): right (y down)
  close(relAngle(0, -100, 0), -PI / 2); // left
  close(Math.abs(relAngle(-100, 0, 0)), PI); // behind
  // Facing down (h = PI/2), something at +x is on the LEFT.
  close(relAngle(100, 0, PI / 2), -PI / 2);
});

test("bearing and dist", () => {
  close(bearing({ x: 0, y: 0 }, { x: 0, y: 10 }), PI / 2);
  close(dist({ x: 1, y: 1 }, { x: 4, y: 5 }), 5);
});

test("clamp, fromAngle, normalize", () => {
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(clamp(-5, 0, 1), 0);
  const f = fromAngle(PI / 2, 2);
  close(f.x, 0);
  close(f.y, 2);
  assert.deepEqual(normalize({ x: 0, y: 0 }), { x: 0, y: 0 });
  close(Math.hypot(...Object.values(normalize({ x: 3, y: 4 }))), 1);
});

test("segmentCircle", () => {
  const c = { x: 50, y: 0, r: 10 };
  close(segmentCircle({ x: 0, y: 0 }, { x: 100, y: 0 }, c), 0.4);
  assert.equal(segmentCircle({ x: 0, y: 0 }, { x: 30, y: 0 }, c), null); // stops short
  assert.equal(segmentCircle({ x: 0, y: 20 }, { x: 100, y: 20 }, c), null); // passes beside
  assert.equal(segmentCircle({ x: 50, y: 0 }, { x: 100, y: 0 }, c), 0); // starts inside
});

test("rayCircle", () => {
  const c = { x: 50, y: 0, r: 10 };
  close(rayCircle({ x: 0, y: 0 }, { x: 1, y: 0 }, c), 40);
  assert.equal(rayCircle({ x: 0, y: 0 }, { x: -1, y: 0 }, c), null);
  assert.equal(rayCircle({ x: 0, y: 0 }, { x: 0, y: 1 }, c), null);
});

test("rayRectInside hits the walls of the arena", () => {
  const r = { x0: 0, y0: 0, x1: 1200, y1: 800 };
  const o = { x: 200, y: 400 };
  close(rayRectInside(o, { x: -1, y: 0 }, r), 200);
  close(rayRectInside(o, { x: 1, y: 0 }, r), 1000);
  close(rayRectInside(o, { x: 0, y: 1 }, r), 400);
  close(rayRectInside(o, normalize({ x: 1, y: 1 }), r), 400 * Math.SQRT2);
});

test("rng is deterministic per seed and in [0, 1)", () => {
  const a = rng(42), b = rng(42), c = rng(43);
  const xs = Array.from({ length: 100 }, a);
  assert.deepEqual(xs, Array.from({ length: 100 }, b));
  assert.notDeepEqual(xs, Array.from({ length: 100 }, c));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test("hashString is stable", () => {
  assert.equal(hashString("r1"), hashString("r1"));
  assert.notEqual(hashString("r1"), hashString("r2"));
});
