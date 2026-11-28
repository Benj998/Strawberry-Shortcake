// PARTS B.5 tests 18-20: HUD helpers, top-down transform, spectator lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG as cfg } from "../../shared/config.js";
import { cooldownFraction, speedGauge, formatTime, isShrinking } from "../hud.js";
import { worldToScreen, screenToWorld, fit } from "../lib/transform.js";
import { echoLine, echoLines, ageLabel, createRingTracker } from "../lib/spectate-math.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("18. cooldownFraction is clamped to [0,1]; speedGauge maps reverse..max onto -1..1 with 0 at rest", () => {
  assert.equal(cooldownFraction(0, 3), 0);
  assert.equal(cooldownFraction(1.5, 3), 0.5);
  assert.equal(cooldownFraction(3, 3), 1);
  assert.equal(cooldownFraction(10, 3), 1);
  assert.equal(cooldownFraction(-1, 3), 0);
  assert.equal(cooldownFraction(1, 0), 0);
  assert.equal(speedGauge(0, cfg), 0);
  assert.equal(speedGauge(cfg.SUB_MAX_SPEED, cfg), 1);
  assert.equal(speedGauge(-cfg.SUB_MAX_REVERSE, cfg), -1);
  near(speedGauge(cfg.SUB_MAX_SPEED / 2, cfg), 0.5);
  near(speedGauge(-cfg.SUB_MAX_REVERSE / 2, cfg), -0.5);
  assert.equal(speedGauge(999, cfg), 1);
  assert.equal(speedGauge(-999, cfg), -1);
  let last = -Infinity;
  for (let s = -cfg.SUB_MAX_REVERSE; s <= cfg.SUB_MAX_SPEED; s += 1) {
    const g = speedGauge(s, cfg);
    assert.ok(g >= last);
    last = g;
  }
  assert.equal(formatTime(65), "1:05");
  assert.equal(formatTime(0), "0:00");
  assert.equal(isShrinking({ shrink: 0, bounds: { x0: 0, y0: 0, x1: 1200, y1: 800 } }), false);
  assert.equal(isShrinking({ shrink: 5, bounds: { x0: 5, y0: 5, x1: 1195, y1: 795 } }), true);
});

test("19. worldToScreen and screenToWorld are inverses; corners map to corners; aspect preserved", () => {
  const arena = { w: 1200, h: 800 };
  const canvas = { w: 600, h: 400 };
  assert.deepEqual(worldToScreen({ x: 0, y: 0 }, canvas, arena), { x: 0, y: 0 });
  assert.deepEqual(worldToScreen({ x: 1200, y: 800 }, canvas, arena), { x: 600, y: 400 });
  for (const c of [{ w: 600, h: 400 }, { w: 1920, h: 1080 }, { w: 500, h: 900 }]) {
    for (const p of [{ x: 0, y: 0 }, { x: 123, y: 456 }, { x: 1200, y: 800 }, { x: 600, y: 400 }]) {
      const back = screenToWorld(worldToScreen(p, c, arena), c, arena);
      near(back.x, p.x, 1e-9);
      near(back.y, p.y, 1e-9);
    }
    const a = worldToScreen({ x: 0, y: 0 }, c, arena);
    const b = worldToScreen({ x: 1200, y: 800 }, c, arena);
    near((b.x - a.x) / (b.y - a.y), 1.5, 1e-9);
    assert.ok(a.x >= 0 && a.y >= 0 && b.x <= c.w + 1e-9 && b.y <= c.h + 1e-9, "fits inside the canvas");
  }
  // Bounds-form arenas work too.
  near(fit({ w: 600, h: 400 }, { x0: 0, y0: 0, x1: 1200, y1: 800 }).s, 0.5);
});

test("20. echoLine: from the echo point to the enemy's true position, with an age label", () => {
  const full = JSON.parse(readFileSync(new URL("../../fixtures/full.sample.json", import.meta.url), "utf8"));
  const lines = echoLines(full, 0);
  assert.equal(lines.length, 1);
  const l = lines[0];
  assert.deepEqual([l.x0, l.y0], [1010, 392]);
  assert.deepEqual([l.x1, l.y1], [full.subs[1].x, full.subs[1].y]);
  assert.equal(l.label, "2.4s");
  assert.equal(echoLines(full, 1).length, 0);
  assert.deepEqual(echoLine({ player: 1, x: 5, y: 6, age: 0.04 }, full.subs), { player: 1, x0: 5, y0: 6, x1: 200, y1: 400, label: "0.0s" });
  assert.equal(ageLabel(12.345), "12.3s");
});

test("ring tracker grows rings at C and drops them when gone", () => {
  const tr = createRingTracker(cfg.C);
  const full = { rings: [{ x: 1, y: 2, t0: 10, owner: 0 }] };
  assert.equal(tr.update(full, 100)[0].r, 0);
  near(tr.update(full, 100.5)[0].r, cfg.C * 0.5);
  assert.equal(tr.update({ rings: [] }, 101).length, 0);
  near(tr.update({ ...full, time: 11 }, 0)[0].r, cfg.C, 1e-9);
});
