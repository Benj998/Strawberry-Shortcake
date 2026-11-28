// The 3D views (client/scene/*) need WebGL, so Node tests the pure models they
// draw from: the first-person scene model (and that it never reads echoes), the
// HUD model, the replay player, live spectator frames and the settings model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG, withOverrides } from "../../shared/config.js";
import { validateClientMsg } from "../../shared/protocol.js";
import { applyMessage, initialState, overlayFor } from "../state.js";
import {
  createFader, fpvModel, edgeDistances, wallAlpha, WALL_SHOW_RANGE,
  ringsAt, liveFrame, replaySpeed, replayFrameAt, createReplayClock,
} from "../lib/scene-model.js";
import { hudModel, cooldownLabel, EDGE_WARN } from "../hud.js";
import { replayFromTruth } from "../reveal.js";
import { SETTINGS, readSetting, toOverride, formatSetting, torpedoSpeedAt } from "../lib/settings-model.js";
import { uiScale } from "../overlay.js";

const fixture = (n) => JSON.parse(readFileSync(new URL(`../../fixtures/${n}`, import.meta.url), "utf8"));

test("scene and HUD models handle every fixture state without throwing", () => {
  let state = initialState();
  const fader = createFader(0.3);
  for (const [i, { at, msg }] of fixture("script.duel.json").entries()) {
    state = applyMessage(state, msg, at).state;
    if (i % 3 !== 0 && msg.t !== "result") continue;
    const m = fpvModel(state, state.you, at, fader);
    for (const { alpha } of m.items) assert.ok(alpha >= 0 && alpha <= 1);
    const overlay = overlayFor(state, at);
    const h = hudModel(state, overlay, state.you, m.nearestEdge, at);
    for (const b of h.bars) assert.ok(b.fill >= 0 && b.fill <= 1 && b.long && b.short);
  }
});

test("the first-person model never reads echoes or heard", () => {
  const state = applyMessage(initialState(), fixture("state.echoes-burst.json")).state;
  const trap = new Proxy(state, {
    get(t, k) {
      if (k === "echoes" || k === "heard") throw new Error(`view read ${String(k)}`);
      return t[k];
    },
  });
  const m = fpvModel(trap, state.you, 0, createFader());
  assert.equal(m.items.length, state.visible.length, "only server-lit items");
});

test("fader: items fade in, fade out after leaving the light, and are then dropped", () => {
  const f = createFader(0.3);
  const rock = { id: "r1", kind: "rock", x: 1, y: 2 };
  assert.equal(f.track([rock], 0)[0].alpha, 0);
  assert.ok(Math.abs(f.track([rock], 0.15)[0].alpha - 0.5) < 1e-9);
  assert.equal(f.track([rock], 1)[0].alpha, 1);
  assert.equal(f.track([], 1.1)[0].alpha, 1, "starts fading when it leaves");
  const out = f.track([], 1.25);
  assert.equal(out.length, 1, "still fading out");
  assert.ok(Math.abs(out[0].alpha - 0.5) < 1e-9);
  assert.equal(f.track([], 2).length, 0, "gone");
});

test("arena edge: walls show within WALL_SHOW_RANGE and the HUD warns within EDGE_WARN", () => {
  const b = { x0: 0, y0: 0, x1: 1200, y1: 800 };
  const near = edgeDistances({ x: 30, y: 400 }, b);
  assert.deepEqual(near.map((w) => w.side), ["west", "east", "north", "south"]);
  assert.equal(near[0].d, 30);
  assert.equal(wallAlpha(WALL_SHOW_RANGE + 1), 0);
  assert.equal(wallAlpha(0), 1);
  const state = { round: { n: 1, scores: [0, 0], phase: "play", timeLeft: 100, shrink: 0, bounds: b }, visible: [], myIndex: null };
  const you = { x: 30, y: 400, h: 0, speed: 0, hp: 1, cdPing: 0, cdTorp: 0 };
  const m = fpvModel(state, you, 0);
  assert.ok(m.walls.find((w) => w.side === "west").alpha > 0.7);
  assert.equal(m.walls.find((w) => w.side === "east").alpha, 0);
  const h = hudModel(state, { kind: null }, you, m.nearestEdge, 0);
  assert.equal(m.nearestEdge < EDGE_WARN, true);
  assert.ok(h.warnings.some((w) => w.id === "edge"));
  assert.ok(!hudModel(state, { kind: null }, { ...you, x: 600 }, 400, 0).warnings.some((w) => w.id === "edge"));
});

test("cooldown labels have a short form so they never overflow a narrow bar", () => {
  assert.deepEqual(cooldownLabel("PING", "Space", 0), { long: "PING ready [Space]", short: "PING ✓", ready: true });
  const c = cooldownLabel("TORPEDO", "F", 4.25);
  assert.equal(c.ready, false);
  assert.ok(c.short.length <= 6);
  assert.ok(uiScale(640, 360) < 1 && uiScale(2560, 1440) > 1 && uiScale(100, 100) >= 0.65);
});

test("HUD bars follow the room's live cooldowns", () => {
  const state = applyMessage(initialState(), fixture("state.play.json")).state;
  const slow = withOverrides({ TORP_COOLDOWN: 24 });
  const a = hudModel(state, { kind: null }, state.you, Infinity, 0, CONFIG).bars[1].fill;
  const b = hudModel(state, { kind: null }, state.you, Infinity, 0, slow).bars[1].fill;
  assert.ok(b > a, "same seconds left is a smaller share of a longer cooldown");
});

