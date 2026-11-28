// Part C: wiring for client/test/audio-test.html (PARTS.md C.5).
// Manual sound buttons, a live heading (A / D), the example playthrough and the
// blind test runner. Trial logic lives in c-harness.js, playthrough logic in
// c-playthrough.js.

import * as audio from "../audio.js";
import { CONFIG } from "../../shared/config.js";
import { bearing as bearingBetween, wrapAngle, rng } from "../../shared/math.js";
import { BLIND_TESTS, makeTrials, scoreTest, describeScore, torpedoPassBy } from "./c-harness.js";
import { buildPlaythrough, frameAt } from "./c-playthrough.js";

const DEG = Math.PI / 180;
const CUE_LEAD_IN_MS = 600; // pause before each trial's sound
const BETWEEN_TRIALS_MS = 700;

const $ = (id) => document.getElementById(id);

// --- Heading ----------------------------------------------------------------------
// Shared by the manual panel and the "find it" test. Held A / D turn at the sub's turn rate.

let heading = 0;
const keysHeld = new Set();
let blind = null; // the running blind test, see startBlindTests
let playthrough = null; // the running example playthrough, see startPlaythrough

function setHeading(h) {
  heading = wrapAngle(h);
  $("heading").value = Math.round(heading / DEG);
  showSliderValues();
}

function headingLocked() {
  return blind !== null && blind.test.heading !== undefined;
}

