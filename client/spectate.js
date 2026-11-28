// Spectator / projector view (PLAN 6.8). Full truth from `full` messages:
// both subs, torpedoes, fish, rocks, expanding ping rings, and for each player
// a dotted line from where their recent enemy echo came from to where the enemy
// really is now, labelled with its age.

import { CONFIG } from "../shared/config.js";
import { wsUrl, parseConnectQuery } from "../shared/protocol.js";
import { fit } from "./lib/transform.js";
import { echoLines, createRingTracker } from "./lib/spectate-math.js";
import { formatTime } from "./hud.js";
import { createNet } from "./net.js";

const { room } = parseConnectQuery(location.search);
const canvas = document.getElementById("map");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");
const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const ARENA = { x0: 0, y0: 0, x1: CONFIG.ARENA_W, y1: CONFIG.ARENA_H };
const COLORS = ["rgba(120, 230, 255, 0.95)", "rgba(255, 150, 110, 0.95)"];

let full = null;
let lastResult = null;
const rings = createRingTracker(CONFIG.C);

createNet({
  url: wsUrl(location.host, room, "spectator", location.protocol === "https:"),
  onMessage: (msg) => {
    if (msg.t === "full") full = msg;
    else if (msg.t === "result") lastResult = msg;
  },
  onStatus: (s) => (statusEl.textContent = s === "open" ? "" : `${s}…`),
});

function resize() {
  canvas.width = innerWidth;
  canvas.height = innerHeight;
}
addEventListener("resize", resize);
resize();

function triangle(x, y, h, r, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(h);
  ctx.beginPath();
  ctx.moveTo(r * 1.5, 0);
  ctx.lineTo(-r, r * 0.85);
  ctx.lineTo(-r * 0.5, 0);
  ctx.lineTo(-r, -r * 0.85);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function frame() {
  const W = canvas.width;
  const H = canvas.height;
  const now = performance.now() / 1000;
  ctx.fillStyle = "#02070a";
  ctx.fillRect(0, 0, W, H);
  if (!full) {
    ctx.fillStyle = "#6f97a3";
    ctx.font = `16px ${FONT}`;
    ctx.textAlign = "center";
    ctx.fillText("Waiting for the game…", W / 2, H / 2);
    requestAnimationFrame(frame);
    return;
  }
  const f = fit({ w: W, h: H - 50 }, ARENA, 24);
  const X = (p) => p.x * f.s + f.ox;
  const Y = (p) => p.y * f.s + f.oy + 50;
  const S = (r) => r * f.s;

  // Arena and current bounds.
  ctx.fillStyle = "#04121a";
  ctx.fillRect(X({ x: 0 }), Y({ y: 0 }), S(CONFIG.ARENA_W), S(CONFIG.ARENA_H));
  const b = full.round?.bounds;
  if (b) {
    ctx.strokeStyle = full.round.shrink > 0 ? "rgba(255, 170, 80, 0.9)" : "rgba(120, 200, 220, 0.6)";
    ctx.lineWidth = 2;
    ctx.strokeRect(X({ x: b.x0 }), Y({ y: b.y0 }), S(b.x1 - b.x0), S(b.y1 - b.y0));
  }

  // Rocks and wrecks.
  for (const r of full.rocks ?? []) {
    ctx.beginPath();
    ctx.arc(X(r), Y(r), S(r.r ?? 20), 0, Math.PI * 2);
    ctx.fillStyle = r.kind === "wreck" ? "#24302b" : "#2b2722";
    ctx.fill();
    ctx.strokeStyle = "#5d574b";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Ping rings.
  for (const ring of rings.update(full, now)) {
    ctx.beginPath();
    ctx.arc(X(ring), Y(ring), S(ring.r), 0, Math.PI * 2);
    ctx.strokeStyle = COLORS[ring.owner] ?? "#fff";
    ctx.globalAlpha = Math.max(0, 0.6 - ring.r / 1500);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Fish.
  ctx.fillStyle = "rgba(160, 230, 240, 0.8)";
  for (const fsh of full.fish ?? []) ctx.fillRect(X(fsh) - 1.5, Y(fsh) - 1.5, 3, 3);

  // Torpedoes.
  for (const t of full.torpedoes ?? []) {
    ctx.strokeStyle = COLORS[t.owner] ?? "#fff";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(X(t), Y(t));
    ctx.lineTo(X(t) - Math.cos(t.h ?? 0) * 10, Y(t) - Math.sin(t.h ?? 0) * 10);
    ctx.stroke();
  }

  // Echo-to-truth lines.
  ctx.font = `12px ${FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  for (const l of echoLines(full)) {
    const c = COLORS[l.player] ?? "#fff";
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = c;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(X({ x: l.x0 }), Y({ y: l.y0 }));
    ctx.lineTo(X({ x: l.x1 }), Y({ y: l.y1 }));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(X({ x: l.x0 }), Y({ y: l.y0 }), 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = c;
    ctx.fillText(l.label, X({ x: l.x0 }) + 6, Y({ y: l.y0 }) - 4);
  }

  // Subs, with their lamp cones.
  (full.subs ?? []).forEach((s, i) => {
    ctx.beginPath();
    ctx.moveTo(X(s), Y(s));
    ctx.arc(X(s), Y(s), S(CONFIG.VIEW_LAMP_RANGE), s.h - CONFIG.VIEW_FOV / 2, s.h + CONFIG.VIEW_FOV / 2);
    ctx.closePath();
    ctx.fillStyle = i === 0 ? "rgba(120, 230, 255, 0.08)" : "rgba(255, 150, 110, 0.08)";
    ctx.fill();
    triangle(X(s), Y(s), s.h, Math.max(6, S(CONFIG.SUB_RADIUS) * 1.4), COLORS[i] ?? "#fff");
    ctx.fillStyle = COLORS[i] ?? "#fff";
    ctx.fillText(`P${i + 1}`, X(s) + 10, Y(s) - 8);
  });

  // Header.
  const rd = full.round;
  ctx.fillStyle = "rgba(210, 240, 250, 0.95)";
  ctx.font = `18px ${FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  if (rd) {
    const phase = rd.phase === "over" && lastResult ? `over, ${lastResult.winner === null ? "draw" : `P${lastResult.winner + 1} wins`}` : rd.phase;
    ctx.fillText(`ROUND ${rd.n}   P1 ${rd.scores[0]} – ${rd.scores[1]} P2   ${formatTime(rd.timeLeft)}   ${phase}`, 24, 26);
  }
  ctx.textAlign = "right";
  ctx.font = `12px ${FONT}`;
  ctx.fillStyle = "rgba(160, 200, 210, 0.8)";
  ctx.fillText("dotted line: where an echo said the enemy was  →  where it really is now", W - 24, 26);

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
