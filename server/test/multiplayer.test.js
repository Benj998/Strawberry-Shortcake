// Free-for-all for up to MAX_PLAYERS, the lobby (everyone clicks Ready), your own
// torpedo, and angler fish.
import test from "node:test";
import assert from "node:assert/strict";
import { dist } from "../../shared/math.js";
import { createSim } from "../sim.js";
import { cfg, placed, run, heardOf } from "./helpers.js";

/** Messages for seats 0..n-1 over `seconds`, as [{time, msg}] per seat. */
function runAll(sim, seconds, n = sim.seatCount) {
  const rec = Array.from({ length: n }, () => []);
  for (let k = 0; k < Math.round(seconds * cfg.TICK_HZ); k++) {
    sim.tick();
    for (let i = 0; i < n; i++) for (const msg of sim.messagesFor(i)) rec[i].push({ time: sim.time, msg });
  }
  return rec;
}
const ofType = (list, t) => list.filter((e) => e.msg.t === t).map((e) => e.msg);

function lobbyOf(n, { ready = n } = {}) {
  const sim = createSim({ seed: 5, config: cfg });
  for (let i = 0; i < n; i++) sim.setConnected(i, true);
  for (let i = 0; i < ready; i++) sim.setReady(i, true);
  return sim;
}

test("a room has MAX_PLAYERS (4) seats", () => {
  assert.equal(cfg.MAX_PLAYERS, 4);
  assert.equal(createSim({ config: cfg }).seatCount, 4);
});

test("lobby: the match starts only when every connected player is Ready (min 2)", () => {
  const solo = lobbyOf(1);
  runAll(solo, 1);
  assert.equal(solo.phase, "wait", "one ready player is not enough");

  const sim = lobbyOf(3, { ready: 2 });
  const rec = runAll(sim, 1);
  assert.equal(sim.phase, "wait", "2 of 3 ready: still waiting");
  const lobby = ofType(rec[2], "lobby").at(-1);
  assert.equal(lobby.you, 2);
  assert.equal(lobby.phase, "lobby");
  assert.deepEqual(lobby.players.map((p) => [p.seat, p.ready]), [[0, true], [1, true], [2, false]]);
  assert.equal(ofType(rec[0], "state").length, 0, "no game state in the lobby");

  sim.setReady(2, true);
  sim.tick();
  assert.equal(sim.phase, "countdown");
  assert.deepEqual([0, 1, 2, 3].map((i) => sim.isInMatch(i)), [true, true, true, false]);
});

test("free-for-all: 3-4 subs spawn apart; last sub alive wins the round", () => {
  for (const n of [3, 4]) {
    const sim = lobbyOf(n);
    runAll(sim, cfg.COUNTDOWN + 0.2);
    assert.equal(sim.phase, "play");
    const subs = sim.debug.subs.slice(0, n);
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) assert.ok(dist(subs[a], subs[b]) > 300, `${n} players: ${a} and ${b} apart`);
  }

  // Seat 0 sinks seat 1: two still alive, the round goes on. Then seat 2 sinks seat 0.
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 400, y: 400, h: 0 }, { x: 300, y: 250, h: Math.PI / 2 }] });
  sim.fire(0);
  runAll(sim, 1.5);
  assert.equal(sim.debug.subs[1].hp, 0);
  assert.equal(sim.phase, "play", "two subs left: the round continues");
  sim.fire(2);
  const rec = runAll(sim, 3);
  assert.equal(sim.phase, "over");
  const result = ofType(rec[2], "result")[0];
  assert.equal(result.winner, 2, "the last sub alive wins");
  assert.deepEqual(sim.scores, [0, 0, 1, 0]);
  assert.equal(result.truth.subs.length, 3);
  assert.deepEqual(result.truth.subs.map((s) => s.player), [0, 1, 2]);
});

