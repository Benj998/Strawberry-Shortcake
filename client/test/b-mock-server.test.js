// The mock server (PARTS B.2) is B's only stand-in for Part A, so it is tested too.
import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { PLAN_CONFIG as CONFIG } from "../../shared/config.js"; // spec numbers, not current tuning
import { validateServerMsg } from "../../shared/protocol.js";
import { createFreeWorld, createReplayer, startMockServer, parseArgs } from "../../tools/mock-server.js";

function playUntil(world, phase) {
  for (let i = 0; i < 1000 && world.phase !== phase; i++) world.tick();
  assert.equal(world.phase, phase);
}

test("args: defaults to the duel script; --free, --speed, --loop, --port", () => {
  assert.equal(parseArgs([]).script, "fixtures/script.duel.json");
  const o = parseArgs(["--free", "--speed", "4", "--loop", "--port", "0"]);
  assert.deepEqual([o.free, o.speed, o.loop, o.port], [true, 4, true, 0]);
});

test("free world: every message is valid; thrust and reverse move the sub; speed holds", () => {
  const w = createFreeWorld(CONFIG);
  w.setControlled(0, true);
  playUntil(w, "play");
  w.input(0, { t: "input", turn: 0, thrust: 1 });
  for (let i = 0; i < 60; i++) {
    w.tick();
    for (const m of w.messagesFor(0)) assert.deepEqual(validateServerMsg(m, CONFIG), []);
    assert.deepEqual(validateServerMsg(w.fullMessage(), CONFIG), []);
  }
  const s = w.subs()[0];
  assert.ok(Math.abs(s.speed - Math.min(80, CONFIG.SUB_MAX_SPEED)) < 1e-6);
  w.input(0, { t: "input", turn: 0, thrust: 0 });
  w.tick();
  assert.ok(Math.abs(s.speed - CONFIG.SUB_MAX_SPEED) < 1e-6, "speed holds");
  w.input(0, { t: "input", turn: 0, thrust: -1 });
  for (let i = 0; i < 90; i++) w.tick();
  assert.equal(s.speed, -CONFIG.SUB_MAX_REVERSE);
});

test("free world: a ping returns terrain echoes later (pitch 1) and the enemy hears it", () => {
  const w = createFreeWorld(CONFIG);
  w.setControlled(0, true);
  w.setControlled(1, true);
  playUntil(w, "play");
  w.messagesFor(0);
  w.messagesFor(1);
  w.input(0, { t: "ping" });
  w.tick();
  let echoes = [];
  let heard = [];
  let firstEchoTick = null;
  for (let i = 1; i < 150; i++) {
    w.tick();
    const [s0] = w.messagesFor(0);
    const [s1] = w.messagesFor(1);
    if (s0.echoes.length && firstEchoTick === null) firstEchoTick = i;
    echoes.push(...s0.echoes);
    heard.push(...s1.heard);
    if (i < 80) assert.ok(s0.you.cdPing > 0, "cooling down after the ping");
  }
  assert.ok(echoes.length > 10);
  assert.ok(firstEchoTick > 1, "echoes are delayed, never instant");
  assert.ok(echoes.filter((e) => e.pitch === 1).length > 10, "terrain echoes at the base pitch");
  const ping = heard.find((h) => h.kind === "ping");
  assert.ok(ping, "the other sub heard the ping");
  assert.ok(Math.abs(ping.bearing - Math.PI) < 0.05 || Math.abs(ping.bearing + Math.PI) < 0.05, "from the west");
});

