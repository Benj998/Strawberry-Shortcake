// Part C: pure audio parameter mapping (PARTS.md C.3).
//
// Everything here is plain maths with no Web Audio, DOM or timers, so Node can
// test it. client/audio.js turns these numbers into actual sound.
//
// Spatial convention (PLAN.md 6.5):
//   World x -> audio x, world y (down) -> audio z, audio y is up.
//   A source at absolute bearing b sits at (cos b, 0, sin b) * k.
//   The listener at the origin faces (cos h, 0, sin h) with up (0, 1, 0),
//   so its right-hand side is forward x up = (-sin h, 0, cos h), which matches
//   the game's "positive rel = right".

import { CONFIG } from "../../shared/config.js";
import { clamp, wrapAngle, rng } from "../../shared/math.js";

// Timbre settings that only Part C uses. Tune here, not in shared/config.js.
export const VOICE = Object.freeze({
  loudnessExponent: 0.6, // gain = strength^0.6: weak echoes stay audible, order is kept
  // tick*: a short bright noise burst at the echo's onset. The sine body is dark
  // (low-passed) so it sounds unlike an enemy ping, but dark sines are hard to
  // place; the tick carries the high-frequency and onset cues the ears use for direction.
  echo: { level: 0.9, harmonicGain: 0.15, reverbWet: 0.1, attackS: 0.005, tickGain: 0.7, tickS: 0.015, tickHighpassHz: 2500 },
  // Your ping and theirs must never be confused, so they differ in every way at once:
  //   yours:  ONE low, round "pong" (sine, an octave below BASE_PITCH), centred, long
  //           and roomy (reverb), like the classic sonar ping going out;
  //   theirs: TWO short, high, bright chirps (triangle + square sliding up), dry and
  //           panned to where they pinged from.
  ownPing: { level: 0.4, freqRatio: 0.5, partialGain: 0.25, attackS: 0.006, decayS: 1.1, reverbWet: 0.6, thumpGain: 0.6 },
  enemyPing: { level: 1.0, squareMix: 0.35, attackS: 0.002, freqRatio: 1.6, chirps: 2, chirpS: 0.07, gapS: 0.09, sweep: 1.35 },
  // loudnessExponent 1: the torpedo's loudness follows its distance directly (no
  // compression), so you can hear how close it is.
  // A whoosh, not a whine: band-passed noise whose centre follows Doppler (sharp
  // coming in, dull going away) over a low noise rush, with a slow flutter.
  torpedo: {
    level: 1.3, loudnessExponent: 1,
    whooshRatio: 3, whooshQ: 1.1, // band centre = freqHz * whooshRatio (~900 Hz at pitch 1)
    rushRatio: 1.4, rushMix: 0.55, // low-passed body at freqHz * rushRatio
    flutterHz: 4.5, flutterDepth: 0.15, // filter wobble, as a fraction of the centre
  },
  launch: { level: 1.0, cutoffHz: 900, sweepFromHz: 120, sweepToHz: 40, durS: 0.6, reverbWet: 0.25 },
  // The always-on music bed: quiet, low and slow, so it sets the mood without
  // covering any cue (every game sound is above AMBIENT.maxHz's neighbourhood).
  ambient: {
    level: 0.11,
    droneHz: [55, 82.41, 58.27], // A1, E2 and a faint A#1 against them (a minor second: unease)
    droneGains: [1, 0.55, 0.18],
    cutoffHz: 320, // everything stays dark
    lfoHz: 0.045, // the filter breathes over ~20 s
    maxHz: 300,
    swellEveryS: [11, 24], // a slow low tone rises out of the dark now and then
    swellHz: [[73.42, 65.41], [61.74, 55], [82.41, 73.42], [98, 87.31]], // falling pairs
    swellS: [7, 11],
  },
  collision: { level: 0.9, cutoffHz: 400, sweepFromHz: 90, sweepToHz: 35, durS: 0.3, reverbWet: 0.25 },
});

/** How long a voice keeps running after its envelope reaches silence. */
export const VOICE_TAIL_S = 0.05;

