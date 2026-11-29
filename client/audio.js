// Part C: the spatial audio engine (PLAN.md 6.5, PARTS.md 1.4 and C.2).
//
// The API (names in shared/audio-api.js) takes plain values from Part B:
// absolute bearings in radians, strengths in 0..1, Doppler pitch ratios.
// All the numbers come from lib/audio-map.js; this file only builds Web Audio
// graphs from them.
//
// Every function is a silent no-op until initAudio() has run from a user click,
// so it is safe to call from anywhere (and to import in Node).
//
// Signal chain:
//   voice -> panner (HRTF, world-anchored) -+-> dry ----------------> mute -> master -> compressor -> speakers
//                                           +-> wet -> reverb ------^

import { CONFIG } from "../shared/config.js";
import {
  echoParams,
  enemyPingParams,
  torpedoParams,
  thumpParams,
  ownPingParams,
  ambientSwell,
  VOICE,
  listenerOrientation,
  createVoiceLimiter,
  echoVoiceSeconds,
  makeImpulse,
  VOICE_TAIL_S,
} from "./lib/audio-map.js";

let cfg = CONFIG; // replaced by setConfig() when the room's settings change

const MASTER_LEVEL = 0.6; // headroom before the compressor
const REVERB_RETURN = 0.8;
const DEATH_LEVEL = 0.9;
const SILENT = 0.0001; // exponential ramps cannot reach 0
const HEADING_SMOOTHING_S = 0.02; // time constant for listener turns (no zipper noise)
const TORPEDO_SMOOTHING_S = 0.03; // short: the torpedo is heard where it is now, so let it pan smoothly past
const STEAL_FADE_S = 0.015;

// --- Engine state ----------------------------------------------------------------

let ctx = null;
let bus = null; // { dry, wet, mute }
let noiseBuffer = null;
let echoLimiter = null;
let pendingEchoes = [];
const echoVoices = new Map(); // limiter id -> stop()
const torpedoes = new Map(); // torpedo id -> its persistent voice (see updateTorpedo)
let ambient = null; // the music bed, see startAmbient
let muted = false; // remembered so setMuted() before initAudio() still applies
const stats = { echoesOffered: 0, echoesPlayed: 0, echoesStolen: 0 };

// --- Public API ------------------------------------------------------------------

/** Creates the audio graph. Must be called from a user gesture (the "Click to dive" button). */
export async function initAudio() {
  if (ctx) {
    await ctx.resume();
    return;
  }
  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContextClass) throw new Error("This browser does not support Web Audio");

  ctx = new AudioContextClass();
  bus = buildOutputBus();
  noiseBuffer = makeNoiseBuffer(1);
  echoLimiter = createVoiceLimiter({
    windowMs: cfg.VOICE_WINDOW * 1000,
    maxPerWindow: cfg.VOICE_MAX_PER_WINDOW,
    maxTotal: cfg.VOICE_MAX_TOTAL,
    voiceMs: echoVoiceSeconds(cfg) * 1000, // the real lifetime, see playFor
  });
  placeListener(0, true);
  bus.mute.gain.value = muted ? 0 : 1;
  await ctx.resume();
  startAmbient();
}

/**
 * Optional (not in the contract): the room's live config from the settings panel,
 * so echo length, torpedo fade and pitch clamps follow it.
 */
export function setConfig(next) {
  if (next && typeof next === "object") cfg = next;
}

/** Silences (or restores) everything within a few milliseconds. */
export function setMuted(value) {
  muted = Boolean(value);
  if (!ctx) return;
  bus.mute.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.005);
}

/** Turns the listener to the sub's heading. Call every frame. */
export function setHeading(h) {
  if (!ctx) return;
  placeListener(h, false);
}

/**
 * Optional (not in the contract): you were sunk. A long, low, centred boom: a
 * falling sub-bass sine, a low-passed noise rumble that darkens as it dies away,
 * and a short thump at the front, with some reverb for size.
 */
