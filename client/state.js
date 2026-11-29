// Pure client state reducer (PARTS B.4). No DOM, no sockets, no audio.
//
// applyMessage(state, msg, now) -> {state, audioCalls}
//   - `state` messages update you / round / visible.
//   - Every `echoes` and `heard` entry becomes an audio call. The only memory of an
//     echo is a short-lived flash point for the minimap (echoFlashes, ECHO_FLASH_S):
//     the dot that blinks where your echo came from at the moment it reaches you.
//   - `lobby` messages (who is in the room, who is ready) are kept for the lobby panel.
//   - `result` messages are kept for the end-of-round reveal.
// `now` (seconds, any clock) times the countdown overlay and the echo flashes.

import { CONFIG } from "../shared/config.js";
import { bearing, dist } from "../shared/math.js";
import { AUDIO_API, HEARD_TO_AUDIO } from "../shared/audio-api.js";
import { winnerText, scoreLine, matchSeats, namesFrom } from "./lib/lobby-model.js";

/** How long a "X sunk Y" popup stays up. */
export const NEWS_S = 4;

/** How long an echo's flash stays on the minimap (it fades quickly). */
export const ECHO_FLASH_S = 1.2;
/** Brightness of an echo flash `age` seconds after it arrived: 1 -> 0, falling fast. */
export const echoFlashAlpha = (age) => (age < 0 || age >= ECHO_FLASH_S ? 0 : (1 - age / ECHO_FLASH_S) ** 1.3);

export function initialState() {
  return {
    you: null,
    round: null,
    visible: [],
    result: null,
    phase: null,
    phaseSince: 0,
    receivedAt: 0,
    myIndex: null, // our seat (you.seat from the server; scores and colours are per seat)
    lobby: null, // the latest lobby message
    watch: null, // while you are sunk: the latest full-truth message, for the spectator view
    news: [], // [{victim, killer, at}] recent sinkings, for the "X sunk Y" popups
    echoFlashes: [], // [{x, y, at}] recent echo points, for the minimap flash only
  };
}

/** Picks only the fields the audio API names, so nothing extra crosses the B -> C boundary. */
function argsFor(fn, src) {
  const out = {};
  for (const k of AUDIO_API[fn]) if (src[k] !== undefined) out[k] = src[k]; // optional fields (torpedo id) only when sent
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

/** Our seat: told by the server (you.seat); older servers: the truth sub nearest to us. */
function guessMyIndex(result, you) {
  if (Number.isInteger(you?.seat)) return you.seat;
  const subs = result?.truth?.subs;
  if (!you || !Array.isArray(subs) || subs.length === 0) return null;
  let best = 0;
  for (let i = 1; i < subs.length; i++) if (dist(subs[i], you) < dist(subs[best], you)) best = i;
  return subs[best].player ?? best;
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
      myIndex: Number.isInteger(msg.you?.seat) ? msg.you.seat : state.myIndex,
      watch: msg.you?.hp > 0 ? null : state.watch, // afloat again (next round): stop watching
      echoFlashes: [
        ...state.echoFlashes.filter((f) => now - f.at < ECHO_FLASH_S),
        ...(msg.echoes ?? []).map((e) => ({ x: e.x, y: e.y, at: now })),
      ],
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

  if (msg.t === "sunk") {
    const news = [...state.news.filter((n) => now - n.at < NEWS_S), { victim: msg.victim, killer: msg.killer, at: now }];
    return { state: { ...state, news }, audioCalls: [] };
  }

  if (msg.t === "lobby") {
    // Back in the lobby after a match: forget the old game so nothing of it lingers on screen.
    if (msg.phase === "lobby" && state.round) {
      return { state: { ...state, lobby: msg, you: null, round: null, visible: [], result: null, phase: null, echoFlashes: [] }, audioCalls: [] };
    }
    return { state: { ...state, lobby: msg }, audioCalls: [] };
  }

  // A `full` message on the player page: you were sunk and are watching the rest of
  // the round (spectating: true), or every seat was taken so you can only watch.
  if (msg.t === "full" && msg.spectating) return { state: { ...state, watch: msg, lobby: msg.lobby ?? state.lobby }, audioCalls: [] };
  if (msg.t === "full" && msg.lobby) return { state: { ...state, lobby: { ...msg.lobby, you: null } }, audioCalls: [] };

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
  const seats = r.truth?.subs?.map((s, i) => s.player ?? i) ?? matchSeats(state.lobby);
  const names = namesFrom(state.lobby);
  const score = scoreLine(scores, seats, mine, names);
  let detail = `Round ${state.round.n} · ${score}`;
  if (kind === "lose") detail = `${winnerText(w, mine, names)} · ${score}`;
  if (r.matchOver && kind !== "draw") detail = `${kind === "win" ? "Match won" : "Match lost"} · ${score}`;
  return { kind, title, detail };
}

/**
 * What overlay the phase calls for.
 * Returns {kind: "connecting"|"wait"|"countdown"|"over"|"sunk"|null, text, reveal}.
 */
export function overlayFor(state, now = 0, cfg = CONFIG) {
  const phase = state.round?.phase;
  if (!phase) return state.lobby ? { kind: "lobby", text: "", reveal: false } : { kind: "connecting", text: "Connecting…", reveal: false };
  if (phase === "wait") return { kind: "lobby", text: "", reveal: false }; // the lobby panel shows instead
  if (phase === "countdown") {
    const n = Math.max(1, Math.ceil(cfg.COUNTDOWN - (now - state.phaseSince) - 1e-9));
    return { kind: "countdown", text: String(n), reveal: false };
  }
  if (phase === "over") {
    const text = state.result ? winnerText(state.result.winner, state.myIndex, namesFrom(state.lobby)) : "Round over";
    return { kind: "over", text, reveal: true };
  }
  if (state.you && state.you.hp <= 0) return { kind: "sunk", text: "Sunk · watching the rest of the round", reveal: false };
  return { kind: null, text: "", reveal: false };
}