/**
 * How long one echo voice really lasts, attack to stop. The voice limiter and
 * the engine must both use this, or more voices sound than the limiter allows.
 */
export function echoVoiceSeconds(cfg = CONFIG) {
  return VOICE.echo.attackS + cfg.ECHO_DECAY + VOICE_TAIL_S;
}

// --- Small helpers ---------------------------------------------------------

/** Doppler ratio clamped to the configured range. */
export function clampPitch(pitch, cfg = CONFIG) {
  const [lo, hi] = cfg.DOPPLER_CLAMP;
  return clamp(pitch, lo, hi);
}

/** Strength (0..1) to a gain (0..1). Monotonic, 0 at 0, 1 at 1. */
export function loudness(strength) {
  return clamp(strength, 0, 1) ** VOICE.loudnessExponent;
}

// --- Spatial ---------------------------------------------------------------

/** Where a sound at absolute bearing b is placed in audio space. */
export function sourcePos(bearing, k = CONFIG.PAN_DISTANCE) {
  return { x: Math.cos(bearing) * k, y: 0, z: Math.sin(bearing) * k };
}

/** Listener orientation for sub heading h. */
export function listenerOrientation(h) {
  return {
    forward: { x: Math.cos(h), y: 0, z: Math.sin(h) },
    up: { x: 0, y: 1, z: 0 },
  };
}

/**
 * Where a sound at absolute bearing b is relative to the ears of a listener
 * facing h. right > 0 means to the right, front > 0 means in front. Both in [-1, 1].
 */
export function listenerFrame(bearing, h) {
  const rel = wrapAngle(bearing - h);
  return { right: Math.sin(rel), front: Math.cos(rel) };
}

// --- Per-sound parameters ----------------------------------------------------

/** Echo of your own ping: dark (low-pass), reverb-wet, 0.6 s decay. */
export function echoParams({ bearing, strength, pitch }, cfg = CONFIG) {
  const s = clamp(strength, 0, 1);
  return {
    waveform: "sine",
    harmonicGain: VOICE.echo.harmonicGain,
    gain: VOICE.echo.level * loudness(s),
    filterType: "lowpass",
    cutoffHz: cfg.ECHO_CUTOFF_BASE + s * cfg.ECHO_CUTOFF_SPAN,
    freqHz: cfg.BASE_PITCH * clampPitch(pitch, cfg),
    pos: sourcePos(bearing, cfg.PAN_DISTANCE),
    reverbWet: VOICE.echo.reverbWet,
    attackS: VOICE.echo.attackS,
    decayS: cfg.ECHO_DECAY,
    tick: {
      gain: VOICE.echo.tickGain * loudness(s),
      durS: VOICE.echo.tickS,
      highpassHz: VOICE.echo.tickHighpassHz,
    },
  };
}

/** The enemy's ping reaching you: bright (high-pass), dry, short, sharp attack. */
export function enemyPingParams({ bearing, strength, pitch }, cfg = CONFIG) {
  const v = VOICE.enemyPing;
  return {
    waveform: "triangle+square",
    pulses: v.chirps, // a double chirp: the rhythm alone says "that was them"
    chirpS: v.chirpS,
    gapS: v.gapS,
    sweep: v.sweep, // each chirp slides up by this ratio
    squareMix: v.squareMix,
    gain: v.level * loudness(strength),
    filterType: "highpass",
    highpassHz: cfg.ENEMY_PING_HIGHPASS,
    freqHz: cfg.BASE_PITCH * v.freqRatio * clampPitch(pitch, cfg), // Doppler still moves it
    pos: sourcePos(bearing, cfg.PAN_DISTANCE),
    reverbWet: 0,
    attackS: v.attackS,
    decayS: cfg.ENEMY_PING_DECAY,
  };
}

