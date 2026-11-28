// PARTS B.5 tests 11-14: world-anchored reference points.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG as cfg } from "../../shared/config.js";
import { project } from "../lib/view-math.js";
import { headingTicks, snowField, updateSnow, seabedLines, SNOW_RADIUS } from "../lib/refs.js";

const DEG = Math.PI / 180;
const FOV = cfg.VIEW_FOV;
const snowCfg = { ...cfg, VIEW_AMBIENT: 0, VIEW_LAMP_RANGE: SNOW_RADIUS };
const byDeg = (ticks) => new Map(ticks.map((t) => [t.deg, t]));

test("11. heading tape: E at the centre for h = 0, and turning right 10 deg moves every tick left by 10 deg / FOV", () => {
  const t0 = headingTicks(0, FOV, 10);
  const e = t0.find((t) => t.label === "E");
  assert.ok(e && Math.abs(e.screenX - 0.5) < 1e-9);
  assert.ok(t0.every((t) => t.screenX >= 0 && t.screenX <= 1));
  assert.equal(headingTicks(-Math.PI / 2, FOV, 10).find((t) => Math.abs(t.screenX - 0.5) < 1e-9)?.label, "N");
  assert.equal(headingTicks(Math.PI / 2, FOV, 10).find((t) => Math.abs(t.screenX - 0.5) < 1e-9)?.label, "S");
  assert.equal(headingTicks(Math.PI, FOV, 10).find((t) => Math.abs(t.screenX - 0.5) < 1e-9)?.label, "W");

  for (const h of [0, 1.3, -2.9]) {
    const a = byDeg(headingTicks(h, FOV, 10));
    const b = byDeg(headingTicks(h + 10 * DEG, FOV, 10));
    let shared = 0;
    for (const [deg, tb] of b) {
      const ta = a.get(deg);
      if (!ta) continue;
      shared++;
      assert.ok(Math.abs(ta.screenX - tb.screenX - (10 * DEG) / FOV) < 1e-9, `deg ${deg}`);
    }
    assert.ok(shared >= 5);
  }
  // Ticks every 10 deg plus labels every 45 deg.
  const labels = headingTicks(0, Math.PI * 2 + 0.01, 10).filter((t) => t.label).map((t) => t.label);
  assert.equal(labels.length, 8);
});

test("12. snow: turning right slides every visible particle left; forwards brings them closer; reversing pushes them away", () => {
  const you = { x: 400, y: 300, h: 0.4 };
  const field = updateSnow(snowField(7, cfg.SNOW_COUNT), you);
  const visible = (y) => field.particles.map((p) => ({ p, q: project(p, y, snowCfg) })).filter((v) => v.q.visible);
  const before = visible(you);
  assert.ok(before.length > 5);
  const turned = { ...you, h: you.h + 2 * DEG };
  for (const { p, q } of before) {
    const q2 = project(p, turned, snowCfg);
    assert.ok(q2.screenX < q.screenX, "moves left when turning right");
  }
  const fwd = { ...you, x: you.x + Math.cos(you.h) * 2, y: you.y + Math.sin(you.h) * 2 };
  const back = { ...you, x: you.x - Math.cos(you.h) * 2, y: you.y - Math.sin(you.h) * 2 };
  for (const { p, q } of before) {
    assert.ok(project(p, fwd, snowCfg).dist < q.dist, "forwards: closer");
    assert.ok(project(p, back, snowCfg).dist > q.dist, "reversing: further");
  }
});

test("12b. updateSnow keeps the count constant and every particle inside the radius", () => {
  const field = snowField(42, 150);
  let you = { x: 600, y: 400, h: 0 };
  updateSnow(field, you);
  for (let i = 0; i < 600; i++) {
    you = { x: you.x + Math.cos(i / 50) * 1.5, y: you.y + Math.sin(i / 50) * 1.5, h: i / 50 };
    updateSnow(field, you);
    assert.equal(field.particles.length, 150);
  }
  for (const p of field.particles) assert.ok(Math.hypot(p.x - you.x, p.y - you.y) <= SNOW_RADIUS + 1e-9);
  // A teleport (new round) re-scatters the field.
  you = { x: 100, y: 100, h: 0 };
  updateSnow(field, you);
  for (const p of field.particles) assert.ok(Math.hypot(p.x - you.x, p.y - you.y) <= SNOW_RADIUS + 1e-9);
  // Seeded: same seed, same field.
  const a = updateSnow(snowField(5, 20), { x: 0, y: 0, h: 0 }).particles;
  const b = updateSnow(snowField(5, 20), { x: 0, y: 0, h: 0 }).particles;
  assert.deepEqual(a, b);
});

test("13. seabed lines are world-anchored and shift with turning exactly like the heading tape", () => {
  const you = { x: 333, y: 444, h: 0.7 };
  assert.deepEqual(seabedLines(you, cfg), seabedLines({ ...you }, cfg));
  const lines = seabedLines(you, cfg);
  assert.ok(lines.length > 10);
  const key = (l) => `${l.bearing.toFixed(6)}:${l.dist.toFixed(6)}`;
  const a = new Map(lines.map((l) => [key(l), l]));
  const turned = seabedLines({ ...you, h: you.h + 5 * DEG }, cfg);
  let shared = 0;
  for (const l of turned) {
    const o = a.get(key(l));
    if (!o) continue;
    shared++;
    assert.ok(Math.abs(o.screenX - l.screenX - (5 * DEG) / FOV) < 1e-9);
    assert.equal(o.y, l.y);
  }
  assert.ok(shared > 5);
  // Moving forwards 3 units brings every ripple on the spoke dead ahead 3 units closer.
  const east = { x: 333, y: 444, h: 0 };
  const ahead = (ls) => ls.filter((l) => l.bearing === 0).map((l) => l.dist);
  const d0 = ahead(seabedLines(east, cfg));
  const d1 = ahead(seabedLines({ ...east, x: east.x + 3 }, cfg));
  assert.ok(d0.length > 2);
  for (const d of d0) if (d - 3 >= 6) assert.ok(d1.some((e) => Math.abs(e - (d - 3)) < 1e-9), `ripple at ${d} should move to ${d - 3}`);
  for (const l of lines) {
    assert.ok(l.y > 0.5 && l.y <= 1, "below the horizon");
    assert.ok(l.alpha >= 0 && l.alpha <= 1);
  }
});

test("14. reference generators read nothing but you", () => {
  const you = { x: 500, y: 350, h: -1.1, speed: 20 };
  const loaded = {
    ...you,
    visible: [{ id: "sub", kind: "sub", x: 520, y: 340, h: 2 }],
    enemy: { x: 900, y: 100 },
    echoes: [{ x: 700, y: 300, strength: 0.4, pitch: 1.3 }],
    heard: [{ kind: "ping", bearing: 1, strength: 0.3, pitch: 1 }],
  };
  assert.deepEqual(seabedLines(loaded, cfg), seabedLines(you, cfg));
  assert.deepEqual(headingTicks(loaded.h, FOV, 10), headingTicks(you.h, FOV, 10));
  const a = updateSnow(updateSnow(snowField(9, 50), you), { ...you, x: you.x + 30 });
  const b = updateSnow(updateSnow(snowField(9, 50), loaded), { ...loaded, x: loaded.x + 30 });
  assert.deepEqual(a.particles, b.particles);
});
