// PARTS.md C.4 tests 1-3: panning and orientation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcePos, listenerOrientation, listenerFrame } from "../lib/audio-map.js";

const PI = Math.PI;
const HEADINGS = [0, 0.7, PI / 2, 2.5, PI, -1.1, -PI / 2];
const near0 = (v) => Math.abs(v) < 1e-9;

test("1. listenerFrame: ahead, right, left and behind for any heading", () => {
  for (const h of HEADINGS) {
    const ahead = listenerFrame(h, h);
    assert.ok(ahead.front > 0 && near0(ahead.right), `ahead at h=${h}`);
    assert.ok(listenerFrame(h + PI / 2, h).right > 0, `right at h=${h}`);
    assert.ok(listenerFrame(h - PI / 2, h).right < 0, `left at h=${h}`);
    assert.ok(listenerFrame(h + PI, h).front < 0, `behind at h=${h}`);
  }
});

test("2. world-anchored: a fixed source moves round the ears as you turn", () => {
  const b = 0;
  assert.ok(listenerFrame(b, 0).front > 0); // facing it
  assert.ok(listenerFrame(b, PI / 2).right < 0); // turned right, it is now on the left
  assert.ok(listenerFrame(b, PI).front < 0); // turned round, it is behind
});

test("3. sourcePos + listenerOrientation agree with listenerFrame", () => {
  const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  for (const h of HEADINGS) {
    const { forward, up } = listenerOrientation(h);
    const right = cross(forward, up); // Web Audio's right-hand side
    for (let b = -PI; b < PI; b += 0.4) {
      const pos = sourcePos(b, 1);
      const frame = listenerFrame(b, h);
      assert.ok(Math.abs(dot(pos, forward) - frame.front) < 1e-9, `front b=${b} h=${h}`);
      assert.ok(Math.abs(dot(pos, right) - frame.right) < 1e-9, `right b=${b} h=${h}`);
    }
  }
});

test("game convention: world +y (screen down) is on the right at heading 0", () => {
  // From shared/math.js relAngle: (dx=0, dy=+100) at h=0 is rel = +PI/2 = right.
  assert.ok(listenerFrame(PI / 2, 0).right > 0.999);
  const pos = sourcePos(PI / 2, 2);
  assert.ok(near0(pos.x) && pos.y === 0 && Math.abs(pos.z - 2) < 1e-9);
});
