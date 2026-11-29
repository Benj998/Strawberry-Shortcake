// The lobby panel and the free-for-all scoreboard (client/lib/lobby-model.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateLobby } from "../../shared/protocol.js";
import { lobbyView, scoreLine, matchSeats, winnerText, seatName, SEAT_COLORS, namesFrom, winsLine } from "../lib/lobby-model.js";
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

test("names and match wins show up in the lobby, scores and winner text", () => {
  const named = lobby({
    players: [
      { seat: 0, name: "Ana", wins: 2, ready: true, inMatch: false, connected: true },
      { seat: 1, name: "P2", wins: 0, ready: false, inMatch: false, connected: true },
      { seat: 2, name: "Cy", wins: 1, ready: true, inMatch: false, connected: true },
    ],
  });
  const names = namesFrom(named);
  assert.deepEqual(lobbyView(named).players.map((p) => [p.name, p.wins]), [["Ana", 2], ["P2", 0], ["Cy", 1]]);
  assert.equal(scoreLine([1, 0, 2, 0], [0, 1, 2], 1, names), "Ana 1 · YOU 0 · Cy 2");
  assert.equal(winnerText(2, 1, names), "Cy won the round");
  assert.equal(seatName(3, names), "P4", "no name: P1-P4");
  assert.equal(winsLine(named), "Ana 2 · Cy 1 · P2 0", "most wins first");
  assert.equal(winsLine(lobby()), "", "nothing to show before anyone has won");
});

test("sunk: the spectator stream is kept for the watch view, and dropped when you are afloat again", () => {
  const round = { n: 1, scores: [0, 0, 0, 0], phase: "play", timeLeft: 100, shrink: 0, bounds: { x0: 0, y0: 0, x1: 1200, y1: 800 } };
  const st = (hp) => ({ t: "state", you: { x: 1, y: 2, h: 0, speed: 0, hp, cdPing: 0, cdTorp: 0, seat: 1 }, round, visible: [], echoes: [], heard: [] });
  let s = applyMessage(initialState(), lobby({ phase: "match" })).state;
  s = applyMessage(s, st(0)).state;
  assert.match(overlayFor(s).text, /Sunk · watching/);
  const full = { t: "full", spectating: true, subs: [], torpedoes: [], fish: [], rocks: [], rings: [], echoesHeard: [], round, lobby: lobby({ phase: "match" }) };
  s = applyMessage(s, full).state;
  assert.equal(s.watch, full);
  assert.equal(s.lobby.you, 1, "still our seat (not 'room full')");
  s = applyMessage(s, st(1)).state; // next round: afloat again
  assert.equal(s.watch, null);
});

test("sinkings: 'X sunk Y' popups, and everyone but the victim hears the boom", async () => {
  const { sunkText } = await import("../lib/lobby-model.js");
  const { createClient } = await import("../lib/client.js");
  const { createAudioSpy } = await import("../../shared/audio-api.js");
  const names = { 0: "Ana", 1: "Ben" };
  assert.equal(sunkText({ victim: 1, killer: 0 }, 2, names), "Ana sunk Ben");
  assert.equal(sunkText({ victim: 1, killer: 0 }, 0, names), "YOU sunk Ben");
  assert.equal(sunkText({ victim: 0, killer: 2 }, 0, names), "P3 sunk YOU");
  assert.equal(sunkText({ victim: 1, killer: null }, 0, names), "Ben sank");

  const booms = (mySeat) => {
    const spy = createAudioSpy();
    spy.playDeath = () => spy.calls.push({ fn: "playDeath" });
    const c = createClient({ audio: spy });
    c.onMessage(lobby({ you: mySeat }));
    c.onMessage({ t: "state", you: { x: 0, y: 0, h: 0, speed: 0, hp: 1, cdPing: 0, cdTorp: 0, seat: mySeat }, round: { n: 1, scores: [0, 0, 0, 0], phase: "play", timeLeft: 9, shrink: 0, bounds: { x0: 0, y0: 0, x1: 1200, y1: 800 } }, visible: [], echoes: [], heard: [] });
    c.onMessage({ t: "sunk", victim: 1, killer: 0 }, 5);
    assert.equal(c.state.news.length, 1);
    return spy.calls.filter((x) => x.fn === "playDeath").length;
  };
  assert.equal(booms(2), 1, "a bystander hears it");
  assert.equal(booms(0), 1, "so does the shooter");
  assert.equal(booms(1), 0, "the victim gets their own boom from going under, not a second one");
});
