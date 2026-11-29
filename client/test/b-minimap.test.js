// PARTS B.5 tests 15-17: the boundary-only global map.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { minimapShapes, minimapFromState, minimapSize, ARENA } from "../minimap.js";
import { applyMessage, initialState, ECHO_FLASH_S } from "../state.js";

const SIZE = { w: 180, h: 120 }; // same 3:2 aspect as the 1200 x 800 arena
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("15. exactly the outer edge, the current bounds and one sub, for any input", () => {
  const cases = [
    [{ x: 600, y: 400, h: 0 }, ARENA],
    [{ x: 0, y: 0, h: 3 }, { x0: 100, y0: 100, x1: 1100, y1: 700 }],
    [{ x: 1200, y: 800, h: -1, visible: [{ kind: "sub" }], enemy: {} }, { x0: 400, y0: 250, x1: 800, y1: 550 }],
    [{ x: 50, y: 700, h: 1 }, undefined],
  ];
  for (const [you, bounds] of cases) {
    const shapes = minimapShapes(you, bounds, ARENA, SIZE);
    assert.equal(shapes.length, 3);
    assert.deepEqual(shapes.map((s) => `${s.type}:${s.role ?? ""}`), ["rect:arena", "rect:bounds", "sub:"]);
  }
});

test("16. sub at the centre points right; at (0,0) it is at the top-left; shrinking bounds shrink proportionally", () => {
  const [arena, , sub] = minimapShapes({ x: 600, y: 400, h: 0 }, ARENA, ARENA, SIZE);
  near(arena.x, 0);
  near(arena.y, 0);
  near(arena.w, SIZE.w);
  near(arena.h, SIZE.h);
  near(sub.x, SIZE.w / 2);
  near(sub.y, SIZE.h / 2);
  assert.equal(sub.h, 0);
  const corner = minimapShapes({ x: 0, y: 0, h: 0 }, ARENA, ARENA, SIZE)[2];
  near(corner.x, 0);
  near(corner.y, 0);
  const b = minimapShapes({ x: 600, y: 400, h: 0 }, { x0: 300, y0: 200, x1: 900, y1: 600 }, ARENA, SIZE)[1];
  near(b.w, SIZE.w / 2);
  near(b.h, SIZE.h / 2);
  near(b.x, SIZE.w / 4);
  near(b.y, SIZE.h / 4);
  // Size helper keeps the arena aspect ratio.
  const s = minimapSize(720);
  near(s.w / s.h, 1.5, 0.02);
});

test("17. leak check: only you, the bounds and your echoes' brief flashes ever reach the minimap", () => {
  const msg = JSON.parse(readFileSync(new URL("../../fixtures/state.play.json", import.meta.url), "utf8"));
  const enemyHeavy = {
    ...msg,
    visible: [...msg.visible, { id: "sub", kind: "sub", x: 230, y: 400, h: 1 }],
    echoes: [...msg.echoes, { x: 900, y: 100, strength: 0.9, pitch: 1.5 }],
  };
  const full = applyMessage(initialState(), enemyHeavy, 0).state;
  const fullWithExtras = { ...full, heard: enemyHeavy.heard, result: { truth: { subs: [{ x: 1, y: 2 }] } } };
  const minimal = { you: { x: msg.you.x, y: msg.you.y, h: msg.you.h }, round: { bounds: msg.round.bounds } };
  const base = minimapShapes(minimal.you, minimal.round.bounds, ARENA, SIZE);

  // As the echoes arrive: the base map plus one flash per echo point, nothing else.
  const now = minimapFromState(fullWithExtras, SIZE, 0);
  assert.deepEqual(now.slice(0, 3), base);
  const flashes = now.slice(3);
  assert.equal(flashes.length, enemyHeavy.echoes.length);
  assert.ok(flashes.every((f) => f.type === "echo" && f.alpha === 1));
  const at = (p) => minimapShapes(p, minimal.round.bounds, ARENA, SIZE)[2];
  enemyHeavy.echoes.forEach((e, i) => assert.ok(Math.abs(flashes[i].x - at(e).x) < 1e-9 && Math.abs(flashes[i].y - at(e).y) < 1e-9));

  // Once the flashes have faded, it is exactly you + bounds again.
  assert.deepEqual(minimapFromState(fullWithExtras, SIZE, ECHO_FLASH_S), base);
  assert.deepEqual(minimapFromState(minimal, SIZE), base);
  // The lit enemy sub and the result's truth never appear.
  const text = JSON.stringify(now);
  for (const v of ["230"]) assert.ok(!text.includes(`:${v},`) && !text.includes(`:${v}}`), `leaked ${v}`);
});
