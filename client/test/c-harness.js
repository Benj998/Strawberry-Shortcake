// Part C: pure logic behind client/test/audio-test.html (PARTS.md C.5).
//
// The blind tests are the acceptance test for the whole game's readability:
// with no map, a player must be able to judge sounds by ear alone.
// Nothing here touches the DOM or Web Audio, so Node tests cover it.
//
// A "cue" is a list of audio API calls to make, each `at` seconds after the
// trial starts: [{ at, fn: "playEcho", args: { bearing, strength, pitch } }].

import { PLAN_CONFIG as CONFIG } from "../../shared/config.js"; // spec numbers, not current tuning
import { wrapAngle, clamp } from "../../shared/math.js";

const PI = Math.PI;
const DEG = PI / 180;
export const TRIALS_PER_TEST = 20;

const pick = (random, list) => list[Math.floor(random() * list.length)];
const between = (random, lo, hi) => lo + random() * (hi - lo);
const anyBearing = (random) => between(random, -PI, PI);

/** Distance at which an echo off a sub has this strength (inverse of PLAN 5.3). */
export function distanceForStrength(strength, cfg = CONFIG) {
  return Math.log((cfg.PING_POWER * cfg.REFLECT.sub) / strength) / (2 * cfg.ALPHA);
}

// --- Blind test definitions ----------------------------------------------------------
//
// Each test has:
//   choices: keyboard answers [{ code, label, value }] (absent for "findIt")
//   makeTrial(random) -> { answer, cue }
//   pass: the C.6 pass mark

export const BLIND_TESTS = [
  {
    id: "pingOrEcho",
    title: "Enemy ping or echo?",
    instructions: "Is it the enemy pinging you, or an echo of your own ping?",
    choices: [
      { code: "Digit1", label: "1 = enemy ping", value: "enemyPing" },
      { code: "Digit2", label: "2 = echo", value: "echo" },
    ],
    pass: { correct: 18 },
    makeTrial(random) {
      const answer = pick(random, ["enemyPing", "echo"]);
      // Random direction, loudness and a small pitch spread, so only timbre gives it away.
      const args = { bearing: anyBearing(random), strength: between(random, 0.15, 0.5), pitch: between(random, 0.92, 1.08) };
      return { answer, cue: [{ at: 0, fn: answer === "echo" ? "playEcho" : "playEnemyPing", args }] };
    },
  },
  {
    id: "motion",
    title: "Approaching, receding or still?",
    instructions: "You hear a still rock first, then the target. Is the target coming closer, moving away, or still?",
    choices: [
      { code: "Digit1", label: "1 = approaching", value: "approaching" },
      { code: "Digit2", label: "2 = receding", value: "receding" },
      { code: "Digit3", label: "3 = still", value: "still" },
    ],
    pass: { correct: 16 },
    makeTrial(random) {
      const answer = pick(random, ["approaching", "receding", "still"]);
      const pitch = { approaching: 1.29, receding: 0.78, still: 1.0 }[answer];
      const bearing = anyBearing(random);
      // In the game every ping also returns terrain at exactly the base pitch,
      // so the ear always has a reference. Play one first.
      return {
        answer,
        cue: [
          { at: 0, fn: "playEcho", args: { bearing: bearing + PI / 3, strength: 0.25, pitch: 1 } },
          { at: 0.8, fn: "playEcho", args: { bearing, strength: 0.3, pitch } },
        ],
      };
    },
  },
  {
    id: "direction",
    title: "Ahead, behind, left or right?",
    instructions: "Facing straight ahead, where did the echo come from? Use the arrow keys.",
    choices: [
      { code: "ArrowUp", label: "↑ = ahead", value: "ahead" },
      { code: "ArrowDown", label: "↓ = behind", value: "behind" },
      { code: "ArrowLeft", label: "← = left", value: "left" },
      { code: "ArrowRight", label: "→ = right", value: "right" },
    ],
    pass: { correct: 17 },
    heading: 0, // the page holds the listener at heading 0 for this test
    makeTrial(random) {
      const answer = pick(random, ["ahead", "behind", "left", "right"]);
      const centre = { ahead: 0, behind: PI, left: -PI / 2, right: PI / 2 }[answer];
      const bearing = centre + between(random, -20, 20) * DEG;
      return { answer, cue: [{ at: 0, fn: "playEcho", args: { bearing, strength: 0.35, pitch: 1 } }] };
    },
  },
  {
    id: "distance",
    title: "Near or far?",
    instructions: "You ping, then hear the echo. Is the target near or far?",
    choices: [
      { code: "Digit1", label: "1 = near", value: "near" },
      { code: "Digit2", label: "2 = far", value: "far" },
    ],
    pass: { correct: 17 },
    makeTrial(random) {
      const answer = pick(random, ["near", "far"]);
      const strength = answer === "near" ? 0.4 : 0.08;
      // Same cues as the game: louder AND sooner when near (delay = 2d / C).
      const delay = (2 * distanceForStrength(strength)) / CONFIG.C;
      return {
        answer,
        cue: [
          { at: 0, fn: "playOwnPing", args: undefined },
          { at: delay, fn: "playEcho", args: { bearing: anyBearing(random), strength, pitch: 1 } },
        ],
      };
    },
  },
  {
    id: "findIt",
    title: "Find it",
    instructions: "An echo repeats from a fixed direction. Turn with A / D until it is dead ahead, then press Space.",
    pass: { medianErrorDeg: 20 },
    repeatEveryS: 1.5,
    makeTrial(random) {
      const bearing = anyBearing(random);
      return { answer: bearing, cue: [{ at: 0, fn: "playEcho", args: { bearing, strength: 0.3, pitch: 1 } }] };
    },
  },
];

