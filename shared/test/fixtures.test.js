// Checks the fixtures say what PARTS.md 1.5 promises, so every part can rely on them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG } from "../config.js";
import { dist, relAngle } from "../math.js";

const fx = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url)));

test("state.play: one echo, one heard ping, a rock and fish visible", () => {
  const m = fx("state.play.json");
  assert.equal(m.echoes.length, 1);
  assert.deepEqual(m.echoes[0], { x: 600, y: 380, strength: 0.4, pitch: 1.29 });
  assert.equal(m.heard.length, 1);
  assert.equal(m.heard[0].kind, "ping");
  assert.ok(m.visible.some((v) => v.kind === "rock"));
  assert.ok(m.visible.some((v) => v.kind === "fish"));
});

test("state.empty: nothing visible or heard", () => {
  const m = fx("state.empty.json");
  assert.equal(m.visible.length + m.echoes.length + m.heard.length, 0);
});

test("state.echoes-burst: 120 terrain echoes, all base pitch, above threshold", () => {
  const m = fx("state.echoes-burst.json");
  assert.equal(m.echoes.length, 120);
  assert.ok(m.echoes.every((e) => e.pitch === 1 && e.strength >= CONFIG.ECHO_THRESHOLD));
});

test("heard.torpedo-approach: 20 torpedo messages, pitch 1.0 -> 1.43 rising, strength rising", () => {
  const seq = fx("heard.torpedo-approach.json").map((e) => e.msg.heard[0]);
  assert.equal(seq.length, 20);
  assert.ok(seq.every((h) => h.kind === "torpedo"));
  for (let i = 1; i < seq.length; i++) {
    assert.ok(seq[i].pitch > seq[i - 1].pitch);
    assert.ok(seq[i].strength > seq[i - 1].strength);
  }
  assert.equal(seq[0].pitch, 1);
  assert.ok(Math.abs(seq[19].pitch - 1.43) < 0.01);
});

test("script.duel: 60 s ordered timeline covering the behaviours parts test against", () => {
  const s = fx("script.duel.json");
  const states = s.filter((e) => e.msg.t === "state");
  for (let i = 1; i < s.length; i++) assert.ok(s[i].at >= s[i - 1].at);
  assert.ok(s.at(-1).at >= 59 && s.at(-1).at <= 60);
  assert.ok(s.some((e) => e.msg.t === "result"));
  const phases = new Set(states.map((e) => e.msg.round.phase));
  for (const p of ["countdown", "play", "over"]) assert.ok(phases.has(p), p);
  assert.ok(states.some((e) => e.msg.you.speed < 0), "reverses");
  const turnInPlace = states.some((e, i) => i > 0 && Math.abs(e.msg.you.speed) < 1e-6
    && Math.abs(e.msg.you.h - states[i - 1].msg.you.h) > 1e-3);
  assert.ok(turnInPlace, "turns in place");
  assert.ok(states.some((e) => e.msg.echoes.some((x) => x.pitch !== 1)), "has a moving-target echo");
  assert.ok(states.some((e) => e.msg.echoes.some((x) => x.pitch === 1)), "has terrain echoes");
  assert.ok(states.some((e) => e.msg.heard.some((h) => h.kind === "ping")), "hears an enemy ping");
  assert.ok(states.some((e) => e.msg.visible.some((v) => v.kind === "torpedo")), "fires a torpedo");
});

test("script.duel: everything in `visible` is actually inside the light (fog of war)", () => {
  for (const { msg } of fx("script.duel.json")) {
    if (msg.t !== "state") continue;
    for (const v of msg.visible) {
      if (v.kind === "rock" || v.kind === "wreck") continue; // big circles: edge may be lit
      const d = dist(msg.you, v);
      const rel = Math.abs(relAngle(v.x - msg.you.x, v.y - msg.you.y, msg.you.h));
      const lit = d <= CONFIG.VIEW_AMBIENT + 1e-6
        || (d <= CONFIG.VIEW_LAMP_RANGE + 1e-6 && rel <= CONFIG.VIEW_FOV / 2 + 1e-6);
      assert.ok(lit, `${v.id} at d=${d.toFixed(1)} rel=${rel.toFixed(2)}`);
    }
  }
});
