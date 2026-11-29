// PARTS A.3 tests 16-20 (hearing and fog of war).
import test from "node:test";
import assert from "node:assert/strict";
import { relAngle, rng, wrapAngle } from "../../shared/math.js";
import { createSim } from "../sim.js";
import { cfg, placed, run, heardOf, approx, drain, DT } from "./helpers.js";

test("16. enemy at 300 hears a direct ping at t0 + 0.75 s, bearing to the emission point", () => {
  // The pinger is moving, so its position at arrival differs from the emission point.
  const sim = placed({ subs: [{ x: 300, y: 400, h: Math.PI / 2, speed: 50 }, { x: 600, y: 400, h: 0 }] });
  const t0 = sim.time;
  sim.ping(0);
  const rec = run(sim, 1.5);
  const pings = heardOf(rec[1], "ping");
  assert.equal(pings.length, 1);
  approx(pings[0].time - t0, 0.75, DT + 1e-9, "arrival");
  approx(wrapAngle(pings[0].bearing - Math.PI), 0, 0.005, "bearing to emission point");
  const nowBearing = Math.atan2(sim.debug.subs[0].y - 400, sim.debug.subs[0].x - 600);
  assert.ok(Math.abs(wrapAngle(pings[0].bearing - nowBearing)) > 0.05, "not the current position");
  approx(pings[0].strength, Math.exp(-cfg.ALPHA * 300), 0.01);
  assert.equal(heardOf(rec[0], "ping").length, 0, "the pinger does not hear its own ping as `heard`");
});

test("17. heard pings carry no emission time or distance", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 600, y: 400, h: 0 }] });
  sim.ping(0);
  const pings = heardOf(run(sim, 1.5)[1], "ping");
  assert.equal(pings.length, 1);
  const { time, ...h } = pings[0];
  assert.deepEqual(Object.keys(h).sort(), ["bearing", "kind", "pitch", "strength"]);
});

test("18. direct ping pitch follows C / (C - v_s): approaching at 50 gives 1.14", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0, speed: 50 }, { x: 600, y: 400, h: 0 }] });
  sim.ping(0);
  const pings = heardOf(run(sim, 1.5)[1], "ping");
  approx(pings[0].pitch, cfg.C / (cfg.C - 50), 1e-6);
  approx(pings[0].pitch, 1.14, 0.01);
});

// --- Fog of war ---

function inLight(me, o, radius = 0) {
  const dx = o.x - me.x;
  const dy = o.y - me.y;
  const d = Math.hypot(dx, dy);
  const surface = Math.max(0, d - radius);
  if (surface <= cfg.VIEW_AMBIENT + 1e-9) return true;
  if (surface > cfg.VIEW_LAMP_RANGE + 1e-9) return false;
  const widen = d > radius ? Math.asin(Math.min(1, radius / d)) : Math.PI;
  return Math.abs(relAngle(dx, dy, me.h)) <= cfg.VIEW_FOV / 2 + widen + 1e-9;
}

test("19. over a minute of random play, the enemy's position never leaks", () => {
  const sim = createSim({ seed: 42, config: cfg });
  sim.setConnected(0, true);
  sim.setConnected(1, true);
  sim.setReady(0, true); // the lobby starts a match once everyone is ready
  sim.setReady(1, true);
  const R = rng(99);
  let checked = 0;
  let visibleEnemy = 0;
  for (let k = 0; k < 60 * cfg.TICK_HZ; k++) {
    for (let i = 0; i < 2; i++) {
      if (R() < 0.05) sim.setInput(i, { turn: Math.floor(R() * 3) - 1, thrust: Math.floor(R() * 3) - 1 });
      if (R() < 0.02) sim.ping(i);
      if (R() < 0.005) sim.fire(i);
    }
    sim.tick();
    const subs = sim.debug.subs.map((s) => ({ x: s.x, y: s.y, vx: s.vx, vy: s.vy, h: s.h, radius: s.radius }));
    const msgs = drain(sim);
    for (let i = 0; i < 2; i++) {
      const me = subs[i];
      const enemy = subs[1 - i];
      const deny = [enemy.x, enemy.y, enemy.vx, enemy.vy].filter((v) => Math.abs(v) > 1e-3);
      const walk = (v, path) => {
        if (typeof v === "number") {
          for (const d of deny) assert.ok(Math.abs(v - d) > 1e-9, `player ${i} leak at ${path}: ${v}`);
        } else if (Array.isArray(v)) v.forEach((x, j) => walk(x, `${path}[${j}]`));
        else if (v && typeof v === "object") for (const [key, x] of Object.entries(v)) walk(x, `${path}.${key}`);
      };
      for (const m of msgs[i]) {
        checked++;
        if (m.t === "result") {
          walk({ ...m, truth: null }, "result");
          continue;
        }
        if (m.t === "lobby") {
          walk(m, "lobby"); // who is ready, never where anyone is
          continue;
        }
        const { you, round, visible, echoes, heard, ...rest } = m;
        // `you` is the player's own sub; check its fields one by one against the enemy.
        assert.ok(!(you.x === enemy.x && you.y === enemy.y), "you is not the enemy");
        walk(round, "round");
        walk(heard, "heard");
        walk(rest, "msg");
        for (const v of visible) {
          if (v.kind === "sub") {
            visibleEnemy++;
            assert.ok(inLight(me, v, cfg.SUB_RADIUS), "enemy only visible inside the light");
          } else walk({ ...v, x: 0, y: 0 }, "visible");
        }
        // echoes may carry old enemy positions by design.
        void echoes;
      }
    }
  }
  assert.ok(checked > 3000);
  void visibleEnemy;
});

test("20. visible only inside VIEW_AMBIENT or the forward lamp cone", () => {
  const me = { x: 600, y: 400, h: 0 };
  const deg = Math.PI / 180;
  const at = (d, a) => ({ x: 600 + Math.cos(a) * d, y: 400 + Math.sin(a) * d });
  const cases = [
    ["50 behind", at(50, Math.PI), false],
    ["20 behind (ambient)", at(20, Math.PI), true],
    ["25 to the side (ambient)", at(25, Math.PI / 2), true],
    ["90 ahead", at(90, 0), true],
    ["90 at 30 deg", at(90, 30 * deg), true],
    ["90 at 50 deg", at(90, 50 * deg), false],
    ["120 ahead", at(120, 0), false],
  ];
  const sim = placed({ subs: [me, { ...at(50, Math.PI), h: 0 }], fish: cases.map(([, p]) => p) });
  sim.tick();
  const [[state]] = drain(sim);
  const ids = sim.debug.registry
    .all()
    .filter((e) => e.kind === "fish")
    .map((e) => e.id);
  const seen = new Set(state.visible.map((v) => v.id));
  cases.forEach(([name, , expected], k) => assert.equal(seen.has(ids[k]), expected, name));
  assert.ok(!state.visible.some((v) => v.kind === "sub"), "enemy 50 directly behind is not visible");

  // A rock is lit when its surface is in range.
  const sim2 = placed({ subs: [me, { x: 1100, y: 700, h: 0 }], rocks: [{ x: 735, y: 400, r: 40 }] });
  sim2.tick();
  const [[s2]] = drain(sim2);
  assert.equal(s2.visible.filter((v) => v.kind === "rock").length, 1);
  assert.equal(s2.visible[0].r, 40);
});