export function findTest(id) {
  const test = BLIND_TESTS.find((t) => t.id === id);
  if (!test) throw new Error(`Unknown blind test: ${id}`);
  return test;
}

/** The full list of trials for one run of a test. */
export function makeTrials(test, random, count = TRIALS_PER_TEST) {
  return Array.from({ length: count }, () => test.makeTrial(random));
}

// --- Scoring ------------------------------------------------------------------------------

/** Absolute angle between two bearings, in degrees (0..180). */
export function angularErrorDeg(a, b) {
  return Math.abs(wrapAngle(a - b)) / DEG;
}

export function median(values) {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Scores answered trials [{ answer, response }].
 * Choice tests: { correct, total, pass }. findIt: { medianErrorDeg, total, pass }.
 */
export function scoreTest(test, results) {
  if (test.id === "findIt") {
    const errors = results.map((r) => angularErrorDeg(r.response, r.answer));
    const medianErrorDeg = median(errors);
    return { medianErrorDeg, total: results.length, pass: medianErrorDeg <= test.pass.medianErrorDeg };
  }
  const correct = results.filter((r) => r.response === r.answer).length;
  return { correct, total: results.length, pass: correct >= test.pass.correct };
}

/** One line of the results table. */
export function describeScore(test, score) {
  const verdict = score.pass ? "PASS" : "FAIL";
  if (test.id === "findIt") {
    return `${test.title}: median error ${score.medianErrorDeg.toFixed(1)}° (need ≤ ${test.pass.medianErrorDeg}°) ${verdict}`;
  }
  return `${test.title}: ${score.correct}/${score.total} (need ≥ ${test.pass.correct}) ${verdict}`;
}

// --- Torpedo pass-by ---------------------------------------------------------------------

/**
 * A torpedo running past a stationary listener at the origin, as the sequence
 * of `heard` messages the server would send every TORP_NOISE_INTERVAL.
 * It starts `startX` units away along -x, travels +x at TORP_SPEED, and passes
 * `missBy` units to one side. On a straight line the pitch starts high (closing
 * fast), slides through 1.0 at the closest point and ends low (receding), while
 * loudness peaks as it passes. (The rising whine of a torpedo turning onto you
 * is the heard.torpedo-approach.json fixture.)
 * Returns [{ at, heard: { kind, bearing, strength, pitch } }].
 */
export function torpedoPassBy({ startX = -400, missBy = 40, cfg = CONFIG } = {}) {
  const steps = Math.floor((2 * -startX) / cfg.TORP_SPEED / cfg.TORP_NOISE_INTERVAL);
  const [lo, hi] = cfg.DOPPLER_CLAMP;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const at = i * cfg.TORP_NOISE_INTERVAL;
    const x = startX + cfg.TORP_SPEED * at;
    const y = -missBy; // passes on the listener's left when facing heading 0
    const d = Math.hypot(x, y);
    const closingSpeed = (-x / d) * cfg.TORP_SPEED; // velocity component toward the listener
    out.push({
      at,
      heard: {
        kind: "torpedo",
        bearing: Math.atan2(y, x),
        strength: Math.exp(-cfg.ALPHA * d),
        pitch: clamp(cfg.C / (cfg.C - closingSpeed), lo, hi),
      },
    });
  }
  return out;
}
