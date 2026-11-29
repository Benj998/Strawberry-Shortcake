// Browser entry point. Wires the WebSocket, keyboard and animation loop into the
// DOM-free client core (lib/client.js). All game logic lives in pure modules; this
// file only connects them to the 3D view, the HTML HUD, the replay and settings.

import { CONFIG, withOverrides } from "../shared/config.js";
import { wsUrl, parseConnectQuery, msgReady, msgName } from "../shared/protocol.js";
import { lobbyView, winsLine, namesFrom, seatName, sunkText } from "./lib/lobby-model.js";
import { renderNews } from "./news.js";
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
import { createOverview } from "./scene/overview.js";
import { liveFrame } from "./lib/scene-model.js";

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
const lobbyEl = document.getElementById("lobby");
const readyBtn = document.getElementById("ready");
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

/** A random id for this tab, kept across refreshes, so the server gives a refreshed tab its seat back. */
function tabId() {
  try {
    let id = sessionStorage.getItem("sonar-tab");
    if (!id) sessionStorage.setItem("sonar-tab", (id = Math.random().toString(36).slice(2, 12)));
    return id;
  } catch {
    return null;
  }
}

/** Takes a seat: only once you choose Play, so someone who just wants to watch never holds one. */
function connect() {
  const id = tabId();
  net = createNet({
    url: wsUrl(location.host, room, "player", location.protocol === "https:") + (id ? `&id=${id}` : ""),
    onMessage: (msg) => {
      msgCount++;
      if (msg.config) applyRoomConfig(msg.config);
      client.onMessage(msg, nowS());
    },
    onStatus: (s) => {
      statusEl.textContent = s === "open" ? "" : s === "connecting" ? "connecting…" : "connection lost, reconnecting…";
      if (s !== "open") client.onDisconnect();
      else if (savedName()) net.send(msgName(savedName())); // (re)connected: tell the room who we are
    },
  });
}

// --- Your name: typed in the lobby, remembered by this browser, sent to the room.
const nameInput = document.getElementById("name");
function savedName() {
  try {
    return localStorage.getItem("sonar-name") ?? "";
  } catch {
    return "";
  }
}
nameInput.value = savedName();
function saveName() {
  const name = nameInput.value.trim().slice(0, 16);
  try {
    localStorage.setItem("sonar-name", name);
  } catch {}
  net?.send(msgName(name));
}
nameInput.addEventListener("change", saveName);
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") nameInput.blur(); // blur fires "change"
});

