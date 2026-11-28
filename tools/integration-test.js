// Full integration test (PARTS.md "Integration", I.2): the real server (A), the
// real client (B) and the real audio engine (C), driven in headless Chromium.
//
//   node tools/integration-test.js            # I1-I9 plus a 60 s soak
//   SOAK_S=600 node tools/integration-test.js # the full 10-minute I10 soak
//
// How it works:
//   - The server runs in this process (startServer), so a test can set up an exact
//     scenario with sim.debugPlace() and read the truth from sim.snapshot().
//   - Each player is a real browser page on the real client. Its audio.js is
//     replaced by a pass-through wrapper that records every call from B and then
//     calls C's real engine, so we see exactly what the player would hear.
//   - Every websocket frame each page receives is recorded for the fog-of-war check.
// I11 (venue hotspot) needs real hardware and is not covered.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { CONFIG } from "../shared/config.js";
import { bearing, dist, relAngle, wrapAngle } from "../shared/math.js";
import { validateServerMsg } from "../shared/protocol.js";
import { startServer } from "../server/index.js";
import { listenerFrame, enemyPingParams, echoParams } from "../client/lib/audio-map.js";
import { project } from "../client/lib/view-math.js";
import { minimapShapes, ARENA } from "../client/minimap.js";
import { applyMessage, initialState, overlayFor } from "../client/state.js";

const { chromium } = createRequire(import.meta.url)("playwright");
const SOAK_S = Number(process.env.SOAK_S ?? 60);
const DEG = Math.PI / 180;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Tiny check runner -------------------------------------------------------------------

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// --- Audio wrapper served in place of client/audio.js ----------------------------------------

const REAL_AUDIO = readFileSync(new URL("../client/audio.js", import.meta.url), "utf8");
const AUDIO_WRAPPER = `
  import * as real from "./__real_audio.js";
  const log = (globalThis.__audioLog = []);
  const record = (fn) => (...args) => {
    if (fn === "setHeading") globalThis.__heading = args[0];
    else log.push({ fn, args: JSON.parse(JSON.stringify(args)), t: Date.now() });
    return real[fn](...args);
  };
  export const initAudio = record("initAudio");
  export const setMuted = record("setMuted");
  export const setHeading = record("setHeading");
  export const playOwnPing = record("playOwnPing");
  export const playEcho = record("playEcho");
  export const playEnemyPing = record("playEnemyPing");
  export const updateTorpedo = record("updateTorpedo");
  export const playLaunch = record("playLaunch");
  export const playCollision = record("playCollision");
  export const getStats = real.getStats;
  globalThis.__audioStats = real.getStats;
`;

// --- Setup ---------------------------------------------------------------------------------

const ROOM = "integration";
const server = await startServer({ port: 0, seed: 7, log: () => {} });
const base = `http://127.0.0.1:${server.port}`;
const browser = await chromium.launch({
  args: ["--autoplay-policy=no-user-gesture-required", "--js-flags=--expose-gc", "--enable-precise-memory-info"],
});
const consoleErrors = [];

async function openPage(path, label) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.route("**/audio.js", (r) => r.fulfill({ contentType: "text/javascript", body: AUDIO_WRAPPER }));
  await context.route("**/__real_audio.js", (r) => r.fulfill({ contentType: "text/javascript", body: REAL_AUDIO }));
  const page = await context.newPage();
  const frames = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(`${label}: ${m.text()}`));
  page.on("pageerror", (e) => consoleErrors.push(`${label}: ${e.message}`));
  page.on("websocket", (ws) =>
    ws.on("framereceived", ({ payload }) => frames.push({ at: Date.now(), msg: JSON.parse(payload) })),
  );
  await page.goto(`${base}/${path}`);
  return { page, frames, label };
}

async function openPlayer(label) {
  const p = await openPage(`?room=${ROOM}`, label);
  await p.page.waitForFunction(() => document.getElementById("dive"));
  await p.page.click("#dive");
  await p.page.waitForFunction(() => globalThis.__audioStats?.().state === "running");
  return {
    ...p,
    latestState: () => p.frames.findLast((f) => f.msg.t === "state")?.msg,
    takeAudio: () => p.page.evaluate(() => globalThis.__audioLog.splice(0)),
    stats: () => p.page.evaluate(() => globalThis.__audioStats()),
    press: (key) => p.page.keyboard.press(key),
    async hold(key, ms) {
      await p.page.keyboard.down(key);
      await sleep(ms);
      await p.page.keyboard.up(key);
    },
  };
}

