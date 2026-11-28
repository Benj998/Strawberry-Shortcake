// SONAR shared math. Pure functions only, usable in Node and the browser.
//
// Conventions (PARTS.md 1.1):
//   x right, y down. Heading h in radians, forward vector (cos h, sin h).
//   Absolute bearing = atan2(dy, dx).
//   rel = wrapAngle(bearing - h), in [-PI, PI]. Positive rel = to the RIGHT, 0 = dead ahead.

export const TAU = Math.PI * 2;

/** Wrap any angle into [-PI, PI). PI itself maps to -PI. */
export function wrapAngle(a) {
  let r = (a + Math.PI) % TAU;
  if (r < 0) r += TAU;
  return r - Math.PI;
}

/** Relative angle of a world offset (dx, dy) as seen from heading h. Positive = right. */
export function relAngle(dx, dy, h) {
  return wrapAngle(Math.atan2(dy, dx) - h);
}

/** Absolute bearing from point `from` to point `to` ({x, y}). */
export function bearing(from, to) {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** Euclidean distance between {x, y} points. */
export function dist(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

// --- Vectors ({x, y}) ---
export const vec = (x = 0, y = 0) => ({ x, y });
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a, k) => ({ x: a.x * k, y: a.y * k });
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const len = (a) => Math.hypot(a.x, a.y);
export const fromAngle = (h, k = 1) => ({ x: Math.cos(h) * k, y: Math.sin(h) * k });

/** Unit vector of a, or {0,0} for the zero vector. */
export function normalize(a) {
  const l = len(a);
  return l > 0 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
}

// --- Intersection ---

/**
 * First intersection of the segment p0 -> p1 with circle {x, y, r}.
 * Returns t in [0, 1] along the segment, or null if it misses.
 * A segment starting inside the circle returns 0.
 */
export function segmentCircle(p0, p1, c) {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const fx = p0.x - c.x;
  const fy = p0.y - c.y;
  const A = dx * dx + dy * dy;
  const B = 2 * (fx * dx + fy * dy);
  const Cc = fx * fx + fy * fy - c.r * c.r;
  if (Cc <= 0) return 0; // starts inside
  if (A === 0) return null;
  const disc = B * B - 4 * A * Cc;
  if (disc < 0) return null;
  const t = (-B - Math.sqrt(disc)) / (2 * A);
  return t >= 0 && t <= 1 ? t : null;
}

/**
 * Ray from origin o along unit direction d, against circle {x, y, r}.
 * Returns the distance to the first hit, or null. A ray starting inside returns 0.
 */
export function rayCircle(o, d, c) {
  const fx = o.x - c.x;
  const fy = o.y - c.y;
  const b = fx * d.x + fy * d.y;
  const cc = fx * fx + fy * fy - c.r * c.r;
  if (cc <= 0) return 0;
  if (b > 0) return null; // pointing away
  const disc = b * b - cc;
  if (disc < 0) return null;
  return -b - Math.sqrt(disc);
}

/**
 * Ray from origin o (inside the rectangle) along unit direction d, against the
 * inside of the axis-aligned rectangle {x0, y0, x1, y1}. Returns the distance to the wall.
 */
export function rayRectInside(o, d, r) {
  let t = Infinity;
  if (d.x > 0) t = Math.min(t, (r.x1 - o.x) / d.x);
  else if (d.x < 0) t = Math.min(t, (r.x0 - o.x) / d.x);
  if (d.y > 0) t = Math.min(t, (r.y1 - o.y) / d.y);
  else if (d.y < 0) t = Math.min(t, (r.y0 - o.y) / d.y);
  return Math.max(0, t);
}

// --- Deterministic randomness (seeded maps, client cosmetics) ---

/** mulberry32: small fast seeded PRNG. Returns a function giving floats in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 32-bit hash of a string (e.g. seed rock shapes by entity id). */
export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
