// Replays the example playthrough (fixtures/script.duel.json) through Part C:
// the B-style conversion, the parameter mapping and the voice limiter, and
// checks every sound the player would hear is right.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PLAN_CONFIG as CONFIG } from "../../shared/config.js"; // spec numbers, not current tuning
import { AUDIO_FUNCTIONS, createAudioSpy } from "../../shared/audio-api.js";
import { relAngle } from "../../shared/math.js";
import {
  echoParams, enemyPingParams, sourcePos, listenerFrame, simulateVoices, echoVoiceSeconds,
} from "../lib/audio-map.js";
import { buildPlaythrough, frameAt, sideName, motionName } from "./c-playthrough.js";

const script = JSON.parse(readFileSync(new URL("../../fixtures/script.duel.json", import.meta.url)));
const states = script.filter((e) => e.msg.t === "state");
const play = buildPlaythrough(script);
const callsOf = (kind) => play.calls.filter((c) => c.kind === kind);
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test("every echo and heard message becomes exactly one audio call, in time order", () => {
  const echoes = states.reduce((n, e) => n + e.msg.echoes.length, 0);
  const heard = states.reduce((n, e) => n + e.msg.heard.length, 0);
  assert.equal(play.calls.filter((c) => c.fn === "playEcho").length, echoes);
  assert.equal(play.calls.filter((c) => c.kind !== "ownPing" && c.fn !== "playEcho").length, heard);
  for (let i = 1; i < play.calls.length; i++) assert.ok(play.calls[i].at >= play.calls[i - 1].at);
  assert.ok(play.calls.every((c) => AUDIO_FUNCTIONS.includes(c.fn)));
  assert.equal(play.duration, 60);
});

test("the playthrough's story: 4 own pings, 4 enemy echoes, 2 enemy pings", () => {
  assert.deepEqual(callsOf("ownPing").map((c) => c.at), [8, 22, 33, 45]);
  // The enemy sub drifts toward you, so each of its echoes is sharp (approaching).
  const moving = callsOf("movingEcho");
  assert.deepEqual(moving.map((c) => c.at), [11.2, 23.8, 35.2, 47.2]);
  assert.ok(moving.every((c) => c.args.pitch > 1 && c.expect.includes("approaching")));
  // Each enemy echo arrives after its ping by the round trip 2d/C, d measured from
  // where you pinged (the fixture generator's simplification; within one 0.1 s frame).
  const pings = callsOf("ownPing").map((c) => c.at);
  for (const echo of moving) {
    const pingAt = Math.max(...pings.filter((p) => p < echo.at));
    const pinger = frameAt(play.frames, pingAt).you;
    const roundTrip = (2 * Math.hypot(echo.point.x - pinger.x, echo.point.y - pinger.y)) / CONFIG.C;
    assert.ok(Math.abs(echo.at - pingAt - roundTrip) < 0.1, `echo at ${echo.at}: ${echo.at - pingAt} vs ${roundTrip}`);
  }
  assert.deepEqual(callsOf("ping").map((c) => c.at), [16.2, 41.2]);
  assert.ok(callsOf("terrainEcho").length > 50, "every ping also sketches the walls and rocks");
});

test("every echo is placed in the direction it really came from", () => {
  for (const c of play.calls.filter((c) => c.fn === "playEcho")) {
    const you = frameAt(play.frames, c.at).you;
    const dx = c.point.x - you.x;
    const dy = c.point.y - you.y;
    const d = Math.hypot(dx, dy);
    // Audio position (x, z) points along the world offset (x, y).
    const pos = sourcePos(c.args.bearing, 1);
    assert.ok(close((pos.x * dx + pos.z * dy) / d, 1, 1e-6), `echo at ${c.at}`);
    // And left/right as the player hears it agrees with the game's own convention.
    const rel = relAngle(dx, dy, you.h);
    const { right } = listenerFrame(c.args.bearing, you.h);
    if (Math.abs(rel) > 0.05 && Math.abs(Math.abs(rel) - Math.PI) > 0.05) {
      assert.equal(Math.sign(right), Math.sign(rel), `side of echo at ${c.at}`);
    }
  }
});

test("heard bearings pass straight through (absolute, as the contract says)", () => {
  const sent = states.flatMap((e) => e.msg.heard.map((h) => h.bearing));
  const called = play.calls.filter((c) => c.kind === "ping").map((c) => c.args.bearing);
  assert.deepEqual(called, sent);
});

test("the calls drive the real API shape (replayed into the audio spy)", async () => {
  const spy = createAudioSpy();
  await spy.initAudio();
  for (const c of play.calls) spy[c.fn](c.args);
  assert.equal(spy.callsTo("playOwnPing").length, 4);
  assert.equal(spy.callsTo("playEnemyPing").length, 2);
  for (const [args] of spy.callsTo("playEcho")) {
    assert.deepEqual(Object.keys(args).sort(), ["bearing", "pitch", "strength"]);
  }
});

test("every sound maps to sane parameters (audible, clamped, ping dry, echo wet)", () => {
  for (const c of play.calls) {
    if (c.fn === "playEcho") {
      const p = echoParams(c.args);
      assert.ok(p.gain > 0 && p.gain <= 1 && p.reverbWet > 0);
      assert.ok(p.freqHz >= 880 * 0.6 && p.freqHz <= 880 * 1.6);
    }
    if (c.fn === "playEnemyPing") {
      const p = enemyPingParams(c.args);
      assert.ok(p.gain > 0 && p.gain <= 1 && p.reverbWet === 0);
    }
  }
});

test("through the voice limiter: enemy echoes always heard, never more than 12 voices", () => {
  const echoes = play.calls
    .filter((c) => c.fn === "playEcho")
    .map((c) => ({ at: Math.round(c.at * 1000), strength: c.args.strength, kind: c.kind }));
  const played = simulateVoices(echoes, {
    windowMs: CONFIG.VOICE_WINDOW * 1000,
    maxPerWindow: CONFIG.VOICE_MAX_PER_WINDOW,
    maxTotal: CONFIG.VOICE_MAX_TOTAL,
    voiceMs: echoVoiceSeconds() * 1000,
  });
  const kept = new Set(played.map((v) => v.event));
  for (const e of echoes.filter((e) => e.kind === "movingEcho")) assert.ok(kept.has(e), `enemy echo at ${e.at} ms`);
  for (const { start } of played) {
    assert.ok(played.filter((v) => v.start <= start && v.end > start).length <= CONFIG.VOICE_MAX_TOTAL);
  }
  assert.ok(played.length < echoes.length, "terrain bursts are thinned");
});

test("frameAt interpolates heading the short way round", () => {
  const frames = [
    { at: 0, you: { h: 3.0 } },
    { at: 1, you: { h: -3.0 } }, // 0.28 rad apart across the +/-PI seam
  ];
  const mid = frameAt(frames, 0.5).you.h;
  assert.ok(Math.abs(Math.abs(mid) - Math.PI) < 0.01, `got ${mid}`);
  assert.equal(frameAt(frames, -1), frames[0]);
  assert.equal(frameAt(frames, 5), frames[1]);
});

test("descriptions", () => {
  assert.equal(sideName(0, 0), "ahead");
  assert.equal(sideName(Math.PI / 2, 0), "right");
  assert.equal(sideName(-Math.PI / 4, 0), "ahead-left");
  assert.equal(sideName(Math.PI, 0), "behind");
  assert.match(motionName(1.29), /approaching/);
  assert.match(motionName(0.78), /receding/);
  assert.match(motionName(1.0), /still/);
});