test("rings grow at C and disappear past the max radius", () => {
  const r = ringsAt([{ x: 1, y: 2, t0: 10, owner: 1 }], 11, 100);
  assert.equal(r[0].r, 100);
  assert.equal(ringsAt([{ x: 0, y: 0, t0: 10, owner: 0 }], 9, 100).length, 0, "not started");
  assert.equal(ringsAt([{ x: 0, y: 0, t0: 0, owner: 0 }], 100, 100).length, 0, "too big");
});

test("liveFrame: a spectator frame with rings, sub reflections (not fish) and echo lines", () => {
  const full = {
    ...fixture("full.sample.json"),
    time: 42.2,
    reflections: [
      { x: 900, y: 400, t0: 41.7, owner: 0, kind: "sub" },
      { x: 300, y: 470, t0: 41.7, owner: 0, kind: "fish" },
    ],
  };
  const f = liveFrame(full, 400);
  assert.equal(f.rings.length, 1);
  assert.ok(Math.abs(f.rings[0].r - 400) < 1e-6);
  assert.equal(f.reflections.length, 1);
  assert.equal(f.reflections[0].kind, "sub");
  assert.equal(f.echoLines.length, 1);
  assert.equal(f.rocks.length, full.rocks.length);
});

test("replay: speed fits REPLAY_TARGET_S, frames interpolate, fish hold between samples", () => {
  assert.equal(replaySpeed(120, 12), 10);
  assert.equal(replaySpeed(5, 12), 1, "never slower than real time");
  const replay = {
    C: 100,
    duration: 1,
    rocks: [{ id: "r1", kind: "rock", x: 5, y: 5, r: 10 }],
    frames: [
      { t: 0, s: [[0, 0, 0, 1], [100, 0, Math.PI, 1]], tp: [], b: [0, 0, 1200, 800], f: [[10, 10]] },
      { t: 0.5, s: [[10, 0, 0, 1], [100, 0, Math.PI, 1]], tp: [[5, 5, 0, 0]], b: [0, 0, 1200, 800] },
      { t: 1, s: [[20, 0, 0, 1], [100, 0, Math.PI, 0]], tp: [], b: [5, 5, 1195, 795], f: [[12, 10]] },
    ],
    rings: [{ x: 0, y: 0, t0: 0.2, owner: 0 }],
    reflections: [{ x: 100, y: 0, t0: 0.9, owner: 0, kind: "sub" }],
  };
  const mid = replayFrameAt(replay, 0.25);
  assert.ok(Math.abs(mid.subs[0].x - 5) < 1e-9, "interpolated");
  assert.deepEqual(mid.fish, [{ x: 10, y: 10, h: 0 }]);
  const later = replayFrameAt(replay, 0.75);
  assert.equal(later.torpedoes.length, 1);
  assert.deepEqual(later.fish, [{ x: 10, y: 10, h: 0 }], "held from the last sample");
  assert.ok(Math.abs(later.rings[0].r - 55) < 1e-9, "ring at C = 100");
  const end = replayFrameAt(replay, 5);
  assert.equal(end.subs[1].hp, 0);
  assert.deepEqual(end.bounds, { x0: 5, y0: 5, x1: 1195, y1: 795 });
  assert.equal(end.reflections.length, 1);
  assert.equal(replayFrameAt({ frames: [] }, 0), null);
});

test("replay clock: plays at speed, seeks, skips", () => {
  const c = createReplayClock(100, 10, 0);
  assert.deepEqual(c.at(5), { t: 50, done: false });
  assert.deepEqual(c.at(20), { t: 100, done: true });
  c.seek(20, 30);
  assert.equal(c.at(31).t, 30);
  c.skip();
  assert.equal(c.at(31).done, true);
});

test("a result without a recording still reveals the truth", () => {
  const r = replayFromTruth(fixture("result.sample.json"));
  assert.equal(r.frames[0].s.length, 2);
  const f = replayFrameAt(r, 0, 400);
  assert.equal(f.subs.length, 2);
  assert.equal(replayFromTruth({}), null);
});

test("settings: every slider reads from CONFIG and becomes a valid override", () => {
  for (const def of SETTINGS) {
    const v = readSetting(CONFIG, def.key);
    assert.equal(typeof v, "number", def.key);
    const o = toOverride(CONFIG, def.key, def.max);
    const merged = withOverrides(o, CONFIG); // throws on unknown keys
    assert.equal(readSetting(merged, def.key), def.max);
    assert.ok(formatSetting(def, v).length > 0);
  }
  const r = toOverride(CONFIG, "REFLECT.rock", 0.5);
  assert.deepEqual(Object.keys(r), ["REFLECT"]);
  assert.equal(r.REFLECT.sub, CONFIG.REFLECT.sub, "other kinds kept");
  assert.throws(() => toOverride(CONFIG, "C", "abc"));
  assert.ok(torpedoSpeedAt(CONFIG, 60) < 60, "by default the torpedo stays slower than sound");
  // A raw torpedo speed unlinks it from the speed of sound: supersonic is allowed.
  const raw = withOverrides(toOverride(CONFIG, "TORP_SPEED", 300), CONFIG);
  assert.equal(raw.TORP_SPEED_RATIO, null);
  assert.equal(readSetting(raw, "TORP_SPEED"), 300);
  assert.ok(torpedoSpeedAt(raw, raw.C) > raw.C, "supersonic");
  assert.equal(torpedoSpeedAt(CONFIG, 400), CONFIG.TORP_SPEED);
  // The gear and Esc are not game controls.
  assert.equal(validateClientMsg({ t: "settings" }).length > 0, true);
});