export function playDeath() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const out = gainNode(DEATH_LEVEL);
  out.connect(bus.dry);
  const wet = gainNode(0.35);
  out.connect(wet).connect(bus.wet);

  const boom = oscillator("sine", 90);
  sweep(boom.frequency, 90, 28, t, 2.0);
  const boomEnv = gainNode(0);
  envelope(boomEnv.gain, 1, 0.01, 2.4, t);
  boom.connect(boomEnv).connect(out);

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer;
  noise.loop = true;
  const rumble = ctx.createBiquadFilter();
  rumble.type = "lowpass";
  rumble.Q.value = 0.7;
  sweep(rumble.frequency, 700, 60, t, 2.2);
  const rumbleEnv = gainNode(0);
  envelope(rumbleEnv.gain, 0.9, 0.005, 2.6, t);
  noise.connect(rumble).connect(rumbleEnv).connect(out);

  const thump = oscillator("sine", 160);
  sweep(thump.frequency, 160, 45, t, 0.15);
  const thumpEnv = gainNode(0);
  envelope(thumpEnv.gain, 0.9, 0.002, 0.25, t);
  thump.connect(thumpEnv).connect(out);

  playFor([boom, noise, thump], t, 2.7, [boomEnv, rumble, rumbleEnv, thumpEnv, out, wet]);
}

/**
 * Your own ping going out: ONE low, round "pong", centred, with a long roomy tail
 * (see VOICE.ownPing). Deliberately unlike an enemy ping in pitch, rhythm and space.
 */
export function playOwnPing() {
  if (!ctx) return;
  const p = ownPingParams(cfg);
  const t = ctx.currentTime;
  const out = gainNode(p.gain);
  const dry = gainNode(1 - p.reverbWet * 0.5);
  const wet = gainNode(p.reverbWet);
  out.connect(dry).connect(bus.dry);
  out.connect(wet).connect(bus.wet);

  const thump = oscillator("sine", 150);
  sweep(thump.frequency, 150, 55, t, 0.18);
  const thumpEnv = gainNode(0);
  envelope(thumpEnv.gain, p.thumpGain, 0.004, 0.2, t);
  thump.connect(thumpEnv).connect(out);

  const tone = oscillator("sine", p.freqHz);
  const partial = oscillator("sine", p.freqHz * 2);
  const partialLevel = gainNode(p.partialGain);
  const toneEnv = gainNode(0);
  envelope(toneEnv.gain, 1, p.attackS, p.decayS, t);
  tone.connect(toneEnv);
  partial.connect(partialLevel).connect(toneEnv);
  toneEnv.connect(out);

  playFor([thump, tone, partial], t, p.attackS + p.decayS, [thumpEnv, partialLevel, toneEnv, out, dry, wet]);
}

/**
 * An echo of your own ping. All echoes passed in the same JavaScript task
 * (one server tick, as Part B dispatches them) go through the voice limiter
 * together, so a 120-echo terrain burst plays as a sweep of a few voices
 * rather than a wall of noise.
 */
export function playEcho(echo) {
  if (!ctx) return;
  pendingEchoes.push(echo);
  if (pendingEchoes.length === 1) queueMicrotask(flushEchoes);
}

/**
 * The enemy's ping reaching you: TWO short, high, bright chirps, dry, from where
 * they pinged (see VOICE.enemyPing).
 */
