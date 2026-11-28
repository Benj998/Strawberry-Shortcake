// Pure world-anchored reference points (PARTS B.3, B.4): marine snow, seabed
// ripples and the heading tape. They exist only so turning and speed are visible
// on an otherwise black screen. They are cosmetic, seeded on the client, and read
// nothing but `you` ({x, y, h}), so they cannot carry game information.

import { rng, wrapAngle, TAU } from "../../shared/math.js";

const DEG = Math.PI / 180;

/** Radius of the ring of snow kept around the sub (world units). */
export const SNOW_RADIUS = 110;

/**
 * A seeded field of `n` snow particles. Positions are filled in on the first
 * updateSnow() call, around wherever the sub is.
 * Each particle: {x, y} world position, z in [-1, 1] (height, cosmetic), s size factor.
 */
export function snowField(seed, n) {
  const rand = rng(seed);
  const particles = [];
  for (let i = 0; i < n; i++) particles.push({ x: 0, y: 0, z: rand() * 2 - 1, s: 0.5 + rand() });
  return { seed, rand, placed: false, particles };
}

function placeInDisc(p, you, radius, rand) {
  const a = rand() * TAU;
  const d = radius * Math.sqrt(rand());
  p.x = you.x + Math.cos(a) * d;
  p.y = you.y + Math.sin(a) * d;
}

/**
 * Keeps every particle within `radius` of the sub. A particle that falls behind
 * the edge as the sub moves is re-placed at the far edge on the opposite side
 * (with a little jitter), so density stays constant. A big jump (new round,
 * respawn) re-scatters the whole field. Mutates and returns `field`.
 */
export function updateSnow(field, you, radius = SNOW_RADIUS) {
  const { rand, particles } = field;
  if (!field.placed) {
    for (const p of particles) placeInDisc(p, you, radius, rand);
    field.placed = true;
    return field;
  }
  for (const p of particles) {
    const dx = p.x - you.x;
    const dy = p.y - you.y;
    const d = Math.hypot(dx, dy);
    if (d <= radius) continue;
    if (d > radius * 2) {
      placeInDisc(p, you, radius, rand);
      continue;
    }
    // Mirror to the opposite side, then rotate by up to +/-0.6 rad.
    const a = Math.atan2(-dy, -dx) + (rand() - 0.5) * 1.2;
    const r = radius * (0.9 + rand() * 0.09);
    p.x = you.x + Math.cos(a) * r;
    p.y = you.y + Math.sin(a) * r;
  }
  return field;
}

/** Compass labels. Heading 0 = +x = east, y is down, so +90 deg = south. */
export const COMPASS = Object.freeze({ 0: "E", 45: "SE", 90: "S", 135: "SW", 180: "W", 225: "NW", 270: "N", 315: "NE" });

/**
 * Heading tape ticks in view for heading `h` (radians) and window width `fov` (radians).
 * Ticks every `stepDeg` degrees, plus a labelled tick every 45 degrees.
 * Returns [{screenX, deg, label?}] with screenX in [0, 1].
 */
export function headingTicks(h, fov, stepDeg = 10) {
  const degs = new Set();
  for (let d = 0; d < 360; d += stepDeg) degs.add(Math.round(d * 1e6) / 1e6);
  for (let d = 0; d < 360; d += 45) degs.add(d);
  const out = [];
  for (const deg of [...degs].sort((a, b) => a - b)) {
    const rel = wrapAngle(deg * DEG - h);
    if (Math.abs(rel) > fov / 2 + 1e-9) continue;
    const tick = { screenX: 0.5 + rel / fov, deg };
    if (deg in COMPASS) tick.label = COMPASS[deg];
    out.push(tick);
  }
  return out;
}

/** Seabed layout constants (world units). */
export const SEABED = Object.freeze({ SPACING: 25, NEAR: 6, FAR: 160, MARGIN: 5 * DEG });

/**
 * Seabed ripple marks. Spokes run out from the sub at fixed world bearings
 * (every cfg.SEABED_STEP); each spoke crosses a set of world-fixed parallel
 * ripples spaced SEABED.SPACING apart, so marks sweep sideways when turning
 * (exactly like the heading tape) and stream toward you when moving.
 * Returns [{screenX, y, alpha, bearing, dist}], y as a fraction of screen height
 * (0.5 = horizon, 1 = bottom).
 */
export function seabedLines(you, cfg) {
  const fov = cfg.VIEW_FOV;
  const step = cfg.SEABED_STEP;
  const { SPACING, NEAR, FAR, MARGIN } = SEABED;
  const out = [];
  const n = Math.round(TAU / step);
  for (let k = 0; k < n; k++) {
    const b = k * step;
    const rel = wrapAngle(b - you.h);
    if (Math.abs(rel) > fov / 2 + MARGIN) continue;
    const dx = Math.cos(b);
    const dy = Math.sin(b);
    const along = you.x * dx + you.y * dy;
    let d = (((-along) % SPACING) + SPACING) % SPACING;
    while (d < NEAR) d += SPACING;
    for (; d <= FAR; d += SPACING) {
      out.push({
        screenX: 0.5 + rel / fov,
        y: 0.5 + 0.5 * Math.min(1, NEAR / d),
        alpha: Math.max(0, 1 - d / FAR),
        bearing: b,
        dist: d,
      });
    }
  }
  return out;
}