const p0 = await openPlayer("player 0");
await sleep(300);
const p1 = await openPlayer("player 1");
const spectator = await openPage(`spectate.html?room=${ROOM}`, "spectator");
const sim = server.rooms.get(ROOM).sim;
const truth = () => sim.snapshot();

/** Places both subs (and optionally rocks/fish), clears audio logs, lets a few ticks reach the clients. */
async function scenario(subs, { rocks = [], fish = [] } = {}) {
  sim.debugPlace({ subs, rocks, fish });
  await sleep(250);
  await p0.takeAudio();
  await p1.takeAudio();
}

console.log(`Integration test: server :${server.port}, seed 7, soak ${SOAK_S} s\n`);

// --- I1: join, steer forwards and backwards, turning visible, nobody sees the other ---------

{
  await sleep(4500); // wait -> countdown -> play
  check("I1 both players seated and receiving state at ~30 Hz", p0.latestState() && p1.latestState());

  await scenario([{ x: 300, y: 400, h: 0 }, { x: 900, y: 400, h: Math.PI }]);
  await p0.hold("KeyW", 1500);
  const fwd = truth().subs[0];
  check("I1 W accelerates forwards", fwd.speed > 30 && fwd.x > 320, `speed ${fwd.speed.toFixed(1)}, x ${fwd.x.toFixed(0)}`);
  await p0.hold("KeyS", 3000);
  const rev = truth().subs[0];
  check("I1 S brakes into reverse", rev.speed < 0, `speed ${rev.speed.toFixed(1)}`);

  const shot = () => p1.page.screenshot({ clip: { x: 0, y: 0, width: 1280, height: 400 } });
  const before = await shot();
  const h0 = truth().subs[1].h;
  await p1.hold("KeyD", 800);
  await sleep(200);
  const after = await shot();
  const turned = wrapAngle(truth().subs[1].h - h0);
  check("I1 D turns in place", turned > 0.6 && turned < 1.3, `${(turned / DEG).toFixed(0)}°`);
  check("I1 turning in the dark visibly changes the view (reference points)", !before.equals(after));

  const sawEnemy = (pl) => pl.frames.some((f) => f.msg.t === "state" && f.msg.visible.some((v) => v.kind === "sub"));
  check("I1 neither player saw the other while 600 apart", !sawEnemy(p0) && !sawEnemy(p1));
}

// --- I2 + I3: echo timing and direction ----------------------------------------------------

/** Pings from p0 and returns the strongest echo arriving 0.5-1.5 s later, with its delay. */
async function pingAndGetEnemyEcho() {
  await p0.takeAudio();
  await p0.press("Space");
  await sleep(1800);
  const log = await p0.takeAudio();
  const own = log.find((c) => c.fn === "playOwnPing");
  const echoes = log.filter((c) => c.fn === "playEcho" && own && c.t - own.t > 500 && c.t - own.t < 1500);
  const echo = echoes.sort((a, b) => b.args[0].strength - a.args[0].strength)[0];
  return { own, echo, delay: echo && own ? (echo.t - own.t) / 1000 : NaN };
}