export function playEnemyPing(heard) {
  if (!ctx) return;
  const p = enemyPingParams(heard, cfg);
  if (p.gain <= 0) return;
  const t = ctx.currentTime;

  const filter = ctx.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = p.highpassHz;
  const env = gainNode(0);
  const triangle = oscillator("triangle", p.freqHz);
  const square = oscillator("square", p.freqHz);
  const squareLevel = gainNode(p.squareMix);
  triangle.connect(filter);
  square.connect(squareLevel).connect(filter);
  filter.connect(env);

  // Each chirp: a sharp attack, a slide up by p.sweep, and a quick decay.
  env.gain.setValueAtTime(0, t);
  for (let k = 0; k < p.pulses; k++) {
    const at = t + k * (p.chirpS + p.gapS);
    for (const osc of [triangle, square]) {
      osc.frequency.setValueAtTime(p.freqHz, at);
      osc.frequency.exponentialRampToValueAtTime(p.freqHz * p.sweep, at + p.chirpS);
    }
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(p.gain, at + p.attackS);
    env.gain.exponentialRampToValueAtTime(SILENT, at + p.chirpS);
  }

  const nodes = spatialise(env, p.pos, p.reverbWet);
  const durationS = p.pulses * (p.chirpS + p.gapS);
  playFor([triangle, square], t, durationS, [filter, env, squareLevel, ...nodes]);
}

/**
 * A torpedo, yours or theirs, heard every TORP_NOISE_INTERVAL while it runs. Each
 * torpedo (by heard.id) has one persistent whoosh that follows its updates
 * (frequency, loudness, direction) and fades out TORP_FADE seconds after its last one.
 */
export function updateTorpedo(heard) {
  if (!ctx) return;
  const p = torpedoParams(heard, cfg);
  const t = ctx.currentTime;
  let torpedo = torpedoes.get(p.key);
  if (!torpedo) {
    torpedo = startTorpedoVoice(p);
    torpedoes.set(p.key, torpedo);
  }

  glide(torpedo.whoosh.frequency, p.whooshHz, t, TORPEDO_SMOOTHING_S);
  glide(torpedo.rush.frequency, p.rushHz, t, TORPEDO_SMOOTHING_S);
  glide(torpedo.flutterGain.gain, p.whooshHz * p.flutterDepth, t, TORPEDO_SMOOTHING_S);
  movePanner(torpedo.panner, p.pos, t, TORPEDO_SMOOTHING_S);

  const level = torpedo.level.gain;
  holdAt(level, t);
  level.setTargetAtTime(p.gain, t, 0.03);
  level.setTargetAtTime(0, t + cfg.TORP_FADE, 0.06); // cancelled by the next update

  clearTimeout(torpedo.cleanupTimer);
  torpedo.cleanupTimer = setTimeout(() => stopTorpedoVoice(p.key), (cfg.TORP_FADE + 1) * 1000);
}

/** The enemy firing a torpedo: a long low thump with a noise whoosh. */
export function playLaunch(heard) {
  if (!ctx) return;
  playThump(thumpParams("launch", heard, cfg));
}

/** The enemy hitting a rock: a short dull thump. */
export function playCollision(heard) {
  if (!ctx) return;
  playThump(thumpParams("collision", heard, cfg));
}

/** Extra (not in the contract): numbers for the test page and debug panel. */
export function getStats() {
  return {
    state: ctx ? ctx.state : "uninitialised",
    activeEchoVoices: echoVoices.size,
    torpedoSounding: torpedoes.size > 0,
    torpedoVoices: torpedoes.size,
    ambient: ambient !== null,
    ...stats,
  };
}

// --- Echo voices -----------------------------------------------------------------

function flushEchoes() {
  const batch = pendingEchoes;
  pendingEchoes = [];
  stats.echoesOffered += batch.length;

  const { play, steal } = echoLimiter.offer(batch, ctx.currentTime * 1000);
  for (const id of steal) {
    echoVoices.get(id)?.();
    stats.echoesStolen++;
  }
  for (const { id, event } of play) {
    startEchoVoice(id, event);
    stats.echoesPlayed++;
  }
}

