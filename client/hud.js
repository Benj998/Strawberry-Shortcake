// HUD (PLAN 6.3) as an HTML/CSS overlay so it scales with the window and text never
// overflows: cooldown bars, speed gauge (with reverse), score, round timer, shrink and
// edge warnings, round banners. The pure helpers at the top are unit tested.

import { CONFIG } from "../shared/config.js";
import { clamp } from "../shared/math.js";
import { scoreLine, matchSeats, namesFrom } from "./lib/lobby-model.js";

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

/** Within this distance of the arena edge the HUD warns you. */
export const EDGE_WARN = 60;

/**
 * Text for a cooldown bar: {long, short, ready}. The CSS shows `short` when the
 * bar is too narrow for `long`, so labels never spill out of their boxes.
 */
export function cooldownLabel(name, key, remaining) {
  const ready = !(remaining > 0);
  return ready
    ? { long: `${name} ready [${key}]`, short: `${name} ✓`, ready }
    : { long: `${name} ${remaining.toFixed(1)}s`, short: `${remaining.toFixed(1)}s`, ready };
}

/** Everything the HUD shows, from state alone (pure, tested). */
export function hudModel(state, overlay, you, nearestEdge, now = 0, cfg = CONFIG) {
  const round = state.round;
  const out = { visible: !!you, bars: [], speed: null, score: null, timer: null, warnings: [], banner: null };
  if (you && you.hp > 0) { // sunk: no cooldowns or speed to show while you watch
    out.bars = [
      { id: "ping", fill: 1 - cooldownFraction(you.cdPing, cfg.PING_COOLDOWN), ...cooldownLabel("PING", "Space", you.cdPing) },
      { id: "torp", fill: 1 - cooldownFraction(you.cdTorp, cfg.TORP_COOLDOWN), ...cooldownLabel("TORPEDO", "F", you.cdTorp) },
    ];
    out.speed = { gauge: speedGauge(you.speed, cfg), value: Math.round(you.speed), reverse: you.speed < 0 };
  }
  if (round) {
    // Everyone in the match: "YOU 1 · P2 0 · P3 1".
    out.score = scoreLine(round.scores, matchSeats(state.lobby), state.myIndex, namesFrom(state.lobby));
    out.round = round.n;
    out.timer = formatTime(round.timeLeft);
    if (round.phase === "play") {
      if (isShrinking(round, cfg)) out.warnings.push({ id: "shrink", text: "ARENA SHRINKING", blink: Math.floor(now * 2) % 2 === 0 });
      if (nearestEdge < EDGE_WARN) out.warnings.push({ id: "edge", text: "ARENA EDGE", blink: false });
    }
  }
  if (overlay?.kind && overlay.kind !== "over" && overlay.kind !== "lobby") out.banner = { kind: overlay.kind, text: overlay.text };
  return out;
}

// --- DOM --------------------------------------------------------------------------

function el(tag, cls, parent, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

/** Builds the HUD inside `root` and returns {update(model)}. */
export function createHud(root) {
  root.classList.add("hud");
  const tr = el("div", "hud-tr panel", root);
  const roundEl = el("div", "hud-round", tr);
  const timerEl = el("div", "hud-timer", tr);
  const warnEl = el("div", "hud-warnings", tr);

  const bl = el("div", "hud-bl", root);
  const bars = {};
  for (const id of ["ping", "torp"]) {
    const bar = el("div", `bar bar-${id}`, bl);
    const fill = el("div", "bar-fill", bar);
    const long = el("span", "bar-label long", bar);
    const short = el("span", "bar-label short", bar);
    bars[id] = { bar, fill, long, short };
  }

  const br = el("div", "hud-br panel", root);
  const gauge = el("div", "gauge", br);
  const fwd = el("div", "gauge-fwd", gauge);
  const rev = el("div", "gauge-rev", gauge);
  el("div", "gauge-zero", gauge);
  const speedEl = el("div", "gauge-value", br);

  const banner = el("div", "hud-banner", root);
  const edge = el("div", "hud-edge", root, "◀ ARENA EDGE ▶");

  let lastBanner = "";
  return {
    update(m) {
      root.hidden = !m.visible && !m.banner;
      for (const b of m.bars) {
        const x = bars[b.id];
        x.fill.style.transform = `scaleX(${b.fill})`;
        x.bar.classList.toggle("ready", b.ready);
        x.long.textContent = b.long;
        x.short.textContent = b.short;
      }
      bl.hidden = m.bars.length === 0;
      br.hidden = !m.speed;
      if (m.speed) {
        const g = m.speed.gauge;
        fwd.style.transform = `scaleY(${Math.max(0, g)})`;
        rev.style.transform = `scaleY(${Math.max(0, -g)})`;
        speedEl.textContent = `${m.speed.reverse ? "REV" : "FWD"} ${Math.abs(m.speed.value)}`;
        br.classList.toggle("reverse", m.speed.reverse);
      }
      tr.hidden = !m.score;
      if (m.score) {
        roundEl.textContent = `ROUND ${m.round}   ${m.score}`;
        timerEl.textContent = m.timer;
      }
      const warn = m.warnings.filter((w) => w.id !== "edge");
      warnEl.textContent = warn.map((w) => w.text).join("  ");
      warnEl.classList.toggle("dim", warn.some((w) => !w.blink));
      edge.classList.toggle("on", m.warnings.some((w) => w.id === "edge"));
      const key = m.banner ? `${m.banner.kind}:${m.banner.text}` : "";
      if (key !== lastBanner) {
        banner.textContent = m.banner?.text ?? "";
        banner.className = `hud-banner ${m.banner ? `on ${m.banner.kind}` : ""}`;
        lastBanner = key;
      }
    },
  };
}
