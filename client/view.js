// First-person renderer (PLAN 6.2, PARTS B.3). Draws the window only:
// seabed, marine snow, lit `visible` items, crosshair, heading tape and the hull
// frame. Never draws echoes, blips or bearing markers. All geometry comes from
// the pure modules in lib/ (view-math.js, refs.js).

import { CONFIG } from "../shared/config.js";
import { hashString, rng } from "../shared/math.js";
import { project } from "./lib/view-math.js";
import { snowField, updateSnow, headingTicks, seabedLines, SNOW_RADIUS } from "./lib/refs.js";

const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const SNOW_SEED = 0x5ea5;

/** Cosmetic world radius per kind. Rocks and wrecks are seeded by id (the protocol sends no radius). */
function radiusOf(item, cfg) {
  if (typeof item.r === "number") return item.r;
  const r = rng(hashString(String(item.id)));
  switch (item.kind) {
    case "sub":
      return cfg.SUB_RADIUS * 1.6;
    case "fish":
      return cfg.FISH_RADIUS;
    case "torpedo":
      return 2;
    case "rock":
      return cfg.ROCK_RADIUS[0] + r() * (cfg.ROCK_RADIUS[1] - cfg.ROCK_RADIUS[0]) * 0.5;
    case "wreck":
      return cfg.WRECK_RADIUS[0] + r() * (cfg.WRECK_RADIUS[1] - cfg.WRECK_RADIUS[0]) * 0.5;
    case "decoy":
      return 4;
    default:
      return 4;
  }
}

/** Jagged outline (unit radius), stable per id. */
const outlineCache = new Map();
function outline(id, n, jitter, stretch = 1) {
  const key = `${id}:${n}:${jitter}:${stretch}`;
  let pts = outlineCache.get(key);
  if (!pts) {
    const r = rng(hashString(String(id)));
    pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const k = 1 - jitter + r() * jitter * 1.3;
      pts.push([Math.cos(a) * k * stretch, Math.sin(a) * k * 0.75]);
    }
    if (outlineCache.size > 500) outlineCache.clear();
    outlineCache.set(key, pts);
  }
  return pts;
}

function poly(ctx, pts, cx, cy, s) {
  ctx.beginPath();
  ctx.moveTo(cx + pts[0][0] * s, cy + pts[0][1] * s);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(cx + pts[i][0] * s, cy + pts[i][1] * s);
  ctx.closePath();
}

/** Side-on factor in [0, 1]: 1 when the item is broadside, 0 when end-on. */
function broadside(item, you) {
  const b = Math.atan2(item.y - you.y, item.x - you.x);
  return Math.abs(Math.sin((item.h ?? 0) - b));
}

/** Lateral screen direction the item faces: +1 right, -1 left. */
function lateral(item, you) {
  return Math.sin((item.h ?? 0) - you.h) >= 0 ? 1 : -1;
}

