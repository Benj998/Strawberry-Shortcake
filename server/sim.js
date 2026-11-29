// SONAR authoritative simulation (PLAN 5, PARTS A).
//
// Pure and deterministic: no Date.now(), no timers, no sockets. Time only moves
// through tick(), which advances exactly 1 / TICK_HZ seconds.
//
// Up to MAX_PLAYERS seats play a free-for-all: the last sub alive wins the round,
// first to ROUNDS_TO_WIN round wins takes the match. Between matches the room is
// in the lobby (phase "wait"): a match starts once at least MIN_PLAYERS seated
// players are connected and every one of them is ready.
//
//   const sim = createSim({ seed: 1, config });
//   sim.setConnected(0, true); sim.setConnected(1, true);
//   sim.setReady(0, true); sim.setReady(1, true);   // lobby -> countdown
//   sim.setInput(0, { turn: 1, thrust: 1 }); sim.ping(0); sim.fire(0);
//   sim.tick();
//   sim.messagesFor(0)   // drains a seat's outgoing messages (lobby, state, result)
//   sim.snapshot()       // spectator `full` message (whole truth)

import { CONFIG, withOverrides } from "../shared/config.js";
import { clamp, dist, fromAngle, rng, relAngle, wrapAngle, TAU } from "../shared/math.js";
import { createRegistry, makeAngler, makeFish, makeReflector, updateSchools } from "./entities.js";
import { castRay, fullBounds, generateMap, lineBlocked } from "./world.js";

// Server-local tunables (not part of the shared contract).
export const ROUND_TIME = 150; // s of play before a draw. Shrink reaches its minimum at ~140 s.
const LAUNCH_POWER = 1.0;
const TORP_NOISE_POWER = 0.6;
const COLLISION_POWER = 0.8;
const COLLISION_MIN_IMPACT = 3; // u/s: gentler touches make no sound
const CONTACT_SLOP = 2; // units: still "touching" this far out, so resting contact never re-triggers
const LOBBY_EVERY = 6; // ticks between lobby messages (5 Hz), plus one on every change
const ANGLERS = [1, 2]; // angler fish per round
const NAME_MAX = 16; // characters in a player name
const RING_KEEP = 5; // s a ping ring stays in the spectator stream
const ECHO_HEARD_KEEP = 5; // s an enemy echo stays in the spectator stream
const PATH_STEP = 0.25; // s between recorded torpedo path points
const OUTBOX_MAX = 600; // messages kept per player if nobody drains them
const EPS = 1e-9;

// --- Min-heap of events by deliverAt (ties by insertion order) ---
function createQueue() {
  const a = [];
  let seq = 0;
  const less = (i, j) => a[i].deliverAt < a[j].deliverAt || (a[i].deliverAt === a[j].deliverAt && a[i].seq < a[j].seq);
  const swap = (i, j) => ([a[i], a[j]] = [a[j], a[i]]);
  return {
    get size() {
      return a.length;
    },
    push(ev) {
      ev.seq = seq++;
      a.push(ev);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!less(i, p)) break;
        swap(i, p);
        i = p;
      }
    },
    peek() {
      return a[0];
    },
    pop() {
      const top = a[0];
      const last = a.pop();
      if (a.length > 0) {
        a[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < a.length && less(l, m)) m = l;
          if (r < a.length && less(r, m)) m = r;
          if (m === i) break;
          swap(i, m);
          i = m;
        }
      }
      return top;
    },
    clear() {
      a.length = 0;
    },
  };
}

const toUnit = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);

/** Turns any value into -1, 0 or 1 (non-numbers become 0). */
export function clampAxis(v) {
  const n = Number(v);
  return Number.isFinite(n) ? toUnit(n) : 0;
}

/**
 * Applies one parsed client message to the sim. Anything malformed or unknown
 * (including the reserved {t:"decoy"}) is ignored. Returns true if it was used.
 */
export function applyClientMsg(sim, i, m) {
  if (m === null || typeof m !== "object" || Array.isArray(m)) return false;
  if (m.t === "input") {
    sim.setInput(i, m);
    return true;
  }
  if (m.t === "ping") return sim.ping(i);
  if (m.t === "fire") return sim.fire(i);
  if (m.t === "ready") return sim.setReady(i, m.ready === true);
  if (m.t === "name") return sim.setName(i, m.name);
  return false;
}