function startEchoVoice(id, echo) {
  const p = echoParams(echo, cfg);
  if (p.gain <= 0) return;
  const t = ctx.currentTime;

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = p.cutoffHz;

  const env = gainNode(0);
  envelope(env.gain, p.gain, p.attackS, p.decayS, t);

  const fundamental = oscillator("sine", p.freqHz);
  const harmonic = oscillator("sine", p.freqHz * 2);
  const harmonicLevel = gainNode(p.harmonicGain);
  fundamental.connect(filter);
  harmonic.connect(harmonicLevel).connect(filter);
  filter.connect(env);

  const nodes = spatialise(env, p.pos, p.reverbWet);
  const sources = [fundamental, harmonic];
  const extra = [];

  // Onset tick: bright, very short, through the same panner, so the ears get a
  // clear direction cue from an otherwise dark echo.
  if (p.tick && p.tick.gain > 0) {
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = p.tick.highpassHz;
    const tickEnv = gainNode(0);
    envelope(tickEnv.gain, p.tick.gain, 0.001, p.tick.durS, t);
    noise.connect(hp).connect(tickEnv).connect(nodes[0]); // nodes[0] is the panner
    sources.push(noise);
    extra.push(hp, tickEnv);
  }
  playFor(sources, t, p.attackS + p.decayS, [filter, env, harmonicLevel, ...extra, ...nodes], () => echoVoices.delete(id));

  echoVoices.set(id, () => {
    const now = ctx.currentTime;
    holdAt(env.gain, now);
    env.gain.setTargetAtTime(0, now, STEAL_FADE_S);
    for (const s of sources) s.stop(now + STEAL_FADE_S * 4);
    echoVoices.delete(id);
  });
}

// --- Torpedo voice -----------------------------------------------------------------

function startTorpedoVoice(p) {
  const t = ctx.currentTime;
  // Two noise sources (offset in the buffer) so the band and the rush don't move in lockstep.
  const noiseA = ctx.createBufferSource();
  noiseA.buffer = noiseBuffer;
  noiseA.loop = true;
  const noiseB = ctx.createBufferSource();
  noiseB.buffer = noiseBuffer;
  noiseB.loop = true;

  // The breathy band, swept by Doppler, wobbled by a slow LFO.
  const whoosh = ctx.createBiquadFilter();
  whoosh.type = "bandpass";
  whoosh.frequency.value = p.whooshHz;
  whoosh.Q.value = p.whooshQ;
  const flutter = oscillator("sine", p.flutterHz);
  const flutterGain = gainNode(p.whooshHz * p.flutterDepth);
  flutter.connect(flutterGain).connect(whoosh.frequency);

  // The low rush underneath.
  const rush = ctx.createBiquadFilter();
  rush.type = "lowpass";
  rush.frequency.value = p.rushHz;
  rush.Q.value = 0.5;
  const rushLevel = gainNode(p.rushMix);

  const level = gainNode(0);
  noiseA.connect(whoosh).connect(level);
  noiseB.connect(rush).connect(rushLevel).connect(level);

  const panner = makePanner(p.pos);
  level.connect(panner).connect(bus.dry);

  noiseA.start(t);
  noiseB.start(t, 0.37);
  flutter.start(t);
  return { sources: [noiseA, noiseB, flutter], whoosh, rush, flutterGain, nodes: [whoosh, rush, rushLevel, flutterGain, level, panner], level, panner, cleanupTimer: null };
}

function stopTorpedoVoice(key) {
  const torpedo = torpedoes.get(key);
  if (!torpedo) return;
  for (const s of torpedo.sources) s.stop();
  for (const node of [...torpedo.sources, ...torpedo.nodes]) node.disconnect();
  torpedoes.delete(key);
}

// --- Ambient music ---------------------------------------------------------------------

/**
 * The always-on music bed (VOICE.ambient): a dark, breathing drone of low tones
 * with an uneasy minor second, plus a slow low swell rising out of it every so
 * often. It goes through the mute bus (so Mute silences it) but not through a
 * panner: it is the sea, not a thing in it.
 */
