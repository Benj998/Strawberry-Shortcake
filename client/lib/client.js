// The client core, with no DOM: reducer + audio dispatch + input. main.js only
// wires browser events (WebSocket, keyboard, requestAnimationFrame) into this,
// so all of the behaviour here is testable in Node with a fake audio module.

import { CONFIG } from "../../shared/config.js";
import { AUDIO_FUNCTIONS } from "../../shared/audio-api.js";
import { applyMessage, initialState } from "../state.js";
import { inputFromKeys, actionForKeyDown, createInputSender } from "./input.js";

/** An audio module that does nothing (used until C's audio.js loads). */
export function silentAudio() {
  const m = {};
  for (const fn of AUDIO_FUNCTIONS) m[fn] = fn === "initAudio" ? async () => {} : () => {};
  return m;
}

function callAudio(audio, fn, args) {
  try {
    audio?.[fn]?.(...args);
  } catch (err) {
    // Audio must never break the game loop.
    if (typeof console !== "undefined") console.warn(`audio.${fn} failed`, err);
  }
}

/**
 * The single B -> C boundary (PARTS 1.4): applies `msg` to `state` and sends
 * every echo / heard entry to `audio`. Returns the new state.
 */
export function dispatch(msg, audio, state = initialState(), now = 0) {
  const r = applyMessage(state, msg, now);
  for (const c of r.audioCalls) callAudio(audio, c.fn, c.args);
  return r.state;
}

/**
 * createClient({audio, send, cfg})
 *   onMessage(msg, now)       server message in
 *   onKeyDown(code, now, repeat), onKeyUp(code, now)
 *   onFrame(now)              once per animation frame: setHeading + input heartbeat
 *   onDisconnect()            forget held input so a reconnect starts clean
 *   setAudio(mod), state, keys, input
 * `now` is in seconds.
 */
export function createClient({ audio = silentAudio(), send = () => {}, cfg = CONFIG } = {}) {
  let state = initialState();
  const keys = new Set();
  const sender = createInputSender((m) => send(m), cfg.INPUT_HEARTBEAT_HZ);

  const client = {
    get state() {
      return state;
    },
    get keys() {
      return keys;
    },
    get input() {
      return inputFromKeys(keys);
    },
    get audio() {
      return audio;
    },
    setAudio(mod) {
      audio = mod;
    },
    onMessage(msg, now = 0) {
      const wasAlive = state.you ? state.you.hp > 0 : null;
      state = dispatch(msg, audio, state, now);
      // You were just sunk: the boom plays once, on the alive -> dead transition.
      if (msg?.t === "state" && wasAlive && state.you && state.you.hp <= 0) callAudio(audio, "playDeath", []);
      // Someone else went down: everyone hears the boom (the victim already heard theirs).
      if (msg?.t === "sunk" && msg.victim !== state.myIndex) callAudio(audio, "playDeath", []);
    },
    onKeyDown(code, now = 0, repeat = false) {
      keys.add(code);
      if (!repeat) {
        const action = actionForKeyDown(code);
        if (action) {
          send(action);
          const you = state.you;
          if (action.t === "ping" && you && you.cdPing <= 0 && state.round?.phase === "play") {
            callAudio(audio, "playOwnPing", []);
          }
        }
      }
      sender.update(inputFromKeys(keys), now);
    },
    onKeyUp(code, now = 0) {
      keys.delete(code);
      sender.update(inputFromKeys(keys), now);
    },
    onBlur(now = 0) {
      keys.clear();
      sender.update(inputFromKeys(keys), now);
    },
    onFrame(now = 0) {
      if (state.you) callAudio(audio, "setHeading", [state.you.h]);
      sender.update(inputFromKeys(keys), now);
    },
    onDisconnect() {
      sender.reset();
    },
  };
  return client;
}
