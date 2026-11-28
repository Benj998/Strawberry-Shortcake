// Pure first-person projection (PARTS B.4). No DOM, so Node can test it.
//
// A world item is placed on screen by its angle relative to the heading:
//   rel = wrap(atan2(dy, dx) - h)   (positive = right)
//   screenX = 0.5 + rel / FOV       (0 = left edge, 1 = right edge)
// It is visible inside the lamp cone (|rel| <= FOV/2 and within VIEW_LAMP_RANGE)
// or anywhere inside the ambient glow VIEW_AMBIENT (then clamped to the edge).

import { relAngle, clamp, wrapAngle } from "../../shared/math.js";

/** Near-plane offset so size = 1 / (dist + NEAR) stays finite and strictly decreasing. */
export const NEAR = 2;

/**
 * Projects one item ({x, y, r?}) as seen from `you` ({x, y, h}).
 * `r` (optional) is a radius: visibility and alpha then use the distance to its surface.
 * Returns {visible, screenX, size, alpha, rel, dist, edge}.
 *   size  = 1 / (dist + NEAR): multiply by a world radius and the focal length (px/rad) for pixels.
 *   alpha = 1 at distance 0, 0 at the lamp range and beyond (halved outside the cone).
 *   edge  = true when visible only through the ambient glow (drawn clamped at the side).
 */
export function project(item, you, cfg) {
  const dx = item.x - you.x;
  const dy = item.y - you.y;
  const center = Math.hypot(dx, dy);
  const d = Math.max(0, center - (item.r ?? 0));
  const fov = cfg.VIEW_FOV;
  const lamp = cfg.VIEW_LAMP_RANGE;
  const rel = center > 1e-9 ? relAngle(dx, dy, you.h) : 0;
  const inCone = Math.abs(rel) <= fov / 2 && d <= lamp;
  const inAmbient = d <= cfg.VIEW_AMBIENT;
  const visible = inCone || inAmbient;
  let alpha = clamp(1 - d / lamp, 0, 1);
  if (!inCone) alpha *= 0.5;
  return {
    visible,
    screenX: clamp(0.5 + rel / fov, 0, 1),
    size: 1 / (center + NEAR),
    alpha,
    rel,
    dist: center,
    edge: visible && !inCone,
  };
}

/** Projects a list, dropping items that are neither in the cone nor in the ambient glow. */
export function projectAll(items, you, cfg) {
  const out = [];
  for (const item of items) {
    const p = project(item, you, cfg);
    if (p.visible) out.push({ item, ...p });
  }
  return out;
}

/**
 * Client-side prediction between 30 Hz state messages so the 60 fps view moves
 * smoothly. Extrapolates at most `maxDt` seconds from the last server `you`,
 * using the locally held input. The server stays authoritative: every new
 * state message replaces the prediction.
 */
export function predictYou(you, input, dt, cfg, maxDt = 0.1, bounds = null) {
  const t = clamp(dt, 0, maxDt);
  const turn = input?.turn ?? 0;
  const thrust = input?.thrust ?? 0;
  const h = wrapAngle(you.h + turn * cfg.SUB_TURN_RATE * t);
  let speed;
  if (thrust !== 0 || !(cfg.SUB_DRAG > 0)) {
    speed = clamp(you.speed + thrust * cfg.SUB_ACCEL * t, -cfg.SUB_MAX_REVERSE, cfg.SUB_MAX_SPEED);
  } else {
    // Released: coasts to a stop (the server does the same).
    const dv = cfg.SUB_DRAG * t;
    speed = Math.abs(you.speed) <= dv ? 0 : you.speed - Math.sign(you.speed) * dv;
  }
  const hm = you.h + (turn * cfg.SUB_TURN_RATE * t) / 2;
  const vm = (you.speed + speed) / 2;
  let x = you.x + Math.cos(hm) * vm * t;
  let y = you.y + Math.sin(hm) * vm * t;
  // Never predict past the arena edge: the server stops the sub there, so the
  // view would otherwise drift out and snap back (the old border stutter).
  if (bounds) {
    const r = cfg.SUB_RADIUS ?? 0;
    const cx = clamp(x, bounds.x0 + r, bounds.x1 - r);
    const cy = clamp(y, bounds.y0 + r, bounds.y1 - r);
    if (cx !== x || cy !== y) speed = 0;
    x = cx;
    y = cy;
  }
  return { ...you, h, speed, x, y };
}
