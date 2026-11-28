// HUD overlay (PLAN 6.3): cooldown bars, speed gauge (with reverse), score,
// round timer, shrink warning and round overlays. The two pure helpers at the
// top are unit tested; drawHud only draws.

import { CONFIG } from "../shared/config.js";
import { clamp } from "../shared/math.js";

/** Fraction of a cooldown still to wait, clamped to [0, 1] (0 = ready). */
export function cooldownFraction(remaining, total) {
  if (!(total > 0)) return 0;
  return clamp(remaining / total, 0, 1);
}

/** Maps -SUB_MAX_REVERSE..SUB_MAX_SPEED onto -1..1, with 0 at rest. */
export function speedGauge(speed, cfg = CONFIG) {
  if (speed >= 0) return clamp(speed / cfg.SUB_MAX_SPEED, 0, 1);
  return clamp(speed / cfg.SUB_MAX_REVERSE, -1, 0);
}

/** "1:05" */
export function formatTime(s) {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

/** True once the arena has started shrinking. */
export function isShrinking(round, cfg = CONFIG) {
  if (!round) return false;
  const b = round.bounds;
  return round.shrink > 0 || (b && (b.x1 - b.x0 < cfg.ARENA_W - 1e-6 || b.y1 - b.y0 < cfg.ARENA_H - 1e-6));
}

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

function bar(ctx, x, y, w, h, readyFrac, label, color) {
  ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = readyFrac >= 1 ? color : "rgba(120, 140, 150, 0.8)";
  ctx.fillRect(x, y, w * readyFrac, h);
  ctx.strokeStyle = "rgba(160, 220, 235, 0.5)";
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.fillStyle = "rgba(200, 235, 245, 0.9)";
  ctx.font = `12px ${FONT}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(label, x + 6, y + h / 2 + 1);
}

/**
 * Draws the HUD. `view` = {state, overlay, W, H, now, cfg, mutedLabel}.
 * Leaves the top-left free for the minimap.
 */
export function drawHud(ctx, { state, overlay, W, H, now = 0, cfg = CONFIG }) {
  const you = state.you;
  const round = state.round;
  ctx.save();

  if (you) {
    // Cooldowns, bottom-left.
    const bw = Math.min(220, W * 0.2);
    const x = 28;
    const y = H - 92;
    const ping = 1 - cooldownFraction(you.cdPing, cfg.PING_COOLDOWN);
    const torp = 1 - cooldownFraction(you.cdTorp, cfg.TORP_COOLDOWN);
    bar(ctx, x, y, bw, 20, ping, ping >= 1 ? "PING  ready  [Space]" : `PING  ${you.cdPing.toFixed(1)}s`, "rgba(90, 210, 240, 0.85)");
    bar(ctx, x, y + 28, bw, 20, torp, torp >= 1 ? "TORPEDO  ready  [F]" : `TORPEDO  ${you.cdTorp.toFixed(1)}s`, "rgba(240, 120, 90, 0.85)");

    // Speed gauge, bottom-right: vertical, 0 in the middle third, reverse below.
    const g = speedGauge(you.speed, cfg);
    const gx = W - 58;
    const gh = 120;
    const gy = H - 40 - gh;
    const zero = gy + gh * (cfg.SUB_MAX_SPEED / (cfg.SUB_MAX_SPEED + cfg.SUB_MAX_REVERSE));
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    ctx.fillRect(gx, gy, 18, gh);
    ctx.fillStyle = g >= 0 ? "rgba(120, 230, 160, 0.85)" : "rgba(240, 190, 90, 0.9)";
    if (g >= 0) ctx.fillRect(gx, zero - (zero - gy) * g, 18, (zero - gy) * g);
    else ctx.fillRect(gx, zero, 18, (gy + gh - zero) * -g);
    ctx.strokeStyle = "rgba(160, 220, 235, 0.5)";
    ctx.strokeRect(gx + 0.5, gy + 0.5, 17, gh - 1);
    ctx.beginPath();
    ctx.moveTo(gx - 4, zero);
    ctx.lineTo(gx + 22, zero);
    ctx.stroke();
    ctx.fillStyle = "rgba(200, 235, 245, 0.9)";
    ctx.font = `12px ${FONT}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(you.speed < 0 ? "REV" : "FWD", gx - 8, gy + 8);
    ctx.fillText(`${Math.round(you.speed)}`, gx - 8, zero);
  }

  if (round) {
    // Score and timer, top-right.
    const [a, b] = round.scores;
    const mine = state.myIndex;
    const score = mine === null ? `${a} – ${b}` : `YOU ${round.scores[mine]} – ${round.scores[1 - mine]} THEM`;
    ctx.fillStyle = "rgba(200, 235, 245, 0.92)";
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    ctx.font = `15px ${FONT}`;
    ctx.fillText(`ROUND ${round.n}   ${score}`, W - 28, 46);
    ctx.font = `22px ${FONT}`;
    ctx.fillText(formatTime(round.timeLeft), W - 28, 68);
    if (isShrinking(round, cfg) && round.phase === "play") {
      const blink = Math.floor(now * 2) % 2 === 0;
      ctx.fillStyle = blink ? "rgba(255, 170, 80, 0.95)" : "rgba(255, 170, 80, 0.55)";
      ctx.font = `13px ${FONT}`;
      ctx.fillText("ARENA SHRINKING", W - 28, 98);
    }
  }

  // Round overlays.
  if (overlay?.kind && overlay.kind !== "over") {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (overlay.kind === "countdown") {
      ctx.font = `bold 120px ${FONT}`;
      ctx.fillStyle = "rgba(200, 240, 255, 0.85)";
      ctx.fillText(overlay.text, W / 2, H * 0.4);
    } else {
      ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
      ctx.fillRect(0, H * 0.4 - 40, W, 80);
      ctx.font = `28px ${FONT}`;
      ctx.fillStyle = overlay.kind === "sunk" ? "rgba(255, 120, 100, 0.95)" : "rgba(200, 240, 255, 0.9)";
      ctx.fillText(overlay.text, W / 2, H * 0.4);
    }
  }
  ctx.restore();
}
