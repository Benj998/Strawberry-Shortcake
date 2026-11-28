// Regenerates fixtures/*.json (PARTS.md 1.5). Run: npm run fixtures
//
// The fixtures are made with a small, simplified kinematic model (straight-line
// motion, no rocks blocking sound) so delays, strengths and pitches are physically
// sensible, but this is NOT the real simulation. Part A's server is the authority.
// Deterministic: running it twice gives identical files.

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAN_CONFIG as cfg } from "../shared/config.js"; // fixtures are spec examples
import { wrapAngle, relAngle, bearing, dist, clamp, rng, rayRectInside, fromAngle } from "../shared/math.js";
import { validateServerMsg } from "../shared/protocol.js";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const r3 = (v) => Math.round(v * 1000) / 1000;
const FULL_BOUNDS = { x0: 0, y0: 0, x1: cfg.ARENA_W, y1: cfg.ARENA_H };

function round(over = {}) {
  return { n: 1, scores: [0, 0], phase: "play", timeLeft: 120, shrink: 0, bounds: { ...FULL_BOUNDS }, ...over };
}

function state({ you, round: rd, visible = [], echoes = [], heard = [] }) {
  return {
    t: "state",
    you: {
      x: r3(you.x), y: r3(you.y), h: r3(wrapAngle(you.h)), speed: r3(you.speed),
      hp: you.hp ?? 1, cdPing: r3(Math.max(0, you.cdPing ?? 0)), cdTorp: r3(Math.max(0, you.cdTorp ?? 0)),
    },
    round: rd ?? round(),
    visible,
    echoes,
    heard,
  };
}

const clampPitch = (p) => clamp(p, cfg.DOPPLER_CLAMP[0], cfg.DOPPLER_CLAMP[1]);

/** Is a point lit for a sub at you? Same rule as PLAN 5.7. */
function lit(you, p) {
  const d = dist(you, p);
  if (d <= cfg.VIEW_AMBIENT) return true;
  return d <= cfg.VIEW_LAMP_RANGE && Math.abs(relAngle(p.x - you.x, p.y - you.y, you.h)) <= cfg.VIEW_FOV / 2;
}

function write(name, data) {
  const msgs = Array.isArray(data) ? data.map((e) => e.msg) : [data];
  for (const m of msgs) {
    const errs = validateServerMsg(m, cfg);
    if (errs.length) throw new Error(`${name}: ${errs.slice(0, 5).join("; ")}`);
  }
  mkdirSync(OUT, { recursive: true });
  const text = Array.isArray(data)
    ? "[\n" + data.map((e) => "  " + JSON.stringify(e)).join(",\n") + "\n]\n"
    : JSON.stringify(data, null, 2) + "\n";
  writeFileSync(join(OUT, name), text);
  console.log(`wrote fixtures/${name}`);
}

// ---------------------------------------------------------------------------
// state.play.json: mid-round, one echo, one heard ping, a rock and fish in view.
write(
  "state.play.json",
  state({
    you: { x: 200, y: 400, h: 0, speed: 30, cdPing: 0, cdTorp: 4.2 },
    visible: [
      { id: "r1", kind: "rock", x: 250, y: 410, h: 0 },
      { id: "f1", kind: "fish", x: 262, y: 382, h: 2.4 },
      { id: "f2", kind: "fish", x: 268, y: 386, h: 2.5 },
    ],
    echoes: [{ x: 600, y: 380, strength: 0.4, pitch: 1.29 }],
    heard: [{ kind: "ping", bearing: 3.14, strength: 0.3, pitch: 0.9 }],
  }),
);

// state.empty.json: nothing visible, nothing heard.
write("state.empty.json", state({ you: { x: 900, y: 300, h: Math.PI, speed: 0, cdPing: 1.5, cdTorp: 0 } }));

