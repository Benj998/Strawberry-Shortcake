// PARTS.md C.4 tests 4-7: parameter mapping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG } from "../../shared/config.js";
import {
  echoParams, enemyPingParams, torpedoParams, thumpParams, makeImpulse, ownPingParams, ambientSwell, VOICE,
} from "../lib/audio-map.js";
import { rng } from "../../shared/math.js";

const approx = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} vs ${b}`);
const at = (strength, pitch = 1) => ({ bearing: 0, strength, pitch });

test("4. echoParams: gain monotonic, 0 at 0, at most 1; cutoff 950 Hz to 3800 Hz", () => {
  let previous = -1;
  for (let s = 0; s <= 1.0001; s += 0.01) {
    const { gain } = echoParams(at(s));
    assert.ok(gain >= previous && gain <= 1, `gain at ${s}`);
    previous = gain;
  }
  assert.equal(echoParams(at(0)).gain, 0);
  assert.ok(echoParams(at(5)).gain <= 1, "out-of-range strength is clamped");
  approx(echoParams(at(0.05)).cutoffHz, 950, 1);
  approx(echoParams(at(1)).cutoffHz, 3800, 1);
});

test("5. freqHz = BASE_PITCH x pitch, clamped to [0.6, 1.6]", () => {
  approx(echoParams(at(0.4, 1.29)).freqHz, 1135, 1);
  assert.equal(echoParams(at(0.4, 1)).freqHz, 880);
  assert.equal(echoParams(at(0.4, 3)).freqHz, 880 * 1.6);
  assert.equal(echoParams(at(0.4, 0.1)).freqHz, 880 * 0.6);
  // The enemy ping sits above the base note (VOICE.enemyPing.freqRatio); Doppler still scales and clamps it.
  assert.equal(enemyPingParams(at(0.4, 3)).freqHz, 880 * VOICE.enemyPing.freqRatio * 1.6);
});

test("6. enemy ping is dry and bright, echo is wet and dark: they differ in 3+ ways", () => {
  const echo = echoParams(at(0.3));
  const ping = enemyPingParams(at(0.3));
  assert.equal(ping.reverbWet, 0);
  assert.ok(ping.highpassHz > 0);
  assert.ok(echo.reverbWet > 0);
  const differences = ["reverbWet", "filterType", "decayS", "attackS", "waveform"].filter((k) => echo[k] !== ping[k]);
  assert.ok(differences.length >= 3, `only differ in ${differences}`);
  assert.equal(echo.filterType, "lowpass");
  assert.equal(ping.filterType, "highpass");
  assert.equal(echo.decayS, CONFIG.ECHO_DECAY);
  assert.equal(ping.decayS, CONFIG.ENEMY_PING_DECAY);
});

test("7. torpedo whine rises through the approach fixture", () => {
  const fixture = JSON.parse(readFileSync(new URL("../../fixtures/heard.torpedo-approach.json", import.meta.url)));
  const params = fixture.map((e) => torpedoParams(e.msg.heard[0]));
  for (let i = 1; i < params.length; i++) {
    assert.ok(params[i].freqHz > params[i - 1].freqHz, `freq at ${i}`);
    assert.ok(params[i].gain > params[i - 1].gain, `gain at ${i}`);
  }
  approx(params[0].freqHz, 300, 0.5);
  approx(params.at(-1).freqHz, 300 * 1.43, 2);
});

test("launch and collision thumps are low, panned and distinct", () => {
  const launch = thumpParams("launch", { bearing: 1, strength: 0.5 });
  const collision = thumpParams("collision", { bearing: 1, strength: 0.5 });
  for (const p of [launch, collision]) {
    assert.ok(p.cutoffHz < 1000 && p.sweepFromHz < 200 && p.gain > 0 && p.gain <= 1);
    approx(p.pos.x, Math.cos(1), 1e-9);
  }
  assert.ok(launch.durS > collision.durS);
  assert.throws(() => thumpParams("splash", { bearing: 0, strength: 1 }));
});

test("C.7: reverb impulse is generated in under 100 ms, decays, and is deterministic", () => {
  const start = performance.now();
  const [left, right] = makeImpulse(48000);
  assert.ok(performance.now() - start < 100);
  assert.equal(left.length, 48000 * 2.4);
  assert.notDeepEqual(left.slice(0, 100), right.slice(0, 100), "stereo channels differ");
  const energy = (a, from, to) => a.slice(from, to).reduce((s, v) => s + v * v, 0);
  assert.ok(energy(left, 0, 4800) > 50 * energy(left, left.length - 4800, left.length));
  assert.deepEqual(makeImpulse(8000)[0], makeImpulse(8000)[0]);
});

test("your ping and the enemy's ping differ in pitch, rhythm, space and direction", () => {
  const mine = ownPingParams();
  const theirs = enemyPingParams(at(0.4, 1));
  assert.ok(theirs.freqHz / mine.freqHz >= 2.5, "theirs is well over an octave higher");
  assert.equal(mine.pulses, 1);
  assert.equal(theirs.pulses, 2, "theirs is a double chirp");
  assert.ok(mine.reverbWet > 0.3 && theirs.reverbWet === 0, "yours rings in the water, theirs is dry");
  assert.ok(mine.decayS > 3 * theirs.chirpS, "yours is long, theirs is short");
  assert.equal(mine.pos, null, "yours is centred");
  assert.ok(theirs.pos, "theirs comes from a direction");
});

test("ambient music: low, slow swells at random times, never in the cue range", () => {
  const random = rng(4);
  for (let i = 0; i < 200; i++) {
    const s = ambientSwell(random);
    assert.ok(s.delayS >= 11 && s.delayS <= 24);
    assert.ok(s.fromHz < VOICE.ambient.maxHz && s.toHz < VOICE.ambient.maxHz);
    assert.ok(s.durS >= 7 && s.durS <= 11 && Math.abs(s.pan) <= 0.8);
  }
  assert.ok(VOICE.ambient.droneHz.every((hz) => hz < VOICE.ambient.maxHz));
  assert.ok(VOICE.ambient.cutoffHz <= VOICE.ambient.maxHz + 50, "filtered dark");
  assert.ok(VOICE.ambient.level <= 0.15, "quiet");
});

test("each torpedo gets its own voice key (yours and theirs at once)", () => {
  assert.equal(torpedoParams({ bearing: 0, strength: 0.3, pitch: 1, id: "t7" }).key, "t7");
  assert.equal(torpedoParams({ bearing: 0, strength: 0.3, pitch: 1 }).key, "torpedo", "no id: one shared voice");
});