/** Your own ping going out (no position: it is centred). See VOICE.ownPing. */
export function ownPingParams(cfg = CONFIG) {
  const v = VOICE.ownPing;
  return {
    waveform: "sine",
    pulses: 1,
    gain: v.level,
    freqHz: cfg.BASE_PITCH * v.freqRatio,
    partialGain: v.partialGain,
    thumpGain: v.thumpGain,
    attackS: v.attackS,
    decayS: v.decayS,
    reverbWet: v.reverbWet,
    pos: null, // centred: not panned
  };
}

/**
 * One slow "swell" of the ambient music: a low tone that fades in, slides down a
 * little and fades out, somewhere in the stereo field. `random` is a () => [0, 1).
 */
export function ambientSwell(random) {
  const a = VOICE.ambient;
  const [fromHz, toHz] = a.swellHz[Math.floor(random() * a.swellHz.length)];
  return {
    delayS: a.swellEveryS[0] + random() * (a.swellEveryS[1] - a.swellEveryS[0]),
    fromHz,
    toHz,
    durS: a.swellS[0] + random() * (a.swellS[1] - a.swellS[0]),
    pan: random() * 1.6 - 0.8,
  };
}

/** Torpedo whoosh: filter centres follow Doppler, gain follows strength (i.e. distance). */
export function torpedoParams({ bearing, strength, pitch, id }, cfg = CONFIG) {
  return {
    key: id ?? "torpedo", // one voice per torpedo (yours and theirs can run at once)
    gain: VOICE.torpedo.level * clamp(strength, 0, 1) ** VOICE.torpedo.loudnessExponent,
    freqHz: cfg.TORP_WHINE_BASE * clampPitch(pitch, cfg),
    whooshHz: cfg.TORP_WHINE_BASE * clampPitch(pitch, cfg) * VOICE.torpedo.whooshRatio,
    whooshQ: VOICE.torpedo.whooshQ,
    rushHz: cfg.TORP_WHINE_BASE * clampPitch(pitch, cfg) * VOICE.torpedo.rushRatio,
    rushMix: VOICE.torpedo.rushMix,
    flutterHz: VOICE.torpedo.flutterHz,
    flutterDepth: VOICE.torpedo.flutterDepth,
    pos: sourcePos(bearing, cfg.PAN_DISTANCE),
  };
}

/** Launch or collision thump: a falling sine plus a low-passed noise burst. */
export function thumpParams(kind, { bearing, strength }, cfg = CONFIG) {
  if (kind !== "launch" && kind !== "collision") throw new Error(`Unknown thump kind: ${kind}`);
  const v = VOICE[kind];
  return {
    gain: v.level * loudness(strength),
    cutoffHz: v.cutoffHz,
    sweepFromHz: v.sweepFromHz,
    sweepToHz: v.sweepToHz,
    durS: v.durS,
    reverbWet: v.reverbWet,
    pos: sourcePos(bearing, cfg.PAN_DISTANCE),
  };
}

// --- Voice limiting ------------------------------------------------------------
//
// One ping can return 120+ terrain echoes in a single tick. Playing them all is
// noise, so the limiter keeps:
//   - at most `maxPerWindow` voices started in any rolling `windowMs`, choosing
//     the strongest; an echo stronger than everything already started in the
//     window is let through anyway, so a strong echo is never lost behind weak ones;
//   - at most `maxTotal` voices sounding at once; when full, a new echo steals the
//     weakest sounding voice if it is stronger, otherwise it is dropped.

/**
 * Stateful limiter. Time is passed in (ms), so it is deterministic and testable.
 *   const lim = createVoiceLimiter({ windowMs, maxPerWindow, maxTotal, voiceMs });
 *   const { play, steal } = lim.offer(events, nowMs);
 *   // play: [{ id, event }] in the original order. steal: ids of voices to stop now.
 */
