// Thin 2D layer drawn over the 3D first-person view: the crosshair (exactly the
// torpedo line, dead ahead) and the heading tape. Sizes scale with the window.

import { headingTicks } from "./lib/refs.js";

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/** UI scale for a W x H canvas in CSS pixels: 1 at 1280 x 720, clamped. */
export function uiScale(W, H) {
  return Math.min(1.6, Math.max(0.65, Math.min(W / 1280, H / 720)));
}

export function drawOverlay(ctx, { you, W, H, cfg, dpr = 1 }) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!you) return;
  const k = uiScale(W, H);
  drawCrosshair(ctx, W / 2, H / 2, k);
  drawTape(ctx, you.h, cfg, W, k);
}

function drawCrosshair(ctx, cx, cy, k) {
  const a = 22 * k;
  const b = 7 * k;
  ctx.strokeStyle = "rgba(170, 240, 255, 0.6)";
  ctx.lineWidth = Math.max(1, 1.5 * k);
  ctx.beginPath();
  ctx.moveTo(cx - a, cy);
  ctx.lineTo(cx - b, cy);
  ctx.moveTo(cx + b, cy);
  ctx.lineTo(cx + a, cy);
  ctx.moveTo(cx, cy - a * 0.7);
  ctx.lineTo(cx, cy - b);
  ctx.moveTo(cx, cy + b);
  ctx.lineTo(cx, cy + a * 0.7);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 2 * k, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(170, 240, 255, 0.7)";
  ctx.fill();
}

function drawTape(ctx, h, cfg, W, k) {
  const top = Math.round(14 * k);
  const th = Math.round(28 * k);
  const x0 = W * 0.25;
  const w = W * 0.5;
  ctx.save();
  ctx.fillStyle = "rgba(2, 14, 20, 0.55)";
  ctx.strokeStyle = "rgba(120, 200, 220, 0.25)";
  ctx.beginPath();
  ctx.roundRect(x0, top, w, th, 6 * k);
  ctx.fill();
  ctx.stroke();
  ctx.clip();
  ctx.strokeStyle = "rgba(150, 210, 225, 0.75)";
  ctx.fillStyle = "rgba(200, 238, 248, 0.92)";
  ctx.font = `${Math.round(11 * k)}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.lineWidth = 1;
  ctx.beginPath();
  // The tape spans the whole lamp cone across the middle half of the screen.
  const ticks = headingTicks(h, cfg.VIEW_FOV, cfg.HEADING_TICK_STEP * (180 / Math.PI));
  for (const t of ticks) {
    const x = Math.round(x0 + t.screenX * w) + 0.5;
    const len = (t.label ? 9 : t.deg % 30 === 0 ? 6 : 4) * k;
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + len);
  }
  ctx.stroke();
  for (const t of ticks) if (t.label) ctx.fillText(t.label, x0 + t.screenX * w, top + 11 * k);
  ctx.fillStyle = "rgba(170, 255, 200, 0.95)";
  ctx.beginPath();
  ctx.moveTo(W / 2 - 5 * k, top + th);
  ctx.lineTo(W / 2 + 5 * k, top + th);
  ctx.lineTo(W / 2, top + th - 6 * k);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
