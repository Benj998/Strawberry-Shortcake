// PARTS B.5 tests 5-6: key mapping and the input sender.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateClientMsg } from "../../shared/protocol.js";
import { inputFromKeys, actionForKeyDown, createInputSender } from "../lib/input.js";
import { createClient } from "../lib/client.js";

const keys = (...c) => new Set(c);

test("5. inputFromKeys: turn and thrust from A/D, arrows, W/S", () => {
  assert.deepEqual(inputFromKeys(keys()), { turn: 0, thrust: 0 });
  assert.equal(inputFromKeys(keys("KeyA")).turn, -1);
  assert.equal(inputFromKeys(keys("ArrowLeft")).turn, -1);
  assert.equal(inputFromKeys(keys("KeyD")).turn, 1);
  assert.equal(inputFromKeys(keys("ArrowRight")).turn, 1);
  assert.equal(inputFromKeys(keys("KeyA", "KeyD")).turn, 0);
  assert.equal(inputFromKeys(keys("ArrowLeft", "KeyD")).turn, 0);
  assert.equal(inputFromKeys(keys("KeyW")).thrust, 1);
  assert.equal(inputFromKeys(keys("ArrowUp")).thrust, 1);
  assert.equal(inputFromKeys(keys("KeyS")).thrust, -1);
  assert.equal(inputFromKeys(keys("ArrowDown")).thrust, -1);
  assert.equal(inputFromKeys(keys("KeyW", "KeyS")).thrust, 0);
  assert.deepEqual(inputFromKeys(["KeyD", "KeyW"]), { turn: 1, thrust: 1 }, "arrays work too");
});

test("5b. only Space and F produce one-shot messages; other keys produce nothing", () => {
  assert.deepEqual(actionForKeyDown("Space"), { t: "ping" });
  assert.deepEqual(actionForKeyDown("KeyF"), { t: "fire" });
  for (const code of ["KeyQ", "KeyE", "KeyR", "Enter", "ShiftLeft", "KeyX", "Digit1", "KeyA", "KeyW", "Escape"]) {
    assert.equal(actionForKeyDown(code), null, code);
  }
  assert.deepEqual(inputFromKeys(keys("KeyQ", "KeyE", "Space", "KeyF", "Enter")), { turn: 0, thrust: 0 });

  // Through the client: unknown keys send nothing beyond the (unchanged) input heartbeat.
  const sent = [];
  const c = createClient({ send: (m) => sent.push(m) });
  c.onKeyDown("KeyQ", 0);
  c.onKeyDown("KeyE", 0);
  assert.ok(sent.every((m) => m.t === "input" && m.turn === 0 && m.thrust === 0));
  c.onKeyDown("Space", 0);
  c.onKeyDown("KeyF", 0);
  c.onKeyDown("KeyF", 0, true); // auto-repeat must not fire again
  assert.deepEqual(sent.filter((m) => m.t !== "input").map((m) => m.t), ["ping", "fire"]);
  for (const m of sent) assert.deepEqual(validateClientMsg(m), []);
});

test("6. input sender: on change plus 10 Hz heartbeat (49-51 messages over 5 s unchanged)", () => {
  const sent = [];
  const s = createInputSender((m) => sent.push(m), 10);
  const input = { turn: 1, thrust: 0 };
  for (let i = 0; i < 300; i++) s.update(input, i / 60); // 5 s at 60 fps
  assert.ok(sent.length >= 49 && sent.length <= 51, `sent ${sent.length}`);
  assert.ok(sent.every((m) => m.t === "input" && m.turn === 1 && m.thrust === 0));

  // A change is sent immediately, even between heartbeats.
  sent.length = 0;
  s.update({ turn: 0, thrust: 1 }, 5.001);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { t: "input", turn: 0, thrust: 1 });

  // At 144 fps the rate is the same.
  const sent2 = [];
  const s2 = createInputSender((m) => sent2.push(m), 10);
  for (let i = 0; i < 720; i++) s2.update({ turn: 0, thrust: 0 }, i / 144);
  assert.ok(sent2.length >= 49 && sent2.length <= 51, `sent ${sent2.length}`);
});