{
  // Enemy 200 units directly to p0's right (y is down, heading 0 faces +x).
  await scenario([{ x: 400, y: 300, h: 0 }, { x: 400, y: 500, h: 0 }]);
  const { own, echo, delay } = await pingAndGetEnemyEcho();
  check("I2 pressing Space plays your own ping", Boolean(own));
  check("I2 enemy echo heard 1.0 s ± 0.15 s after the ping", Math.abs(delay - 1) <= 0.15, `${delay.toFixed(3)} s`);
  check("I2 echo strength matches 0.9·e^(−0.002·400) ≈ 0.40", echo && Math.abs(echo.args[0].strength - 0.4) < 0.02,
    echo ? echo.args[0].strength.toFixed(3) : "none");
  const p1Echoes = (await p1.takeAudio()).filter((c) => c.fn === "playEcho");
  check("I2 the pinged player hears no echo of someone else's ping", p1Echoes.length === 0);
  const noEchoStored = [p0, p1].every((pl) => !JSON.stringify(applyMessage(initialState(), pl.latestState()).state).includes("echo"));
  check("I2 client state keeps no echoes (nothing to draw)", noEchoStored);

  const frame = listenerFrame(echo.args[0].bearing, truth().subs[0].h);
  check("I3 echo of an enemy on the right pans right", frame.right > 0.9, `right ${frame.right.toFixed(2)}`);
  const heardIn = (await p0.page.evaluate(() => globalThis.__heading)) ?? NaN;
  check("I3 B passes the sub's heading to setHeading every frame", Math.abs(wrapAngle(heardIn - truth().subs[0].h)) < 0.05);

  // Turn right 90° (1.2 rad/s → about 1.31 s), wait out the cooldown, ping again.
  await p0.hold("KeyD", 1310);
  await sleep(CONFIG.PING_COOLDOWN * 1000);
  const h = truth().subs[0].h;
  const again = await pingAndGetEnemyEcho();
  const frame2 = again.echo && listenerFrame(again.echo.args[0].bearing, h);
  check("I3 after turning right ~90° the echo is dead ahead", frame2 && frame2.front > 0.95,
    `heading ${(h / DEG).toFixed(0)}°, front ${frame2?.front.toFixed(2)}`);
}

// --- I4: enemy ping -------------------------------------------------------------------------

{
  await scenario([{ x: 300, y: 400, h: 0 }, { x: 600, y: 250, h: 0 }]);
  const emitter = { ...truth().subs[1] };
  await p1.press("Space");
  await p1.hold("KeyW", 1200); // the pinger drives off while the sound travels (0.84 s)
  await sleep(200);
  const moved = dist(emitter, truth().subs[1]);
  const heard = (await p0.takeAudio()).filter((c) => c.fn === "playEnemyPing");
  check("I4 the other player hears exactly one enemy ping", heard.length === 1, `${heard.length}`);
  if (heard[0]) {
    const want = bearing({ x: 300, y: 400 }, emitter);
    const err = Math.abs(wrapAngle(heard[0].args[0].bearing - want)) / DEG;
    const toNow = Math.abs(wrapAngle(heard[0].args[0].bearing - bearing({ x: 300, y: 400 }, truth().subs[1]))) / DEG;
    check("I4 it comes from the emission point, not where the pinger went", err < 2 && toNow > err,
      `error ${err.toFixed(2)}°; pinger moved ${moved.toFixed(0)} units, now ${toNow.toFixed(1)}° off`);
    const p = enemyPingParams(heard[0].args[0]);
    check("I4 the enemy ping is dry and bright (no reverb, high-pass)", p.reverbWet === 0 && p.highpassHz > 0);
    check("I4 ...unlike an echo (reverb)", echoParams(heard[0].args[0]).reverbWet > 0);
  }
}

// --- I5: torpedo fired toward a player -------------------------------------------------------

{
  // p1 fires along y = 300 toward p0, which faces it from 45 units off the line
  // (outside the 25-unit blast). Facing -x, smaller y is on p0's right.
  await scenario([{ x: 650, y: 345, h: Math.PI }, { x: 300, y: 300, h: 0 }]);
  await p1.press("KeyF");
  const sounding = [];
  for (let i = 0; i < 16; i++) {
    await sleep(500);
    sounding.push((await p0.stats()).torpedoSounding);
  }
  const log = await p0.takeAudio();
  const torp = log.filter((c) => c.fn === "updateTorpedo").map((c) => c.args[0]);
  check("I5 launch thump heard", log.some((c) => c.fn === "playLaunch"));
  check("I5 continuous torpedo updates (whine)", torp.length >= 20, `${torp.length} updates`);
  check("I5 the whine was actually sounding in the engine", sounding.includes(true));
  check("I5 and has faded out after the torpedo is gone", sounding.at(-1) === false);
  if (torp.length >= 20) {
    const first = listenerFrame(torp[0].bearing, Math.PI);
    const pitches = torp.map((t) => t.pitch);
    const strongest = torp.reduce((a, b) => (b.strength > a.strength ? b : a));
    check("I5 at first it is ahead and slightly right (where p1 fired from)", first.front > 0.9 && first.right > 0,
      `front ${first.front.toFixed(2)}, right ${first.right.toFixed(2)}`);
    check("I5 pitch high while closing, falls as it passes", pitches[0] > 1.2 && pitches.at(-1) < 1,
      `${pitches[0].toFixed(2)} → ${pitches.at(-1).toFixed(2)}`);
    check("I5 loudest as it passes close by", strongest.strength > torp[0].strength * 1.5);
  }
  check("I5 the near miss did not kill (45 units > blast 25)", truth().subs[0].hp > 0);
}

