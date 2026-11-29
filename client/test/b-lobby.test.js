// The lobby panel and the free-for-all scoreboard (client/lib/lobby-model.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateLobby } from "../../shared/protocol.js";
import { lobbyView, scoreLine, matchSeats, winnerText, seatName, SEAT_COLORS } from "../lib/lobby-model.js";
import { applyMessage, initialState, overlayFor } from "../state.js";

const lobby = (over = {}) => ({
  t: "lobby",
  you: 1,
  phase: "lobby",
  players: [
    { seat: 0, ready: true, inMatch: false, connected: true },
    { seat: 1, ready: false, inMatch: false, connected: true },
    { seat: 2, ready: true, inMatch: false, connected: true },
  ],
  min: 2,
  max: 4,
  scores: [0, 0, 0, 0],
  ...over,
});

test("lobby messages are valid protocol", () => {
  assert.deepEqual(validateLobby(lobby()), []);
  assert.deepEqual(validateLobby(lobby({ you: null })), []);
  assert.ok(validateLobby({ ...lobby(), phase: "party" }).length);
});

test("lobby: lists everyone, marks you, and says who we're waiting on", () => {
  const v = lobbyView(lobby());
  assert.equal(v.mode, "lobby");
  assert.equal(v.canReady, true);
  assert.equal(v.ready, false);
  assert.deepEqual(v.players.map((p) => [p.name, p.you, p.status]), [["P1", false, "ready"], ["P2", true, "not ready"], ["P3", false, "ready"]]);
  assert.equal(v.players[1].color, SEAT_COLORS[1]);
  assert.match(v.startHint, /everyone is ready \(2 \/ 3\)/);
  assert.match(lobbyView(lobby({ players: [{ seat: 1, ready: true, inMatch: false, connected: true }] })).startHint, /at least 2/);
});

test("lobby: hidden while you play; 'next match' if a match is on without you; 'full' with no seat", () => {
  const playing = lobby({ phase: "match", players: [{ seat: 1, ready: false, inMatch: true, connected: true }] });
  assert.equal(lobbyView(playing), null);
  const late = lobby({ phase: "match", players: [{ seat: 0, ready: false, inMatch: true, connected: true }, { seat: 1, ready: false, inMatch: false, connected: true }] });
  const v = lobbyView(late);
  assert.equal(v.mode, "next");
  assert.equal(v.canReady, false);
  assert.deepEqual(v.players.map((p) => p.status), ["playing", "waiting"]);
  assert.equal(lobbyView(lobby({ you: null })).mode, "full");
  assert.equal(lobbyView(null), null);
});

test("scoreboard and winner text for a free-for-all", () => {
  assert.equal(scoreLine([1, 0, 2, 0], [0, 1, 2], 2), "P1 1 · P2 0 · YOU 2");
  assert.equal(scoreLine([1, 0, 0, 0], [], 0), "YOU 1 · P2 0", "no lobby info: a duel");
  assert.deepEqual(matchSeats(lobby({ players: [{ seat: 0, inMatch: true }, { seat: 3, inMatch: true }, { seat: 1, inMatch: false }] })), [0, 3]);
  assert.equal(winnerText(2, 2), "You won the round");
  assert.equal(winnerText(2, 0), "P3 won the round");
  assert.equal(winnerText(null, 0), "Draw");
  assert.equal(seatName(3), "P4");
});

test("state: lobby messages are kept; going back to the lobby clears the old game", () => {
  let s = applyMessage(initialState(), lobby()).state;
  assert.equal(s.lobby.you, 1);
  assert.equal(overlayFor(s).kind, "lobby", "no 'Connecting…' once the lobby is known");
  // In a match...
  const round = { n: 1, scores: [1, 0, 0, 0], phase: "over", timeLeft: 0, shrink: 0, bounds: { x0: 0, y0: 0, x1: 1200, y1: 800 } };
  s = applyMessage(s, { t: "state", you: { x: 1, y: 2, h: 0, speed: 0, hp: 1, cdPing: 0, cdTorp: 0, seat: 1 }, round, visible: [], echoes: [], heard: [] }).state;
  assert.equal(s.myIndex, 1, "the seat comes from the server");
  // ...then the match ends and the lobby opens again.
  s = applyMessage(s, lobby()).state;
  assert.equal(s.you, null);
  assert.equal(s.round, null);
  assert.equal(s.myIndex, 1);
  // Room full: the player page got a spectator stream.
  const full = applyMessage(initialState(), { t: "full", lobby: lobby({ you: null }) }).state;
  assert.equal(lobbyView(full.lobby).mode, "full");
});