const spectate = () => location.assign(`spectate.html?room=${encodeURIComponent(room)}`);
document.getElementById("watch").addEventListener("click", spectate);
document.getElementById("spectate").addEventListener("click", spectate);
readyBtn.addEventListener("click", toggleReady);
function toggleReady() {
  const v = lobbyView(client.state.lobby);
  if (v?.canReady) net?.send(msgReady(!v.ready));
}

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
  connect();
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
  if (e.target instanceof HTMLInputElement) return; // typing a name, not steering
  if (e.code === "Enter" && !lobbyEl.hidden && !e.repeat) return toggleReady();
  if (!GAME_KEYS.has(e.code) || settings.open) return;
  e.preventDefault();
  client.onKeyDown(e.code, nowS(), e.repeat);
});
addEventListener("keyup", (e) => {
  if (!GAME_KEYS.has(e.code) || e.target instanceof HTMLInputElement) return;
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
let lobbyKey = "";

/** The lobby panel: who is here, who is ready, and the Ready button. Hidden while you play. */
function renderLobby(view) {
  lobbyEl.hidden = !view;
  if (!view) return;
  const key = JSON.stringify(view);
  if (key === lobbyKey) return;
  lobbyKey = key;
  lobbyEl.querySelector(".lobby-title").textContent = view.title;
  lobbyEl.querySelector(".lobby-note").textContent = view.note;
  lobbyEl.querySelector(".lobby-hint").textContent = view.startHint;
  const list = lobbyEl.querySelector(".lobby-players");
  list.replaceChildren(
    ...view.players.map((p) => {
      const li = document.createElement("li");
      li.classList.toggle("you", p.you);
      const name = document.createElement("span");
      name.className = "name";
      name.style.color = p.color;
      name.textContent = p.you ? `${p.name} (you)` : p.name;
      if (p.wins) {
        const wins = document.createElement("span");
        wins.className = "wins";
        wins.textContent = `${p.wins} ${p.wins === 1 ? "match" : "matches"} won`;
        name.append(wins);
      }
      const status = document.createElement("span");
      status.className = p.status.replace(" ", "-");
      status.textContent = p.status;
      li.append(name, status);
      return li;
    }),
  );
  const wins = winsLine(client.state.lobby);
  lobbyEl.querySelector(".lobby-wins").textContent = wins ? `Matches won so far: ${wins}` : "";
  const me = view.players.find((p) => p.you);
  if (me) nameInput.placeholder = seatName(me.seat);
  lobbyEl.querySelector(".lobby-name").hidden = view.mode === "full";
  readyBtn.hidden = !view.canReady;
  readyBtn.textContent = view.ready ? "Ready ✓ (click to cancel)" : "Ready";
  readyBtn.classList.toggle("on", view.ready);
}

// --- Sunk: watch the rest of the round from above (the server sends you the full truth now).
const watchCanvas = document.getElementById("watchview");
const watchLabels = document.getElementById("watchview-labels");
let watchView = null; // created the first time you are sunk
function renderWatch(state, now) {
  const watching = !!state.watch && state.you?.hp <= 0 && state.round?.phase === "play";
  watchCanvas.hidden = watchLabels.hidden = !watching;
  if (!watching) return false;
  if (!watchView) {
    watchView = createOverview(watchCanvas, { interactive: true, labels: watchLabels, cfg: CONFIG });
    watchCanvas.addEventListener("dblclick", () => watchView.frameArena());
  }
  watchView.resize(size.W, size.H);
  const names = namesFrom(state.lobby);
  const label = (seat) => (seat === state.myIndex ? "YOU (sunk)" : seatName(seat, names));
  watchView.render(liveFrame(state.watch, liveCfg.C), now, liveCfg, { labelsFor: label });
  return true;
}

function frame() {
  resize(); // cheap; also catches zoom / DPR changes that fire no resize event
  const now = nowS();
  client.onFrame(now);
  const state = client.state;
  renderLobby(lobbyView(state.lobby));
  const watching = renderWatch(state, now);
  const names = namesFrom(state.lobby);
  renderNews(document.getElementById("news"), state.news, now, (n) => sunkText(n, state.myIndex, names));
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

  // Minimap: only you, round.bounds and your own echoes' flash points go in.
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  mctx.clearRect(0, 0, miniCanvas.width, miniCanvas.height);
  miniCanvas.hidden = !(state.you && state.round) || watching;
  if (state.you && state.round) {
    if (state.round.shrink > 0) shrinkStartedAt ??= now;
    else shrinkStartedAt = null;
    const shrinkFlash = shrinkStartedAt !== null && now - shrinkStartedAt < 3 && Math.floor(now * 3) % 2 === 0;
    const m = minimapSize(H, CONFIG);
    const mini = { you: you ?? state.you, round: { bounds: state.round.bounds }, echoFlashes: state.echoFlashes };
    drawMinimap(mctx, minimapFromState(mini, m, now), 0, 0, { flash: shrinkFlash });
  }

  // No banners (e.g. "Connecting…") while the start screen is up: we haven't connected yet.
  const overlay = intro.hidden ? overlayFor(state, now, liveCfg) : { kind: null, text: "", reveal: false };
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
    reveal.show(state.result, { myIndex: state.myIndex, title: overlay.text, names: namesFrom(state.lobby) });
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
