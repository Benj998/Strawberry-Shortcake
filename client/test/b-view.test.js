// PARTS B.5 tests 7-10: first-person projection.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG, PLAN_CONFIG as cfg } from "../../shared/config.js";
import { project, projectAll, predictYou } from "../lib/view-math.js";

const DEG = Math.PI / 180;
const you = { x: 100, y: 100, h: 0 };
const at = (rel, d, from = you) => ({ x: from.x + Math.cos(from.h + rel) * d, y: from.y + Math.sin(from.h + rel) * d });

test("7. dead ahead at 50 is centred and visible; behind beyond ambient is not; inside ambient is visible at any angle", () => {
  const p = project(at(0, 50), you, cfg);
  assert.ok(p.visible);
  assert.ok(Math.abs(p.screenX - 0.5) < 1e-9);
  assert.equal(project(at(Math.PI, 50), you, cfg).visible, false);
  for (const rel of [Math.PI, Math.PI / 2, -Math.PI / 2, -2.5, 2]) {
    const q = project(at(rel, cfg.VIEW_AMBIENT - 5), you, cfg);
    assert.ok(q.visible, `rel ${rel}`);
    assert.ok(q.screenX >= 0 && q.screenX <= 1);
    assert.ok(q.edge);
    assert.ok(q.screenX === 0 || q.screenX === 1, "clamped to the window edge");
  }
  // Works for any heading.
  const turned = { x: 0, y: 0, h: 2.2 };
  assert.ok(Math.abs(project(at(0, 50, turned), turned, cfg).screenX - 0.5) < 1e-9);
});

test("8. size decreases monotonically with distance; alpha is 1 at 0 and 0 at lamp range and beyond", () => {
  let last = Infinity;
  for (let d = 0; d <= 200; d += 5) {
    const p = project(at(0, d), you, cfg);
    assert.ok(p.size < last, `size at ${d}`);
    last = p.size;
  }
  assert.equal(project({ x: you.x, y: you.y }, you, cfg).alpha, 1);
  assert.equal(project(at(0, cfg.VIEW_LAMP_RANGE), you, cfg).alpha, 0);
  assert.equal(project(at(0, cfg.VIEW_LAMP_RANGE + 50), you, cfg).alpha, 0);
  assert.ok(project(at(0, 50), you, cfg).alpha > project(at(0, 80), you, cfg).alpha);
});

test("9. right is right: rel +20 deg is right of centre, -20 deg is left", () => {
  for (const h of [0, 1, -2, 3]) {
    const me = { x: 500, y: 400, h };
    assert.ok(project(at(20 * DEG, 60, me), me, cfg).screenX > 0.5);
    assert.ok(project(at(-20 * DEG, 60, me), me, cfg).screenX < 0.5);
  }
  // Positive rel = right in world terms: heading east, +y (south) is to the right.
  assert.ok(project({ x: 150, y: 110 }, you, cfg).screenX > 0.5);
  // screenX = 0.5 + rel / FOV
  assert.ok(Math.abs(project(at(20 * DEG, 60), you, cfg).screenX - (0.5 + (20 * DEG) / cfg.VIEW_FOV)) < 1e-9);
});

test("10. items outside the cone and beyond the ambient radius are skipped", () => {
  const items = [
    { id: "ahead", ...at(0, 60) },
    { id: "edge-of-cone", ...at(34 * DEG, 60) },
    { id: "outside-cone", ...at(40 * DEG, 60) },
    { id: "behind-near", ...at(Math.PI, 10) },
    { id: "behind-far", ...at(Math.PI, 50) },
    { id: "too-far", ...at(0, cfg.VIEW_LAMP_RANGE + 1) },
  ];
  const ids = projectAll(items, you, cfg).map((p) => p.item.id);
  assert.deepEqual(ids, ["ahead", "edge-of-cone", "behind-near"]);
});

test("predictYou extrapolates a short way along the heading and never far", () => {
  const p = predictYou({ x: 0, y: 0, h: 0, speed: 30 }, { turn: 0, thrust: 0 }, 0.05, cfg);
  assert.ok(Math.abs(p.x - 1.5) < 1e-9 && Math.abs(p.y) < 1e-9);
  const capped = predictYou({ x: 0, y: 0, h: 0, speed: 30 }, { turn: 0, thrust: 0 }, 5, cfg);
  assert.ok(capped.x <= 3 + 1e-9, "capped at 0.1 s");
  const rev = predictYou({ x: 0, y: 0, h: 0, speed: -20 }, { turn: 0, thrust: 0 }, 0.1, cfg);
  assert.ok(rev.x < 0, "reversing moves backwards");
  const turning = predictYou({ x: 0, y: 0, h: 0, speed: 0 }, { turn: 1, thrust: 0 }, 0.1, cfg);
  assert.ok(Math.abs(turning.h - cfg.SUB_TURN_RATE * 0.1) < 1e-9);
});

test("predictYou coasts to a stop with SUB_DRAG and never predicts past the edge", () => {
  const live = { ...CONFIG, SUB_DRAG: 30 };
  const p = predictYou({ x: 0, y: 0, h: 0, speed: 30 }, { turn: 0, thrust: 0 }, 0.1, live);
  assert.ok(Math.abs(p.speed - 27) < 1e-9);
  const stop = predictYou({ x: 0, y: 0, h: 0, speed: 2 }, { turn: 0, thrust: 0 }, 0.1, live);
  assert.equal(stop.speed, 0, "does not overshoot into reverse");
  const bounds = { x0: 0, y0: 0, x1: 1200, y1: 800 };
  const edge = predictYou({ x: 1190, y: 400, h: 0, speed: 50 }, { turn: 0, thrust: 1 }, 0.1, live, 0.1, bounds);
  assert.equal(edge.x, 1200 - live.SUB_RADIUS);
  assert.equal(edge.speed, 0);
});