test("free world: the enemy is visible only when lit, and a torpedo fired at it ends the round", () => {
  const w = createFreeWorld(CONFIG);
  w.setControlled(0, true);
  w.setControlled(1, true);
  playUntil(w, "play");
  const [a, b] = w.subs();
  // Put the enemy 80 units ahead of sub 0, clear of rocks.
  Object.assign(a, { x: 150, y: 650, h: 0 });
  Object.assign(b, { x: 230, y: 650, h: Math.PI / 2 });
  w.tick();
  assert.ok(w.messagesFor(0)[0].visible.some((v) => v.kind === "sub"));
  Object.assign(b, { x: 70, y: 650 }); // behind, outside the ambient glow
  w.tick();
  assert.ok(!w.messagesFor(0)[0].visible.some((v) => v.kind === "sub"));
  Object.assign(b, { x: 230, y: 650 });
  w.input(0, { t: "fire" });
  let result = null;
  for (let i = 0; i < 60 && !result; i++) {
    w.tick();
    result = w.messagesFor(0).find((m) => m.t === "result");
  }
  assert.ok(result, "round ended");
  assert.equal(result.winner, 0);
  assert.deepEqual(validateServerMsg(result), []);
  assert.equal(w.phase, "over");
});

test("replayer sends frames in order by `at`, scaled by speed", async () => {
  const frames = [0, 0.1, 0.2, 0.3].map((at) => ({ at, msg: { at } }));
  const got = [];
  const t0 = performance.now();
  await new Promise((done) => {
    createReplayer(frames, {
      speed: 2,
      send: (m) => {
        got.push({ at: m.at, ms: performance.now() - t0 });
        if (got.length === frames.length) done();
      },
    });
  });
  assert.deepEqual(got.map((g) => g.at), [0, 0.1, 0.2, 0.3]);
  assert.ok(got[3].ms >= 140, `last frame after ~150 ms, got ${got[3].ms}`);
});

test("mock server over a real socket: serves the client, replays valid state, accepts input", async () => {
  const srv = await startMockServer({ port: 0, speed: 20, quiet: true });
  try {
    const page = await fetch(`http://localhost:${srv.port}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /id="dive">Play</, "the start screen offers Play");
    assert.match(html, /id="watch">Spectate</, "and Spectate");
    assert.equal((await fetch(`http://localhost:${srv.port}/shared/config.js`)).status, 200);
    assert.equal((await fetch(`http://localhost:${srv.port}/fixtures/state.play.json`)).status, 200);

    const ws = new WebSocket(`ws://localhost:${srv.port}/?room=t&role=player`);
    const msgs = [];
    await new Promise((resolve, reject) => {
      ws.on("error", reject);
      ws.on("open", () => {
        ws.send(JSON.stringify({ t: "input", turn: 1, thrust: 0 }));
        ws.send("not json");
        ws.send(JSON.stringify({ t: "decoy" }));
      });
      ws.on("message", (d) => {
        msgs.push(JSON.parse(String(d)));
        if (msgs.length >= 60) resolve();
      });
    });
    ws.close();
    for (const m of msgs) assert.deepEqual(validateServerMsg(m, CONFIG), []);
    assert.equal(msgs[0].t, "state");

    const spec = new WebSocket(`ws://localhost:${srv.port}/?room=t&role=spectator`);
    const full = await new Promise((resolve, reject) => {
      spec.on("error", reject);
      spec.on("message", (d) => resolve(JSON.parse(String(d))));
    });
    spec.close();
    assert.equal(full.t, "full");
  } finally {
    await srv.close();
  }
});

test("free-mode server: keyboard input over the socket changes your speed", async () => {
  const srv = await startMockServer({ port: 0, free: true, speed: 4, quiet: true });
  try {
    const ws = new WebSocket(`ws://localhost:${srv.port}/?room=t`);
    const speed = await new Promise((resolve, reject) => {
      ws.on("error", reject);
      ws.on("message", (d) => {
        const m = JSON.parse(String(d));
        assert.deepEqual(validateServerMsg(m, CONFIG), []);
        if (m.t === "state" && m.round.phase === "play") ws.send(JSON.stringify({ t: "input", turn: 0, thrust: 1 }));
        if (m.t === "state" && m.you.speed > 10) resolve(m.you.speed);
      });
    });
    ws.close();
    assert.ok(speed > 10);
  } finally {
    await srv.close();
  }
});
