// Pure scene models for the 3D views (no DOM, no three.js), so Node can test them.
// The three.js layer in client/scene/ only turns these plain lists into meshes.
//
// World -> 3D: world x -> three X, world y -> three Z, three Y is up.
// Heading h points along (cos h, sin h) in the world, i.e. (cos h, 0, sin h) in 3D.

import { clamp } from "../../shared/math.js";
import { echoLines } from "./spectate-math.js";

/** Rings grow at C until they reach this radius. */
export const MAX_RING_R = 1500;

/** How far away (world units) the arena edge starts to show in first person. */
export const WALL_SHOW_RANGE = 140;

// --- First person -----------------------------------------------------------------

/**
 * Fades items in and out as they enter and leave the light, so nothing pops.
 * track(items, now) -> [{item, alpha}], including items that just left (fading out).
 */
export function createFader(fadeS = 0.3) {
  const seen = new Map(); // id -> {item, inAt, outAt}
  return {
    track(items, now) {
      const live = new Set();
      for (const item of items) {
        const id = String(item.id);
        live.add(id);
        const e = seen.get(id);
        if (!e) seen.set(id, { item, inAt: now, outAt: null });
        else {
          // Back in the light while fading out: resume from the current alpha.
          if (e.outAt !== null) e.inAt = now - fadeS * alphaOf(e, now, fadeS);
          e.item = item;
          e.outAt = null;
        }
      }
      const out = [];
      for (const [id, e] of seen) {
        if (!live.has(id) && e.outAt === null) e.outAt = now;
        const a = alphaOf(e, now, fadeS);
        if (e.outAt !== null && a <= 0) {
          seen.delete(id);
          continue;
        }
        out.push({ item: e.item, alpha: a });
      }
      return out;
    },
    clear() {
      seen.clear();
    },
  };
}

function alphaOf(e, now, fadeS) {
  const fadeIn = clamp((now - e.inAt) / fadeS, 0, 1);
  if (e.outAt === null) return fadeIn;
  return Math.min(fadeIn, clamp(1 - (now - e.outAt) / fadeS, 0, 1));
}

/** Distance from `you` to each edge of `bounds`. */
export function edgeDistances(you, bounds) {
  return [
    { side: "west", d: you.x - bounds.x0 },
    { side: "east", d: bounds.x1 - you.x },
    { side: "north", d: you.y - bounds.y0 },
    { side: "south", d: bounds.y1 - you.y },
  ];
}

/** 0 when far, rising to 1 at the wall. */
export function wallAlpha(d, range = WALL_SHOW_RANGE) {
  return clamp(1 - d / range, 0, 1);
}

/**
 * Everything the first-person view draws. Reads ONLY you, visible and round.bounds:
 * never echoes or heard, so it cannot show anything the server didn't light.
 * Returns {items: [{item, alpha}], walls: [{side, d, alpha}], nearestEdge, shrinking}.
 */
export function fpvModel(state, you, now, fader) {
  const items = fader ? fader.track(state.visible ?? [], now) : (state.visible ?? []).map((item) => ({ item, alpha: 1 }));
  const round = state.round;
  const bounds = round?.bounds;
  const walls = bounds && you ? edgeDistances(you, bounds).map((w) => ({ ...w, alpha: wallAlpha(w.d) })) : [];
  const nearestEdge = walls.length ? Math.min(...walls.map((w) => w.d)) : Infinity;
  return { items, walls, nearestEdge, shrinking: (round?.shrink ?? 0) > 0 };
}

// --- Overview (spectator and replay) ------------------------------------------------

/** Active rings at time t: events {x, y, t0, owner, kind?} grown at C. */
export function ringsAt(events, t, C, maxR = MAX_RING_R) {
  const out = [];
  for (const e of events ?? []) {
    const r = (t - e.t0) * C;
    if (r < 0 || r > maxR) continue;
    out.push({ x: e.x, y: e.y, r, owner: e.owner, kind: e.kind, fade: 1 - r / maxR });
  }
  return out;
}

