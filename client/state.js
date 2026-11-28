// Pure client state reducer (PARTS B.4). No DOM, no sockets, no audio.
//
// applyMessage(state, msg, now) -> {state, audioCalls}
//   - `state` messages update you / round / visible.
//   - Every `echoes` and `heard` entry becomes an audio call. Echoes are NOT kept:
//     nothing in the returned state remembers where an echo came from.
//   - `result` messages are kept for the end-of-round reveal.
// `now` (seconds, any clock) is only used to time the countdown overlay.

import { CONFIG } from "../shared/config.js";
import { bearing, dist } from "../shared/math.js";
import { AUDIO_API, HEARD_TO_AUDIO } from "../shared/audio-api.js";

export function initialState() {
  return {
    you: null,
    round: null,
    visible: [],
    result: null,
    phase: null,
    phaseSince: 0,
    receivedAt: 0,
    myIndex: null, // which of truth.subs / round.scores is us; learnt from the first result
  };
}

/** Picks only the fields the audio API names, so nothing extra crosses the B -> C boundary. */
function argsFor(fn, src) {
  const out = {};
  for (const k of AUDIO_API[fn]) out[k] = src[k];
  return out;
}

/**
 * Converts one server message to audio calls [{fn, args: [{...}]}].
 *   echo  -> playEcho, bearing = atan2(e.y - you.y, e.x - you.x)
 *   heard -> HEARD_TO_AUDIO[kind], bearing passed through (already absolute)
 */
export function audioCallsFor(msg, you) {
  const calls = [];
  const me = msg.you ?? you;
  if (me) {
    for (const e of msg.echoes ?? []) {
      calls.push({ fn: "playEcho", args: [argsFor("playEcho", { ...e, bearing: bearing(me, e) })] });
    }
  }
  for (const h of msg.heard ?? []) {
    const fn = HEARD_TO_AUDIO[h.kind];
    if (fn) calls.push({ fn, args: [argsFor(fn, h)] });
  }
  return calls;
}

/** Index of the truth sub nearest to our last known position. */
function guessMyIndex(result, you) {
  const subs = result?.truth?.subs;
  if (!you || !Array.isArray(subs) || subs.length === 0) return null;
  let best = 0;
  for (let i = 1; i < subs.length; i++) if (dist(subs[i], you) < dist(subs[best], you)) best = i;
  return best;
}

export function applyMessage(state, msg, now = 0) {
  if (!msg || typeof msg !== "object") return { state, audioCalls: [] };

  if (msg.t === "state") {
    const phase = msg.round?.phase ?? null;
    const next = {
      ...state,
      you: msg.you,
      round: msg.round,
      visible: Array.isArray(msg.visible) ? msg.visible : [],
      receivedAt: now,
    };
    if (phase !== state.phase) {
      next.phase = phase;
      next.phaseSince = now;
      if (phase === "countdown" || phase === "wait") next.result = null; // reveal hides on the next round
    }
    return { state: next, audioCalls: audioCallsFor(msg, state.you) };
  }

  if (msg.t === "result") {
    const myIndex = state.myIndex ?? guessMyIndex(msg, state.you);
    return { state: { ...state, result: msg, myIndex }, audioCalls: [] };
  }

  return { state, audioCalls: [] };
}

/** How long the YOU WIN / YOU LOSE card shows before the replay. */
export const OUTCOME_HOLD_S = 2;

/**
 * The end-of-round card for this player, for the first OUTCOME_HOLD_S seconds of
 * the "over" phase once the result is in. Returns {kind: "win"|"lose"|"draw", title,
 * detail} or null.
 */
export function outcomeFor(state, now = 0, holdS = OUTCOME_HOLD_S) {
  const r = state.result;
  if (state.round?.phase !== "over" || !r) return null;
  if (now - state.phaseSince >= holdS) return null;
  const mine = state.myIndex;
  const w = r.winner;
  const kind = w === null || w === undefined ? "draw" : mine === null || mine === undefined ? null : w === mine ? "win" : "lose";
  if (!kind) return null;
  const title = { win: "YOU WIN", lose: "YOU LOSE", draw: "DRAW" }[kind];
  const scores = r.scores ?? state.round.scores;
  const score = mine === null || mine === undefined ? `${scores[0]} – ${scores[1]}` : `${scores[mine]} – ${scores[1 - mine]}`;
  let detail = `Round ${state.round.n} · ${score}`;
  if (r.matchOver && kind !== "draw") detail = `${kind === "win" ? "Match won" : "Match lost"} · ${score}`;
  return { kind, title, detail };
}

/**
 * What overlay the phase calls for.
 * Returns {kind: "connecting"|"wait"|"countdown"|"over"|"sunk"|null, text, reveal}.
 */
export function overlayFor(state, now = 0, cfg = CONFIG) {
  const phase = state.round?.phase;
  if (!phase) return { kind: "connecting", text: "Connecting…", reveal: false };
  if (phase === "wait") return { kind: "wait", text: "Waiting for the other sub…", reveal: false };
  if (phase === "countdown") {
    const n = Math.max(1, Math.ceil(cfg.COUNTDOWN - (now - state.phaseSince) - 1e-9));
    return { kind: "countdown", text: String(n), reveal: false };
  }
  if (phase === "over") {
    const w = state.result?.winner;
    let text = "Round over";
    if (state.result) {
      if (w === null || w === undefined) text = "Draw";
      else if (state.myIndex !== null) text = w === state.myIndex ? "You won the round" : "You were sunk";
      else text = `Player ${w + 1} won the round`;
    }
    return { kind: "over", text, reveal: true };
  }
  if (state.you && state.you.hp <= 0) return { kind: "sunk", text: "Sunk", reveal: false };
  return { kind: null, text: "", reveal: false };
}