// ---------------------------------------------------------------------------
// state.echoes-burst.json: 120 terrain echoes in one tick (wall returns, 3 degrees apart).
{
  const you = { x: 600, y: 400, h: 0, speed: 0, cdPing: 2.9, cdTorp: 0 };
  const bounds = { x0: 200, y0: 100, x1: 1000, y1: 700 }; // late round, shrunk
  const echoes = [];
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 2;
    const d = rayRectInside(you, fromAngle(a), bounds);
    const p = { x: you.x + Math.cos(a) * d, y: you.y + Math.sin(a) * d };
    const strength = cfg.PING_POWER * cfg.REFLECT.wall * Math.exp(-cfg.ALPHA * 2 * d);
    echoes.push({ x: r3(p.x), y: r3(p.y), strength: r3(strength), pitch: 1 });
  }
  write(
    "state.echoes-burst.json",
    state({ you, round: round({ timeLeft: 40, shrink: 200, bounds }), echoes }),
  );
}

// ---------------------------------------------------------------------------
// heard.torpedo-approach.json: 20 consecutive messages, 100 ms apart, a torpedo
// closing on a stationary listener. Pitch rises 1.0 -> 1.43 as the closing speed
// ramps 0 -> TORP_SPEED (it was launched across, then lines up).
{
  const you = { x: 300, y: 400, h: 0, speed: 0, cdPing: 0, cdTorp: 0 };
  const b = 0.5; // absolute bearing of the torpedo from the listener
  const out = [];
  for (let i = 0; i < 20; i++) {
    const k = i / 19;
    const vs = cfg.TORP_SPEED * k; // closing speed
    const d = 500 - 380 * k;
    const pitch = clampPitch(cfg.C / (cfg.C - vs));
    out.push({
      at: r3(i * cfg.TORP_NOISE_INTERVAL),
      msg: state({
        you,
        heard: [{ kind: "torpedo", bearing: b, strength: r3(Math.exp(-cfg.ALPHA * d)), pitch: r3(pitch) }],
      }),
    });
  }
  write("heard.torpedo-approach.json", out);
}