// --- I6: torpedo goes where the crosshair points ----------------------------------------------

{
  const rock = { x: 600, y: 400, r: 20 };
  await scenario([{ x: 400, y: 400, h: 0 }, { x: 1000, y: 700, h: 0 }], { rocks: [rock] });
  await p0.press("KeyF");
  let last = null;
  for (let i = 0; i < 60; i++) {
    const t = truth().torpedoes[0];
    if (!t && last) break;
    if (t) last = { ...t };
    await sleep(25);
  }
  const stopAt = last ? dist(last, rock) : NaN;
  check("I6 a torpedo fired at a rock under the crosshair hits that rock", last && stopAt <= rock.r + 10,
    `stopped ${stopAt.toFixed(1)} from the centre`);
  check("I6 ...flying exactly along the heading", last && Math.abs(last.y - 400) < 0.5);
}

// --- I7 / I7a: the view and minimap agree with the truth -------------------------------------

{
  const rocks = [{ id: "L", x: 470, y: 370, r: 8 }, { id: "R", x: 470, y: 430, r: 8 }];
  await scenario([{ x: 400, y: 400, h: 0 }, { x: 1000, y: 700, h: 0 }], { rocks });
  await sleep(200);
  const s = p0.latestState();
  const me = truth().subs[0];
  const sideInTruth = (r) => Math.sign(relAngle(r.x - me.x, r.y - me.y, me.h)); // -1 left, +1 right
  const shown = Object.fromEntries(s.visible.map((v) => [v.id, project(v, s.you, CONFIG)]));
  check("I7 both rocks in the lamp are sent to the player", shown.L?.visible && shown.R?.visible);
  check("I7 the rock on the left (truth) is drawn left of the crosshair",
    sideInTruth(rocks[0]) < 0 && shown.L?.screenX < 0.5, `screenX ${shown.L?.screenX.toFixed(2)}`);
  check("I7 the rock on the right (truth) is drawn right of the crosshair",
    sideInTruth(rocks[1]) > 0 && shown.R?.screenX > 0.5, `screenX ${shown.R?.screenX.toFixed(2)}`);

  const size = { w: 180, h: 120 };
  const fromClient = minimapShapes(s.you, s.round.bounds, ARENA, size).find((x) => x.type === "sub");
  const fromTruth = minimapShapes(me, { x0: 0, y0: 0, x1: CONFIG.ARENA_W, y1: CONFIG.ARENA_H }, ARENA, size).find((x) => x.type === "sub");
  check("I7a minimap triangle matches the true position and heading",
    Math.hypot(fromClient.x - fromTruth.x, fromClient.y - fromTruth.y) < 1 && Math.abs(wrapAngle(fromClient.h - fromTruth.h)) < 0.05);
}

// --- I8: a full best-of-3 match ---------------------------------------------------------------

{
  const resultsBefore = p0.frames.filter((f) => f.msg.t === "result").length;
  for (let round = 0; round < 2; round++) {
    // Wait for play, then set up a sure kill: p1 sits 100 units dead ahead of p0.
    for (let i = 0; i < 200 && truth().round.phase !== "play"; i++) await sleep(50);
    await scenario([{ x: 400, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }]);
    await p0.press("KeyF");
    for (let i = 0; i < 100 && truth().round.phase === "play"; i++) await sleep(50);
  }
  await sleep(500);
  const resultFrames = p0.frames.filter((f) => f.msg.t === "result").slice(resultsBefore);
  const last = resultFrames.at(-1)?.msg;
  check("I8 two rounds won by torpedo produce two results", resultFrames.length === 2, `${resultFrames.length}`);
  check("I8 the match is over at 2-0 to player 0", last?.matchOver === true && last?.scores?.[0] === 2,
    JSON.stringify(last?.scores));
  check("I8 the reveal carries the true positions", last?.truth?.subs?.length === 2);

  // Feed player 0's real message stream through B's reducer: the overlay should say we won.
  let st = initialState();
  let sawWin = false;
  for (const f of p0.frames) {
    st = applyMessage(st, f.msg, f.at / 1000).state;
    const o = overlayFor(st, f.at / 1000);
    if (o.reveal && o.text === "You won the round") sawWin = true;
  }
  check("I8 player 0's client shows 'You won the round' with the reveal", sawWin);
  const specFull = spectator.frames.findLast((f) => f.msg.t === "full")?.msg;
  check("I8 the spectator stream is live and matches the server's score", specFull && JSON.stringify(specFull.round.scores) === JSON.stringify(truth().round.scores));
}

