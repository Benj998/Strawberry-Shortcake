// PARTS.md C.4 test 8: voice limiting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG } from "../../shared/config.js";
import { selectVoices, simulateVoices, createVoiceLimiter } from "../lib/audio-map.js";
import { rng } from "../../shared/math.js";

const WINDOW = CONFIG.VOICE_WINDOW * 1000;
const PER_WINDOW = CONFIG.VOICE_MAX_PER_WINDOW;
const TOTAL = CONFIG.VOICE_MAX_TOTAL;
const VOICE_MS = CONFIG.ECHO_DECAY * 1000;
const opts = { windowMs: WINDOW, maxPerWindow: PER_WINDOW, maxTotal: TOTAL, voiceMs: VOICE_MS };

test("8a. a 120-echo burst in one window plays only the 3 strongest", () => {
  const { echoes } = JSON.parse(readFileSync(new URL("../../fixtures/state.echoes-burst.json", import.meta.url)));
  const events = echoes.map((e) => ({ ...e, at: 0 }));
  const kept = selectVoices(events, WINDOW, PER_WINDOW, TOTAL);
  assert.equal(kept.length, 3);
  const strongest = [...events].sort((a, b) => b.strength - a.strength).slice(0, 3);
  assert.deepEqual(new Set(kept), new Set(strongest));
});

test("8b. echoes spread over 2 s never exceed the total voice limit", () => {
  const random = rng(3);
  const events = Array.from({ length: 400 }, () => ({
    at: Math.round(random() * 2000),
    strength: 0.05 + random() * 0.6,
  }));
  const played = simulateVoices(events, opts);
  assert.ok(played.length > TOTAL, "the test should actually push the limit");
  for (const { start } of played) {
    const sounding = played.filter((v) => v.start <= start && v.end > start).length;
    assert.ok(sounding <= TOTAL, `${sounding} voices at ${start} ms`);
  }
});

test("8c. kept events keep their order and timing", () => {
  const events = [
    { at: 0, strength: 0.1, n: 1 },
    { at: 0, strength: 0.3, n: 2 },
    { at: 150, strength: 0.2, n: 3 },
    { at: 300, strength: 0.05, n: 4 },
  ];
  const kept = selectVoices(events, WINDOW, PER_WINDOW, TOTAL);
  assert.deepEqual(kept.map((e) => e.n), [1, 2, 3, 4]);
  assert.deepEqual(kept.map((e) => e.at), [0, 0, 150, 300]);
});

test("8d. a strong echo is never dropped", () => {
  // Alone.
  assert.equal(selectVoices([{ at: 0, strength: 0.4 }], WINDOW, PER_WINDOW, TOTAL).length, 1);
  // Inside a burst of weaker terrain echoes.
  const burst = Array.from({ length: 120 }, (_, i) => ({ at: 0, strength: 0.06 + i * 0.0005 }));
  const sub = { at: 0, strength: 0.4, sub: true };
  assert.ok(selectVoices([...burst, sub], WINDOW, PER_WINDOW, TOTAL).includes(sub));
  // Arriving just after the window budget was used up by weaker echoes.
  const late = { at: 50, strength: 0.4, sub: true };
  assert.ok(selectVoices([...burst, late], WINDOW, PER_WINDOW, TOTAL).includes(late));
  // Arriving when every voice slot is busy: it steals the weakest.
  const busy = Array.from({ length: TOTAL }, (_, i) => ({ at: i * 40, strength: 0.06 }));
  const third = { at: TOTAL * 40, strength: 0.4, sub: true };
  assert.ok(selectVoices([...busy, third], WINDOW, PER_WINDOW, TOTAL).includes(third));
});

test("limiter steals the weakest sounding voice when full", () => {
  const lim = createVoiceLimiter({ ...opts, maxTotal: 2, maxPerWindow: 10 });
  const first = lim.offer([{ strength: 0.2 }, { strength: 0.1 }], 0);
  const weakId = first.play.find((p) => p.event.strength === 0.1).id;
  const second = lim.offer([{ strength: 0.3 }], 10);
  assert.deepEqual(second.steal, [weakId]);
  assert.equal(second.play.length, 1);
  assert.equal(lim.offer([{ strength: 0.05 }], 20).play.length, 0, "too weak to steal");
  assert.equal(lim.offer([{ strength: 0.05 }], 20 + VOICE_MS).play.length, 1, "slots free after decay");
});

test("silent echoes (strength 0) never take a voice", () => {
  const lim = createVoiceLimiter(opts);
  const { play } = lim.offer([{ strength: 0 }, { strength: 0 }, { strength: 0 }, { strength: 0.1 }], 0);
  assert.deepEqual(play.map((p) => p.event.strength), [0.1]);
});

test("the limiter's voice length is the engine's real voice length", async () => {
  const { echoVoiceSeconds, VOICE, VOICE_TAIL_S } = await import("../lib/audio-map.js");
  assert.equal(echoVoiceSeconds(), VOICE.echo.attackS + CONFIG.ECHO_DECAY + VOICE_TAIL_S);
  // Default selectVoices uses it: two full windows of equal echoes 640 ms apart overlap.
  const events = [
    ...Array.from({ length: 12 }, (_, i) => ({ at: Math.floor(i / 3) * 100, strength: 0.2 })),
    { at: 640, strength: 0.2 }, // the first voices (started at 0) are still sounding at 640 ms
  ];
  assert.equal(selectVoices(events, WINDOW, PER_WINDOW, TOTAL).length, 12);
});