test("everyone else hears a ping and a launch", () => {
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }, { x: 300, y: 600, h: 0 }, { x: 600, y: 600, h: 0 }] });
  sim.ping(0);
  sim.fire(0);
  const rec = runAll(sim, 2);
  for (const i of [1, 2, 3]) {
    const heard = rec[i].filter((e) => e.msg.t === "state");
    assert.equal(heardOf(heard, "ping").length, 1, `seat ${i} hears the ping`);
    assert.equal(heardOf(heard, "launch").length, 1, `seat ${i} hears the launch`);
  }
  assert.equal(heardOf(rec[0], "ping").length, 0, "you don't hear your own ping as an enemy ping");
});

test("your own torpedo: always visible to you, and you hear it (with its id)", () => {
  const sim = placed({ subs: [{ x: 200, y: 400, h: 0 }, { x: 450, y: 560, h: 0 }] }); // within earshot, never in the light
  sim.fire(0);
  const rec = runAll(sim, 3, 2);
  const states = (i) => ofType(rec[i], "state");
  // Far beyond the 100-unit lamp, it is still in your visible list, marked as yours.
  const far = states(0).filter((m) => m.visible.some((v) => v.kind === "torpedo" && v.mine && dist(v, m.you) > 150));
  assert.ok(far.length > 10, "seen well beyond the lamp");
  // The enemy only sees it if it is in their light (it never is here).
  assert.ok(states(1).every((m) => !m.visible.some((v) => v.kind === "torpedo")));
  // Both hear it, with the same id.
  const mine = heardOf(rec[0], "torpedo");
  const theirs = heardOf(rec[1], "torpedo");
  assert.ok(mine.length > 10 && theirs.length > 10);
  assert.ok(mine.every((h) => h.id === "t1") && theirs.every((h) => h.id === "t1"));
  assert.ok(mine.at(-1).pitch < 1, "running away from you: flat");
});

test("joining mid-match: you wait in the lobby (no game state) and can't ready up yet", () => {
  const sim = lobbyOf(2);
  runAll(sim, cfg.COUNTDOWN + 0.2);
  sim.setConnected(2, true);
  assert.equal(sim.setReady(2, true), false, "ready only counts in the lobby");
  const rec = runAll(sim, 1, 3);
  assert.equal(ofType(rec[2], "state").length, 0);
  const lobby = ofType(rec[2], "lobby").at(-1);
  assert.equal(lobby.phase, "match");
  assert.equal(lobby.players.find((p) => p.seat === 2).inMatch, false);
});

test("a player who leaves a free-for-all sinks; the others play on", () => {
  const sim = lobbyOf(3);
  runAll(sim, cfg.COUNTDOWN + 0.2);
  sim.setConnected(2, false);
  runAll(sim, cfg.DISCONNECT_FORFEIT + 0.2);
  assert.equal(sim.debug.subs[2].hp, 0);
  assert.equal(sim.phase, "play", "two players still in it");
});

test("angler fish: one or two per round, a fish with variant 'angler' in visible and full", () => {
  const sim = lobbyOf(2);
  runAll(sim, cfg.COUNTDOWN + 0.2);
  const anglers = sim.debug.registry.all().filter((e) => e.variant === "angler");
  assert.ok(anglers.length >= 1 && anglers.length <= 2, `${anglers.length} anglers`);
  assert.ok(sim.snapshot().fish.some((f) => f.variant === "angler"));
  // Put a sub right next to one: it shows up in visible as a fish with the variant.
  const a = anglers[0];
  sim.debug.subs[0].x = a.x - 20;
  sim.debug.subs[0].y = a.y;
  const rec = runAll(sim, 0.1, 1);
  const seen = ofType(rec[0], "state").at(-1).visible.find((v) => v.id === a.id);
  assert.equal(seen?.kind, "fish");
  assert.equal(seen?.variant, "angler");
});

