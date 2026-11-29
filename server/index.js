// SONAR server: static files + WebSocket rooms. A thin wrapper around sim.js.
//
//   node server/index.js [--port 3000] [--host 0.0.0.0] [--seed 1]
//
//   ws://HOST:PORT/?room=ID&role=player|spectator
//   The first two players in a room take seats 0 and 1 (a freed seat is reused
//   on reconnect). Anyone else, or role=spectator, gets the `full` stream.
//
//   POST /api/config?room=ID   body: JSON config overrides (settings panel), applied live
//                              and echoed to every client as `state.config` / `full.config`.
//   GET  /api/config?room=ID   the room's current overrides
//   POST /api/config/reset?room=ID   back to shared/config.js defaults
//   GET  /api/rooms            room list (debugging)
//   GET  /debug?room=ID&as=player|spectator   Part A's debug viewer (server/debug.html)

import http from "node:http";
import os from "node:os";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { CONFIG } from "../shared/config.js";
import { parseConnectQuery } from "../shared/protocol.js";
import { createStaticHandler } from "../shared/node/static.js";
import { applyClientMsg, createSim } from "./sim.js";

const MAX_MSG_BYTES = 4096;
const DEBUG_PAGE = fileURLToPath(new URL("./debug.html", import.meta.url));
const ROOM_IDLE_MS = 60_000;
const MAX_BUFFERED = 1 << 20;
const HEARTBEAT_MS = 3000; // a socket that misses a pong this long is dropped (hotspot drop-outs)