let lastFrame = performance.now();
function frame(now) {
  const dt = (now - lastFrame) / 1000;
  lastFrame = now;
  if (playthrough) {
    tickPlaythrough(now); // the playthrough steers the heading
  } else {
    const turn = (keysHeld.has("KeyD") ? 1 : 0) - (keysHeld.has("KeyA") ? 1 : 0);
    if (turn !== 0 && !headingLocked()) setHeading(heading + turn * CONFIG.SUB_TURN_RATE * dt);
  }
  audio.setHeading(heading); // every frame, as Part B will
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

setInterval(() => {
  const s = audio.getStats();
  $("stats").textContent =
    `audio: ${s.state} | echo voices sounding: ${s.activeEchoVoices} | ` +
    `echoes offered ${s.echoesOffered}, played ${s.echoesPlayed}, stolen ${s.echoesStolen} | ` +
    `torpedo: ${s.torpedoSounding ? "on" : "off"}`;
}, 250);

// --- Manual panel -----------------------------------------------------------------

function sliderValues() {
  return {
    bearing: Number($("bearing").value) * DEG,
    strength: Number($("strength").value),
    pitch: Number($("pitch").value),
  };
}

function showSliderValues() {
  $("bearing-out").textContent = `${$("bearing").value}°`;
  $("strength-out").textContent = Number($("strength").value).toFixed(2);
  $("pitch-out").textContent = `×${Number($("pitch").value).toFixed(2)}`;
  $("heading-out").textContent = `${$("heading").value}°`;
}

for (const id of ["bearing", "strength", "pitch"]) $(id).addEventListener("input", showSliderValues);
$("heading").addEventListener("input", () => setHeading(Number($("heading").value) * DEG));
showSliderValues();

const fixtureCache = new Map();
function loadFixture(name) {
  if (!fixtureCache.has(name)) {
    fixtureCache.set(name, fetch(`../../fixtures/${name}`).then((r) => r.json()));
  }
  return fixtureCache.get(name);
}

/** Calls each fn at its time (seconds from now). Returns a function that cancels the rest. */
function schedule(steps) {
  const timers = steps.map(([atS, fn]) => setTimeout(fn, atS * 1000));
  return () => timers.forEach(clearTimeout);
}

const MANUAL_SOUNDS = {
  ownPing: () => audio.playOwnPing(),
  echo: () => audio.playEcho(sliderValues()),
  enemyPing: () => audio.playEnemyPing(sliderValues()),
  launch: () => audio.playLaunch(sliderValues()),
  collision: () => audio.playCollision(sliderValues()),

  async torpedoApproach() {
    const sequence = await loadFixture("heard.torpedo-approach.json");
    schedule(sequence.map((e) => [e.at, () => audio.updateTorpedo(e.msg.heard[0])]));
  },

  torpedoPassBy() {
    schedule(torpedoPassBy().map((e) => [e.at, () => audio.updateTorpedo(e.heard)]));
  },

  async burst() {
    // All 120 in one task, exactly as Part B's dispatch will deliver one tick.
    const { you, echoes } = await loadFixture("state.echoes-burst.json");
    for (const e of echoes) {
      audio.playEcho({ bearing: bearingBetween(you, e), strength: e.strength, pitch: e.pitch });
    }
  },
};

for (const button of document.querySelectorAll("[data-play]")) {
  button.addEventListener("click", () => MANUAL_SOUNDS[button.dataset.play]());
}

let muted = false;
$("mute").addEventListener("click", () => {
  muted = !muted;
  audio.setMuted(muted);
  $("mute").textContent = muted ? "Unmute" : "Mute";
  $("mute").setAttribute("aria-pressed", String(muted));
});

// --- Dive ---------------------------------------------------------------------------

$("dive").addEventListener("click", async () => {
  try {
    await audio.initAudio();
    $("dive").textContent = "Diving";
    $("dive").disabled = true;
    $("manual").classList.remove("locked");
    $("playthrough").classList.remove("locked");
    $("blind-panel").classList.remove("locked");
  } catch (err) {
    $("dive").textContent = `Audio failed: ${err.message}`;
  }
});

// --- Example playthrough ------------------------------------------------------------------

const ARENA = { w: CONFIG.ARENA_W, h: CONFIG.ARENA_H };
const FLASH_S = 1.5; // how long an echo stays on the truth view
const LOG_LINES = 40;

$("playthrough-play").addEventListener("click", startPlaythrough);
$("playthrough-stop").addEventListener("click", stopPlaythrough);

async function startPlaythrough() {
  const script = await loadFixture("script.duel.json");
  const { duration, frames, calls } = buildPlaythrough(script);
  playthrough = { duration, frames, calls, next: 0, startMs: performance.now(), flashes: [] };
  $("playthrough-log").replaceChildren();
  $("playthrough-play").disabled = true;
  $("playthrough-stop").disabled = false;
}

function stopPlaythrough() {
  playthrough = null;
  $("playthrough-play").disabled = false;
  $("playthrough-stop").disabled = true;
}

/** Called every animation frame while a playthrough runs. */
function tickPlaythrough(nowMs) {
  const p = playthrough;
  const t = (nowMs - p.startMs) / 1000;
  const frame = frameAt(p.frames, t);
  setHeading(frame.you.h);

  const withTerrain = $("playthrough-terrain").checked;
  while (p.next < p.calls.length && p.calls[p.next].at <= t) {
    const call = p.calls[p.next++];
    if (call.kind === "terrainEcho" && !withTerrain) continue;
    audio[call.fn](call.args);
    p.flashes.push({ ...call, you: frame.you });
    if (call.kind !== "terrainEcho") logCall(call);
  }
  p.flashes = p.flashes.filter((f) => t - f.at < FLASH_S);

  $("playthrough-time").textContent = `${t.toFixed(1)} / ${p.duration.toFixed(1)} s`;
  drawTruth(frame, p.flashes, t);
  if (t > p.duration) stopPlaythrough();
}

function logCall(call) {
  const li = document.createElement("li");
  li.className = call.kind;
  const time = document.createElement("span");
  time.className = "t";
  time.textContent = `${call.at.toFixed(1)}s`;
  li.append(time, call.expect);
  $("playthrough-log").prepend(li);
  while ($("playthrough-log").children.length > LOG_LINES) $("playthrough-log").lastChild.remove();
}

/** Top-down view of the truth: you, what your light shows, and where sounds came from. */
function drawTruth(frame, flashes, t) {
  const canvas = $("truth");
  const g = canvas.getContext("2d");
  const scale = canvas.width / ARENA.w;
  const px = (p) => [p.x * scale, p.y * scale];
  const { you } = frame;

  g.fillStyle = "#000";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.strokeStyle = "#1f2c3a";
  g.strokeRect(0.5, 0.5, canvas.width - 1, canvas.height - 1);

  // Lamp cone and things in the light.
  g.fillStyle = "rgba(79, 209, 197, 0.12)";
  g.beginPath();
  g.moveTo(...px(you));
  g.arc(you.x * scale, you.y * scale, CONFIG.VIEW_LAMP_RANGE * scale,
    you.h - CONFIG.VIEW_FOV / 2, you.h + CONFIG.VIEW_FOV / 2);
  g.fill();
  g.fillStyle = "#4a5568";
  for (const v of frame.visible) {
    g.beginPath();
    g.arc(v.x * scale, v.y * scale, v.kind === "fish" ? 2 : 5, 0, Math.PI * 2);
    g.fill();
  }

  // Sounds: echo points where they reflected, enemy pings as bearing lines.
  for (const f of flashes) {
    const fade = 1 - (t - f.at) / FLASH_S;
    if (f.kind === "terrainEcho" || f.kind === "movingEcho") {
      const moving = f.kind === "movingEcho";
      g.fillStyle = moving ? `rgba(251, 211, 141, ${fade})` : `rgba(113, 128, 150, ${fade})`;
      g.beginPath();
      g.arc(f.point.x * scale, f.point.y * scale, moving ? 7 : 2.5, 0, Math.PI * 2);
      g.fill();
    } else if (f.kind === "ping") {
      g.strokeStyle = `rgba(252, 129, 129, ${fade})`;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(...px(f.you));
      g.lineTo(f.you.x * scale + Math.cos(f.args.bearing) * 300 * scale, f.you.y * scale + Math.sin(f.args.bearing) * 300 * scale);
      g.stroke();
    }
  }

  // You, pointing along your heading.
  g.save();
  g.translate(...px(you));
  g.rotate(you.h);
  g.fillStyle = "#4fd1c5";
  g.beginPath();
  g.moveTo(10, 0);
  g.lineTo(-7, 6);
  g.lineTo(-7, -6);
  g.closePath();
  g.fill();
  g.restore();
}

// --- Blind test runner ----------------------------------------------------------------

const scores = new Map(); // test id -> result line
const random = rng(Date.now() >>> 0);

for (const test of BLIND_TESTS) {
  const button = document.createElement("button");
  button.textContent = test.title;
  button.addEventListener("click", () => startBlindTests([test]));
  $("blind-buttons").append(button);
}
const runAll = document.createElement("button");
runAll.textContent = "Run all five";
runAll.addEventListener("click", () => startBlindTests(BLIND_TESTS));
$("blind-buttons").append(runAll);

function startBlindTests(tests) {
  stopPlaythrough(); // both steer the heading; only one at a time
  const [first, ...queue] = tests;
  blind = {
    test: first,
    trials: makeTrials(first, random),
    index: 0,
    results: [],
    queue, // tests still to run after this one ("Run all five")
    awaitingAnswer: false, // true only while a trial is presented, so a quick double press can't answer the next one
    nextTrialTimer: null,
    stopCue: () => {},
  };
  if (first.heading !== undefined) setHeading(first.heading);
  $("blind").classList.add("open");
  $("blind-title").textContent = first.title;
  $("blind-prompt").textContent = first.instructions;
  $("blind-keys").textContent = [
    ...(first.choices ?? []).map((c) => c.label),
    first.choices ? null : "A / D = turn, Space = it's dead ahead",
    "R = replay, Esc = stop",
  ].filter(Boolean).join("   ·   ");
  blind.nextTrialTimer = setTimeout(presentTrial, BETWEEN_TRIALS_MS);
}

function presentTrial() {
  const { test, trials, index } = blind;
  $("blind-progress").textContent = `Trial ${index + 1} of ${trials.length}`;
  $("blind-flash").textContent = "";
  blind.awaitingAnswer = true;
  playCue(trials[index].cue, test.repeatEveryS);
}

/** Plays a trial's cue after a short lead-in, repeating it if the test asks to. */
function playCue(cue, repeatEveryS) {
  blind.stopCue();
  const steps = cue.map(({ at, fn, args }) => [CUE_LEAD_IN_MS / 1000 + at, () => audio[fn](args)]);
  let cancel = schedule(steps);
  let repeat = null;
  if (repeatEveryS) {
    repeat = setInterval(() => {
      cancel();
      cancel = schedule(steps);
    }, repeatEveryS * 1000);
  }
  blind.stopCue = () => {
    cancel();
    clearInterval(repeat);
  };
}

function recordAnswer(response) {
  const { trials, index } = blind;
  blind.awaitingAnswer = false;
  blind.stopCue();
  blind.results.push({ answer: trials[index].answer, response });
  blind.index++;
  $("blind-flash").textContent = "Got it";
  if (blind.index >= trials.length) finishTest();
  else blind.nextTrialTimer = setTimeout(presentTrial, BETWEEN_TRIALS_MS);
}

function finishTest() {
  const { test, results, queue } = blind;
  scores.set(test.id, describeScore(test, scoreTest(test, results)));
  $("results").textContent = BLIND_TESTS.filter((t) => scores.has(t.id)).map((t) => scores.get(t.id)).join("\n");
  closeBlind();
  if (queue.length) startBlindTests(queue);
}

function closeBlind() {
  if (blind) {
    blind.stopCue();
    clearTimeout(blind.nextTrialTimer);
  }
  blind = null;
  $("blind").classList.remove("open");
}

// --- Keyboard -----------------------------------------------------------------------------

const PAGE_KEYS = new Set(["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

addEventListener("keydown", (event) => {
  keysHeld.add(event.code);
  if (!blind) return;
  if (PAGE_KEYS.has(event.code)) event.preventDefault(); // no scrolling during a test
  if (event.repeat) return;

  const { test, trials, index } = blind;
  if (event.code === "Escape") return closeBlind();
  if (!blind.awaitingAnswer) return; // between trials: nothing to answer or replay yet
  if (event.code === "KeyR") return playCue(trials[index].cue, test.repeatEveryS);

  if (test.choices) {
    const choice = test.choices.find((c) => c.code === event.code);
    if (choice) recordAnswer(choice.value);
  } else if (event.code === "Space") {
    recordAnswer(heading);
  }
});

addEventListener("keyup", (event) => keysHeld.delete(event.code));
addEventListener("blur", () => keysHeld.clear());
