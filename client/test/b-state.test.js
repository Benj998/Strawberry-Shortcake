// PARTS B.5 tests 1-4: state reducer, dispatch (the B -> C boundary), setHeading, phases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG } from "../../shared/config.js";
import { createAudioSpy } from "../../shared/audio-api.js";
import { applyMessage, initialState, overlayFor, outcomeFor, OUTCOME_HOLD_S, ECHO_FLASH_S, echoFlashAlpha } from "../state.js";
import { dispatch, createClient } from "../lib/client.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

const baseRound = { n: 1, scores: [0, 0], phase: "play", timeLeft: 100, shrink: 0, bounds: { x0: 0, y0: 0, x1: 1200, y1: 800 } };
const stateMsg = (over = {}) => ({
  t: "state",
  you: { x: 100, y: 100, h: 0, speed: 0, hp: 1, cdPing: 0, cdTorp: 0 },
  round: baseRound,
  visible: [],
  echoes: [],
  heard: [],
  ...over,
});

test("1. reducer: state.play.json updates you and visible, one playEcho + one playEnemyPing; echoes kept only as brief minimap flashes", () => {
  const msg = fixture("state.play.json");
  const { state, audioCalls } = applyMessage(initialState(), msg);
  assert.deepEqual(state.you, msg.you);
  assert.deepEqual(state.visible, msg.visible);
  assert.deepEqual(state.round, msg.round);
  assert.equal(audioCalls.filter((c) => c.fn === "playEcho").length, 1);
  assert.equal(audioCalls.filter((c) => c.fn === "playEnemyPing").length, 1);
  assert.equal(audioCalls.length, 2);
  // The only memory of an echo: its point, for the minimap flash, gone after ECHO_FLASH_S.
  assert.deepEqual(state.echoFlashes, msg.echoes.map((e) => ({ x: e.x, y: e.y, at: 0 })));
  const { echoFlashes, ...rest } = state;
  const json = JSON.stringify(rest);
  assert.ok(!/echo|heard|blip/i.test(json), "nothing else stores echoes, heard events or blips");
  for (const e of msg.echoes) assert.ok(!json.includes(String(e.x)), "echo position stored nowhere else");
  const later = applyMessage(state, { ...msg, echoes: [], heard: [] }, ECHO_FLASH_S + 0.01).state;
  assert.deepEqual(later.echoFlashes, [], "flashes expire");
  assert.equal(echoFlashAlpha(0), 1);
  assert.ok(echoFlashAlpha(0.6) < 0.5 && echoFlashAlpha(ECHO_FLASH_S) === 0, "fades fairly quickly");
});

test("2. dispatch converts echoes to absolute bearings and passes heard bearings through", () => {
  const spy = createAudioSpy();
  dispatch(
    stateMsg({
      echoes: [
        { x: 200, y: 100, strength: 0.4, pitch: 1 },
        { x: 100, y: 200, strength: 0.3, pitch: 1.29 },
      ],
      heard: [{ kind: "ping", bearing: Math.PI, strength: 0.3, pitch: 0.9 }],
    }),
    spy,
  );
  const echoes = spy.callsTo("playEcho");
  assert.equal(echoes.length, 2);
  near(echoes[0][0].bearing, 0);
  near(echoes[1][0].bearing, Math.PI / 2);
  assert.equal(echoes[1][0].strength, 0.3);
  assert.equal(echoes[1][0].pitch, 1.29);
  assert.deepEqual(Object.keys(echoes[0][0]).sort(), ["bearing", "pitch", "strength"]);
  const pings = spy.callsTo("playEnemyPing");
  assert.equal(pings.length, 1);
  assert.equal(pings[0][0].bearing, Math.PI);
});

test("2b. dispatch maps every heard kind to its audio function with only the API fields", () => {
  const spy = createAudioSpy();
  dispatch(
    stateMsg({
      heard: [
        { kind: "torpedo", bearing: 1, strength: 0.5, pitch: 1.2 },
        { kind: "launch", bearing: 2, strength: 0.4, pitch: 1 },
        { kind: "collision", bearing: -1, strength: 0.2, pitch: 1 },
      ],
    }),
    spy,
  );
  assert.deepEqual(spy.callsTo("updateTorpedo"), [[{ bearing: 1, strength: 0.5, pitch: 1.2 }]]);
  assert.deepEqual(spy.callsTo("playLaunch"), [[{ bearing: 2, strength: 0.4 }]]);
  assert.deepEqual(spy.callsTo("playCollision"), [[{ bearing: -1, strength: 0.2 }]]);
});

test("2c. dispatch uses the you from the same message, and survives a throwing audio module", () => {
  const spy = createAudioSpy();
  let state = dispatch(stateMsg(), spy);
  state = dispatch(stateMsg({ you: { ...stateMsg().you, x: 300, y: 300 }, echoes: [{ x: 300, y: 400, strength: 0.4, pitch: 1 }] }), spy, state);
  near(spy.callsTo("playEcho")[0][0].bearing, Math.PI / 2);
  const bad = { ...createAudioSpy(), playEcho: () => { throw new Error("boom"); } };
  const orig = console.warn;
  console.warn = () => {};
  try {
    assert.doesNotThrow(() => dispatch(stateMsg({ echoes: [{ x: 1, y: 1, strength: 0.1, pitch: 1 }] }), bad));
  } finally {
    console.warn = orig;
  }
});

