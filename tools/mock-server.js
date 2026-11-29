#!/usr/bin/env node
// Part B mock server (PARTS B.2). Lets the client be built and tested without Part A.
//
//   node tools/mock-server.js --script fixtures/script.duel.json [--speed 4] [--loop] [--port 3000]
//   node tools/mock-server.js --free [--speed 1] [--port 3000]
//
// Serves client/, shared/ and fixtures/ with the same URL layout as the real server
// (shared/node/static.js) and a WebSocket at /?room=ID&role=player|spectator.
//
//   --script  replays [{at, msg}] to each player connection with the right timing
//             (restarted per connection), and logs the player's inputs.
//   --free    a small local world instead: your sub integrates turn/thrust, scripted
//             rocks and fish sit around you, an AI enemy wanders and pings, and pings,
//             echoes, hearing, torpedoes, rounds and shrink behave roughly like the
//             real game. A second player connection takes over the enemy sub.
//             NOT the real simulation: Part A's server is the authority.
// Spectators get `full` messages (free mode: real truth; script mode: the sample).

import http from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { createStaticHandler, REPO_ROOT } from "../shared/node/static.js";
import { CONFIG } from "../shared/config.js";
import { validateClientMsg, parseConnectQuery } from "../shared/protocol.js";
import { wrapAngle, relAngle, bearing, dist, clamp, fromAngle, rayRectInside, rayCircle, segmentCircle } from "../shared/math.js";

const r3 = (v) => Math.round(v * 1000) / 1000;

export function parseArgs(argv) {
  const o = { script: null, speed: 1, loop: false, free: false, port: Number(process.env.PORT) || CONFIG.PORT, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--script") o.script = argv[++i];
    else if (a === "--speed") o.speed = Number(argv[++i]) || 1;
    else if (a === "--loop") o.loop = true;
    else if (a === "--free") o.free = true;
    else if (a === "--port") o.port = Number(argv[++i]);
    else if (a === "--quiet") o.quiet = true;
  }
  if (!o.free && !o.script) o.script = "fixtures/script.duel.json";
  return o;
}

