// Global map (PLAN 6.4, PARTS B.3). Draws the arena boundary (original edge
// faint, current round.bounds bright), your own sub, and a quick flash where each
// echo of YOUR ping came from, at the moment it reaches you. The pure part only
// takes (you, bounds, flashes), so it cannot show anything the server didn't send you.

import { CONFIG } from "../shared/config.js";
import { fit } from "./lib/transform.js";
import { echoFlashAlpha } from "./state.js";

export const ARENA = Object.freeze({ x0: 0, y0: 0, x1: CONFIG.ARENA_W, y1: CONFIG.ARENA_H });

/**
 * Shapes in inset pixel coordinates, origin at the inset's top-left.
 *   you:    {x, y, h}           (nothing else is read)
 *   bounds: {x0, y0, x1, y1}    current arena edge
 *   arena:  {x0, y0, x1, y1}    original edge (defaults to the full arena)
 *   size:   {w, h}              inset size in pixels
 *   flashes: [{x, y, alpha}]    echo points to flash (alpha 0..1); none by default
 * Returns [{type:"rect", role:"arena"}, {type:"rect", role:"bounds"}, {type:"sub"}, ...{type:"echo"}].
 */
export function minimapShapes(you, bounds, arena = ARENA, size = { w: 180, h: 120 }, flashes = []) {
  const f = fit(size, arena);
  const rect = (b, role) => ({
    type: "rect",
    role,
    x: b.x0 * f.s + f.ox,
    y: b.y0 * f.s + f.oy,
    w: (b.x1 - b.x0) * f.s,
    h: (b.y1 - b.y0) * f.s,
  });
  return [
    rect(arena, "arena"),
    rect(bounds ?? arena, "bounds"),
    { type: "sub", x: you.x * f.s + f.ox, y: you.y * f.s + f.oy, h: you.h, r: Math.max(4, size.h * 0.05) },
    ...flashes
      .filter((e) => e.alpha > 0)
      .map((e) => ({ type: "echo", x: e.x * f.s + f.ox, y: e.y * f.s + f.oy, alpha: e.alpha, r: Math.max(3, size.h * 0.035) })),
  ];
}

/**
 * The code path main.js uses: picks you, round.bounds and the recent echo flashes
 * (your own pings' echoes, see state.echoFlashes) out of the state, nothing else.
 */
export function minimapFromState(state, size, now = 0) {
  const flashes = (state.echoFlashes ?? []).map((e) => ({ x: e.x, y: e.y, alpha: echoFlashAlpha(now - e.at) }));
  return minimapShapes({ x: state.you.x, y: state.you.y, h: state.you.h }, state.round?.bounds, ARENA, size, flashes);
}

/** Inset size for a canvas: MINIMAP_HEIGHT_FRAC of the height, arena aspect. */
export function minimapSize(canvasH, cfg = CONFIG) {
  const h = Math.round(canvasH * cfg.MINIMAP_HEIGHT_FRAC);
  return { w: Math.round((h * cfg.ARENA_W) / cfg.ARENA_H), h };
}

/** Draws a shapes list at (ox, oy). `flash` brightens the inner edge (shrink started). */
export function drawMinimap(ctx, shapes, ox, oy, { flash = false } = {}) {
  ctx.save();
  ctx.translate(ox, oy);
  for (const s of shapes) {
    if (s.type === "rect" && s.role === "arena") {
      ctx.fillStyle = "rgba(0, 20, 30, 0.55)";
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.strokeStyle = "rgba(120, 200, 220, 0.25)";
      ctx.lineWidth = 1;
      ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w - 1, s.h - 1);
    } else if (s.type === "rect") {
      ctx.strokeStyle = flash ? "rgba(255, 170, 80, 0.95)" : "rgba(140, 230, 255, 0.85)";
      ctx.lineWidth = flash ? 2.5 : 1.5;
      ctx.strokeRect(s.x, s.y, s.w, s.h);
    } else if (s.type === "sub") {
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.h);
      ctx.beginPath();
      ctx.moveTo(s.r * 1.4, 0);
      ctx.lineTo(-s.r, s.r * 0.8);
      ctx.lineTo(-s.r * 0.5, 0);
      ctx.lineTo(-s.r, -s.r * 0.8);
      ctx.closePath();
      ctx.fillStyle = "rgba(170, 255, 200, 0.95)";
      ctx.fill();
      ctx.restore();
    } else if (s.type === "echo") {
      // A bright dot with a ring that grows as it fades: easy to catch in the corner of your eye.
      const grow = 1 + (1 - s.alpha) * 2.2;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r * grow, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 236, 140, ${0.8 * s.alpha})`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 250, 210, ${s.alpha})`;
      ctx.fill();
    }
  }
  ctx.restore();
}
