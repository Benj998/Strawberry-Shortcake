import { test } from "node:test";
import assert from "node:assert/strict";
import { AUDIO_FUNCTIONS, HEARD_TO_AUDIO, createAudioSpy, missingAudioExports } from "../audio-api.js";
import { HEARD_KINDS } from "../protocol.js";

test("contract names match PARTS.md 1.4", () => {
  assert.deepEqual([...AUDIO_FUNCTIONS], [
    "initAudio", "setMuted", "setHeading", "playOwnPing", "playEcho",
    "playEnemyPing", "updateTorpedo", "playLaunch", "playCollision",
  ]);
});

test("every heard kind maps to an audio function", () => {
  assert.deepEqual(Object.keys(HEARD_TO_AUDIO).sort(), [...HEARD_KINDS].sort());
  for (const fn of Object.values(HEARD_TO_AUDIO)) assert.ok(AUDIO_FUNCTIONS.includes(fn));
});

test("spy records calls and satisfies the export check", async () => {
  const spy = createAudioSpy();
  assert.deepEqual(missingAudioExports(spy), []);
  await spy.initAudio();
  spy.playEcho({ bearing: 0, strength: 0.4, pitch: 1.29 });
  assert.equal(spy.calls.length, 2);
  assert.deepEqual(spy.callsTo("playEcho"), [[{ bearing: 0, strength: 0.4, pitch: 1.29 }]]);
  spy.reset();
  assert.equal(spy.calls.length, 0);
  assert.deepEqual(missingAudioExports({ playEcho() {} }).length, AUDIO_FUNCTIONS.length - 1);
});
