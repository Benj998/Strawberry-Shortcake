// Runs the real drawing code (view, HUD, minimap, reveal) against a fake 2D
// context, so a typo in a render path fails in Node instead of on stage.
// Also checks the view never draws anything at an echo's position.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIG } from "../../shared/config.js";
import { createView } from "../view.js";
import { drawHud } from "../hud.js";
import { drawMinimap, minimapFromState, minimapSize } from "../minimap.js";
import { drawReveal } from "../reveal.js";
import { applyMessage, initialState, overlayFor } from "../state.js";

const fixture = (n) => JSON.parse(readFileSync(new URL(`../../fixtures/${n}`, import.meta.url), "utf8"));

function fakeCanvas(w = 1280, h = 720) {
  const calls = [];
  const gradient = { addColorStop() {} };
  const canvas = { width: w, height: h };
  const ctx = new Proxy(
    { canvas },
    {
      get(t, k) {
        if (k in t) return t[k];
        if (k === "createLinearGradient" || k === "createRadialGradient") return () => gradient;
        if (k === "measureText") return () => ({ width: 10 });
        return (...args) => {
          for (const a of args) if (typeof a === "number") assert.ok(Number.isFinite(a), `${String(k)} got ${a}`);
          calls.push(k);
        };
      },
      set(t, k, v) {
        t[k] = v;
        return true;
      },
    },
  );
  canvas.getContext = () => ctx;
  return { canvas, ctx, calls };
}

test("view, HUD, minimap and reveal render every fixture state without throwing", () => {
  const { canvas, ctx, calls } = fakeCanvas();
  const view = createView(canvas, CONFIG);
  let state = initialState();
  const script = fixture("script.duel.json");
  for (const [i, { at, msg }] of script.entries()) {
    state = applyMessage(state, msg, at).state;
    if (i % 5 !== 0 && msg.t !== "result") continue;
    view.render(state, state.you, at);
    if (state.you) drawMinimap(ctx, minimapFromState(state, minimapSize(canvas.height)), 28, 46);
    const overlay = overlayFor(state, at);
    drawHud(ctx, { state, overlay, W: canvas.width, H: canvas.height, now: at });
    if (overlay.reveal) drawReveal(ctx, { result: state.result, myIndex: state.myIndex, overlayText: overlay.text, W: canvas.width, H: canvas.height });
  }
  assert.ok(calls.length > 1000);
  // Every kind, including the reserved decoy and an unknown kind.
  const you = { x: 200, y: 400, h: 0, speed: 0, hp: 1, cdPing: 0, cdTorp: 0 };
  const kinds = ["sub", "fish", "rock", "wreck", "torpedo", "decoy", "mystery"];
  const visible = kinds.map((kind, i) => ({ id: `${kind}${i}`, kind, x: 230 + i * 8, y: 395 + i, h: i }));
  view.render({ ...state, visible }, you, 1);
  assert.equal(view.stats.items, kinds.length);
  // Right on top of you.
  view.render({ ...state, visible: [{ id: "r", kind: "rock", x: 200, y: 400, h: 0 }] }, you, 1);
});

test("the first-person view never reads echoes", () => {
  const { canvas } = fakeCanvas();
  const view = createView(canvas, CONFIG);
  const msg = fixture("state.echoes-burst.json");
  const state = applyMessage(initialState(), msg).state;
  const trap = new Proxy(state, {
    get(t, k) {
      if (k === "echoes" || k === "heard") throw new Error(`view read ${String(k)}`);
      return t[k];
    },
  });
  assert.doesNotThrow(() => view.render(trap, state.you, 0));
});
