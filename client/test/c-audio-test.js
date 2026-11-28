// Part C: wiring for client/test/audio-test.html (PARTS.md C.5).
// Manual sound buttons, a live heading (A / D), and the blind test runner.
// The trial logic and scoring live in c-harness.js.

import * as audio from "../audio.js";
import { CONFIG } from "../../shared/config.js";
import { bearing as bearingBetween, wrapAngle, rng } from "../../shared/math.js";
import { BLIND_TESTS, makeTrials, scoreTest, describeScore, torpedoPassBy } from "./c-harness.js";

const DEG = Math.PI / 180;
const CUE_LEAD_IN_MS = 600; // pause before each trial's sound
const BETWEEN_TRIALS_MS = 700;

const $ = (id) => document.getElementById(id);

// --- Heading ----------------------------------------------------------------------
// Shared by the manual panel and the "find it" test. Held A / D turn at the sub's turn rate.

let heading = 0;
const keysHeld = new Set();
let blind = null; // the running blind test, see startBlindTests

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
  const turn = (keysHeld.has("KeyD") ? 1 : 0) - (keysHeld.has("KeyA") ? 1 : 0);
  if (turn !== 0 && !headingLocked()) setHeading(heading + turn * CONFIG.SUB_TURN_RATE * dt);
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
    $("blind-panel").classList.remove("locked");
  } catch (err) {
    $("dive").textContent = `Audio failed: ${err.message}`;
  }
});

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