function startAmbient() {
  if (ambient) return;
  const a = VOICE.ambient;
  const t = ctx.currentTime;
  const out = gainNode(0);
  out.gain.setTargetAtTime(a.level, t, 3); // fades in over a few seconds after the dive
  out.connect(bus.dry);
  const wet = gainNode(0.5);
  out.connect(wet).connect(bus.wet);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = a.cutoffHz;
  filter.Q.value = 0.8;
  filter.connect(out);
  const lfo = oscillator("sine", a.lfoHz);
  const lfoDepth = gainNode(a.cutoffHz * 0.4);
  lfo.connect(lfoDepth).connect(filter.frequency);

  // Each drone tone is two slightly detuned oscillators, one per side, so it slowly beats and moves.
  const sources = [lfo];
  a.droneHz.forEach((hz, k) => {
    for (const [detune, side] of [[-4, -0.6], [4, 0.6]]) {
      const osc = oscillator(k === 0 ? "sine" : "triangle", hz);
      osc.detune.value = detune;
      const level = gainNode(a.droneGains[k] * 0.5);
      const pan = ctx.createStereoPanner();
      pan.pan.value = side;
      osc.connect(level).connect(pan).connect(filter);
      sources.push(osc);
    }
  });
  for (const s of sources) s.start(t);

  ambient = { out, filter, sources, timer: null };
  scheduleSwell();
}

function scheduleSwell() {
  const s = ambientSwell(Math.random);
  ambient.timer = setTimeout(() => {
    if (!ambient) return;
    const t = ctx.currentTime;
    const osc = oscillator("sine", s.fromHz);
    sweep(osc.frequency, s.fromHz, s.toHz, t, s.durS);
    const env = gainNode(0);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.6, t + s.durS * 0.4); // slow rise...
    env.gain.linearRampToValueAtTime(0, t + s.durS); // ...and a long fall
    const pan = ctx.createStereoPanner();
    pan.pan.value = s.pan;
    osc.connect(env).connect(pan).connect(ambient.filter);
    osc.start(t);
    osc.stop(t + s.durS + 0.1);
    osc.onended = () => [osc, env, pan].forEach((n) => n.disconnect());
    scheduleSwell();
  }, s.delayS * 1000);
}

// --- Launch and collision ------------------------------------------------------------

function playThump(p) {
  if (p.gain <= 0) return;
  const t = ctx.currentTime;
  const env = gainNode(0);
  envelope(env.gain, p.gain, 0.005, p.durS, t);

  const sine = oscillator("sine", p.sweepFromHz);
  sweep(sine.frequency, p.sweepFromHz, p.sweepToHz, t, p.durS);

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = p.cutoffHz;

  sine.connect(env);
  noise.connect(filter).connect(env);

  const nodes = spatialise(env, p.pos, p.reverbWet);
  playFor([sine, noise], t, p.durS, [env, filter, ...nodes]);
}

// --- Graph building helpers --------------------------------------------------------------

function buildOutputBus() {
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -10;
  compressor.ratio.value = 12;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.25;
  compressor.connect(ctx.destination);

  const master = gainNode(MASTER_LEVEL);
  master.connect(compressor);

  const mute = gainNode(1);
  mute.connect(master);

  const reverb = ctx.createConvolver();
  reverb.buffer = makeImpulseBuffer();
  const reverbReturn = gainNode(REVERB_RETURN);
  reverb.connect(reverbReturn).connect(mute);

  return { dry: mute, wet: reverb, mute };
}

function makeImpulseBuffer() {
  const channels = makeImpulse(ctx.sampleRate);
  const buffer = ctx.createBuffer(2, channels[0].length, ctx.sampleRate);
  channels.forEach((data, i) => buffer.copyToChannel(data, i));
  return buffer;
}