function drawItem(ctx, item, p, you, focal, horizon, cfg, now) {
  const W = ctx.canvas.width;
  const x = p.screenX * W;
  const R = radiusOf(item, cfg);
  const pr = Math.min(R * focal * p.size, ctx.canvas.height * 2);
  ctx.globalAlpha = Math.max(0.12, p.alpha);

  switch (item.kind) {
    case "rock": {
      const y = horizon + pr * 0.25;
      poly(ctx, outline(item.id, 11, 0.35), x, y, pr);
      ctx.fillStyle = "#26231f";
      ctx.fill();
      ctx.lineWidth = Math.min(3, Math.max(1, pr * 0.03));
      ctx.strokeStyle = "#6d6455";
      ctx.stroke();
      break;
    }
    case "wreck": {
      const y = horizon + pr * 0.2;
      poly(ctx, outline(item.id, 14, 0.25, 1.6), x, y, pr);
      ctx.fillStyle = "#1f2422";
      ctx.fill();
      ctx.lineWidth = Math.min(3, Math.max(1, pr * 0.025));
      ctx.strokeStyle = "#5b6a5c";
      ctx.stroke();
      // A broken mast and portholes.
      ctx.beginPath();
      ctx.moveTo(x - pr * 0.3, y - pr * 0.5);
      ctx.lineTo(x - pr * 0.15, y - pr * 1.2);
      ctx.stroke();
      ctx.fillStyle = "#0a0c0b";
      for (let i = -2; i <= 2; i++) {
        ctx.beginPath();
        ctx.arc(x + i * pr * 0.35, y, pr * 0.07, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case "sub": {
      const len = pr * (0.45 + 1.6 * broadside(item, you));
      const hgt = pr * 0.42;
      const dir = lateral(item, you);
      ctx.beginPath();
      ctx.ellipse(x, horizon, Math.max(len, hgt), hgt, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#151a1d";
      ctx.fill();
      ctx.lineWidth = Math.min(3, Math.max(1, pr * 0.03));
      ctx.strokeStyle = "#4a5a63";
      ctx.stroke();
      // Conning tower.
      ctx.fillStyle = "#12171a";
      ctx.fillRect(x - hgt * 0.45 + dir * len * 0.15, horizon - hgt * 1.7, hgt * 0.9, hgt);
      ctx.strokeRect(x - hgt * 0.45 + dir * len * 0.15, horizon - hgt * 1.7, hgt * 0.9, hgt);
      // Dim cabin light.
      ctx.fillStyle = "rgba(255, 210, 120, 0.8)";
      ctx.beginPath();
      ctx.arc(x + dir * len * 0.55, horizon - hgt * 0.15, Math.max(1.5, hgt * 0.12), 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "fish": {
      const len = Math.max(2, pr * (0.3 + 0.6 * broadside(item, you)));
      const hgt = Math.max(1.2, pr * 0.25);
      const dir = lateral(item, you);
      const y = horizon + Math.sin(hashString(String(item.id)) + now * 2) * pr * 0.6;
      ctx.beginPath();
      ctx.ellipse(x, y, len, hgt, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#14262b";
      ctx.fill();
      ctx.lineWidth = Math.min(2, Math.max(1, pr * 0.05));
      ctx.strokeStyle = "#9fe7f0";
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - dir * len, y);
      ctx.lineTo(x - dir * len * 1.6, y - hgt);
      ctx.lineTo(x - dir * len * 1.6, y + hgt);
      ctx.closePath();
      ctx.fillStyle = "#6fbac4";
      ctx.fill();
      break;
    }
    case "torpedo": {
      const len = Math.max(3, pr * (1 + 5 * broadside(item, you)));
      const hgt = Math.max(1.5, pr);
      const dir = lateral(item, you);
      ctx.fillStyle = "#3a3f44";
      ctx.beginPath();
      ctx.ellipse(x, horizon, len, hgt, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(170, 50, 40, 0.75)";
      ctx.beginPath();
      ctx.ellipse(x - dir * len * 1.3, horizon, len * 0.5, hgt * 0.8, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case "decoy": {
      // Reserved placeholder buoy.
      ctx.strokeStyle = "#8a8f70";
      ctx.lineWidth = Math.max(1, pr * 0.1);
      ctx.beginPath();
      ctx.moveTo(x, horizon + pr * 2);
      ctx.lineTo(x, horizon - pr * 2);
      ctx.stroke();
      ctx.fillStyle = "#2c2f22";
      ctx.beginPath();
      ctx.arc(x, horizon, pr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (Math.floor(now * 2) % 2 === 0) {
        ctx.fillStyle = "rgba(255, 240, 160, 0.9)";
        ctx.beginPath();
        ctx.arc(x, horizon - pr * 2, Math.max(1.5, pr * 0.3), 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    default: {
      ctx.fillStyle = "#30363a";
      ctx.beginPath();
      ctx.arc(x, horizon, Math.max(2, pr), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/**
 * createView(canvas, cfg) -> {render(state, you, now), stats}
 *   state: the reducer state (only `visible` is read here)
 *   you:   predicted own sub {x, y, h, speed}
 *   now:   seconds, for cosmetic animation (sway, fish wiggle)
 */
export function createView(canvas, cfg = CONFIG) {
  const ctx = canvas.getContext("2d");
  const snow = snowField(SNOW_SEED, cfg.SNOW_COUNT);
  const snowCfg = { ...cfg, VIEW_AMBIENT: 0, VIEW_LAMP_RANGE: SNOW_RADIUS };
  const stats = { items: 0, snow: 0, ms: 0 };
  let cached = { W: 0, H: 0 };

  function backdrop(W, H, horizon) {
    if (cached.W === W && cached.H === H && cached.horizon === horizon) return cached;
    const floor = ctx.createLinearGradient(0, horizon, 0, H);
    floor.addColorStop(0, "rgba(10, 22, 26, 0)");
    floor.addColorStop(1, "rgba(16, 30, 32, 0.9)");
    const lamp = ctx.createRadialGradient(W / 2, horizon, 0, W / 2, horizon, W * 0.45);
    lamp.addColorStop(0, "rgba(70, 120, 130, 0.16)");
    lamp.addColorStop(0.6, "rgba(30, 60, 70, 0.05)");
    lamp.addColorStop(1, "rgba(0, 0, 0, 0)");
    const vignette = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.55);
    vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
    vignette.addColorStop(1, "rgba(0, 0, 0, 0.85)");
    cached = { W, H, horizon, floor, lamp, vignette };
    return cached;
  }

  function render(state, you, now = 0) {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    const W = canvas.width;
    const H = canvas.height;
    const focal = W / cfg.VIEW_FOV; // px per radian
    const sway = Math.sin(now * 0.7) * H * 0.004;
    const horizon = Math.round(H * 0.5 + sway);
    const bg = backdrop(W, H, horizon);

    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);

    if (!you) {
      stats.ms = 0;
      return stats;
    }

    // Seabed.
    ctx.fillStyle = bg.floor;
    ctx.fillRect(0, horizon, W, H - horizon);
    ctx.strokeStyle = "rgba(90, 130, 125, 1)";
    const maxHalf = 0.4 * cfg.SEABED_STEP * focal;
    for (const l of seabedLines(you, cfg)) {
      const y = l.y * H + sway;
      const w = Math.min(maxHalf, (3 * focal) / l.dist);
      ctx.globalAlpha = 0.45 * l.alpha;
      ctx.lineWidth = Math.max(1, 3 * (6 / l.dist));
      ctx.beginPath();
      ctx.moveTo(l.screenX * W - w, y);
      ctx.lineTo(l.screenX * W + w, y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgba(60, 100, 105, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, horizon + 0.5);
    ctx.lineTo(W, horizon + 0.5);
    ctx.stroke();

    // Faint lamp cone.
    ctx.fillStyle = bg.lamp;
    ctx.fillRect(0, 0, W, H);

    // Marine snow.
    updateSnow(snow, you);
    ctx.fillStyle = "rgb(200, 225, 225)";
    let ns = 0;
    for (const s of snow.particles) {
      const p = project(s, you, snowCfg);
      if (!p.visible) continue;
      const r = Math.min(3.5, Math.max(0.6, s.s * focal * p.size * 0.12));
      ctx.globalAlpha = 0.85 * p.alpha;
      ctx.fillRect(p.screenX * W - r / 2, horizon + s.z * 10 * focal * p.size - r / 2, r, r);
      ns++;
    }
    ctx.globalAlpha = 1;

    // Lit items, far to near. The server decides what is visible; projection places it.
    const items = [];
    for (const item of state.visible ?? []) items.push({ item, p: project(item, you, cfg) });
    items.sort((a, b) => b.p.dist - a.p.dist);
    for (const { item, p } of items) drawItem(ctx, item, p, you, focal, horizon, cfg, now);

    // Crosshair: exactly the torpedo line (dead ahead).
    const cx = W / 2;
    ctx.strokeStyle = "rgba(170, 240, 255, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 22, horizon);
    ctx.lineTo(cx - 7, horizon);
    ctx.moveTo(cx + 7, horizon);
    ctx.lineTo(cx + 22, horizon);
    ctx.moveTo(cx, horizon - 16);
    ctx.lineTo(cx, horizon - 6);
    ctx.moveTo(cx, horizon + 6);
    ctx.lineTo(cx, horizon + 16);
    ctx.stroke();

    // Vignette, then the hull frame and heading tape on top.
    ctx.fillStyle = bg.vignette;
    ctx.fillRect(0, 0, W, H);
    drawFrame(ctx, W, H);
    drawTape(ctx, you.h, cfg, W);

    stats.items = items.length;
    stats.snow = ns;
    stats.ms = typeof performance !== "undefined" ? performance.now() - t0 : 0;
    return stats;
  }

  return { render, stats };
}

function drawFrame(ctx, W, H) {
  const b = Math.max(10, Math.round(Math.min(W, H) * 0.018));
  ctx.lineWidth = b;
  ctx.strokeStyle = "#11171a";
  ctx.strokeRect(b / 2, b / 2, W - b, H - b);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#2c3a40";
  ctx.strokeRect(b + 0.5, b + 0.5, W - 2 * b - 1, H - 2 * b - 1);
  // Rivets.
  ctx.fillStyle = "#33434a";
  const step = 64;
  for (let x = step / 2; x < W; x += step) {
    ctx.fillRect(x - 1.5, b / 2 - 1.5, 3, 3);
    ctx.fillRect(x - 1.5, H - b / 2 - 1.5, 3, 3);
  }
  for (let y = step / 2; y < H; y += step) {
    ctx.fillRect(b / 2 - 1.5, y - 1.5, 3, 3);
    ctx.fillRect(W - b / 2 - 1.5, y - 1.5, 3, 3);
  }
}

function drawTape(ctx, h, cfg, W) {
  const top = Math.max(12, Math.round(W * 0.012)) + 4;
  ctx.save();
  ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
  ctx.fillRect(W * 0.2, top, W * 0.6, 26);
  ctx.beginPath();
  ctx.rect(W * 0.2, top, W * 0.6, 26);
  ctx.clip();
  ctx.strokeStyle = "rgba(150, 210, 225, 0.7)";
  ctx.fillStyle = "rgba(190, 235, 245, 0.9)";
  ctx.font = `11px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.lineWidth = 1;
  ctx.beginPath();
  const ticks = headingTicks(h, cfg.VIEW_FOV, cfg.HEADING_TICK_STEP * (180 / Math.PI));
  for (const t of ticks) {
    const x = Math.round(t.screenX * W) + 0.5;
    const len = t.label ? 9 : t.deg % 30 === 0 ? 6 : 4;
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + len);
  }
  ctx.stroke();
  for (const t of ticks) if (t.label) ctx.fillText(t.label, t.screenX * W, top + 11);
  // Own heading caret.
  ctx.fillStyle = "rgba(170, 255, 200, 0.9)";
  ctx.beginPath();
  ctx.moveTo(W / 2 - 5, top + 26);
  ctx.lineTo(W / 2 + 5, top + 26);
  ctx.lineTo(W / 2, top + 20);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
