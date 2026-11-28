// Browser entry point. Wires the WebSocket, keyboard and animation loop into the
// DOM-free client core (lib/client.js). All game logic lives in pure modules; this
// file only connects them to the 3D view, the HTML HUD, the replay and settings.

import { CONFIG, withOverrides } from "../shared/config.js";
import { wsUrl, parseConnectQuery } from "../shared/protocol.js";
import { missingAudioExports } from "../shared/audio-api.js";
import { createClient, silentAudio } from "./lib/client.js";
import { GAME_KEYS } from "./lib/input.js";
import { predictYou } from "./lib/view-math.js";
import { overlayFor, outcomeFor } from "./state.js";
import { createNet } from "./net.js";
import { createView } from "./view.js";
import { createHud, hudModel } from "./hud.js";
import { drawOverlay } from "./overlay.js";
import { minimapFromState, minimapSize, drawMinimap } from "./minimap.js";
import { createReveal } from "./reveal.js";
import { createSettings } from "./settings.js";

const params = new URLSearchParams(location.search);
const { room, role } = parseConnectQuery(location.search);
// A spectator URL on the player page: hand over without ever opening a player socket.
const isSpectator = role === "spectator";
if (isSpectator) location.replace(`spectate.html?room=${encodeURIComponent(room)}`);
const debug = params.get("debug") === "1";

const canvas = document.getElementById("view");
const overlayCanvas = document.getElementById("overlay");
const octx = overlayCanvas.getContext("2d");
const miniCanvas = document.getElementById("minimap");
const mctx = miniCanvas.getContext("2d");
const diveBtn = document.getElementById("dive");
const intro = document.getElementById("intro");
const muteBtn = document.getElementById("mute");
const statusEl = document.getElementById("status");
const outcomeEl = document.getElementById("outcome");
const outcomeTitle = outcomeEl.querySelector(".outcome-title");
const outcomeDetail = outcomeEl.querySelector(".outcome-detail");
let outcomeKey = "";

const nowS = () => performance.now() / 1000;
let net = null;
const client = createClient({ audio: silentAudio(), send: (m) => net?.send(m) });

// The room's live config (settings panel). Every state message may carry overrides.
let liveCfg = CONFIG;
let liveCfgKey = "{}";
function applyRoomConfig(overrides) {
  const key = JSON.stringify(overrides ?? {});
  if (key === liveCfgKey) return;
  liveCfgKey = key;
  try {
    liveCfg = withOverrides(overrides ?? {}, CONFIG);
  } catch (err) {
    console.warn("ignoring bad room config", err);
    return;
  }
  client.audio.setConfig?.(liveCfg);
  settings.refresh(liveCfg);
}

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
    if (msg.config) applyRoomConfig(msg.config);
    client.onMessage(msg, nowS());
  },
  onStatus: (s) => {
    statusEl.textContent = s === "open" ? "" : s === "connecting" ? "connecting…" : "connection lost, reconnecting…";
    if (s !== "open") client.onDisconnect();
  },
});

const settings = createSettings({ room, getConfig: () => liveCfg, onOpenChange: (open) => !open && canvas.focus() });
settings.refresh(liveCfg);

// "Click to dive": browsers only allow audio after a user gesture.
diveBtn.addEventListener("click", async () => {
  diveBtn.disabled = true;
  const audio = await audioReady;
  try {
    await audio.initAudio();
  } catch (err) {
    console.warn("initAudio failed", err);
  }
  audio.setConfig?.(liveCfg);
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
  if (!GAME_KEYS.has(e.code) || settings.open) return;
  e.preventDefault();
  client.onKeyDown(e.code, nowS(), e.repeat);
});
addEventListener("keyup", (e) => {
  if (!GAME_KEYS.has(e.code)) return;
  e.preventDefault();
  client.onKeyUp(e.code, nowS());
});
addEventListener("blur", () => client.onBlur(nowS()));

