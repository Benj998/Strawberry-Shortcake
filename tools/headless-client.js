// Headless SONAR clients (PARTS A.4). No browser.
//
//   node tools/headless-client.js --wire-test
//       Starts the server in-process on a free port, opens two real player
//       websockets and a spectator, and checks: ~30 Hz state, a 200-unit echo
//       arrives 1.0 s +/- 0.1 s after the ping (wall clock), and garbage or
//       unknown messages (including {t:"decoy"}) do not crash the server.
//
//   node tools/headless-client.js --print-truth [--url ws://localhost:3000] [--room duel]
//       Connects as a spectator to a running server and prints the truth:
//       spawns, rocks and whether the map is mirrored.
//
//   node tools/headless-client.js [--url ws://localhost:3000] [--room duel]
//       Joins as a player and logs a one-line summary of each second of state.

import WebSocket from "ws";
import { CONFIG, PLAN_CONFIG } from "../shared/config.js";
import { msgPing, validateServerMsg } from "../shared/protocol.js";
import { startServer } from "../server/index.js";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(base, room, role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/?room=${encodeURIComponent(room)}&role=${role}`);
    const client = { ws, msgs: [], errors: [], closed: false };
    ws.on("message", (data) => {
      const m = JSON.parse(data.toString());
      const errs = validateServerMsg(m, CONFIG);
      if (errs.length) client.errors.push(`${m.t}: ${errs.join("; ")}`);
      client.msgs.push({ at: performance.now(), m });
    });
    ws.on("close", () => (client.closed = true));
    ws.once("open", () => resolve(client));
    ws.once("error", reject);
  });
}

async function wireTest() {
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push(ok);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  };

  // Spec numbers (an echo from 200 units in 1.0 s), not the team's current tuning.
  const srv = await startServer({ port: 0, host: "127.0.0.1", seed: 1, config: PLAN_CONFIG, log: () => {} });
  const base = `ws://127.0.0.1:${srv.port}`;
  const room = "wire";
  try {
    const p0 = await connect(base, room, "player");
    const p1 = await connect(base, room, "player");
    const spec = await connect(base, room, "spectator");
    await sleep(200);
    const sim = srv.rooms.get(room).sim;

    // Deterministic placement: player 1 is a stationary target 200 units ahead.
    sim.debugPlace({ subs: [{ x: 300, y: 400, h: 0 }, { x: 500, y: 400, h: 0 }] });

    // 1. Garbage and unknown types must not crash the server.
    for (const junk of [
      "not json",
      "{",
      "null",
      "[]",
      "42",
      '{"t":"decoy"}',
      '{"t":"zzz"}',
      '{"t":"input","turn":"left","thrust":null}',
      '{"t":"input","throttle":1}',
      Buffer.from([0xff, 0x00, 0x13]),
    ]) {
      p0.ws.send(junk);
      p1.ws.send(junk);
    }
    await sleep(300);
    check("garbage and unknown messages ignored", !p0.closed && !p1.closed && sim.phase === "play");

    // 2. State rate over 5 s.
    const n0 = p0.msgs.length;
    const n1 = p1.msgs.length;
    const t = performance.now();
    await sleep(5000);
    const secs = (performance.now() - t) / 1000;
    const hz0 = p0.msgs.slice(n0).filter((x) => x.m.t === "state").length / secs;
    const hz1 = p1.msgs.slice(n1).filter((x) => x.m.t === "state").length / secs;
    check("player 0 state rate 25-35 Hz", hz0 >= 25 && hz0 <= 35, `${hz0.toFixed(1)} Hz`);
    check("player 1 state rate 25-35 Hz", hz1 >= 25 && hz1 <= 35, `${hz1.toFixed(1)} Hz`);

    // 3. Ping and time the echo from the target in wall-clock time.
    const before = p0.msgs.length;
    const before1 = p1.msgs.length;
    const sent = performance.now();
    p0.ws.send(JSON.stringify(msgPing()));
    await sleep(2000);
    const echo = p0.msgs
      .slice(before)
      .find((x) => x.m.t === "state" && x.m.echoes.some((e) => Math.abs(e.x - 500) < 1 && Math.abs(e.y - 400) < 1));
    const delay = echo ? (echo.at - sent) / 1000 : NaN;
    check("echo from 200 units arrives 1.0 s +/- 0.1 s after the ping", Math.abs(delay - 1) <= 0.1, `${delay.toFixed(3)} s`);
    const heard = p1.msgs.slice(before1).some((x) => x.m.t === "state" && x.m.heard.some((h) => h.kind === "ping"));
    check("the target hears the ping", heard);

    // 4. Spectator stream and validation of everything received.
    check("spectator receives full", spec.msgs.some((x) => x.m.t === "full"));
    const errs = [...p0.errors, ...p1.errors, ...spec.errors];
    check("every message passes the protocol validators", errs.length === 0, errs[0] ?? "");

    // 4b. Settings: a POST to /api/config reaches both players as state.config.
    const mark0 = p0.msgs.length;
    const mark1 = p1.msgs.length;
    const r = await fetch(`http://127.0.0.1:${srv.port}/api/config?room=${room}`, {
      method: "POST",
      body: JSON.stringify({ PING_COOLDOWN: 1.5 }),
    });
    await sleep(300);
    const got = (c, mark) => c.msgs.slice(mark).some((x) => x.m.t === "state" && x.m.config?.PING_COOLDOWN === 1.5);
    check("a settings change reaches both players", r.ok && got(p0, mark0) && got(p1, mark1));

    // 5. A page refresh: the new tab connects while the old seat is still held,
    //    then takes the seat when the old socket closes.
    const p1b = await connect(base, room, "player");
    await sleep(200);
    const gotFullFirst = p1b.msgs.some((x) => x.m.t === "full");
    p1.ws.close();
    await sleep(400);
    const mark = p1b.msgs.length;
    await sleep(300);
    const nowState = p1b.msgs.slice(mark).some((x) => x.m.t === "state");
    check("a refreshed tab takes the freed seat", gotFullFirst && nowState && sim.isConnected(1));

    // 6. Killing a client mid-round does not crash the room.
    p1b.ws.terminate();
    await sleep(300);
    const after = p0.msgs.length;
    await sleep(300);
    check("room survives a client being killed", p0.msgs.length > after && !sim.isConnected(1));

    for (const c of [p0, spec]) c.ws.close();
  } finally {
    await srv.close();
  }
  const ok = results.every(Boolean);
  console.log(ok ? "\nwire test: all passed" : "\nwire test: FAILED");
  process.exit(ok ? 0 : 1);
}