// ---------------------------------------------------------------------------
// script.duel.json: a 60 s timeline [{at, msg}] for the mock server (player 0's view).
// Frames at 10 Hz (the real server sends 30 Hz; the mock replays by `at`).
{
  const R = rng(7);
  const rocks = [
    { id: "r1", kind: "rock", x: 330, y: 330, r: 30 },
    { id: "r2", kind: "rock", x: 520, y: 470, r: 45 },
    { id: "r3", kind: "rock", x: 870, y: 330, r: 45 }, // mirror-ish
    { id: "w1", kind: "wreck", x: 600, y: 200, r: 60 },
  ];
  const fish = Array.from({ length: 8 }, (_, i) => ({
    id: `f${i}`, kind: "fish", x: 395 + R() * 25, y: 392 + R() * 20, h: 0.3,
  }));

  const me = { x: 150, y: 400, h: 0, speed: 0, cdPing: 0, cdTorp: 0 };
  const enemy = { x: 1050, y: 600, h: Math.PI, speed: 0 };
  const scheduled = []; // {at, kind:"echo"|"heard", data}
  const frames = [];
  const DT = 0.1;
  let torp = null;

  // Input script for player 0: [fromTime, turn, thrust]
  const inputs = [
    [3, 0, 1], // accelerate forward
    [6, 0, 0], // coast
    [10, 1, 0], // turn right while moving
    [12, 0, -1], // brake into reverse
    [17, 0, 0], // reverse coast
    [20, 0, 1], // brake back to ~0
    [20.5, 0, 0],
    [21, -1, 0], // turn in place left
    [24, 0, 0],
    [26, 0, 1],
    [30, 0, 0],
    [36, 1, 0],
    [38, 0, 0],
  ];
  const myPings = [8, 22, 33, 45];
  const enemyPings = [15, 40];
  const myFire = 47;

  const inputAt = (t) => {
    let cur = [0, 0, 0];
    for (const row of inputs) if (t >= row[0]) cur = row;
    return { turn: cur[1], thrust: cur[2] };
  };

  // Enemy path: drifts west then north-west, velocity changes at 25 s.
  const enemyVel = (t) => (t < 25 ? { x: -10, y: 0 } : { x: -8, y: -8 });

  function emitPing(t) {
    // Echo of the enemy (one iteration of the hit-time solve, PLAN 5.3).
    const v = enemyVel(t);
    let t1 = dist(me, enemy) / cfg.C;
    const p1 = { x: enemy.x + v.x * t1, y: enemy.y + v.y * t1 };
    t1 = dist(me, p1) / cfg.C;
    const tBack = dist(p1, me) / cfg.C; // treat the pinger as slow
    const dTotal = (t1 + tBack) * cfg.C;
    const strength = cfg.PING_POWER * cfg.REFLECT.sub * Math.exp(-cfg.ALPHA * dTotal);
    const toMe = { x: me.x - p1.x, y: me.y - p1.y };
    const l = Math.hypot(toMe.x, toMe.y);
    const vr = (v.x * toMe.x + v.y * toMe.y) / l;
    if (strength >= cfg.ECHO_THRESHOLD) {
      scheduled.push({
        at: t + t1 + tBack, kind: "echo",
        data: { x: r3(p1.x), y: r3(p1.y), strength: r3(strength), pitch: r3(clampPitch((cfg.C + vr) / (cfg.C - vr))) },
      });
    }
    // Terrain echoes: 36 rays (a thinned sample of the real 180), rocks + walls.
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      const d0 = fromAngle(a);
      let d = rayRectInside(me, d0, FULL_BOUNDS);
      let R0 = cfg.REFLECT.wall;
      for (const rk of rocks) {
        const fx = me.x - rk.x, fy = me.y - rk.y;
        const bq = fx * d0.x + fy * d0.y, cq = fx * fx + fy * fy - rk.r * rk.r;
        const disc = bq * bq - cq;
        if (bq < 0 && disc >= 0) {
          const hit = -bq - Math.sqrt(disc);
          if (hit < d) { d = hit; R0 = cfg.REFLECT[rk.kind]; }
        }
      }
      const s = cfg.PING_POWER * R0 * Math.exp(-cfg.ALPHA * 2 * d);
      if (s >= cfg.ECHO_THRESHOLD) {
        scheduled.push({
          at: t + (2 * d) / cfg.C, kind: "echo",
          data: { x: r3(me.x + d0.x * d), y: r3(me.y + d0.y * d), strength: r3(s), pitch: 1 },
        });
      }
    }
  }

  function enemyPing(t) {
    const d = dist(enemy, me);
    const v = enemyVel(t);
    const toMe = { x: (me.x - enemy.x) / d, y: (me.y - enemy.y) / d };
    const vs = v.x * toMe.x + v.y * toMe.y;
    scheduled.push({
      at: t + d / cfg.C, kind: "heard",
      data: { kind: "ping", bearing: r3(bearing(me, enemy)), strength: r3(cfg.PING_POWER * Math.exp(-cfg.ALPHA * d)), pitch: r3(clampPitch(cfg.C / (cfg.C - vs))) },
    });
  }

  for (let step = 0; step <= 600; step++) {
    const t = r3(step * DT);
    const phase = t < 3 ? "countdown" : t < 55 ? "play" : "over";
    const rd = round({ phase, timeLeft: r3(Math.max(0, 120 - Math.max(0, t - 3))) });

    if (phase === "play") {
      const inp = inputAt(t);
      me.speed = clamp(me.speed + inp.thrust * cfg.SUB_ACCEL * DT, -cfg.SUB_MAX_REVERSE, cfg.SUB_MAX_SPEED);
      me.h = wrapAngle(me.h + inp.turn * cfg.SUB_TURN_RATE * DT);
      me.x += Math.cos(me.h) * me.speed * DT;
      me.y += Math.sin(me.h) * me.speed * DT;
      const mx = clamp(me.x, cfg.SUB_RADIUS, cfg.ARENA_W - cfg.SUB_RADIUS);
      const my = clamp(me.y, cfg.SUB_RADIUS, cfg.ARENA_H - cfg.SUB_RADIUS);
      if (mx !== me.x || my !== me.y) { me.x = mx; me.y = my; me.speed = 0; } // hit the wall
      const v = enemyVel(t);
      enemy.x += v.x * DT;
      enemy.y += v.y * DT;
      for (const f of fish) { f.x += Math.cos(f.h) * cfg.FISH_SPEED * 0.3 * DT; f.y += Math.sin(f.h) * cfg.FISH_SPEED * 0.3 * DT; }
      me.cdPing = Math.max(0, me.cdPing - DT);
      me.cdTorp = Math.max(0, me.cdTorp - DT);

      if (myPings.some((p) => Math.abs(p - t) < 1e-6)) { emitPing(t); me.cdPing = cfg.PING_COOLDOWN; }
      if (enemyPings.some((p) => Math.abs(p - t) < 1e-6)) enemyPing(t);
      if (Math.abs(t - myFire) < 1e-6) {
        me.cdTorp = cfg.TORP_COOLDOWN;
        torp = { id: "t1", kind: "torpedo", x: me.x + Math.cos(me.h) * 12, y: me.y + Math.sin(me.h) * 12, h: me.h, life: cfg.TORP_RANGE / cfg.TORP_SPEED };
      }
      if (torp) {
        torp.x += Math.cos(torp.h) * cfg.TORP_SPEED * DT;
        torp.y += Math.sin(torp.h) * cfg.TORP_SPEED * DT;
        torp.life -= DT;
        if (torp.life <= 0) torp = null;
      }
    }

    const due = scheduled.filter((e) => e.at <= t + 1e-9 && e.at > t - DT + 1e-9);
    const visible = [...rocks, ...fish, ...(torp ? [torp] : []), { id: "enemy", kind: "sub", ...enemy }]
      .filter((e) => {
        if (e.r) return dist(me, e) - e.r <= cfg.VIEW_LAMP_RANGE && lit(me, { x: e.x, y: e.y }) || dist(me, e) - e.r <= cfg.VIEW_AMBIENT;
        return lit(me, e);
      })
      .map((e) => ({ id: e.id, kind: e.kind, x: r3(e.x), y: r3(e.y), h: r3(e.h ?? 0) }));

    frames.push({
      at: t,
      msg: state({
        you: me, round: rd, visible,
        echoes: due.filter((e) => e.kind === "echo").map((e) => e.data),
        heard: due.filter((e) => e.kind === "heard").map((e) => e.data),
      }),
    });
  }
  frames.push({
    at: 55,
    msg: {
      t: "result", winner: null,
      truth: {
        subs: [{ x: r3(me.x), y: r3(me.y), h: r3(me.h) }, { x: r3(enemy.x), y: r3(enemy.y), h: r3(enemy.h) }],
        torpedoes: [],
        pings: [...myPings.map((at) => ({ owner: 0, at })), ...enemyPings.map((at) => ({ owner: 1, at }))],
      },
    },
  });
  frames.sort((a, b) => a.at - b.at);
  write("script.duel.json", frames);
}