const view = createView(canvas, CONFIG);
const hud = createHud(document.getElementById("hud"));
const reveal = createReveal(document.getElementById("reveal"), { cfg: CONFIG });

// Every canvas follows the window, including resizes after loading.
let size = { W: 0, H: 0, dpr: 0 };
function resize() {
  const W = innerWidth;
  const H = innerHeight;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  if (W === size.W && H === size.H && dpr === size.dpr) return;
  size = { W, H, dpr };
  view.resize(W, H);
  overlayCanvas.width = Math.round(W * dpr);
  overlayCanvas.height = Math.round(H * dpr);
  const m = minimapSize(H, CONFIG);
  miniCanvas.style.width = `${m.w}px`;
  miniCanvas.style.height = `${m.h}px`;
  miniCanvas.width = Math.round(m.w * dpr);
  miniCanvas.height = Math.round(m.h * dpr);
}
addEventListener("resize", resize);
resize();

let frameMs = 0;
let shrinkStartedAt = null;

function frame() {
  resize(); // cheap; also catches zoom / DPR changes that fire no resize event
  const now = nowS();
  client.onFrame(now);
  const state = client.state;
  const { W, H, dpr } = size;
  const t0 = performance.now();

  const playing = state.round?.phase === "play";
  const you = state.you
    ? playing
      ? predictYou(state.you, client.input, now - state.receivedAt, liveCfg, 0.1, state.round?.bounds)
      : state.you
    : null;
  const stats = view.render(state, you, now, liveCfg);
  drawOverlay(octx, { you, W, H, cfg: liveCfg, dpr });

  // Minimap: only you and round.bounds go in (PLAN 6.4).
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  mctx.clearRect(0, 0, miniCanvas.width, miniCanvas.height);
  miniCanvas.hidden = !(state.you && state.round);
  if (state.you && state.round) {
    if (state.round.shrink > 0) shrinkStartedAt ??= now;
    else shrinkStartedAt = null;
    const shrinkFlash = shrinkStartedAt !== null && now - shrinkStartedAt < 3 && Math.floor(now * 3) % 2 === 0;
    const m = minimapSize(H, CONFIG);
    drawMinimap(mctx, minimapFromState({ you: you ?? state.you, round: { bounds: state.round.bounds } }, m), 0, 0, { flash: shrinkFlash });
  }

  const overlay = overlayFor(state, now, liveCfg);
  hud.update(hudModel(state, overlay, you, stats.nearestEdge ?? Infinity, now, liveCfg));
  // End of round: YOU WIN / YOU LOSE for 2 s, then the replay.
  const outcome = outcomeFor(state, now);
  const key = outcome ? `${outcome.kind}:${outcome.detail}` : "";
  if (key !== outcomeKey) {
    outcomeKey = key;
    outcomeEl.hidden = !outcome;
    if (outcome) {
      outcomeEl.className = outcome.kind;
      outcomeTitle.textContent = outcome.title;
      outcomeDetail.textContent = outcome.detail;
    }
  }
  if (!outcome && overlay.reveal && state.result) {
    reveal.show(state.result, { myIndex: state.myIndex, title: overlay.text });
    reveal.frame(now);
  } else if (reveal.visible) reveal.hide();

  frameMs = frameMs * 0.95 + (performance.now() - t0) * 0.05;
  if (now - lastRateAt >= 1) {
    msgRate = msgCount / (now - lastRateAt);
    msgCount = 0;
    lastRateAt = now;
  }
  if (debug) {
    octx.fillStyle = "rgba(255, 255, 160, 0.9)";
    octx.font = "12px monospace";
    octx.textAlign = "left";
    octx.textBaseline = "bottom";
    octx.fillText(
      `frame ${frameMs.toFixed(2)} ms  view ${stats.ms.toFixed(2)} ms  items ${stats.items}  msgs ${msgRate.toFixed(0)}/s  C ${liveCfg.C}`,
      12,
      H - 8,
    );
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