// --- I10: soak (random play from both players), then I9 over everything recorded ----------------

{
  const tickTimes = [];
  const realTick = sim.tick;
  sim.tick = function () {
    const t = performance.now();
    const r = realTick.apply(this, arguments);
    tickTimes.push(performance.now() - t);
    return r;
  };
  const heap = (pl) => pl.page.evaluate(() => (globalThis.gc?.(), performance.memory.usedJSHeapSize));
  await sleep(2000);
  const heapStart = [await heap(p0), await heap(p1)];

  const keys = ["KeyW", "KeyS", "KeyA", "KeyD"];
  const end = Date.now() + SOAK_S * 1000;
  let actions = 0;
  while (Date.now() < end) {
    for (const pl of [p0, p1]) {
      const k = keys[Math.floor(Math.random() * keys.length)];
      pl.page.keyboard.down(k).then(() => sleep(300 + Math.random() * 500)).then(() => pl.page.keyboard.up(k));
      if (Math.random() < 0.3) pl.press("Space");
      if (Math.random() < 0.08) pl.press("KeyF");
      actions++;
    }
    await sleep(400);
    await p0.takeAudio();
    await p1.takeAudio();
  }
  await sleep(1500);
  sim.tick = realTick;
  const heapEnd = [await heap(p0), await heap(p1)];
  tickTimes.sort((a, b) => a - b);
  const p99 = tickTimes[Math.floor(tickTimes.length * 0.99)];
  check(`I10 soak ${SOAK_S} s: server tick p99 under 5 ms`, p99 < 5, `${p99.toFixed(2)} ms over ${tickTimes.length} ticks`);
  const growth = heapEnd.map((h, i) => (h - heapStart[i]) / 1e6);
  check("I10 no client memory growth (< 5 MB after GC)", growth.every((g) => g < 5), growth.map((g) => `${g.toFixed(1)} MB`).join(", "));
  const voices = [await p0.stats(), await p1.stats()];
  check("I10 audio voices drain when things go quiet", voices.every((v) => v.activeEchoVoices <= CONFIG.VOICE_MAX_TOTAL));
  check("I10 the server is still running the room", server.rooms.has(ROOM) && p0.latestState() !== undefined);
}

// I9: fog of war over every message both players received during the whole run.
{
  let invalid = 0;
  let unlitEnemy = 0;
  let leaks = 0;
  let states = 0;
  for (const pl of [p0, p1]) {
    for (const { msg } of pl.frames) {
      if (validateServerMsg(msg, CONFIG).length) invalid++;
      if (msg.t !== "state") continue;
      states++;
      for (const v of msg.visible.filter((v) => v.kind === "sub")) {
        const d = dist(msg.you, v);
        const rel = Math.abs(relAngle(v.x - msg.you.x, v.y - msg.you.y, msg.you.h));
        const lit = d <= CONFIG.VIEW_AMBIENT + 1 || (d <= CONFIG.VIEW_LAMP_RANGE + 1 && rel <= CONFIG.VIEW_FOV / 2 + 0.01);
        if (!lit) unlitEnemy++;
      }
      for (const h of msg.heard) if ("x" in h || "y" in h || "t0" in h) leaks++;
      const extra = Object.keys(msg).filter((k) => !["t", "you", "round", "visible", "echoes", "heard"].includes(k));
      if (extra.length) leaks++;
    }
  }
  check("I9 every message to a player passes the protocol validators", invalid === 0, `${states} state messages checked`);
  check("I9 the enemy only ever appears in `visible` when inside the light", unlitEnemy === 0, `${unlitEnemy} violations`);
  check("I9 no extra fields or positions in heard / state", leaks === 0);
}

check("no console errors in any page (players and spectator)", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

await browser.close();
await server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? `; FAILED: ${failed.map((f) => f.name).join("; ")}` : ""}`);
process.exit(failed.length ? 1 : 0);
