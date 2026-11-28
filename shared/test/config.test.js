import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG, PLAN_CONFIG, withOverrides } from "../config.js";

test("config is frozen", () => {
  assert.ok(Object.isFrozen(CONFIG));
  assert.ok(Object.isFrozen(CONFIG.REFLECT));
  assert.throws(() => { "use strict"; CONFIG.C = 1; });
});

test("withOverrides replaces known keys and rejects typos", () => {
  const before = CONFIG.C;
  const c = withOverrides({ C: 300 });
  assert.equal(c.C, 300);
  assert.equal(CONFIG.C, before, "CONFIG itself is untouched");
  assert.throws(() => withOverrides({ SPEED_OF_SOUND: 1 }), /Unknown config key/);
});

test("PLAN section 3 detection ranges follow from ALPHA and thresholds", () => {
  const range = (R) => Math.log((PLAN_CONFIG.PING_POWER * R) / PLAN_CONFIG.ECHO_THRESHOLD) / PLAN_CONFIG.ALPHA / 2;
  assert.ok(Math.abs(range(PLAN_CONFIG.REFLECT.sub) - 720) < 10);
  assert.ok(Math.abs(range(PLAN_CONFIG.REFLECT.rock) - 660) < 10);
  assert.ok(Math.abs(range(PLAN_CONFIG.REFLECT.fish) - 520) < 10);
});

test("controls, view and doppler basics", () => {
  assert.ok(Math.abs(PLAN_CONFIG.VIEW_FOV - (70 * Math.PI) / 180) < 1e-12);
  assert.ok(PLAN_CONFIG.SUB_MAX_REVERSE > 0 && PLAN_CONFIG.SUB_MAX_REVERSE < PLAN_CONFIG.SUB_MAX_SPEED);
  const [lo, hi] = PLAN_CONFIG.DOPPLER_CLAMP;
  assert.ok(lo < 1 && hi > 1);
  // Stationary target at 200 echoes at t0 + 1.0 s (PLAN 9 test 1).
  assert.equal((2 * 200) / PLAN_CONFIG.C, 1);
});

test("no decoy keys yet (deferred, PLAN 7)", () => {
  assert.ok(!("decoy" in CONFIG.REFLECT));
  assert.ok(!Object.keys(CONFIG).some((k) => k.startsWith("DECOY")));
});
