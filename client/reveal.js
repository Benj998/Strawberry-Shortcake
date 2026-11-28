// End-of-round reveal (PLAN 6.7). Only in phase "over": a top-down picture of
// result.truth (both subs, torpedo paths, where each ping was sent from). The
// only time a player sees anything other than the boundary and themselves on a map.

import { CONFIG } from "../shared/config.js";
import { fit } from "./lib/transform.js";

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const ARENA = { x0: 0, y0: 0, x1: CONFIG.ARENA_W, y1: CONFIG.ARENA_H };
const MINE = "rgba(150, 255, 190, 0.95)";
const THEIRS = "rgba(255, 130, 110, 0.95)";

function subMarker(ctx, x, y, h, r, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(h);
  ctx.beginPath();
  ctx.moveTo(r * 1.5, 0);
  ctx.lineTo(-r, r * 0.8);
  ctx.lineTo(-r * 0.5, 0);
  ctx.lineTo(-r, -r * 0.8);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/** Draws the reveal panel over the whole canvas. */
export function drawReveal(ctx, { result, myIndex, overlayText, W, H }) {
  ctx.save();
  ctx.fillStyle = "rgba(0, 6, 10, 0.82)";
  ctx.fillRect(0, 0, W, H);

  const pw = W * 0.78;
  const ph = H * 0.72;
  const px = (W - pw) / 2;
  const py = H * 0.17;
  const f = fit({ w: pw, h: ph }, ARENA, 10);
  const tx = (p) => px + p.x * f.s + f.ox;
  const ty = (p) => py + p.y * f.s + f.oy;

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(210, 240, 250, 0.95)";
  ctx.font = `bold 30px ${FONT}`;
  ctx.fillText(overlayText || "Round over", W / 2, H * 0.08);
  ctx.font = `13px ${FONT}`;
  ctx.fillStyle = "rgba(170, 210, 220, 0.8)";
  ctx.fillText("What really happened", W / 2, H * 0.13);

  ctx.strokeStyle = "rgba(140, 220, 240, 0.5)";
  ctx.lineWidth = 1;
  ctx.strokeRect(tx({ x: 0 }), ty({ y: 0 }), CONFIG.ARENA_W * f.s, CONFIG.ARENA_H * f.s);

  const truth = result?.truth;
  if (!truth) {
    ctx.fillStyle = "rgba(170, 210, 220, 0.8)";
    ctx.fillText("Waiting for the truth…", W / 2, H / 2);
    ctx.restore();
    return;
  }
  const colorOf = (owner) => (myIndex === null || myIndex === undefined ? (owner === 0 ? MINE : THEIRS) : owner === myIndex ? MINE : THEIRS);

  // Pings: where each was sent from, with the time.
  ctx.font = `11px ${FONT}`;
  for (const p of truth.pings ?? []) {
    if (typeof p.x !== "number" || typeof p.y !== "number") continue;
    ctx.strokeStyle = colorOf(p.owner);
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.arc(tx(p), ty(p), 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(tx(p), ty(p), 16, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (typeof p.at === "number") {
      ctx.fillStyle = colorOf(p.owner);
      ctx.fillText(`${p.at.toFixed(1)}s`, tx(p), ty(p) - 24);
    }
  }

  // Torpedo paths.
  ctx.setLineDash([6, 5]);
  ctx.lineWidth = 2;
  for (const t of truth.torpedoes ?? []) {
    const path = t.path ?? [];
    if (path.length < 2) continue;
    ctx.strokeStyle = colorOf(t.owner);
    ctx.beginPath();
    ctx.moveTo(tx(path[0]), ty(path[0]));
    for (const q of path.slice(1)) ctx.lineTo(tx(q), ty(q));
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Subs.
  (truth.subs ?? []).forEach((s, i) => {
    subMarker(ctx, tx(s), ty(s), s.h, 9, colorOf(i));
    ctx.fillStyle = colorOf(i);
    ctx.fillText(myIndex === null || myIndex === undefined ? `P${i + 1}` : i === myIndex ? "YOU" : "THEM", tx(s), ty(s) + 20);
  });
  ctx.restore();
}