export function loadScript(path) {
  const frames = JSON.parse(readFileSync(resolve(REPO_ROOT, path), "utf8"));
  return frames.slice().sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------------------
// Script replay: one timeline per connection.

export function createReplayer(frames, { speed = 1, loop = false, send, now = () => performance.now() }) {
  let i = 0;
  let start = now();
  let timer = null;
  let stopped = false;
  const end = frames.length ? frames[frames.length - 1].at : 0;
  function step() {
    timer = null;
    if (stopped) return;
    const t = ((now() - start) / 1000) * speed;
    while (i < frames.length && frames[i].at <= t + 1e-9) send(frames[i++].msg);
    if (i >= frames.length) {
      if (!loop) return;
      i = 0;
      start = now() + 100 / speed; // small gap between loops
      if (end <= 0) return;
    }
    const due = start + (frames[i].at / speed) * 1000;
    timer = setTimeout(step, Math.max(0, due - now()));
  }
  step();
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

// ---------------------------------------------------------------------------
// Free mode: a small deterministic world.

const ROUND_TIME = 120;
const SPAWNS = [
  { x: 150, y: 400, h: 0 },
  { x: 1050, y: 400, h: Math.PI },
];

export function createFreeWorld(cfg = CONFIG) {
  const W = cfg.ARENA_W;
  const H = cfg.ARENA_H;
  const DT = 1 / cfg.TICK_HZ;
  // Mirrored layout. r1 sits dead ahead of spawn 0 so the crosshair / torpedo line can be checked.
  const rocks = [
    { id: "r1", kind: "rock", x: 300, y: 400, r: 22 },
    { id: "r2", kind: "rock", x: 420, y: 230, r: 40 },
    { id: "r3", kind: "rock", x: 430, y: 590, r: 34 },
    { id: "r4", kind: "rock", x: 220, y: 150, r: 28 },
    { id: "r5", kind: "rock", x: W - 300, y: 400, r: 22 },
    { id: "r6", kind: "rock", x: W - 420, y: 230, r: 40 },
    { id: "r7", kind: "rock", x: W - 430, y: 590, r: 34 },
    { id: "r8", kind: "rock", x: W - 220, y: 150, r: 28 },
    { id: "w1", kind: "wreck", x: 600, y: 400, r: 55 },
  ];
  const schools = [
    { cx: 230, cy: 300, rx: 50, ry: 30, period: 16, n: 8 },
    { cx: W - 230, cy: 520, rx: 60, ry: 35, period: 20, n: 8 },
    { cx: 600, cy: 180, rx: 90, ry: 30, period: 24, n: 6 },
  ];
  const fish = [];
  schools.forEach((s, si) => {
    for (let k = 0; k < s.n; k++) fish.push({ id: `f${si}-${k}`, kind: "fish", school: s, k, x: 0, y: 0, h: 0, vx: 0, vy: 0 });
  });

  const w = {
    t: 0,
    phase: "countdown",
    phaseT: 0,
    n: 1,
    scores: [0, 0],
    bounds: { x0: 0, y0: 0, x1: W, y1: H },
    shrink: 0,
    subs: [],
    torps: [],
    pending: [],
    out: [[], []], // per-player extra messages (result)
    due: [{ echoes: [], heard: [] }, { echoes: [], heard: [] }],
    rings: [],
    pings: [],
    torpLog: [],
    echoesHeard: [],
    winner: null,
    controlled: [false, false],
    nextTorpId: 1,
  };

  function resetSubs() {
    w.subs = SPAWNS.map((s) => ({ ...s, speed: 0, vx: 0, vy: 0, hp: 1, cdPing: 0, cdTorp: 0, input: { turn: 0, thrust: 0 }, aiPingAt: 6 }));
    w.torps = [];
    w.pending = [];
    w.rings = [];
    w.pings = [];
    w.torpLog = [];
    w.echoesHeard = [];
    w.bounds = { x0: 0, y0: 0, x1: W, y1: H };
    w.shrink = 0;
    w.winner = null;
  }
  resetSubs();

  function moveFish() {
    for (const f of fish) {
      const s = f.school;
      const a = (w.t / s.period) * Math.PI * 2 + f.k * 0.35;
      const ox = Math.cos(f.k * 2.4) * 14;
      const oy = Math.sin(f.k * 1.7) * 10;
      const nx = s.cx + Math.cos(a) * s.rx + ox;
      const ny = s.cy + Math.sin(a) * s.ry + oy;
      f.vx = (nx - f.x) / DT;
      f.vy = (ny - f.y) / DT;
      if (w.t === 0 || Math.hypot(f.vx, f.vy) > 200) f.vx = f.vy = 0;
      f.x = nx;
      f.y = ny;
      f.h = Math.atan2(Math.cos(a) * s.ry, -Math.sin(a) * s.rx);
    }
  }

  function schedule(at, to, kind, data) {
    w.pending.push({ at, to, kind, data });
  }

  function hear(to, kind, from, vel, power) {
    const L = w.subs[to];
    const d = Math.max(1, dist(from, L));
    const strength = power * Math.exp(-cfg.ALPHA * d);
    if (strength < cfg.HEARD_THRESHOLD) return;
    const ux = (L.x - from.x) / d;
    const uy = (L.y - from.y) / d;
    const vs = vel.x * ux + vel.y * uy;
    const pitch = clamp(cfg.C / (cfg.C - vs), cfg.DOPPLER_CLAMP[0], cfg.DOPPLER_CLAMP[1]);
    schedule(w.t + d / cfg.C, to, "heard", { kind, from: { x: from.x, y: from.y }, strength: r3(strength), pitch: r3(pitch) });
  }

  function blocked(a, b, except) {
    for (const rk of rocks) if (rk !== except && segmentCircle(a, b, rk) !== null) return true;
    return false;
  }

  function ping(i) {
    const me = w.subs[i];
    if (w.phase !== "play" || me.cdPing > 0 || me.hp <= 0) return;
    me.cdPing = cfg.PING_COOLDOWN;
    w.rings.push({ x: r3(me.x), y: r3(me.y), t0: r3(w.t), owner: i });
    w.pings.push({ owner: i, at: r3(w.t), x: r3(me.x), y: r3(me.y) });
    // Terrain: rays against walls and rocks, pitch exactly 1.
    const rays = 72;
    for (let k = 0; k < rays; k++) {
      const d0 = fromAngle((k / rays) * Math.PI * 2);
      let d = rayRectInside(me, d0, w.bounds);
      let R = cfg.REFLECT.wall;
      for (const rk of rocks) {
        const hit = rayCircle(me, d0, rk);
        if (hit !== null && hit < d) {
          d = hit;
          R = cfg.REFLECT[rk.kind];
        }
      }
      const s = cfg.PING_POWER * R * Math.exp(-cfg.ALPHA * 2 * d);
      if (s >= cfg.ECHO_THRESHOLD) schedule(w.t + (2 * d) / cfg.C, i, "echo", { x: r3(me.x + d0.x * d), y: r3(me.y + d0.y * d), strength: r3(s), pitch: 1 });
    }
    // Moving reflectors: the other sub and fish.
    const targets = [{ e: w.subs[1 - i], R: cfg.REFLECT.sub, isSub: true }, ...fish.map((f) => ({ e: f, R: cfg.REFLECT.fish }))];
    for (const { e, R, isSub } of targets) {
      const d = dist(me, e);
      if (d < 1 || blocked(me, e)) continue;
      const s = cfg.PING_POWER * R * Math.exp(-cfg.ALPHA * 2 * d);
      if (s < cfg.ECHO_THRESHOLD) continue;
      const ux = (me.x - e.x) / d;
      const uy = (me.y - e.y) / d;
      const vr = e.vx * ux + e.vy * uy;
      const pitch = clamp((cfg.C + vr) / (cfg.C - vr), cfg.DOPPLER_CLAMP[0], cfg.DOPPLER_CLAMP[1]);
      schedule(w.t + (2 * d) / cfg.C, i, "echo", { x: r3(e.x), y: r3(e.y), strength: r3(s), pitch: r3(pitch), isSub, hitAt: w.t + d / cfg.C });
    }
    // The other sub hears the ping directly.
    hear(1 - i, "ping", me, { x: me.vx, y: me.vy }, cfg.PING_POWER);
  }

  function fire(i) {
    const me = w.subs[i];
    if (w.phase !== "play" || me.cdTorp > 0 || me.hp <= 0) return;
    me.cdTorp = cfg.TORP_COOLDOWN;
    const nose = cfg.SUB_RADIUS + 4;
    const t = { id: `t${w.nextTorpId++}`, owner: i, x: me.x + Math.cos(me.h) * nose, y: me.y + Math.sin(me.h) * nose, h: me.h, travelled: 0, noiseAt: w.t, path: [] };
    t.path.push({ x: r3(t.x), y: r3(t.y) });
    w.torps.push(t);
    w.torpLog.push(t);
    hear(1 - i, "launch", t, { x: 0, y: 0 }, cfg.PING_POWER);
  }

  function endRound(winner) {
    if (w.phase !== "play") return;
    w.phase = "over";
    w.phaseT = 0;
    w.winner = winner;
    if (winner !== null) w.scores[winner]++;
    const result = {
      t: "result",
      winner,
      truth: {
        subs: w.subs.map((s) => ({ x: r3(s.x), y: r3(s.y), h: r3(s.h) })),
        torpedoes: w.torpLog.map((t) => ({ owner: t.owner, path: [...t.path, { x: r3(t.x), y: r3(t.y) }] })),
        pings: w.pings.slice(),
      },
    };
    w.out[0].push(result);
    w.out[1].push(result);
    w.lastResult = result;
  }

  function ai(i) {
    const me = w.subs[i];
    const target = { x: 600 + Math.cos(w.t / 25) * 330, y: 400 + Math.sin(w.t / 25) * 250 };
    const rel = relAngle(target.x - me.x, target.y - me.y, me.h);
    me.input.turn = rel > 0.12 ? 1 : rel < -0.12 ? -1 : 0;
    me.input.thrust = me.speed < 14 ? 1 : 0;
    if (w.phase === "play" && w.phaseT >= me.aiPingAt) {
      me.aiPingAt = w.phaseT + 9;
      ping(i);
    }
  }

  function tickSubs() {
    for (let i = 0; i < 2; i++) {
      const s = w.subs[i];
      if (!w.controlled[i]) ai(i);
      if (w.phase === "play" && s.hp > 0) {
        if (s.input.thrust !== 0 || !(cfg.SUB_DRAG > 0)) {
          s.speed = clamp(s.speed + s.input.thrust * cfg.SUB_ACCEL * DT, -cfg.SUB_MAX_REVERSE, cfg.SUB_MAX_SPEED);
        } else {
          const dv = cfg.SUB_DRAG * DT; // released: coast to a stop, like the real server
          s.speed = Math.abs(s.speed) <= dv ? 0 : s.speed - Math.sign(s.speed) * dv;
        }
        s.h = wrapAngle(s.h + s.input.turn * cfg.SUB_TURN_RATE * DT);
      }
      const ox = s.x;
      const oy = s.y;
      if (w.phase === "play") {
        s.x += Math.cos(s.h) * s.speed * DT;
        s.y += Math.sin(s.h) * s.speed * DT;
      }
      const b = w.bounds;
      const m = cfg.SUB_RADIUS;
      const cx = clamp(s.x, b.x0 + m, b.x1 - m);
      const cy = clamp(s.y, b.y0 + m, b.y1 - m);
      if (cx !== s.x || cy !== s.y) {
        s.x = cx;
        s.y = cy;
        s.speed = 0;
      }
      for (const rk of rocks) {
        const d = dist(s, rk);
        const min = rk.r + cfg.SUB_RADIUS;
        if (d < min) {
          const k = d > 1e-6 ? min / d : 1;
          s.x = rk.x + (s.x - rk.x) * k;
          s.y = rk.y + (s.y - rk.y) * k + (d > 1e-6 ? 0 : min);
          if (Math.abs(s.speed) > 2) hear(1 - i, "collision", s, { x: 0, y: 0 }, cfg.PING_POWER);
          s.speed = 0;
        }
      }
      s.vx = (s.x - ox) / DT;
      s.vy = (s.y - oy) / DT;
      s.cdPing = Math.max(0, s.cdPing - DT);
      s.cdTorp = Math.max(0, s.cdTorp - DT);
    }
  }

  function tickTorps() {
    for (const t of w.torps) {
      const step = cfg.TORP_SPEED * DT;
      const a = { x: t.x, y: t.y };
      t.x += Math.cos(t.h) * step;
      t.y += Math.sin(t.h) * step;
      t.travelled += step;
      if (w.t - t.noiseAt >= cfg.TORP_NOISE_INTERVAL - 1e-9) {
        t.noiseAt = w.t;
        t.path.push({ x: r3(t.x), y: r3(t.y) });
        hear(1 - t.owner, "torpedo", t, { x: Math.cos(t.h) * cfg.TORP_SPEED, y: Math.sin(t.h) * cfg.TORP_SPEED }, cfg.PING_POWER * 0.8);
      }
      if (t.travelled >= cfg.TORP_RANGE) t.dead = true;
      for (const rk of rocks) {
        if (segmentCircle(a, t, rk) !== null) {
          t.dead = true;
          hear(1 - t.owner, "collision", t, { x: 0, y: 0 }, cfg.PING_POWER);
          hear(t.owner, "collision", t, { x: 0, y: 0 }, cfg.PING_POWER);
        }
      }
      if (t.dead || t.travelled < cfg.TORP_ARM_DIST) continue;
      for (let j = 0; j < 2; j++) {
        if (j === t.owner) continue; // a torpedo never hits its own launcher (like the real server)
        const s = w.subs[j];
        if (s.hp > 0 && dist(s, t) <= cfg.TORP_BLAST) {
          s.hp = 0;
          t.dead = true;
          endRound(1 - j);
        }
      }
    }
    w.torps = w.torps.filter((t) => !t.dead);
  }

  function tickRound() {
    w.phaseT += DT;
    if (w.phase === "countdown" && w.phaseT >= cfg.COUNTDOWN) {
      w.phase = "play";
      w.phaseT = 0;
    } else if (w.phase === "play") {
      if (w.phaseT > cfg.SHRINK_START) {
        const max = Math.min((W - cfg.SHRINK_MIN_W) / 2, (H - cfg.SHRINK_MIN_H) / 2);
        w.shrink = Math.min(max, (w.phaseT - cfg.SHRINK_START) * cfg.SHRINK_RATE);
        w.bounds = { x0: w.shrink, y0: w.shrink, x1: W - w.shrink, y1: H - w.shrink };
      }
      if (w.phaseT >= ROUND_TIME) endRound(null);
    } else if (w.phase === "over" && w.phaseT >= cfg.OVER_TIME) {
      if (Math.max(...w.scores) >= cfg.ROUNDS_TO_WIN) {
        w.scores = [0, 0];
        w.n = 1;
      } else w.n++;
      resetSubs();
      w.phase = "countdown";
      w.phaseT = 0;
    }
  }

  function deliver() {
    w.due = [{ echoes: [], heard: [] }, { echoes: [], heard: [] }];
    const keep = [];
    for (const p of w.pending) {
      if (p.at > w.t + 1e-9) {
        keep.push(p);
        continue;
      }
      const box = w.due[p.to];
      if (p.kind === "echo") {
        const { isSub, hitAt, ...e } = p.data;
        box.echoes.push(e);
        if (isSub) w.echoesHeard.push({ player: p.to, x: e.x, y: e.y, hitAt });
      } else {
        const { from, ...h } = p.data;
        box.heard.push({ ...h, bearing: r3(bearing(w.subs[p.to], from)) });
      }
    }
    w.pending = keep;
    w.echoesHeard = w.echoesHeard.filter((e) => w.t - e.hitAt <= 6);
    w.rings = w.rings.filter((r) => w.t - r.t0 <= 4);
  }

  function lit(you, e) {
    const d = Math.max(0, dist(you, e) - (e.r ?? 0));
    if (d <= cfg.VIEW_AMBIENT) return true;
    if (d > cfg.VIEW_LAMP_RANGE) return false;
    if (Math.abs(relAngle(e.x - you.x, e.y - you.y, you.h)) <= cfg.VIEW_FOV / 2) return true;
    // A big rock whose edge pokes into the cone.
    return !!e.r && Math.abs(relAngle(e.x - you.x, e.y - you.y, you.h)) <= cfg.VIEW_FOV / 2 + Math.asin(Math.min(1, e.r / Math.max(e.r, dist(you, e))));
  }

  function round() {
    return { n: w.n, scores: w.scores.slice(), phase: w.phase, timeLeft: r3(w.phase === "play" ? ROUND_TIME - w.phaseT : w.phase === "over" ? 0 : ROUND_TIME), shrink: r3(w.shrink), bounds: { ...w.bounds } };
  }

  return {
    get t() {
      return w.t;
    },
    get phase() {
      return w.phase;
    },
    subs: () => w.subs,
    rocks,
    setControlled(i, on) {
      w.controlled[i] = on;
      if (!on) w.subs[i].input = { turn: 0, thrust: 0 };
    },
    input(i, msg) {
      if (msg.t === "input") w.subs[i].input = { turn: clamp(Math.round(msg.turn) || 0, -1, 1), thrust: clamp(Math.round(msg.thrust) || 0, -1, 1) };
      else if (msg.t === "ping") ping(i);
      else if (msg.t === "fire") fire(i);
    },
    tick() {
      w.t += DT;
      tickRound();
      moveFish();
      tickSubs();
      tickTorps();
      deliver();
    },
    /** Messages for player i this tick: the state, plus any result. */
    messagesFor(i) {
      const me = w.subs[i];
      const other = w.subs[1 - i];
      const visible = [];
      for (const rk of rocks) if (lit(me, rk)) visible.push({ id: rk.id, kind: rk.kind, x: rk.x, y: rk.y, h: 0 });
      for (const f of fish) if (lit(me, f)) visible.push({ id: f.id, kind: "fish", x: r3(f.x), y: r3(f.y), h: r3(f.h) });
      for (const t of w.torps) if (lit(me, t)) visible.push({ id: t.id, kind: "torpedo", x: r3(t.x), y: r3(t.y), h: r3(t.h) });
      if (lit(me, other)) visible.push({ id: "sub", kind: "sub", x: r3(other.x), y: r3(other.y), h: r3(other.h) });
      const state = {
        t: "state",
        you: { x: r3(me.x), y: r3(me.y), h: r3(me.h), speed: r3(me.speed), hp: me.hp, cdPing: r3(me.cdPing), cdTorp: r3(me.cdTorp) },
        round: round(),
        visible,
        echoes: w.due[i].echoes,
        heard: w.due[i].heard,
      };
      const extra = w.out[i];
      w.out[i] = [];
      return [state, ...extra];
    },
    fullMessage() {
      return {
        t: "full",
        time: r3(w.t),
        subs: w.subs.map((s) => ({ x: r3(s.x), y: r3(s.y), h: r3(s.h) })),
        torpedoes: w.torps.map((t) => ({ x: r3(t.x), y: r3(t.y), h: r3(t.h), owner: t.owner })),
        fish: fish.map((f) => ({ x: r3(f.x), y: r3(f.y), h: r3(f.h) })),
        rocks: rocks.map((r) => ({ id: r.id, kind: r.kind, x: r.x, y: r.y, r: r.r })),
        rings: w.rings.slice(),
        echoesHeard: w.echoesHeard.map((e) => ({ player: e.player, x: e.x, y: e.y, age: r3(w.t - e.hitAt) })),
        round: round(),
      };
    },
    get lastResult() {
      return w.lastResult ?? null;
    },
  };
}

// ---------------------------------------------------------------------------
// Server

export async function startMockServer(opts = {}) {
  const o = { ...parseArgs([]), ...opts };
  const log = o.quiet ? () => {} : (...a) => console.log(...a);
  const serve = createStaticHandler();
  const server = http.createServer(async (req, res) => {
    if (!(await serve(req, res))) {
      res.writeHead(404);
      res.end("not found");
    }
  });
  const wss = new WebSocketServer({ server });
  const frames = o.free ? null : loadScript(o.script);
  const fullSample = JSON.parse(readFileSync(resolve(REPO_ROOT, "fixtures/full.sample.json"), "utf8"));
  const world = o.free ? createFreeWorld() : null;
  const players = [null, null];
  const spectators = new Set();
  const timers = [];

  const sendTo = (ws, msg) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  };

  wss.on("connection", (ws, req) => {
    const { room, role } = parseConnectQuery(new URL(req.url, "http://x").search);
    if (role === "spectator") {
      spectators.add(ws);
      log(`[mock] spectator joined room ${room}`);
      ws.on("close", () => spectators.delete(ws));
      return;
    }
    let idx = players.indexOf(null);
    if (idx < 0) {
      // Both seats taken: replay mode gives everyone their own timeline anyway.
      if (o.free) {
        ws.close(1013, "room full");
        return;
      }
      idx = 0;
    } else players[idx] = ws;
    log(`[mock] player ${idx} joined room ${room}`);

    let replay = null;
    if (o.free) world.setControlled(idx, true);
    else replay = createReplayer(frames, { speed: o.speed, loop: o.loop, send: (m) => sendTo(ws, m) });

    let lastInput = "";
    ws.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(String(data));
      } catch {
        log(`[mock] p${idx} sent bad JSON`);
        return;
      }
      const errs = validateClientMsg(msg);
      if (errs.length) {
        log(`[mock] p${idx} invalid message ${JSON.stringify(msg)}: ${errs.join("; ")}`);
        return;
      }
      if (msg.t === "input") {
        const key = `${msg.turn},${msg.thrust}`;
        if (key !== lastInput) log(`[mock] p${idx} input turn=${msg.turn} thrust=${msg.thrust}`);
        lastInput = key;
      } else log(`[mock] p${idx} ${msg.t}`);
      if (o.free) world.input(idx, msg);
    });
    ws.on("close", () => {
      replay?.stop();
      if (players[idx] === ws) players[idx] = null;
      if (o.free) world.setControlled(idx, false);
      log(`[mock] player ${idx} left`);
    });
  });

  if (o.free) {
    const tickMs = 1000 / (CONFIG.TICK_HZ * o.speed);
    timers.push(
      setInterval(() => {
        world.tick();
        for (let i = 0; i < 2; i++) {
          const msgs = world.messagesFor(i);
          if (players[i]) for (const m of msgs) sendTo(players[i], m);
        }
        if (spectators.size) {
          const full = world.fullMessage();
          for (const s of spectators) sendTo(s, full);
        }
      }, tickMs),
    );
  } else {
    timers.push(
      setInterval(() => {
        for (const s of spectators) sendTo(s, fullSample);
      }, 100),
    );
  }

  await new Promise((r) => server.listen(o.port, r));
  const port = server.address().port;
  log(`[mock] ${o.free ? "free mode" : `replaying ${o.script} at x${o.speed}${o.loop ? ", looping" : ""}`}`);
  log(`[mock] player:    http://localhost:${port}/?room=duel`);
  log(`[mock] spectator: http://localhost:${port}/spectate.html?room=duel`);
  log(`[mock] view test: http://localhost:${port}/test/view-test.html`);
  return {
    port,
    world,
    async close() {
      timers.forEach(clearInterval);
      for (const c of wss.clients) c.terminate();
      await new Promise((r) => wss.close(r));
      await new Promise((r) => server.close(r));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startMockServer(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