/**
 * One overview frame from a live `full` message. Rings use the server clock
 * (`full.time`) and the room's current speed of sound.
 */
export function liveFrame(full, C) {
  const t = full.time ?? 0;
  return {
    subs: (full.subs ?? []).map((s, i) => ({ x: s.x, y: s.y, h: s.h, hp: s.hp ?? 1, player: s.player ?? i })),
    torpedoes: (full.torpedoes ?? []).map((x) => ({ x: x.x, y: x.y, h: x.h ?? 0, owner: x.owner })),
    fish: (full.fish ?? []).map((f) => ({ x: f.x, y: f.y, h: f.h ?? 0, id: f.id, variant: f.variant })),
    rocks: full.rocks ?? [],
    bounds: full.round?.bounds ?? null,
    rings: ringsAt(full.rings, t, C),
    // Reflections off fish would be dozens of rings; the overview shows the rest.
    reflections: ringsAt((full.reflections ?? []).filter((r) => r.kind !== "fish"), t, C),
    echoLines: echoLines(full),
    round: full.round ?? null,
  };
}

/** Playback speed so a round of `duration` seconds lasts about `target` seconds (never slower than 1x). */
export function replaySpeed(duration, target) {
  if (!(duration > 0) || !(target > 0)) return 1;
  return Math.max(1, duration / target);
}

/** Index of the last frame with frame.t <= t (0 if t is before the first). */
function frameIndex(frames, t) {
  let lo = 0;
  let hi = frames.length - 1;
  if (hi < 0 || t <= frames[0].t) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const lerp = (a, b, k) => a + (b - a) * k;
function lerpAngle(a, b, k) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * k;
}

/**
 * The replay at time t (seconds since play started): subs interpolated between
 * frames, torpedoes and bounds from the frame at or before t, fish from the most
 * recent frame that recorded them. Same shape as liveFrame.
 */
export function replayFrameAt(replay, t, C = replay?.C ?? 400) {
  const frames = replay?.frames ?? [];
  if (frames.length === 0) return null;
  const i = frameIndex(frames, t);
  const a = frames[i];
  const b = frames[Math.min(i + 1, frames.length - 1)];
  const k = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 0;
  // Frames hold [x, y, h, hp, seat] per sub in the match (older replays: no seat).
  const subs = a.s.map((s, j) => {
    const n = b.s[j] ?? s;
    return { x: lerp(s[0], n[0], k), y: lerp(s[1], n[1], k), h: lerpAngle(s[2], n[2], k), hp: s[3], player: s[4] ?? j };
  });
  let fi = i;
  while (fi > 0 && !frames[fi].f) fi--;
  const fish = (frames[fi].f ?? []).map(([x, y]) => ({ x, y, h: 0 }));
  const bb = a.b ?? [0, 0, replay.arena?.w ?? 1200, replay.arena?.h ?? 800];
  return {
    subs,
    torpedoes: (a.tp ?? []).map(([x, y, h, owner]) => ({ x, y, h, owner })),
    fish,
    rocks: replay.rocks ?? [],
    bounds: { x0: bb[0], y0: bb[1], x1: bb[2], y1: bb[3] },
    rings: ringsAt(replay.rings, t, C),
    reflections: ringsAt(replay.reflections, t, C),
    echoLines: [],
    round: null,
  };
}

/**
 * A replay clock: plays `duration` seconds at `speed`, can be scrubbed and skipped.
 * now() is wall seconds. at(now) -> {t, done}.
 */
export function createReplayClock(duration, speed, startNow) {
  let base = startNow;
  let offset = 0;
  let skipped = false;
  return {
    speed,
    duration,
    at(now) {
      if (skipped) return { t: duration, done: true };
      const t = clamp(offset + (now - base) * speed, 0, duration);
      return { t, done: t >= duration };
    },
    seek(t, now) {
      offset = clamp(t, 0, duration);
      base = now;
      skipped = false;
    },
    skip() {
      skipped = true;
    },
  };
}