async function printTruth() {
  const base = opt("--url", `ws://localhost:${CONFIG.PORT}`);
  const c = await connect(base, opt("--room", "duel"), "spectator");
  while (!c.msgs.some((x) => x.m.t === "full")) await sleep(50);
  const full = c.msgs.find((x) => x.m.t === "full").m;
  const f2 = (v) => v.toFixed(1);
  console.log(`phase ${full.round.phase}, round ${full.round.n}, scores ${full.round.scores.join("-")}`);
  full.subs.forEach((s, i) => console.log(`sub ${i}: (${f2(s.x)}, ${f2(s.y)}) h=${s.h.toFixed(2)}`));
  if (full.subs.length === 2) {
    const [a, b] = full.subs;
    console.log(`sub distance: ${f2(Math.hypot(a.x - b.x, a.y - b.y))}`);
  }
  let mirrored = true;
  for (const r of full.rocks) {
    const twin = full.rocks.find(
      (o) => Math.abs(o.x - (CONFIG.ARENA_W - r.x)) < 1e-6 && Math.abs(o.y - (CONFIG.ARENA_H - r.y)) < 1e-6 && o.r === r.r,
    );
    if (!twin) mirrored = false;
    console.log(`${r.kind.padEnd(5)} ${r.id.padEnd(4)} (${f2(r.x)}, ${f2(r.y)}) r=${f2(r.r)}`);
  }
  console.log(`fish: ${full.fish.length}, torpedoes: ${full.torpedoes.length}, mirrored map: ${mirrored ? "yes" : "NO"}`);
  c.ws.close();
}

async function logPlayer() {
  const base = opt("--url", `ws://localhost:${CONFIG.PORT}`);
  const c = await connect(base, opt("--room", "duel"), "player");
  console.log("joined as a player; Ctrl+C to quit");
  let last = 0;
  c.ws.on("message", () => {
    const now = performance.now();
    if (now - last < 1000) return;
    last = now;
    const { m } = c.msgs.at(-1);
    if (m.t !== "state") return console.log(m.t, JSON.stringify(m).slice(0, 200));
    console.log(
      `${m.round.phase.padEnd(9)} you (${m.you.x.toFixed(0)}, ${m.you.y.toFixed(0)}) h=${m.you.h.toFixed(2)} ` +
        `visible ${m.visible.length} echoes ${m.echoes.length} heard ${m.heard.length}`,
    );
  });
}

if (args.includes("--wire-test")) await wireTest();
else if (args.includes("--print-truth")) await printTruth();
else await logPlayer();