test("a sunk sub is gone for everyone else: no echo, no sighting, and its player watches the full truth", () => {
  // Seat 1 sits 100 ahead of seat 0 and gets sunk; seat 2 is right next to where it was.
  const sim = placed({ subs: [{ x: 300, y: 400, h: 0 }, { x: 400, y: 400, h: 0 }, { x: 400, y: 420, h: -Math.PI / 2 }] });
  sim.fire(0);
  runAll(sim, 1.5);
  assert.equal(sim.debug.subs[1].hp, 0);
  assert.equal(sim.phase, "play");
  // Seat 2 (20 units away, facing it) no longer sees it, and seat 0's ping gets no echo from it.
  sim.ping(0);
  const rec = runAll(sim, 1.5);
  const states2 = ofType(rec[2], "state");
  assert.ok(states2.every((m) => !m.visible.some((v) => v.kind === "sub" && v.player === 1)), "not visible");
  const echoes0 = ofType(rec[0], "state").flatMap((m) => m.echoes);
  assert.ok(!echoes0.some((e) => Math.abs(e.x - 400) < 3 && Math.abs(e.y - 400) < 3), "no echo from the wreck");
  // The sunk player gets the whole truth (spectator stream) while the round goes on; the others don't.
  const watch = ofType(rec[1], "full");
  assert.ok(watch.length > 30 && watch.every((m) => m.spectating === true && m.lobby.you === 1));
  assert.equal(ofType(rec[0], "full").length, 0);
});

test("names: set in the lobby, cleaned up, shown in lobby messages, cleared when the seat empties", () => {
  const sim = lobbyOf(2, { ready: 0 });
  assert.equal(sim.setName(0, "  Ana <b>!</b>  "), true);
  sim.setName(1, "a-very-long-name-that-goes-on");
  const lobby = ofType(runAll(sim, 0.3)[0], "lobby").at(-1);
  assert.deepEqual(lobby.players.map((p) => p.name), ["Ana b!b", "a-very-long-name"]);
  sim.setConnected(0, false);
  sim.setConnected(0, true);
  assert.equal(ofType(runAll(sim, 0.3)[0], "lobby").at(-1).players[0].name, "P1", "a new occupant starts unnamed");
});

test("match wins are counted per player across best-of-3s (until the server restarts)", () => {
  const sim = lobbyOf(2);
  sim.setName(0, "Ana");
  sim.setName(1, "Ben");
  const winMatch = (killer) => {
    for (let i = 0; i < 400 && sim.phase !== "wait"; i++) runAll(sim, 0.1); // to the lobby
    sim.setReady(0, true);
    sim.setReady(1, true);
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 200 && sim.phase !== "play"; i++) runAll(sim, 0.1);
      const subs = [];
      subs[killer] = { x: 300, y: 400, h: 0 };
      subs[1 - killer] = { x: 400, y: 400, h: 0 };
      sim.debugPlace({ subs });
      sim.fire(killer);
      runAll(sim, 1.5);
    }
  };
  runAll(sim, 0.2);
  winMatch(0);
  winMatch(0);
  winMatch(1);
  for (let i = 0; i < 400 && sim.phase !== "wait"; i++) runAll(sim, 0.1);
  const lobby = sim.lobby(0);
  assert.deepEqual(lobby.players.map((p) => [p.name, p.wins]), [["Ana", 2], ["Ben", 1]]);
});

test("everyone connected is told who sank whom (and spectators see it in full.sunk)", () => {
  const sim = lobbyOf(3);
  runAll(sim, cfg.COUNTDOWN + 0.2);
  sim.debugPlace({ subs: [{ x: 300, y: 400, h: 0 }, { x: 400, y: 400, h: 0 }, { x: 800, y: 600, h: 0 }] });
  sim.fire(0);
  const rec = runAll(sim, 1.5);
  for (const i of [0, 1, 2]) assert.deepEqual(ofType(rec[i], "sunk"), [{ t: "sunk", victim: 1, killer: 0 }], `seat ${i}`);
  assert.deepEqual(sim.snapshot().sunk.map((e) => [e.victim, e.killer]), [[1, 0]]);
});