export function createSim({ seed = 1, config = CONFIG, connected = [] } = {}) {
  let cfg = config;
  const baseCfg = config;
  const dt = 1 / cfg.TICK_HZ;
  const N = cfg.MAX_PLAYERS ?? 2; // seats, fixed at creation
  let tickN = 0;
  let time = 0;
  const rand = rng((seed ^ 0x5eed) >>> 0);

  const registry = createRegistry();
  const events = createQueue();
  const outbox = Array.from({ length: N }, () => []);
  const pending = Array.from({ length: N }, () => ({ echoes: [], heard: [] }));
  // offSince is set only by a real disconnect, so a never-connected seat never forfeits.
  // ready: clicked Ready in the lobby. inMatch: has a sub in the current match.
  // name: what the player calls themselves ("" until they set one).
  const seats = Array.from({ length: N }, (_, i) => ({ on: !!connected[i], offSince: null, ready: false, inMatch: false, name: "" }));
  // Matches won, by player name, for as long as this room lives (not saved anywhere).
  const matchWins = new Map();
  const displayName = (i) => seats[i].name || `P${i + 1}`;
  let lobbyDirty = true;

  const makeSub = (i) => ({
    id: `s${i}`,
    kind: "sub",
    player: i,
    x: 0,
    y: 0,
    h: 0,
    speed: 0,
    vx: 0,
    vy: 0,
    hp: 1,
    turn: 0,
    thrust: 0,
    cdPing: 0,
    cdTorp: 0,
    contacts: new Set(), // what this sub is touching (rock ids, other sub ids)
    R: cfg.REFLECT.sub,
    radius: cfg.SUB_RADIUS,
    absorbsTorpedo: false,
    visibleAs: "sub",
    alive: true,
    update() {},
  });
  const subs = Array.from({ length: N }, (_, i) => makeSub(i));
  /** Subs taking part in the current match (dead ones included). */
  const inMatch = () => subs.filter((s) => seats[s.player].inMatch);
  /** A seat that really disconnected (a never-connected seat, e.g. in tests, is not "gone"). */
  const gone = (i) => !seats[i].on && seats[i].offSince !== null;

  let rocks = [];
  let schools = [];
  let torps = [];
  let torpN = 0;
  let bounds = fullBounds(cfg);
  let pingLog = [];
  let torpLog = [];
  let rings = [];
  let echoesHeard = [];
  let reflections = []; // {x, y, t0, owner, kind}: a ping hitting a reflector (spectator rings)
  let replay = null; // this round's recording, see recordFrame
  let overrides = {}; // live config changes, echoed to clients as `config`
  let configDirty = false;
  const round = { n: 1, scores: new Array(N).fill(0), phase: "wait", phaseStart: 0, playStart: 0, matchOver: false };
  let lastResult = null;

  // ------------------------------------------------------------------ setup

  function placeSub(s, p) {
    s.x = p.x;
    s.y = p.y;
    s.h = wrapAngle(p.h ?? 0);
    s.speed = p.speed ?? 0;
    s.vx = Math.cos(s.h) * s.speed;
    s.vy = Math.sin(s.h) * s.speed;
    s.hp = 1;
    s.cdPing = 0;
    s.cdTorp = 0;
    s.alive = true;
    s.contacts.clear();
  }

  function resetDynamic() {
    registry.clear();
    for (const s of inMatch()) registry.add(s);
    torps = [];
    events.clear();
    for (const p of pending) {
      p.echoes.length = 0;
      p.heard.length = 0;
    }
    pingLog = [];
    torpLog = [];
    rings = [];
    echoesHeard = [];
    reflections = [];
    replay = { fps: cfg.REPLAY_FPS, frames: [], rings: [], reflections: [] };
    bounds = fullBounds(cfg);
  }

  function setupRound() {
    const map = generateMap((seed + round.n - 1) >>> 0, cfg);
    resetDynamic();
    rocks = map.rocks;
    // A duel uses the two facing spawns; 3-4 players use all four. The order
    // rotates each round so nobody keeps the same corner.
    const players = inMatch();
    const spots = players.length <= 2 ? [0, 1] : [0, 1, 2, 3];
    players.forEach((s, k) => placeSub(s, map.spawns[spots[(k + round.n - 1) % spots.length]]));
    schools = map.schools.map((s) => ({ cx: s.x, cy: s.y, h: s.h }));
    map.schools.forEach((s, k) => {
      for (let j = 0; j < s.n; j++) {
        const a = rand() * TAU;
        const r = rand() * 20;
        registry.add(
          makeFish(cfg, {
            x: s.x + Math.cos(a) * r,
            y: s.y + Math.sin(a) * r,
            h: s.h + (rand() - 0.5) * 0.5,
            school: schools[k],
            rand,
          }),
        );
      }
    });
    // The occasional angler fish, away from rocks and spawns.
    const anglers = ANGLERS[0] + Math.floor(rand() * (ANGLERS[1] - ANGLERS[0] + 1));
    for (let k = 0; k < anglers; k++) {
      for (let tries = 0; tries < 50; tries++) {
        const p = { x: 100 + rand() * (cfg.ARENA_W - 200), y: 100 + rand() * (cfg.ARENA_H - 200) };
        if (rocks.some((r) => dist(r, p) < r.r + 30) || map.spawns.some((s) => dist(s, p) < 150)) continue;
        registry.add(makeAngler(cfg, { ...p, h: rand() * TAU - Math.PI, rand }));
        break;
      }
    }
  }

  function setPhase(p) {
    round.phase = p;
    round.phaseStart = time;
    if (p === "play") round.playStart = time;
    lobbyDirty = true;
  }

  function startCountdown() {
    setupRound();
    setPhase("countdown");
  }

  function resetMatch() {
    round.n = 1;
    round.scores = new Array(N).fill(0);
    round.matchOver = false;
    round.credited = false;
  }

  /** The match is over: one more match win for whoever won it (once). */
  function creditMatch(winner) {
    if (round.credited) return;
    round.credited = true;
    if (winner === null || winner === undefined) return;
    const key = displayName(winner);
    matchWins.set(key, (matchWins.get(key) ?? 0) + 1);
    lobbyDirty = true;
  }

  let recentSunk = []; // {victim, killer, at}: for the spectator stream (a few seconds)

  /**
   * A sunk sub is gone for everyone else: no echo, no sighting, no collisions.
   * Everyone in the room is told who sank whom (killer null: they left).
   */
  function sink(s, killer = null) {
    s.hp = 0;
    s.speed = s.vx = s.vy = 0;
    registry.remove(s);
    const news = { t: "sunk", victim: s.player, killer };
    seats.forEach((st, i) => st.on && push(i, news));
    recentSunk.push({ victim: s.player, killer, at: time });
  }

  /** Lobby -> match: everyone connected and ready plays. Ready flags reset for next time. */
  function startMatch() {
    for (const st of seats) {
      st.inMatch = st.on && st.ready;
      st.ready = false;
    }
    resetMatch();
    startCountdown();
  }

  /** Back to the lobby: nobody is in a match until everyone readies up again. */
  function toLobby() {
    for (const st of seats) {
      st.inMatch = false;
      st.ready = false;
    }
    resetMatch();
    resetDynamic();
    setPhase("wait");
  }

  // --------------------------------------------------------------- outgoing

  function push(i, msg) {
    const q = outbox[i];
    q.push(msg);
    if (q.length > OUTBOX_MAX) q.splice(0, q.length - OUTBOX_MAX);
  }

  function shrinkAmount() {
    return Math.max(bounds.x0, bounds.y0);
  }

  function roundInfo() {
    let timeLeft = ROUND_TIME;
    if (round.phase === "play") timeLeft = Math.max(0, ROUND_TIME - (time - round.playStart));
    else if (round.phase === "over") timeLeft = Math.max(0, ROUND_TIME - (round.phaseStart - round.playStart));
    return {
      n: round.n,
      scores: [...round.scores],
      phase: round.phase,
      timeLeft,
      shrink: shrinkAmount(),
      bounds: { ...bounds },
    };
  }

  /** Who is in the room. Sent to every seat (and spectators via snapshot). */
  function lobbyInfo(you) {
    return {
      t: "lobby",
      you,
      phase: round.phase === "wait" ? "lobby" : "match",
      players: seats
        .map((st, seat) => ({
          seat,
          name: displayName(seat),
          wins: matchWins.get(displayName(seat)) ?? 0, // matches won in this room so far
          ready: st.ready,
          inMatch: st.inMatch,
          connected: st.on,
        }))
        .filter((p) => p.connected || p.inMatch),
      min: cfg.MIN_PLAYERS ?? 2,
      max: N,
      scores: [...round.scores],
    };
  }

  function computeVisible(i) {
    const me = subs[i];
    const out = [];
    const half = cfg.VIEW_FOV / 2;
    const consider = (id, kind, x, y, h, radius, extra) => {
      const dx = x - me.x;
      const dy = y - me.y;
      const d = Math.hypot(dx, dy);
      const surface = Math.max(0, d - radius);
      let seen = surface <= cfg.VIEW_AMBIENT;
      if (!seen && surface <= cfg.VIEW_LAMP_RANGE) {
        // A big object is lit if any part of it is inside the cone.
        const widen = d > radius ? Math.asin(Math.min(1, radius / d)) : Math.PI;
        seen = Math.abs(relAngle(dx, dy, me.h)) <= half + widen;
      }
      if (seen) out.push({ id, kind, x, y, h, ...extra });
    };
    for (const r of rocks) consider(r.id, r.kind, r.x, r.y, 0, r.r, { r: r.r });
    for (const e of registry.all()) {
      if (e === me || !e.alive || !e.visibleAs) continue;
      // Extras: which seat a sub is (its colour), and an angler fish's variant.
      const extra = e.kind === "sub" ? { player: e.player } : e.variant ? { variant: e.variant } : undefined;
      consider(e.id, e.visibleAs, e.x, e.y, e.h, e.radius, extra);
    }
    for (const t of torps) {
      // Your own torpedo carries a running light: you can always see it fly.
      if (t.owner === i) out.push({ id: t.id, kind: "torpedo", x: t.x, y: t.y, h: t.h, mine: true });
      else consider(t.id, "torpedo", t.x, t.y, t.h, 2);
    }
    return out;
  }

  function buildState(i) {
    const s = subs[i];
    const p = pending[i];
    const msg = {
      t: "state",
      you: { x: s.x, y: s.y, h: s.h, speed: s.speed, hp: s.hp, cdPing: s.cdPing, cdTorp: s.cdTorp, seat: i },
      round: roundInfo(),
      visible: computeVisible(i),
      echoes: p.echoes,
      heard: p.heard,
    };
    p.echoes = [];
    p.heard = [];
    return msg;
  }

  // ----------------------------------------------------------------- sound

  const clampPitch = (p) => clamp(p, cfg.DOPPLER_CLAMP[0], cfg.DOPPLER_CLAMP[1]);

  /** Seats (other than `except`) that can hear things: everyone in the match. */
  const listeners = (except = -1) => inMatch().filter((s) => s.player !== except).map((s) => s.player);

  /**
   * Schedules a one-way sound from point `from` (emitter velocity `ve`) to player `to`.
   * Bearing is computed at delivery, from the listener's position at arrival.
   */
  function scheduleHeard(to, kind, from, power, ve = { x: 0, y: 0 }) {
    const L = subs[to];
    let t = dist(from, L) / cfg.C;
    const q = { x: L.x + L.vx * t, y: L.y + L.vy * t };
    const d = dist(from, q);
    t = d / cfg.C;
    const strength = power * Math.exp(-cfg.ALPHA * d);
    if (strength < cfg.HEARD_THRESHOLD) return;
    let pitch = 1;
    if (d > 0) {
      const vs = (ve.x * (q.x - from.x) + ve.y * (q.y - from.y)) / d; // emitter speed toward listener
      pitch = clampPitch(cfg.C / (cfg.C - vs));
    }
    events.push({
      deliverAt: time + t,
      to,
      type: "heard",
      payload: { kind, fx: from.x, fy: from.y, strength, pitch },
    });
  }

  function deliverEvents() {
    while (events.size > 0 && events.peek().deliverAt <= time + EPS) {
      const ev = events.pop();
      const p = pending[ev.to];
      if (ev.type === "echo") {
        p.echoes.push(ev.payload);
        if (ev.fromEnemy) echoesHeard.push({ player: ev.to, x: ev.payload.x, y: ev.payload.y, at: time });
      } else {
        const L = subs[ev.to];
        const { kind, fx, fy, strength, pitch } = ev.payload;
        p.heard.push({ kind, bearing: Math.atan2(fy - L.y, fx - L.x), strength, pitch });
      }
    }
  }

  // ------------------------------------------------------------------ ping

  /** Reflectivity, read live from cfg so the settings sliders apply mid-round. */
  const reflectR = (e) => (e.fixedR ? e.R : cfg.REFLECT[e.kind] ?? e.R);

  function ping(i) {
    if (round.phase !== "play" || !seats[i]?.inMatch) return false;
    const me = subs[i];
    if (me.hp <= 0 || me.cdPing > EPS) return false;
    me.cdPing = cfg.PING_COOLDOWN;
    const E = { x: me.x, y: me.y };
    const Ve = { x: me.vx, y: me.vy };
    const C = cfg.C;

    // Echoes from every registered reflector.
    for (const e of registry.all()) {
      if (e === me || !e.alive) continue;
      const P0 = { x: e.x, y: e.y };
      let t1 = dist(E, P0) / C;
      let P1 = { x: P0.x + e.vx * t1, y: P0.y + e.vy * t1 };
      t1 = dist(E, P1) / C;
      P1 = { x: P0.x + e.vx * t1, y: P0.y + e.vy * t1 };
      if (lineBlocked(E, P1, rocks)) continue;
      const dOut = dist(E, P1);
      let tBack = dist(P1, { x: E.x + Ve.x * t1, y: E.y + Ve.y * t1 }) / C;
      tBack = dist(P1, { x: E.x + Ve.x * (t1 + tBack), y: E.y + Ve.y * (t1 + tBack) }) / C;
      const dBack = tBack * C;
      // Reflection event for the spectator view: where and when the ping hit it.
      if (e.kind !== "fish" || reflectR(e) > 0) {
        reflections.push({ x: P1.x, y: P1.y, t0: time + t1, owner: i, kind: e.kind });
        if (e.kind !== "fish") {
          replay?.reflections.push({ x: r1(P1.x), y: r1(P1.y), t0: r1(time + t1 - round.playStart), owner: i, kind: e.kind });
        }
      }
      const strength = cfg.PING_POWER * reflectR(e) * Math.exp(-cfg.ALPHA * (dOut + dBack));
      if (strength < cfg.ECHO_THRESHOLD) continue;
      // Radial speed toward the emitter, along the line of sight at ping time
      // (so a target crossing at right angles gives pitch 1, PARTS A.3 test 14).
      let pitch = 1;
      const d0 = dist(E, P0);
      if (d0 > 0) {
        const vr = (e.vx * (E.x - P0.x) + e.vy * (E.y - P0.y)) / d0;
        pitch = clampPitch((C + vr) / (C - vr));
      }
      events.push({
        deliverAt: time + t1 + tBack,
        to: i,
        type: "echo",
        fromEnemy: e.kind === "sub",
        payload: { x: P1.x, y: P1.y, strength, pitch },
      });
    }

    // Terrain echoes, full 360 degrees.
    const n = cfg.TERRAIN_RAYS;
    const b = { ...bounds };
    for (let k = 0; k < n; k++) {
      const a = (k / n) * TAU;
      const hit = castRay(E, { x: Math.cos(a), y: Math.sin(a) }, rocks, b);
      const R = cfg.REFLECT[hit.kind] ?? cfg.REFLECT.wall;
      const strength = cfg.PING_POWER * R * Math.exp(-cfg.ALPHA * 2 * hit.d);
      if (strength < cfg.ECHO_THRESHOLD) continue;
      events.push({
        deliverAt: time + (2 * hit.d) / C,
        to: i,
        type: "echo",
        payload: { x: hit.x, y: hit.y, strength, pitch: 1 },
      });
    }

    // Direct sound to everyone else.
    for (const j of listeners(i)) scheduleHeard(j, "ping", E, cfg.PING_POWER, Ve);

    pingLog.push({ owner: i, at: time - round.playStart, x: E.x, y: E.y });
    rings.push({ x: E.x, y: E.y, t0: time, owner: i });
    replay?.rings.push({ x: r1(E.x), y: r1(E.y), t0: r1(time - round.playStart), owner: i });
    return true;
  }

  // ------------------------------------------------------------- torpedoes

  function fire(i) {
    if (round.phase !== "play" || !seats[i]?.inMatch) return false;
    const me = subs[i];
    if (me.hp <= 0 || me.cdTorp > EPS) return false;
    me.cdTorp = cfg.TORP_COOLDOWN;
    const nose = { x: me.x + Math.cos(me.h) * cfg.SUB_RADIUS, y: me.y + Math.sin(me.h) * cfg.SUB_RADIUS };
    const speed = torpedoSpeed();
    const v = fromAngle(me.h, speed);
    const path = [{ x: nose.x, y: nose.y }];
    const t = {
      id: `t${++torpN}`,
      owner: i,
      x: nose.x,
      y: nose.y,
      h: me.h,
      vx: v.x,
      vy: v.y,
      speed,
      traveled: 0,
      nextNoise: time + cfg.TORP_NOISE_INTERVAL,
      lastPathAt: time,
      path,
      alive: true,
    };
    torps.push(t);
    torpLog.push({ owner: i, path });
    for (const j of listeners(i)) scheduleHeard(j, "launch", nose, LAUNCH_POWER);
    // A point-blank shot: anyone already inside the blast at the nose is hit now.
    detonateIfHit(t);
    return true;
  }

  /** Torpedoes stay slower than sound when C is turned down. */
  function torpedoSpeed() {
    return Math.min(cfg.TORP_SPEED, (cfg.TORP_SPEED_RATIO ?? Infinity) * cfg.C);
  }

  /**
   * Torpedo engine noise, heard where the torpedo is NOW (no travel delay), so it
   * pans smoothly past the listener. Pitch follows the current radial speed, so it
   * slides from sharp to flat as the torpedo goes by. Everyone in the match hears
   * it, its owner included (they hear their own torpedo run away from them).
   */
  function torpedoNoise(t) {
    for (const j of listeners()) {
      const L = subs[j];
      const d = dist(t, L);
      // Spreading loss (ref / (ref + d)) on top of absorption, so a torpedo is clearly
      // louder close by than far away; absorption alone barely changes over the arena.
      const ref = cfg.TORP_NOISE_REF_DIST ?? Infinity;
      const spread = Number.isFinite(ref) ? ref / (ref + d) : 1;
      const strength = TORP_NOISE_POWER * spread * Math.exp(-cfg.ALPHA * d);
      if (strength < cfg.HEARD_THRESHOLD || d === 0) continue;
      const vr = (t.vx * (L.x - t.x) + t.vy * (L.y - t.y)) / d; // toward the listener
      pending[j].heard.push({
        kind: "torpedo",
        id: t.id,
        bearing: Math.atan2(t.y - L.y, t.x - L.x),
        strength,
        pitch: clampPitch(cfg.C / Math.max(1e-6, cfg.C - vr)),
      });
    }
  }

  const pendingKills = []; // {killer, victim} found this tick, applied in simulate()

  /**
   * Kills every other live sub within TORP_BLAST of the torpedo. The launcher is
   * never hurt. TORP_ARM_DIST (0 by default) can still make close shots duds.
   * Returns true if it went off.
   */
  function detonateIfHit(t) {
    const owner = subs[t.owner];
    const victims = inMatch().filter((s) => s !== owner && s.hp > 0 && dist(s, t) <= cfg.TORP_BLAST);
    if (victims.length === 0) return false;
    if (dist(owner, t) > cfg.TORP_ARM_DIST) for (const v of victims) pendingKills.push({ killer: t.owner, victim: v.player });
    t.alive = false;
    return true;
  }

  function updateTorpedoes(stepDt) {
    for (const t of torps) {
      if (!t.alive) continue; // already went off this tick (point-blank)
      const prev = { x: t.x, y: t.y };
      t.x += t.vx * stepDt;
      t.y += t.vy * stepDt;
      t.traveled += t.speed * stepDt;
      if (lineBlocked(prev, t, rocks)) t.alive = false;
      else if (t.x < bounds.x0 || t.x > bounds.x1 || t.y < bounds.y0 || t.y > bounds.y1) t.alive = false;
      else {
        const hitAbsorbers = registry.all().filter((e) => e.alive && e.absorbsTorpedo && dist(e, t) <= cfg.TORP_BLAST);
        if (hitAbsorbers.length > 0) {
          for (const e of hitAbsorbers) registry.remove(e);
          t.alive = false;
        } else if (!detonateIfHit(t) && t.traveled >= cfg.TORP_RANGE - EPS) t.alive = false;
      }
      if (!t.alive || time - t.lastPathAt >= PATH_STEP - EPS) {
        t.path.push({ x: t.x, y: t.y });
        t.lastPathAt = time;
      }
      if (t.alive && time >= t.nextNoise - EPS) {
        torpedoNoise(t);
        t.nextNoise += cfg.TORP_NOISE_INTERVAL;
      }
    }
    torps = torps.filter((t) => t.alive);
    return pendingKills.splice(0);
  }

  // ------------------------------------------------------------- collisions

  /**
   * A new contact: one thump, louder the harder the hit. The sub(s) involved hear
   * it on their own hull straight away; everyone else hears it travel.
   * `hit` are the seats whose hull it is.
   */
  function collisionSound(point, impact, hit) {
    if (impact < COLLISION_MIN_IMPACT) return;
    const k = clamp(impact / cfg.SUB_MAX_SPEED, 0.15, 1);
    for (const i of hit) {
      const s = subs[i];
      pending[i].heard.push({ kind: "collision", bearing: Math.atan2(point.y - s.y, point.x - s.x), strength: Math.max(0.2, k), pitch: 1 });
    }
    for (const j of listeners()) if (!hit.includes(j)) scheduleHeard(j, "collision", point, COLLISION_POWER * k);
  }

  // ------------------------------------------------------------- movement

  function moveSub(s, stepDt) {
    if (s.hp <= 0) {
      s.speed = 0;
      s.vx = s.vy = 0;
      return;
    }
    if (s.thrust !== 0) {
      s.speed = clamp(s.speed + s.thrust * cfg.SUB_ACCEL * stepDt, -cfg.SUB_MAX_REVERSE, cfg.SUB_MAX_SPEED);
    } else if (cfg.SUB_DRAG > 0) {
      // Released: coast to a stop.
      const dv = cfg.SUB_DRAG * stepDt;
      s.speed = Math.abs(s.speed) <= dv ? 0 : s.speed - Math.sign(s.speed) * dv;
    }
    s.h = wrapAngle(s.h + s.turn * cfg.SUB_TURN_RATE * stepDt);
    s.vx = Math.cos(s.h) * s.speed;
    s.vy = Math.sin(s.h) * s.speed;
    s.x += s.vx * stepDt;
    s.y += s.vy * stepDt;
    // Rocks: push out and stop. A thump only when contact starts.
    for (const r of rocks) {
      const dx = s.x - r.x;
      const dy = s.y - r.y;
      const d = Math.hypot(dx, dy);
      const min = r.r + s.radius;
      if (d >= min + CONTACT_SLOP) {
        s.contacts.delete(r.id);
        continue;
      }
      if (d >= min) continue; // resting against it: still in contact, no new thump
      const ux = d > 0 ? dx / d : 1;
      const uy = d > 0 ? dy / d : 0;
      if (!s.contacts.has(r.id)) {
        s.contacts.add(r.id);
        const impact = Math.max(0, -(s.vx * ux + s.vy * uy)); // speed into the rock
        collisionSound({ x: r.x + ux * r.r, y: r.y + uy * r.r }, impact, [s.player]);
      }
      s.x = r.x + ux * min;
      s.y = r.y + uy * min;
      s.speed = 0;
      s.vx = s.vy = 0;
    }
    // The arena edge stops the sub like a rock does (no slow push-back stutter).
    if (clampToBounds(s)) {
      s.speed = 0;
      s.vx = s.vy = 0;
    }
  }

  /** Clamps inside the current bounds. Returns true if the sub was moving out through an edge. */
  function clampToBounds(s) {
    const r = s.radius;
    const x = clamp(s.x, bounds.x0 + r, bounds.x1 - r);
    const y = clamp(s.y, bounds.y0 + r, bounds.y1 - r);
    const outward = (x !== s.x && Math.sign(s.vx) === Math.sign(s.x - x)) || (y !== s.y && Math.sign(s.vy) === Math.sign(s.y - y));
    s.x = x;
    s.y = y;
    return outward;
  }

  /** Subs bump apart; the first touch between two subs is one thump for both. */
  function separateSubs() {
    const list = inMatch().filter((s) => s.hp > 0); // a sunk sub is gone
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const d = dist(a, b);
        const min = a.radius + b.radius;
        if (d >= min + CONTACT_SLOP) {
          a.contacts.delete(b.id);
          b.contacts.delete(a.id);
          continue;
        }
        if (d >= min) continue;
        const ux = d > 0 ? (b.x - a.x) / d : 1;
        const uy = d > 0 ? (b.y - a.y) / d : 0;
        if (!a.contacts.has(b.id)) {
          a.contacts.add(b.id);
          b.contacts.add(a.id);
          const closing = Math.max(0, (a.vx - b.vx) * ux + (a.vy - b.vy) * uy);
          collisionSound({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, closing, [a.player, b.player]);
        }
        const push = (min - d) / 2;
        a.x -= ux * push;
        a.y -= uy * push;
        b.x += ux * push;
        b.y += uy * push;
        clampToBounds(a);
        clampToBounds(b);
      }
    }
  }

  function updateShrink() {
    const t = time - round.playStart - cfg.SHRINK_START;
    if (t <= 0) return;
    const amt = t * cfg.SHRINK_RATE;
    const mx = Math.min(amt, Math.max(0, (cfg.ARENA_W - cfg.SHRINK_MIN_W) / 2));
    const my = Math.min(amt, Math.max(0, (cfg.ARENA_H - cfg.SHRINK_MIN_H) / 2));
    bounds = { x0: mx, y0: my, x1: cfg.ARENA_W - mx, y1: cfg.ARENA_H - my };
  }

  function endRound(winner) {
    if (round.phase === "over") return;
    if (winner !== null) round.scores[winner]++;
    round.matchOver = round.scores.some((s) => s >= cfg.ROUNDS_TO_WIN);
    if (round.matchOver) creditMatch(winner);
    setPhase("over");
    const players = inMatch();
    lastResult = {
      t: "result",
      winner,
      truth: {
        subs: players.map((s) => ({ x: s.x, y: s.y, h: s.h, player: s.player, hp: s.hp })),
        torpedoes: torpLog.map((l) => ({ owner: l.owner, path: l.path.map((p) => ({ ...p })) })),
        pings: pingLog.map((p) => ({ ...p })),
      },
      scores: [...round.scores],
      matchOver: round.matchOver,
      replay: replay && {
        ...replay,
        duration: r1(time - round.playStart),
        C: cfg.C, // ring speed during this round
        arena: { w: cfg.ARENA_W, h: cfg.ARENA_H },
        rocks: rocks.map((r) => ({ id: r.id, kind: r.kind, x: r1(r.x), y: r1(r.y), r: r1(r.r) })),
      },
    };
    for (const s of players) push(s.player, lastResult);
  }

  /** Ends the round if at most one sub is left alive. */
  function checkRoundOver() {
    const alive = inMatch().filter((s) => s.hp > 0);
    if (alive.length <= 1) endRound(alive.length === 1 ? alive[0].player : null);
  }

  const r1 = (v) => Math.round(v * 10) / 10;

  /** Fast-forward replay for the review screen: compact truth at REPLAY_FPS. */
  function recordFrame() {
    const every = Math.max(1, Math.round(cfg.TICK_HZ / cfg.REPLAY_FPS));
    if (tickN % every !== 0 || !replay) return;
    const t = r1(time - round.playStart);
    const frame = {
      t,
      // [x, y, h, hp, seat] per sub in the match
      s: inMatch().map((s) => [r1(s.x), r1(s.y), Math.round(s.h * 100) / 100, s.hp, s.player]),
      tp: torps.map((x) => [r1(x.x), r1(x.y), Math.round(x.h * 100) / 100, x.owner]),
      b: [r1(bounds.x0), r1(bounds.y0), r1(bounds.x1), r1(bounds.y1)],
    };
    // Fish at half rate; the viewer holds the last positions in between.
    if (replay.frames.length % 2 === 0) {
      frame.f = registry
        .all()
        .filter((e) => e.kind !== "sub" && e.alive)
        .map((e) => [Math.round(e.x), Math.round(e.y)]);
    }
    replay.frames.push(frame);
  }

  function simulate() {
    const players = inMatch();
    for (const s of players) {
      s.cdPing = Math.max(0, s.cdPing - dt);
      s.cdTorp = Math.max(0, s.cdTorp - dt);
    }
    updateShrink();
    for (const s of players) moveSub(s, dt);
    separateSubs();
    // Fish ignore the shrinking edge: they swim over it freely instead of piling up.
    const arena = fullBounds(cfg);
    const ctx = { bounds: arena, rocks, rand };
    const others = registry.all().filter((e) => e.kind !== "sub");
    updateSchools(schools, others, dt, rand, arena);
    for (const e of others) e.update(dt, ctx);
    const kills = updateTorpedoes(dt);
    recordFrame();
    for (const k of kills) sink(subs[k.victim], k.killer);
    if (kills.length > 0) checkRoundOver();
    else if (time - round.playStart >= ROUND_TIME - EPS) endRound(null);
  }

  function updatePhase() {
    const players = inMatch();
    if (round.phase === "countdown" || round.phase === "play") {
      // Everyone left: back to the lobby.
      if (players.every((s) => gone(s.player))) {
        toLobby();
        return;
      }
      // A player gone too long is out of the round (their sub sinks).
      for (const s of players) {
        const st = seats[s.player];
        if (!st.on && st.offSince !== null && s.hp > 0 && time - st.offSince >= cfg.DISCONNECT_FORFEIT - EPS) sink(s);
      }
      if (round.phase === "play") checkRoundOver();
      // If only one player is left in the room, the match is theirs.
      const stillHere = players.filter((s) => !gone(s.player));
      if (round.phase === "over" && stillHere.length < 2) {
        round.matchOver = true;
        if (lastResult) lastResult.matchOver = true;
        creditMatch(stillHere[0]?.player ?? null);
      }
      if (round.phase !== "countdown") return;
    }
    if (round.phase === "wait") {
      const here = seats.filter((st) => st.on);
      if (here.length >= (cfg.MIN_PLAYERS ?? 2) && here.every((st) => st.ready)) startMatch();
    } else if (round.phase === "countdown") {
      if (time - round.phaseStart >= cfg.COUNTDOWN - EPS) setPhase("play");
    } else if (round.phase === "over") {
      if (time - round.phaseStart >= cfg.OVER_TIME - EPS) {
        const stillHere = players.filter((s) => !gone(s.player));
        if (round.matchOver || stillHere.length < 2) toLobby();
        else {
          round.n++;
          startCountdown();
        }
      }
    }
  }

  function tick() {
    tickN++;
    time = tickN * dt;
    const before = round.phase;
    updatePhase();
    if (round.phase === "play" && before === "play") simulate();
    deliverEvents();
    // Keep spectator histories bounded.
    rings = rings.filter((r) => time - r.t0 <= RING_KEEP);
    echoesHeard = echoesHeard.filter((e) => time - e.at <= ECHO_HEARD_KEEP);
    reflections = reflections.filter((r) => time - r.t0 <= RING_KEEP);
    recentSunk = recentSunk.filter((e) => time - e.at <= 4);
    // Room config goes out once a second, and right away after a change.
    const sendConfig = configDirty || tickN % cfg.TICK_HZ === 0;
    configDirty = false;
    // Lobby info: on every change and a few times a second.
    const sendLobby = lobbyDirty || tickN % LOBBY_EVERY === 0;
    lobbyDirty = false;
    for (let i = 0; i < N; i++) {
      const st = seats[i];
      if (sendLobby && st.on) push(i, lobbyInfo(i)); // only a connected seat has anyone to tell
      if (!st.inMatch || round.phase === "wait") continue;
      const msg = buildState(i);
      if (sendConfig) msg.config = { ...overrides };
      push(i, msg);
      // Sunk: you are out of the round, so you may watch the whole truth until it ends.
      if (subs[i].hp <= 0 && round.phase === "play") push(i, { ...snapshot(), lobby: lobbyInfo(i), spectating: true });
    }
  }

  // ----------------------------------------------------------- public API

  function snapshot() {
    return {
      t: "full",
      time, // optional: sim clock, so a viewer can grow rings from rings[].t0
      subs: inMatch().map((s) => ({ x: s.x, y: s.y, h: s.h, speed: s.speed, hp: s.hp, player: s.player })),
      torpedoes: torps.map((t) => ({ x: t.x, y: t.y, h: t.h, owner: t.owner })),
      fish: registry
        .all()
        .filter((e) => e.kind !== "sub" && e.alive)
        .map((e) => ({ id: e.id, kind: e.kind, x: e.x, y: e.y, h: e.h, ...(e.variant ? { variant: e.variant } : {}) })),
      rocks: rocks.map((r) => ({ ...r })),
      rings: rings.map((r) => ({ ...r })),
      echoesHeard: echoesHeard.map((e) => ({ player: e.player, x: e.x, y: e.y, age: time - e.at })),
      reflections: reflections.map((r) => ({ ...r })),
      config: { ...overrides },
      lobby: lobbyInfo(null),
      sunk: recentSunk.map((e) => ({ ...e })), // recent sinkings (spectators show each once, by `at`)
      round: roundInfo(),
    };
  }

  // Round 1's map exists from the start, so the room already has rocks and fish.
  setupRound();

  const sim = {
    get time() {
      return time;
    },
    get config() {
      return cfg;
    },
    get phase() {
      return round.phase;
    },
    get bounds() {
      return { ...bounds };
    },
    get scores() {
      return [...round.scores];
    },
    get roundNumber() {
      return round.n;
    },
    get lastResult() {
      return lastResult;
    },
    get seatCount() {
      return N;
    },
    tick,
    ping,
    fire,
    snapshot,
    setInput(i, inp = {}) {
      const s = subs[i];
      if (!s || inp === null || typeof inp !== "object") return;
      s.turn = clampAxis(inp.turn);
      s.thrust = clampAxis(inp.thrust);
    },
    setConnected(i, on) {
      const st = seats[i];
      if (!st) return;
      st.on = !!on;
      st.offSince = on ? null : time;
      if (!on) {
        st.ready = false;
        st.name = ""; // whoever takes this seat next names themselves (a refreshed tab re-sends its name)
        subs[i].turn = 0;
        subs[i].thrust = 0;
      }
      lobbyDirty = true;
    },
    /** Lobby (or any time): what this seat wants to be called. Trimmed, printable, at most NAME_MAX. */
    setName(i, name) {
      const st = seats[i];
      if (!st || typeof name !== "string") return false;
      const clean = name.replace(/[^\p{L}\p{N} _.'!?-]/gu, "").trim().slice(0, NAME_MAX);
      if (clean === st.name) return true;
      st.name = clean;
      lobbyDirty = true;
      return true;
    },
    /** Lobby: a connected seat says it is (or is no longer) ready to play. */
    setReady(i, ready) {
      const st = seats[i];
      if (!st || !st.on || round.phase !== "wait") return false;
      st.ready = !!ready;
      lobbyDirty = true;
      return true;
    },
    isConnected(i) {
      return !!seats[i]?.on;
    },
    isInMatch(i) {
      return !!seats[i]?.inMatch;
    },
    lobby(you = null) {
      return lobbyInfo(you);
    },
    messagesFor(i) {
      const q = outbox[i];
      return q ? q.splice(0, q.length) : [];
    },
    /**
     * Deterministic test setup. Starts a play phase with exactly what is given:
     * seat k plays with subs[k] (pass null to leave a seat out).
     */
    debugPlace({ subs: ss = [], rocks: rs = [], fish = [], bounds: b } = {}) {
      seats.forEach((st, i) => (st.inMatch = !!ss[i]));
      resetDynamic();
      if (b) bounds = { ...b };
      ss.forEach((p, i) => p && placeSub(subs[i], p));
      rocks = rs.map((r, k) => ({ id: r.id ?? `r${k + 1}`, kind: r.kind ?? "rock", x: r.x, y: r.y, r: r.r }));
      schools = [];
      for (const f of fish) {
        registry.add(
          makeReflector(cfg, {
            kind: "fish",
            x: f.x,
            y: f.y,
            vx: f.vx ?? 0,
            vy: f.vy ?? 0,
            h: f.h,
            radius: cfg.FISH_RADIUS,
            absorbsTorpedo: true,
          }),
        );
      }
      setPhase("play");
    },
    /** Test hook and the future decoy path. Returns the registry entry. */
    addReflector(o) {
      return registry.add(makeReflector(cfg, o));
    },
    /** Live config change (debug sliders). Unknown keys throw. */
    setConfig(o) {
      // TICK_HZ and MAX_PLAYERS are fixed at creation; everything else applies on the next tick.
      cfg = withOverrides(o, cfg);
      overrides = { ...overrides, ...o };
      configDirty = true;
    },
    /** Back to the config the sim was created with. */
    resetConfig() {
      cfg = baseCfg;
      overrides = {};
      configDirty = true;
    },
    get overrides() {
      return { ...overrides };
    },
    /** Read-only internals for tests and tools. */
    debug: {
      get subs() {
        return subs;
      },
      get seats() {
        return seats;
      },
      get rocks() {
        return rocks;
      },
      get torpedoes() {
        return torps;
      },
      get registry() {
        return registry;
      },
      get eventCount() {
        return events.size;
      },
      get outboxSizes() {
        return outbox.map((q) => q.length);
      },
    },
  };
  return sim;
}