export function createVoiceLimiter({ windowMs, maxPerWindow, maxTotal, voiceMs }) {
  let nextId = 1;
  let startedInWindow = []; // [{ at, strength }]
  let sounding = []; // [{ id, strength, endsAt }]

  function forgetOld(nowMs) {
    startedInWindow = startedInWindow.filter((v) => v.at > nowMs - windowMs);
    sounding = sounding.filter((v) => v.endsAt > nowMs);
  }

  function windowAllows(strength) {
    if (startedInWindow.length < maxPerWindow) return true;
    return startedInWindow.every((v) => strength > v.strength);
  }

  /**
   * Finds a voice slot for an echo of this strength:
   *   { ok: true, steal: null }  a slot is free
   *   { ok: true, steal: id }    all busy, but it beats the weakest voice (id), which is stopped
   *   { ok: false }              all busy with stronger voices, drop it
   */
  function findSlot(strength) {
    if (sounding.length < maxTotal) return { ok: true, steal: null };
    const weakest = sounding.reduce((a, b) => (b.strength < a.strength ? b : a));
    return strength > weakest.strength ? { ok: true, steal: weakest.id } : { ok: false };
  }

  function offer(events, nowMs) {
    forgetOld(nowMs);
    const byStrength = events
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => event.strength > 0) // silent: never worth a voice
      .sort((a, b) => b.event.strength - a.event.strength);

    const chosen = [];
    const steal = [];
    for (const { event, index } of byStrength) {
      if (!windowAllows(event.strength)) continue;
      const slot = findSlot(event.strength);
      if (!slot.ok) continue;
      if (slot.steal !== null) {
        sounding = sounding.filter((v) => v.id !== slot.steal);
        steal.push(slot.steal);
      }
      const id = nextId++;
      startedInWindow.push({ at: nowMs, strength: event.strength });
      sounding.push({ id, strength: event.strength, endsAt: nowMs + voiceMs });
      chosen.push({ id, event, index });
    }
    chosen.sort((a, b) => a.index - b.index);
    return { play: chosen.map(({ id, event }) => ({ id, event })), steal };
  }

  return { offer };
}

/**
 * Runs a whole timeline of events ({ at: ms, strength, ... }) through a limiter.
 * Events with the same `at` arrive together. Returns the voices that played as
 * [{ event, start, end }], where `end` is cut short if the voice was stolen.
 */
export function simulateVoices(events, { windowMs, maxPerWindow, maxTotal, voiceMs }) {
  const limiter = createVoiceLimiter({ windowMs, maxPerWindow, maxTotal, voiceMs });
  const ordered = events.map((e, i) => ({ e, i })).sort((a, b) => a.e.at - b.e.at || a.i - b.i);
  const played = [];
  const byId = new Map();

  for (let i = 0; i < ordered.length; ) {
    const at = ordered[i].e.at;
    const batch = [];
    while (i < ordered.length && ordered[i].e.at === at) batch.push(ordered[i++].e);

    const { play, steal } = limiter.offer(batch, at);
    for (const id of steal) byId.get(id).end = at;
    for (const { id, event } of play) {
      const voice = { event, start: at, end: at + voiceMs };
      byId.set(id, voice);
      played.push(voice);
    }
  }
  return played;
}

/** PARTS.md C.3 signature: the events that actually get played, in order. */
export function selectVoices(events, windowMs, maxPerWindow, maxTotal, voiceMs = echoVoiceSeconds() * 1000) {
  return simulateVoices(events, { windowMs, maxPerWindow, maxTotal, voiceMs }).map((v) => v.event);
}

// --- Reverb ------------------------------------------------------------------

/**
 * Stereo impulse response for the shared reverb: decaying noise, slightly
 * low-passed so the tail sounds dark and watery. Returns [left, right].
 */
export function makeImpulse(sampleRate, seconds = 2.4, decayPerSecond = 2.8, seed = 1) {
  const length = Math.floor(sampleRate * seconds);
  const random = rng(seed);
  const smoothing = 0.6; // one-pole low-pass: higher = darker
  return [0, 1].map(() => {
    const data = new Float32Array(length);
    let previous = 0;
    for (let i = 0; i < length; i++) {
      const noise = random() * 2 - 1;
      previous = previous * smoothing + noise * (1 - smoothing);
      data[i] = previous * Math.exp((-decayPerSecond * i) / sampleRate);
    }
    return data;
  });
}
