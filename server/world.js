// World generation and raycasting (PLAN 2, 5.3, 5.5).
//
// The map is point-mirrored through the arena centre: every rock at (x, y) has a
// twin at (W - x, H - y), and the two spawns are twins too, so neither side is
// favoured. Same seed -> same map.

import { rng, dist, rayCircle, rayRectInside, segmentCircle } from "../shared/math.js";

const randIn = (rand, [lo, hi]) => lo + rand() * (hi - lo);
const intIn = (rand, [lo, hi]) => lo + Math.floor(rand() * (hi - lo + 1));

export function fullBounds(cfg) {
  return { x0: 0, y0: 0, x1: cfg.ARENA_W, y1: cfg.ARENA_H };
}

export function mirrorPoint(cfg, p) {
  return { x: cfg.ARENA_W - p.x, y: cfg.ARENA_H - p.y };
}

/**
 * Returns { rocks: [{id, kind:"rock"|"wreck", x, y, r}], spawns: [{x,y,h} x 4] (0/1 and 2/3 are mirror twins),
 *           schools: [{x, y, h, n}] }.
 */
export function generateMap(seed, cfg) {
  const rand = rng(seed);
  const W = cfg.ARENA_W;
  const H = cfg.ARENA_H;
  const cx = W / 2;
  const cy = H / 2;

  const sy = cy + (rand() - 0.5) * H * 0.4;
  const s0 = { x: 120, y: sy, h: 0 };
  const m0 = mirrorPoint(cfg, s0);
  // Spawns 0 and 1 face each other across the arena (a duel uses these). Spawns 2
  // and 3 (top and bottom, also mirror twins) are added for a 3-4 player free-for-all.
  const s2 = { x: cx + (sy - cy) * 0.5, y: 90, h: Math.PI / 2 };
  const m2 = mirrorPoint(cfg, s2);
  const spawns = [s0, { x: m0.x, y: m0.y, h: Math.PI }, s2, { x: m2.x, y: m2.y, h: -Math.PI / 2 }];

  const rocks = [];
  let nid = 1;
  const clear = (x, y, r) => {
    if (x - r < 20 || x + r > W - 20 || y - r < 20 || y + r > H - 20) return false;
    for (const s of spawns) if (dist(s, { x, y }) < r + 90) return false;
    for (const o of rocks) if (dist(o, { x, y }) < r + o.r + 35) return false;
    return true;
  };
  const place = (kind, radiusRange, allowCentre) => {
    for (let tries = 0; tries < 200; tries++) {
      const r = randIn(rand, radiusRange);
      const x = randIn(rand, [r, W - r]);
      const y = randIn(rand, [r, H - r]);
      const m = mirrorPoint(cfg, { x, y });
      // Keep a pair apart from its own twin.
      if (dist({ x, y }, m) < 2 * r + 35 && !allowCentre) continue;
      if (!clear(x, y, r)) continue;
      rocks.push({ id: `${kind[0]}${nid++}`, kind, x, y, r });
      rocks.push({ id: `${kind[0]}${nid++}`, kind, x: m.x, y: m.y, r });
      return true;
    }
    return false;
  };

  const wrecks = intIn(rand, cfg.WRECK_COUNT);
  if (wrecks % 2 === 1) {
    // An odd wreck sits on the centre, which is its own mirror.
    const r = randIn(rand, cfg.WRECK_RADIUS);
    rocks.push({ id: `w${nid++}`, kind: "wreck", x: cx, y: cy, r });
  }
  for (let i = 0; i < Math.floor(wrecks / 2); i++) place("wreck", cfg.WRECK_RADIUS);

  const rockPairs = Math.round(intIn(rand, cfg.ROCK_COUNT) / 2);
  for (let i = 0; i < rockPairs; i++) place("rock", cfg.ROCK_RADIUS);

  const schools = [];
  const nSchools = intIn(rand, cfg.FISH_SCHOOLS);
  for (let i = 0; i < nSchools; i++) {
    let p = null;
    for (let tries = 0; tries < 100 && !p; tries++) {
      const q = { x: randIn(rand, [100, W - 100]), y: randIn(rand, [80, H - 80]) };
      if (rocks.some((r) => dist(r, q) < r.r + 40)) continue;
      if (spawns.some((s) => dist(s, q) < 120)) continue;
      p = q;
    }
    if (!p) continue;
    schools.push({ x: p.x, y: p.y, h: rand() * Math.PI * 2 - Math.PI, n: intIn(rand, cfg.FISH_PER_SCHOOL) });
  }

  return { rocks, spawns, schools };
}

/**
 * Casts a ray from o along unit d against rock circles and the inside of `bounds`.
 * Returns { d, kind, x, y } for the nearest hit ("wall" for the arena edge).
 */
export function castRay(o, d, rocks, bounds) {
  let best = rayRectInside(o, d, bounds);
  let kind = "wall";
  for (const r of rocks) {
    const t = rayCircle(o, d, r);
    if (t !== null && t < best) {
      best = t;
      kind = r.kind;
    }
  }
  return { d: best, kind, x: o.x + d.x * best, y: o.y + d.y * best };
}

/** True if the segment a -> b passes through any rock or wreck. */
export function lineBlocked(a, b, rocks) {
  for (const r of rocks) if (segmentCircle(a, b, r) !== null) return true;
  return false;
}
