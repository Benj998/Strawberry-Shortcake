// Browser entry point. Wires the WebSocket, keyboard and animation loop into the
// DOM-free client core (lib/client.js). All game logic lives in pure modules.

import { CONFIG } from "../shared/config.js";
import { wsUrl, parseConnectQuery } from "../shared/protocol.js";
import { missingAudioExports } from "../shared/audio-api.js";
import { createClient, silentAudio } from "./lib/client.js";
import { GAME_KEYS } from "./lib/input.js";
import { predictYou } from "./lib/view-math.js";
import { overlayFor } from "./state.js";
import { createNet } from "./net.js";
import { createView } from "./view.js";
import { drawHud } from "./hud.js";
import { minimapFromState, minimapSize, drawMinimap } from "./minimap.js";
import { drawReveal } from "./reveal.js";

const params = new URLSearchParams(location.search);
const { room, role } = parseConnectQuery(location.search);
// A spectator URL on the player page: hand over without ever opening a player socket.
const isSpectator = role === "spectator";
if (isSpectator) location.replace(`spectate.html?room=${encodeURIComponent(room)}`);
const debug = params.get("debug") === "1";

const canvas = document.getElementById("view");
const ctx = canvas.getContext("2d");
const diveBtn = document.getElementById("dive");
const intro = document.getElementById("intro");
const muteBtn = document.getElementById("mute");
const statusEl = document.getElementById("status");

const nowS = () => performance.now() / 1000;
let net = null;
const client = createClient({ audio: silentAudio(), send: (m) => net?.send(m) });

// Part C's audio module. Until it exists (or if it fails to load) the game runs silent.
const audioReady = import("./audio.js")
  .then((mod) => {
    const missing = missingAudioExports(mod);
    if (missing.length) throw new Error(`audio.js is missing ${missing.join(", ")}`);
    return mod;
  })
  .catch((err) => {
    console.warn("Audio unavailable, running silent:", err.message);
    return silentAudio();
  });

let msgCount = 0;
let msgRate = 0;
let lastRateAt = nowS();
if (!isSpectator) net = createNet({
  url: wsUrl(location.host, room, "player", location.protocol === "https:"),
  onMessage: (msg) => {
    msgCount++;
    client.onMessage(msg, nowS());
  },
  onStatus: (s) => {
    statusEl.textContent = s === "open" ? "" : s === "connecting" ? "connecting…" : "connection lost, reconnecting…";
    if (s !== "open") client.onDisconnect();
  },
});

// "Click to dive": browsers only allow audio after a user gesture.
diveBtn.addEventListener("click", async () => {
  diveBtn.disabled = true;
  const audio = await audioReady;
  try {
    await audio.initAudio();
  } catch (err) {
    console.warn("initAudio failed", err);
  }
  client.setAudio(audio);
  intro.hidden = true;
  muteBtn.hidden = false;
  canvas.focus();
});

let muted = false;
muteBtn.addEventListener("click", () => {
  muted = !muted;
  client.audio.setMuted(muted);
  muteBtn.textContent = muted ? "Sound off" : "Sound on";
  canvas.focus();
});

addEventListener("keydown", (e) => {
  if (!GAME_KEYS.has(e.code)) return;
  e.preventDefault();
  client.onKeyDown(e.code, nowS(), e.repeat);
});
addEventListener("keyup", (e) => {
  if (!GAME_KEYS.has(e.code)) return;
  e.preventDefault();
  client.onKeyUp(e.code, nowS());
});
addEventListener("blur", () => client.onBlur(nowS()));

// CSS-pixel canvas: HUD sizes stay readable and the view stays inside its 6 ms budget.
function resize() {
  canvas.width = innerWidth;
  canvas.height = innerHeight;
}
addEventListener("resize", resize);
resize();

const view = createView(canvas, CONFIG);
let frameMs = 0;
let shrinkStartedAt = null;

function frame() {
  const now = nowS();
  client.onFrame(now);
  const state = client.state;
  const W = canvas.width;
  const H = canvas.height;
  const t0 = performance.now();

  const playing = state.round?.phase === "play";
  const you = state.you ? (playing ? predictYou(state.you, client.input, now - state.receivedAt, CONFIG) : state.you) : null;
  view.render(state, you, now);

  if (state.you && state.round) {
    const size = minimapSize(H);
    // The inner edge flashes for the first few seconds after shrinking starts (PLAN 6.4).
    if (state.round.shrink > 0) shrinkStartedAt ??= now;
    else shrinkStartedAt = null;
    const shrinkFlash = shrinkStartedAt !== null && now - shrinkStartedAt < 3 && Math.floor(now * 3) % 2 === 0;
    // Only you and round.bounds go in (PLAN 6.4).
    drawMinimap(ctx, minimapFromState({ you: you ?? state.you, round: { bounds: state.round.bounds } }, size), 28, 46, { flash: shrinkFlash });
  }

  const overlay = overlayFor(state, now);
  drawHud(ctx, { state, overlay, W, H, now });
  if (overlay.reveal) drawReveal(ctx, { result: state.result, myIndex: state.myIndex, overlayText: overlay.text, W, H });

  frameMs = frameMs * 0.95 + (performance.now() - t0) * 0.05;
  if (now - lastRateAt >= 1) {
    msgRate = msgCount / (now - lastRateAt);
    msgCount = 0;
    lastRateAt = now;
  }
  if (debug) {
    ctx.fillStyle = "rgba(255, 255, 160, 0.9)";
    ctx.font = "12px monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      `frame ${frameMs.toFixed(2)} ms  view ${view.stats.ms.toFixed(2)} ms  items ${view.stats.items}  snow ${view.stats.snow}  msgs ${msgRate.toFixed(0)}/s`,
      28,
      H - 20,
    );
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