export function startServer({ port = CONFIG.PORT, host = "0.0.0.0", seed = null, config = CONFIG, log = console.log } = {}) {
  const rooms = new Map();
  const serveStatic = createStaticHandler();

  function getRoom(id) {
    let room = rooms.get(id);
    if (room) return room;
    const roomSeed = seed ?? (Math.random() * 2 ** 31) >>> 0;
    room = {
      id,
      seed: roomSeed,
      sim: createSim({ seed: roomSeed, config }),
      players: null, // one socket (or null) per seat, set below
      seatOwner: [], // the client id (?id=) that last held each seat, so a refresh gets it back
      spectators: new Set(),
      waiting: [], // role=player sockets that found every seat taken (e.g. a page refresh)
      emptySince: null,
      timer: null,
    };
    room.players = new Array(room.sim.seatCount).fill(null);
    startLoop(room);
    rooms.set(id, room);
    log(`[room ${id}] created, seed ${roomSeed}`);
    return room;
  }

  function send(ws, msg) {
    if (ws.readyState !== ws.OPEN || ws.bufferedAmount > MAX_BUFFERED) return;
    ws.send(typeof msg === "string" ? msg : JSON.stringify(msg));
  }

  function startLoop(room) {
    const stepMs = 1000 / config.TICK_HZ;
    let last = performance.now();
    let acc = 0;
    room.timer = setInterval(() => {
      const now = performance.now();
      acc += now - last;
      last = now;
      // Catch up after a stall, but never spiral.
      if (acc > stepMs * 10) acc = stepMs * 10;
      let ticked = false;
      while (acc >= stepMs) {
        room.sim.tick();
        acc -= stepMs;
        ticked = true;
        for (let i = 0; i < room.players.length; i++) {
          const msgs = room.sim.messagesFor(i);
          const ws = room.players[i];
          if (ws) for (const m of msgs) send(ws, m);
        }
        if (room.spectators.size > 0) {
          const full = JSON.stringify(room.sim.snapshot());
          for (const ws of room.spectators) send(ws, full);
          // Spectators get each round's result (with its replay) once.
          const res = room.sim.lastResult;
          if (res && res !== room.sentResult) {
            const s = JSON.stringify(res);
            for (const ws of room.spectators) send(ws, s);
          }
        }
        room.sentResult = room.sim.lastResult;
      }
      if (ticked) checkIdle(room);
    }, stepMs / 2);
  }

  function checkIdle(room) {
    const empty = room.players.every((p) => !p) && room.spectators.size === 0;
    if (!empty) {
      room.emptySince = null;
      return;
    }
    room.emptySince ??= Date.now();
    if (Date.now() - room.emptySince > ROOM_IDLE_MS) {
      clearInterval(room.timer);
      rooms.delete(room.id);
      log(`[room ${room.id}] closed (idle)`);
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/api/config/reset" && req.method === "POST") {
        const room = rooms.get(url.searchParams.get("room") || "default");
        if (!room) return reply(res, 404, { error: "no such room" });
        room.sim.resetConfig();
        return reply(res, 200, { ok: true });
      }
      if (url.pathname === "/api/config" && req.method === "GET") {
        const room = rooms.get(url.searchParams.get("room") || "default");
        return reply(res, 200, { overrides: room ? room.sim.overrides : {} });
      }
      if (url.pathname === "/api/config" && req.method === "POST") {
        const room = rooms.get(url.searchParams.get("room") || "default");
        if (!room) return reply(res, 404, { error: "no such room" });
        const body = await readBody(req);
        try {
          room.sim.setConfig(JSON.parse(body || "{}"));
          return reply(res, 200, { ok: true });
        } catch (e) {
          return reply(res, 400, { error: String(e.message || e) });
        }
      }
      if (url.pathname === "/debug" || url.pathname === "/debug.html") {
        const html = await readFile(DEBUG_PAGE);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(html);
      }
      if (url.pathname === "/api/rooms") {
        return reply(
          res,
          200,
          [...rooms.values()].map((r) => ({
            id: r.id,
            seed: r.seed,
            phase: r.sim.phase,
            players: r.players.map(Boolean),
            spectators: r.spectators.size,
          })),
        );
      }
      if (await serveStatic(req, res)) return;
      res.writeHead(404);
      res.end("not found");
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });

  const wss = new WebSocketServer({ server, maxPayload: MAX_MSG_BYTES });
  function takeSeat(room, ws, seat) {
    room.spectators.delete(ws);
    room.waiting = room.waiting.filter((w) => w !== ws);
    room.players[seat] = ws;
    room.seatOwner[seat] = ws.clientId;
    ws.seat = seat;
    room.sim.setConnected(seat, true);
    log(`[room ${room.id}] player ${seat} joined`);
  }

  /**
   * A free seat for a joining player: their own seat back if they held one (refresh
   * or drop-out), else a seat nobody is playing a match in, else any free seat.
   */
  function pickSeat(room, clientId) {
    const free = room.players.map((p, i) => (p === null ? i : -1)).filter((i) => i >= 0);
    if (free.length === 0) return -1;
    const own = clientId ? free.find((i) => room.seatOwner[i] === clientId) : undefined;
    if (own !== undefined) return own;
    return free.find((i) => !room.sim.isInMatch(i)) ?? free[0];
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.alive === false) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);

  wss.on("connection", (ws, req) => {
    const q = parseConnectQuery((req.url || "").split("?")[1] || "");
    const room = getRoom(q.room);
    ws.seat = -1;
    ws.alive = true;
    ws.on("pong", () => (ws.alive = true));
    ws.clientId = new URLSearchParams((req.url || "").split("?")[1] || "").get("id")?.slice(0, 64) || null;
    // The same tab reconnecting (a refresh) while its old socket is still open:
    // the new socket takes the seat over and the old one is dropped.
    const held = q.role === "player" && ws.clientId ? room.players.findIndex((p, i) => p && room.seatOwner[i] === ws.clientId) : -1;
    if (held >= 0) {
      const old = room.players[held];
      room.players[held] = null;
      old.seat = -1;
      old.terminate();
    }
    const free = held >= 0 ? held : q.role === "player" ? pickSeat(room, ws.clientId) : -1;
    if (free >= 0) takeSeat(room, ws, free);
    else {
      room.spectators.add(ws);
      if (q.role === "player") room.waiting.push(ws);
      log(`[room ${room.id}] ${q.role === "player" ? "player waiting for a seat" : "spectator joined"}`);
    }
    ws.on("message", (data) => {
      const seat = ws.seat;
      if (seat < 0) return;
      let m;
      try {
        m = JSON.parse(data.toString());
      } catch {
        return; // garbage is ignored
      }
      try {
        applyClientMsg(room.sim, seat, m);
      } catch (e) {
        log(`[room ${room.id}] bad message from ${seat}: ${e.message}`);
      }
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      const seat = ws.seat;
      room.waiting = room.waiting.filter((w) => w !== ws);
      if (seat >= 0 && room.players[seat] === ws) {
        room.players[seat] = null;
        room.sim.setConnected(seat, false);
        log(`[room ${room.id}] player ${seat} left`);
        // A player who connected while the seats were full (a refresh) takes the seat.
        const next = room.waiting.shift();
        if (next && next.readyState === next.OPEN) takeSeat(room, next, seat);
      } else room.spectators.delete(ws);
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      resolve({
        server,
        wss,
        rooms,
        getRoom,
        port: actualPort,
        close() {
          clearInterval(heartbeat);
          for (const r of rooms.values()) clearInterval(r.timer);
          rooms.clear();
          for (const c of wss.clients) c.terminate();
          return new Promise((done) => wss.close(() => server.close(() => done())));
        },
      });
    });
  });
}

function reply(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => {
      s += c;
      if (s.length > 16384) req.destroy();
    });
    req.on("end", () => resolve(s));
    req.on("error", reject);
  });
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push(a.address);
  return out;
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--port") o.port = Number(argv[++i]);
    else if (k === "--host") o.host = argv[++i];
    else if (k === "--seed") o.seed = Number(argv[++i]);
  }
  return o;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const args = parseArgs(process.argv.slice(2));
  const port = args.port ?? Number(process.env.PORT || CONFIG.PORT);
  const s = await startServer({ ...args, port });
  console.log(`SONAR server on port ${s.port}`);
  for (const ip of ["localhost", ...lanAddresses()]) {
    console.log(`  player:    http://${ip}:${s.port}/?room=duel`);
  }
  console.log(`  spectator: http://localhost:${s.port}/spectate.html?room=duel`);
  console.log(`  debug:     http://localhost:${s.port}/debug?room=duel`);
}
