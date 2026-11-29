// SONAR wire protocol (PARTS.md 1.2 and 1.3). Shared by server, client, mock server and tests.
// Pure ES, no Node or DOM APIs.
//
// Contract rule: optional fields may be ADDED. Nothing here is renamed or removed
// without all three owners agreeing, and a fixture update goes in the same commit.
//
// The validators return an array of error strings ([] = valid). Extra fields are
// allowed, so adding optional fields never breaks an older validator.

// --- Enums ---
export const ROLES = Object.freeze(["player", "spectator"]);
export const PHASES = Object.freeze(["wait", "countdown", "play", "over"]);
export const VISIBLE_KINDS = Object.freeze(["sub", "fish", "rock", "wreck", "torpedo"]);
export const HEARD_KINDS = Object.freeze(["ping", "torpedo", "launch", "collision"]);

/** Names held for the deferred decoy feature (PLAN 7). Do not use, do not reuse. */
export const RESERVED = Object.freeze({
  clientTypes: ["decoy"],
  youFields: ["decoys"],
  visibleKinds: ["decoy"],
});

export const CLIENT_TYPES = Object.freeze(["input", "ping", "fire", "ready", "name"]);
export const SERVER_TYPES = Object.freeze(["state", "result", "full", "lobby", "sunk"]);

// --- Controls (PARTS.md 1.2): exactly four actions ---
// Keys are KeyboardEvent.code values, so the layout does not matter.
export const KEY_BINDINGS = Object.freeze({
  turnLeft: ["KeyA", "ArrowLeft"],
  turnRight: ["KeyD", "ArrowRight"],
  thrustForward: ["KeyW", "ArrowUp"],
  thrustBackward: ["KeyS", "ArrowDown"],
  ping: ["Space"],
  fire: ["KeyF"],
});

// --- Message builders (client -> server) ---
export const msgInput = (turn, thrust) => ({ t: "input", turn, thrust });
export const msgPing = () => ({ t: "ping" });
export const msgFire = () => ({ t: "fire" });
/** Lobby: "I am ready to start the next match" (or not). */
export const msgReady = (ready = true) => ({ t: "ready", ready: !!ready });
/** Lobby: "call me this" (the server trims it to 16 letters, digits and simple punctuation). */
export const msgName = (name) => ({ t: "name", name: String(name ?? "") });

// --- Connection URL ---
/** Builds the ws URL path+query. `host` like "localhost:3000". */
export function wsUrl(host, room, role = "player", secure = false) {
  const q = new URLSearchParams({ room, role });
  return `${secure ? "wss" : "ws"}://${host}/?${q}`;
}

/** Parses room/role from a query string, with defaults. Unknown roles become "player". */
export function parseConnectQuery(search) {
  const q = new URLSearchParams(search);
  const role = q.get("role");
  return {
    room: q.get("room") || "default",
    role: ROLES.includes(role) ? role : "player",
  };
}

// --- Validators ---
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function need(errs, obj, path, fields) {
  for (const f of fields) {
    if (!isNum(obj?.[f])) errs.push(`${path}.${f} must be a finite number`);
  }
}

function list(errs, v, path, each) {
  if (!Array.isArray(v)) {
    errs.push(`${path} must be an array`);
    return;
  }
  v.forEach((item, i) => {
    if (!isObj(item)) errs.push(`${path}[${i}] must be an object`);
    else each(item, `${path}[${i}]`);
  });
}

function checkPitch(errs, p, path, cfg) {
  if (!isNum(p)) return;
  const [lo, hi] = cfg ? cfg.DOPPLER_CLAMP : [0.6, 1.6];
  if (p < lo - 1e-9 || p > hi + 1e-9) errs.push(`${path} pitch ${p} outside [${lo}, ${hi}]`);
}

/** Validate a client -> server message. */
export function validateClientMsg(m) {
  const errs = [];
  if (!isObj(m)) return ["message must be an object"];
  if (!CLIENT_TYPES.includes(m.t)) return [`unknown client type ${JSON.stringify(m.t)}`];
  if (m.t === "input") {
    if (![-1, 0, 1].includes(m.turn)) errs.push("input.turn must be -1, 0 or 1");
    if (![-1, 0, 1].includes(m.thrust)) errs.push("input.thrust must be -1, 0 or 1");
  }
  if (m.t === "ready" && typeof m.ready !== "boolean") errs.push("ready.ready must be true or false");
  if (m.t === "name" && (typeof m.name !== "string" || m.name.length > 64)) errs.push("name.name must be a short string");
  return errs;
}

export function validateRound(r, path = "round") {
  const errs = [];
  if (!isObj(r)) return [`${path} must be an object`];
  need(errs, r, path, ["n", "timeLeft", "shrink"]);
  // One score per seat: 2 for a duel, up to MAX_PLAYERS (4) for a free-for-all.
  if (!Array.isArray(r.scores) || r.scores.length < 2 || r.scores.length > 4 || !r.scores.every(isNum))
    errs.push(`${path}.scores must be one number per seat (2-4)`);
  if (!PHASES.includes(r.phase)) errs.push(`${path}.phase invalid: ${r.phase}`);
  if (!isObj(r.bounds)) errs.push(`${path}.bounds must be an object`);
  else {
    need(errs, r.bounds, `${path}.bounds`, ["x0", "y0", "x1", "y1"]);
    if (r.bounds.x1 <= r.bounds.x0 || r.bounds.y1 <= r.bounds.y0)
      errs.push(`${path}.bounds must have x1 > x0 and y1 > y0`);
  }
  return errs;
}

