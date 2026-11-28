// Pure top-down world <-> screen transform for the minimap, reveal and spectator.
// Uniform scale (aspect ratio preserved), centred, with optional padding.
//
//   canvasSize: {w, h} (or {width, height})
//   arena:      {x0, y0, x1, y1} or {w, h} (origin at 0, 0)

function rectOf(a) {
  if ("x0" in a) return a;
  return { x0: 0, y0: 0, x1: a.w ?? a.width, y1: a.h ?? a.height };
}

function sizeOf(s) {
  return { w: s.w ?? s.width, h: s.h ?? s.height };
}

/** Returns {s, ox, oy}: screen = world * s + offset. */
export function fit(canvasSize, arena, pad = 0) {
  const r = rectOf(arena);
  const c = sizeOf(canvasSize);
  const aw = r.x1 - r.x0;
  const ah = r.y1 - r.y0;
  const cw = c.w - 2 * pad;
  const ch = c.h - 2 * pad;
  const s = Math.min(cw / aw, ch / ah);
  return { s, ox: pad + (cw - aw * s) / 2 - r.x0 * s, oy: pad + (ch - ah * s) / 2 - r.y0 * s };
}

export function worldToScreen(p, canvasSize, arena, pad = 0) {
  const f = fit(canvasSize, arena, pad);
  return { x: p.x * f.s + f.ox, y: p.y * f.s + f.oy };
}

export function screenToWorld(p, canvasSize, arena, pad = 0) {
  const f = fit(canvasSize, arena, pad);
  return { x: (p.x - f.ox) / f.s, y: (p.y - f.oy) / f.s };
}
