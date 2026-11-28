// The B <-> C contract (PARTS.md 1.4, C.8) and "does nothing before the dive click" (C.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUDIO_FUNCTIONS, missingAudioExports } from "../../shared/audio-api.js";
import * as audio from "../audio.js";

test("audio.js exports every function in the contract", () => {
  assert.deepEqual(missingAudioExports(audio), []);
});

test("every call before initAudio is a silent no-op", () => {
  const sample = { bearing: 1, strength: 0.5, pitch: 1.2 };
  for (const fn of AUDIO_FUNCTIONS) {
    if (fn === "initAudio") continue;
    assert.equal(audio[fn](fn === "setMuted" ? true : fn === "setHeading" ? 0.5 : sample), undefined, fn);
  }
  assert.equal(audio.getStats().state, "uninitialised");
});

test("initAudio explains itself where there is no Web Audio (e.g. Node)", async () => {
  await assert.rejects(audio.initAudio(), /does not support Web Audio/);
});