/** Validate a server -> player `state` message. Pass cfg to also check pitch clamps. */
export function validateState(m, cfg) {
  const errs = [];
  if (!isObj(m) || m.t !== "state") return ['state.t must be "state"'];
  if (!isObj(m.you)) errs.push("state.you must be an object");
  else need(errs, m.you, "you", ["x", "y", "h", "speed", "hp", "cdPing", "cdTorp"]);
  errs.push(...validateRound(m.round));
  list(errs, m.visible, "visible", (v, p) => {
    if (typeof v.id !== "string" && !isNum(v.id)) errs.push(`${p}.id must be a string or number`);
    if (!VISIBLE_KINDS.includes(v.kind)) errs.push(`${p}.kind invalid: ${v.kind}`);
    need(errs, v, p, ["x", "y", "h"]);
  });
  list(errs, m.echoes, "echoes", (e, p) => {
    need(errs, e, p, ["x", "y", "strength", "pitch"]);
    if ("kind" in e) errs.push(`${p} must not carry a kind`);
    checkPitch(errs, e.pitch, p, cfg);
  });
  list(errs, m.heard, "heard", (h, p) => {
    if (!HEARD_KINDS.includes(h.kind)) errs.push(`${p}.kind invalid: ${h.kind}`);
    need(errs, h, p, ["bearing", "strength", "pitch"]);
    for (const leak of ["x", "y", "t0", "dist", "distance", "emittedAt"]) {
      if (leak in h) errs.push(`${p} must not carry ${leak}`);
    }
    checkPitch(errs, h.pitch, p, cfg);
  });
  return errs;
}

/** Validate an end-of-round `result` message. */
export function validateResult(m) {
  const errs = [];
  if (!isObj(m) || m.t !== "result") return ['result.t must be "result"'];
  if (!(m.winner === null || isNum(m.winner))) errs.push("result.winner must be 0, 1 or null");
  if (!isObj(m.truth)) errs.push("result.truth must be an object");
  else {
    list(errs, m.truth.subs, "truth.subs", (s, p) => need(errs, s, p, ["x", "y", "h"]));
    list(errs, m.truth.torpedoes, "truth.torpedoes", () => {});
    list(errs, m.truth.pings, "truth.pings", () => {});
  }
  return errs;
}

/** Validate a server -> spectator `full` message. */
export function validateFull(m) {
  const errs = [];
  if (!isObj(m) || m.t !== "full") return ['full.t must be "full"'];
  list(errs, m.subs, "subs", (s, p) => need(errs, s, p, ["x", "y", "h"]));
  for (const k of ["torpedoes", "fish", "rocks"]) {
    list(errs, m[k], k, (e, p) => need(errs, e, p, ["x", "y"]));
  }
  list(errs, m.rings, "rings", (r, p) => need(errs, r, p, ["x", "y", "t0", "owner"]));
  list(errs, m.echoesHeard, "echoesHeard", (e, p) => need(errs, e, p, ["player", "x", "y", "age"]));
  errs.push(...validateRound(m.round));
  return errs;
}

/**
 * Validate a `lobby` message: who is in the room and who is ready.
 *   {t:"lobby", you: seat|null, phase:"lobby"|"match", players:[{seat, name?, wins?, ready, inMatch, connected}],
 *    min, max, scores}
 * `you` is null when every seat is taken (you are watching).
 */
export function validateLobby(m) {
  const errs = [];
  if (!isObj(m) || m.t !== "lobby") return ['lobby.t must be "lobby"'];
  if (!(m.you === null || isNum(m.you))) errs.push("lobby.you must be a seat number or null");
  if (!["lobby", "match"].includes(m.phase)) errs.push(`lobby.phase invalid: ${m.phase}`);
  need(errs, m, "lobby", ["min", "max"]);
  list(errs, m.players, "lobby.players", (p, path) => {
    need(errs, p, path, ["seat"]);
    for (const k of ["ready", "inMatch", "connected"]) if (typeof p[k] !== "boolean") errs.push(`${path}.${k} must be boolean`);
  });
  return errs;
}

/** Validate any server -> client message by its type. */
export function validateServerMsg(m, cfg) {
  if (!isObj(m)) return ["message must be an object"];
  if (m.t === "state") return validateState(m, cfg);
  if (m.t === "result") return validateResult(m);
  if (m.t === "full") return validateFull(m);
  if (m.t === "lobby") return validateLobby(m);
  // A sub went down: {t:"sunk", victim: seat, killer: seat|null} (null: it left the game).
  if (m.t === "sunk") return Number.isInteger(m.victim) && (m.killer === null || Number.isInteger(m.killer)) ? [] : ["sunk needs victim and killer seats"];
  return [`unknown server type ${JSON.stringify(m.t)}`];
}
