import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { CONFIG } from "../config.js";
import {
  KEY_BINDINGS, CLIENT_TYPES, VISIBLE_KINDS, RESERVED, msgInput, msgPing, msgFire,
  validateClientMsg, validateServerMsg, validateState, parseConnectQuery, wsUrl,
} from "../protocol.js";

const fx = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url)));
const clone = (o) => structuredClone(o);

test("every fixture message validates", () => {
  const dir = new URL("../../fixtures/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 6);
  for (const f of files) {
    const data = fx(f);
    const msgs = Array.isArray(data) ? data.map((e) => e.msg) : [data];
    msgs.forEach((m, i) => assert.deepEqual(validateServerMsg(m, CONFIG), [], `${f}[${i}]`));
  }
});

test("controls: exactly four actions (six bindings), no key bound twice", () => {
  assert.deepEqual(Object.keys(KEY_BINDINGS).sort(),
    ["fire", "ping", "thrustBackward", "thrustForward", "turnLeft", "turnRight"]);
  const all = Object.values(KEY_BINDINGS).flat();
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([...CLIENT_TYPES].sort(), ["fire", "input", "name", "ping", "ready"]); // ready, name: the lobby, not game controls
});

test("client message validation", () => {
  assert.deepEqual(validateClientMsg(msgInput(1, -1)), []);
  assert.deepEqual(validateClientMsg(msgPing()), []);
  assert.deepEqual(validateClientMsg(msgFire()), []);
  assert.ok(validateClientMsg({ t: "input", turn: 2, thrust: 0 }).length);
  assert.ok(validateClientMsg({ t: "input", turn: 0, throttle: 0.5 }).length); // old field name
  assert.ok(validateClientMsg({ t: "decoy" }).length); // reserved, not live
  assert.ok(validateClientMsg(null).length);
  assert.ok(validateClientMsg([]).length);
});

test("state validation catches contract breaks", () => {
  const base = fx("state.play.json");
  const bad = (mut) => { const m = clone(base); mut(m); return validateState(m, CONFIG); };
  assert.deepEqual(validateState(base, CONFIG), []);
  assert.ok(bad((m) => { m.echoes[0].kind = "sub"; }).length, "echo with kind");
  assert.ok(bad((m) => { m.echoes[0].pitch = 2; }).length, "unclamped pitch");
  assert.ok(bad((m) => { m.heard[0].x = 1; }).length, "heard leaks position");
  assert.ok(bad((m) => { m.heard[0].t0 = 1; }).length, "heard leaks emission time");
  assert.ok(bad((m) => { m.visible[0].kind = "decoy"; }).length, "decoy kind reserved");
  assert.ok(bad((m) => { delete m.round.bounds; }).length, "missing bounds");
  assert.ok(bad((m) => { m.round.phase = "paused"; }).length, "bad phase");
  assert.ok(bad((m) => { delete m.you.cdTorp; }).length, "missing you field");
  assert.ok(bad((m) => { m.you.x = NaN; }).length, "NaN");
  // Adding optional fields is allowed.
  assert.deepEqual(bad((m) => { m.you.extra = 1; m.round.note = "x"; }), []);
});

test("reserved names are not live", () => {
  assert.ok(!VISIBLE_KINDS.includes("decoy"));
  assert.ok(!CLIENT_TYPES.includes("decoy"));
  assert.deepEqual(RESERVED.visibleKinds, ["decoy"]);
});

test("connect query parsing", () => {
  assert.deepEqual(parseConnectQuery("?room=duel&role=spectator"), { room: "duel", role: "spectator" });
  assert.deepEqual(parseConnectQuery("?role=hacker"), { room: "default", role: "player" });
  assert.equal(wsUrl("localhost:3000", "duel"), "ws://localhost:3000/?room=duel&role=player");
});
