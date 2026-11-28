// The blind test page's pure logic (PARTS.md C.5, C.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUDIO_FUNCTIONS } from "../../shared/audio-api.js";
import { rng } from "../../shared/math.js";
import { PLAN_CONFIG as CONFIG } from "../../shared/config.js"; // spec numbers, not current tuning
import {
  BLIND_TESTS, TRIALS_PER_TEST, findTest, makeTrials, scoreTest, describeScore,
  angularErrorDeg, median, distanceForStrength, torpedoPassBy,
} from "./c-harness.js";

test("the five blind tests from C.5 with the C.6 pass marks", () => {
  assert.deepEqual(BLIND_TESTS.map((t) => t.id), ["pingOrEcho", "motion", "direction", "distance", "findIt"]);
  assert.equal(findTest("pingOrEcho").pass.correct, 18);
  assert.equal(findTest("motion").pass.correct, 16);
  assert.equal(findTest("direction").pass.correct, 17);
  assert.equal(findTest("distance").pass.correct, 17);
  assert.equal(findTest("findIt").pass.medianErrorDeg, 20);
  assert.throws(() => findTest("nope"));
});

test("trials: 20 each, cues only call real audio functions, answers are valid choices", () => {
  const random = rng(11);
  for (const t of BLIND_TESTS) {
    const trials = makeTrials(t, random);
    assert.equal(trials.length, TRIALS_PER_TEST);
    for (const { answer, cue } of trials) {
      assert.ok(cue.length > 0);
      for (const step of cue) {
        assert.ok(AUDIO_FUNCTIONS.includes(step.fn), step.fn);
        assert.ok(step.at >= 0);
      }
      if (t.choices) assert.ok(t.choices.some((c) => c.value === answer), `${t.id}: ${answer}`);
      else assert.equal(typeof answer, "number");
    }
  }
});

test("choice keys are unique per test and never clash with R / Escape", () => {
  for (const t of BLIND_TESTS.filter((t) => t.choices)) {
    const codes = t.choices.map((c) => c.code);
    assert.equal(new Set(codes).size, codes.length);
    assert.ok(!codes.includes("KeyR") && !codes.includes("Escape"));
  }
});

test("every answer comes up over a run (no impossible-to-fail test)", () => {
  const random = rng(5);
  for (const t of BLIND_TESTS.filter((t) => t.choices)) {
    const seen = new Set(makeTrials(t, random, 200).map((x) => x.answer));
    assert.equal(seen.size, t.choices.length, t.id);
  }
});

test("motion trials give a base-pitch reference before the target", () => {
  const { cue, answer } = findTest("motion").makeTrial(rng(2));
  assert.equal(cue[0].args.pitch, 1);
  assert.equal(cue[1].args.pitch, { approaching: 1.29, receding: 0.78, still: 1 }[answer]);
});

test("direction trials stay within 20 degrees of the named side", () => {
  const random = rng(9);
  const centre = { ahead: 0, behind: Math.PI, left: -Math.PI / 2, right: Math.PI / 2 };
  for (const { answer, cue } of makeTrials(findTest("direction"), random, 100)) {
    assert.ok(angularErrorDeg(cue[0].args.bearing, centre[answer]) <= 20);
  }
});

test("distance trials use the game's delay: about 1 s near, 3 s far", () => {
  assert.ok(Math.abs((2 * distanceForStrength(0.4)) / CONFIG.C - 1.01) < 0.02);
  assert.ok(Math.abs((2 * distanceForStrength(0.08)) / CONFIG.C - 3.02) < 0.02);
});

test("scoring", () => {
  const choice = findTest("pingOrEcho");
  const results = Array.from({ length: 20 }, (_, i) => ({ answer: "echo", response: i < 18 ? "echo" : "enemyPing" }));
  assert.deepEqual(scoreTest(choice, results), { correct: 18, total: 20, pass: true });
  assert.match(describeScore(choice, scoreTest(choice, results)), /18\/20.*PASS/);

  const find = findTest("findIt");
  const deg = Math.PI / 180;
  const errors = [5, 10, 15, 25, 30].map((e) => ({ answer: 0, response: e * deg }));
  const s = scoreTest(find, errors);
  assert.ok(Math.abs(s.medianErrorDeg - 15) < 1e-9 && s.pass);
  assert.match(describeScore(find, s), /15\.0°.*PASS/);
});

test("angularErrorDeg wraps and median handles even lengths", () => {
  assert.ok(Math.abs(angularErrorDeg(Math.PI - 0.1, -Math.PI + 0.1) - 0.2 / (Math.PI / 180)) < 1e-9);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.ok(Number.isNaN(median([])));
});

test("torpedo pass-by: pitch slides from sharp to flat, loudest as it passes", () => {
  const seq = torpedoPassBy();
  const pitches = seq.map((e) => e.heard.pitch);
  const strengths = seq.map((e) => e.heard.strength);
  assert.ok(pitches[0] > 1.2 && pitches.at(-1) < 0.85);
  for (let i = 1; i < seq.length; i++) assert.ok(pitches[i] < pitches[i - 1]);
  const loudest = strengths.indexOf(Math.max(...strengths));
  assert.ok(Math.abs(loudest - seq.length / 2) <= 1, "loudest at the closest point");
  for (let i = 1; i < seq.length; i++) assert.ok(seq[i].at > seq[i - 1].at);
  assert.ok(seq.every((e) => e.heard.kind === "torpedo"));
});