function makeNoiseBuffer(seconds) {
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** Routes a voice through a world-anchored panner into the dry bus and, optionally, the reverb. */
function spatialise(source, pos, reverbWet) {
  const panner = makePanner(pos);
  const dry = gainNode(1 - reverbWet);
  source.connect(panner);
  panner.connect(dry).connect(bus.dry);
  const nodes = [panner, dry];
  if (reverbWet > 0) {
    const wet = gainNode(reverbWet);
    panner.connect(wet).connect(bus.wet);
    nodes.push(wet);
  }
  return nodes;
}

/**
 * HRTF panner at a fixed point. Distance attenuation is off (rolloff 0):
 * loudness carries distance, the panner only carries direction.
 */
function makePanner(pos) {
  const panner = ctx.createPanner();
  panner.panningModel = "HRTF";
  panner.distanceModel = "linear";
  panner.rolloffFactor = 0;
  if (panner.positionX) {
    panner.positionX.value = pos.x;
    panner.positionY.value = pos.y;
    panner.positionZ.value = pos.z;
  } else {
    panner.setPosition(pos.x, pos.y, pos.z);
  }
  return panner;
}

function movePanner(panner, pos, t, smoothingS) {
  if (!panner.positionX) {
    panner.setPosition(pos.x, pos.y, pos.z);
    return;
  }
  glide(panner.positionX, pos.x, t, smoothingS);
  glide(panner.positionY, pos.y, t, smoothingS);
  glide(panner.positionZ, pos.z, t, smoothingS);
}

/** Puts the listener at the origin facing heading h. `immediate` skips smoothing. */
function placeListener(h, immediate) {
  const { listener } = ctx;
  const { forward, up } = listenerOrientation(h);
  if (!listener.forwardX) {
    listener.setPosition(0, 0, 0);
    listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    return;
  }
  const t = ctx.currentTime;
  const set = (param, value) =>
    immediate ? param.setValueAtTime(value, t) : param.setTargetAtTime(value, t, HEADING_SMOOTHING_S);
  if (immediate) {
    set(listener.positionX, 0);
    set(listener.positionY, 0);
    set(listener.positionZ, 0);
    set(listener.upX, up.x);
    set(listener.upY, up.y);
    set(listener.upZ, up.z);
  }
  set(listener.forwardX, forward.x);
  set(listener.forwardY, forward.y);
  set(listener.forwardZ, forward.z);
}

// --- Tiny node and automation helpers ---------------------------------------------------

function gainNode(value) {
  const g = ctx.createGain();
  g.gain.value = value;
  return g;
}

function oscillator(type, freqHz) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = freqHz;
  return osc;
}

/** Fast linear attack to `peak`, then an exponential decay to silence. */
function envelope(param, peak, attackS, decayS, t0) {
  param.setValueAtTime(0, t0);
  param.linearRampToValueAtTime(peak, t0 + attackS);
  param.exponentialRampToValueAtTime(SILENT, t0 + attackS + decayS);
}

/** Exponential glide from `from` to `to`, starting exactly at t0. */
function sweep(param, from, to, t0, durationS) {
  param.setValueAtTime(from, t0); // anchor, or the ramp's start time is browser-dependent
  param.exponentialRampToValueAtTime(to, t0 + durationS);
}

/** Freezes a param at its current value so new automation starts from there. */
function holdAt(param, t) {
  if (param.cancelAndHoldAtTime) {
    param.cancelAndHoldAtTime(t);
  } else {
    const current = param.value;
    param.cancelScheduledValues(t);
    param.setValueAtTime(current, t);
  }
}

/** Smoothly moves a param to `value` (no zipper noise). */
function glide(param, value, t, smoothingS) {
  holdAt(param, t);
  param.setTargetAtTime(value, t, smoothingS);
}

/**
 * Starts the sources now, stops them after `durationS` plus a small tail, then
 * disconnects everything so finished voices are garbage collected.
 */
function playFor(sources, t, durationS, otherNodes, onEnded) {
  const stopAt = t + durationS + VOICE_TAIL_S;
  for (const s of sources) {
    s.start(t);
    s.stop(stopAt);
  }
  sources[0].onended = () => {
    for (const node of [...sources, ...otherNodes]) node.disconnect();
    onEnded?.();
  };
}