// ---------------------------------------------------------------------------
// full.sample.json: spectator message.
write("full.sample.json", {
  t: "full",
  subs: [{ x: 200, y: 400, h: 0 }, { x: 980, y: 390, h: Math.PI }],
  torpedoes: [{ x: 420, y: 398, h: 0.02, owner: 0 }],
  fish: [{ x: 300, y: 470, h: 0.3 }, { x: 305, y: 476, h: 0.3 }],
  rocks: [{ id: "r1", kind: "rock", x: 330, y: 330, r: 30 }, { id: "w1", kind: "wreck", x: 600, y: 200, r: 60 }],
  rings: [{ x: 200, y: 400, t0: 41.2, owner: 0 }],
  echoesHeard: [{ player: 0, x: 1010, y: 392, age: 2.4 }],
  round: round({ timeLeft: 80 }),
});

// result.sample.json: end-of-round reveal.
write("result.sample.json", {
  t: "result",
  winner: 0,
  truth: {
    subs: [{ x: 640, y: 380, h: 0.1 }, { x: 700, y: 390, h: 3.0 }],
    torpedoes: [{ owner: 0, path: [{ x: 560, y: 372 }, { x: 700, y: 390 }] }],
    pings: [{ owner: 0, at: 12.0, x: 300, y: 400 }, { owner: 1, at: 20.5, x: 900, y: 410 }],
  },
});