test("3. setHeading is called every frame with you.h", () => {
  const spy = createAudioSpy();
  const client = createClient({ audio: spy });
  client.onFrame(0);
  assert.equal(spy.callsTo("setHeading").length, 0, "no heading before the first state");
  client.onMessage(stateMsg({ you: { ...stateMsg().you, h: 1.25 } }));
  for (let i = 1; i <= 10; i++) client.onFrame(i / 60);
  const calls = spy.callsTo("setHeading");
  assert.equal(calls.length, 10);
  assert.ok(calls.every((a) => a[0] === 1.25));
  client.onMessage(stateMsg({ you: { ...stateMsg().you, h: -0.5 } }));
  client.onFrame(1);
  assert.equal(spy.callsTo("setHeading").at(-1)[0], -0.5);
});

test("4. phase changes drive the overlay: wait (lobby), countdown 3, over shows reveal, next countdown hides it", () => {
  let s = initialState();
  assert.equal(overlayFor(s, 0).kind, "connecting");
  const at = (phase, now) => {
    s = applyMessage(s, stateMsg({ round: { ...baseRound, phase } }), now).state;
    return overlayFor(s, now);
  };
  assert.equal(at("wait", 0).kind, "lobby", "between matches the lobby panel shows");
  const cd = at("countdown", 1);
  assert.equal(cd.kind, "countdown");
  assert.equal(cd.text, "3");
  assert.equal(overlayFor(s, 2.5).text, "2");
  assert.equal(overlayFor(s, 3.5).text, "1");
  assert.equal(at("play", 4).kind, null);
  const over = at("over", 50);
  assert.equal(over.kind, "over");
  assert.equal(over.reveal, true);
  s = applyMessage(s, fixture("result.sample.json"), 50).state;
  assert.ok(s.result, "result kept for the reveal");
  assert.equal(overlayFor(s, 50).reveal, true);
  const next = at("countdown", 55);
  assert.equal(next.kind, "countdown");
  assert.equal(next.reveal, false);
  assert.equal(next.text, "3");
  assert.equal(s.result, null, "reveal data dropped on the next round");
});

test("4b. result: learns which sub is ours and names the winner", () => {
  let s = applyMessage(initialState(), stateMsg({ you: { ...stateMsg().you, x: 650, y: 380 }, round: { ...baseRound, phase: "over" } })).state;
  s = applyMessage(s, fixture("result.sample.json")).state;
  assert.equal(s.myIndex, 0);
  assert.equal(overlayFor(s).text, "You won the round");
});

test("own ping sound plays locally only when the ping is ready", () => {
  const spy = createAudioSpy();
  const sent = [];
  const client = createClient({ audio: spy, send: (m) => sent.push(m) });
  client.onMessage(stateMsg());
  client.onKeyDown("Space", 0);
  client.onKeyUp("Space", 0.05);
  assert.equal(spy.callsTo("playOwnPing").length, 1);
  assert.ok(sent.some((m) => m.t === "ping"));
  client.onMessage(stateMsg({ you: { ...stateMsg().you, cdPing: 2 } }));
  client.onKeyDown("Space", 0.1);
  assert.equal(spy.callsTo("playOwnPing").length, 1, "no own-ping sound while cooling down");
  assert.equal(CONFIG.PING_COOLDOWN > 0, true);
});

test("a low boom plays once when you are sunk, not on every dead frame or on joining dead", () => {
  const calls = [];
  const audio = new Proxy({}, { get: (_, fn) => (...args) => calls.push(fn) });
  const c = createClient({ audio });
  const base = fixture("state.empty.json");
  const at = (hp) => ({ ...base, you: { ...base.you, hp } });
  c.onMessage(at(1));
  c.onMessage(at(1));
  assert.equal(calls.filter((f) => f === "playDeath").length, 0);
  c.onMessage(at(0));
  c.onMessage(at(0));
  c.onMessage(at(0));
  assert.equal(calls.filter((f) => f === "playDeath").length, 1, "once");
  // A fresh client that first sees you already dead stays quiet.
  const calls2 = [];
  const c2 = createClient({ audio: new Proxy({}, { get: (_, fn) => () => calls2.push(fn) }) });
  c2.onMessage(at(0));
  assert.equal(calls2.filter((f) => f === "playDeath").length, 0);
});

test("YOU WIN / YOU LOSE shows for the first 2 s of the round's end, then gives way to the replay", () => {
  const play = fixture("state.play.json");
  const over = { ...play, round: { ...play.round, phase: "over" } };
  const subs = [{ x: play.you.x, y: play.you.y, h: 0 }, { x: 900, y: 400, h: 0 }];
  const result = (winner, extra = {}) => ({ t: "result", winner, truth: { subs, torpedoes: [], pings: [] }, scores: [1, 0], ...extra });
  const at = (winner, extra) => {
    let s = applyMessage(initialState(), play, 0).state;
    s = applyMessage(s, over, 10).state; // over starts at t = 10
    return applyMessage(s, result(winner, extra), 10.05).state;
  };
  const win = at(0);
  assert.equal(win.myIndex, 0);
  assert.deepEqual(outcomeFor(win, 10.5), { kind: "win", title: "YOU WIN", detail: "Round 1 · YOU 1 · P2 0" });
  assert.equal(outcomeFor(win, 10 + OUTCOME_HOLD_S), null, "gone after 2 s");
  const lose = at(1, { scores: [0, 1] });
  assert.equal(outcomeFor(lose, 11).title, "YOU LOSE");
  assert.equal(outcomeFor(lose, 11).detail, "P2 won the round · YOU 0 · P2 1", "who won, and the score from my side");
  assert.equal(outcomeFor(at(null), 11).kind, "draw");
  assert.equal(outcomeFor(at(0, { matchOver: true, scores: [2, 1] }), 11).detail, "Match won · YOU 2 · P2 1");
  // Not during play, and not before the result arrives.
  assert.equal(outcomeFor(applyMessage(initialState(), play, 0).state, 1), null);
  assert.equal(outcomeFor(applyMessage(applyMessage(initialState(), play, 0).state, over, 10).state, 10.5), null);
});
