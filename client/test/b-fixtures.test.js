// B runs every fixture through the contract validators and through its own reducer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { CONFIG } from "../../shared/config.js";
import { validateServerMsg } from "../../shared/protocol.js";
import { createAudioSpy } from "../../shared/audio-api.js";
import { dispatch } from "../lib/client.js";
import { initialState } from "../state.js";
import { minimapFromState } from "../minimap.js";

const dir = new URL("../../fixtures/", import.meta.url);
const load = (n) => JSON.parse(readFileSync(new URL(n, dir), "utf8"));

test("every fixture message is valid", () => {
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    const data = load(name);
    const msgs = Array.isArray(data) ? data.map((e) => e.msg ?? e) : [data];
    for (const m of msgs) {
      if (!m.t) continue; // heard.torpedo-approach.json holds bare heard entries
      assert.deepEqual(validateServerMsg(m, CONFIG), [], name);
    }
  }
});

test("the whole duel script runs through dispatch; every echo/heard reaches audio, none is stored", () => {
  const script = load("script.duel.json");
  const spy = createAudioSpy();
  let state = initialState();
  let echoes = 0;
  let heard = 0;
  script.forEach(({ at, msg }) => {
    echoes += msg.echoes?.length ?? 0;
    heard += msg.heard?.length ?? 0;
    state = dispatch(msg, spy, state, at);
    if (state.you && state.round) minimapFromState(state, { w: 180, h: 120 });
  });
  assert.equal(spy.callsTo("playEcho").length, echoes);
  const heardCalls = spy.calls.filter((c) => ["playEnemyPing", "updateTorpedo", "playLaunch", "playCollision"].includes(c.fn));
  assert.equal(heardCalls.length, heard);
  assert.ok(echoes > 0 && heard > 0);
  for (const c of spy.callsTo("playEcho")) assert.ok(Number.isFinite(c[0].bearing));
  const { echoFlashes, ...rest } = state; // echo points live only briefly, for the minimap flash
  assert.ok(!/echo|heard/i.test(JSON.stringify(rest)));
  assert.ok(echoFlashes.every((f) => Object.keys(f).sort().join() === "at,x,y"));
  assert.equal(state.round.phase, "over");
  assert.ok(state.result, "the script ends with a result for the reveal");
});

test("the 120-echo burst produces 120 playEcho calls in one dispatch (C limits voices)", () => {
  const spy = createAudioSpy();
  dispatch(load("state.echoes-burst.json"), spy);
  assert.equal(spy.callsTo("playEcho").length, 120);
});

test("the torpedo approach fixture becomes updateTorpedo calls with pitch passed through", () => {
  const data = load("heard.torpedo-approach.json");
  const spy = createAudioSpy();
  let state = dispatch(load("state.empty.json"), spy);
  const entries = data.map((e) => e.msg ?? e);
  for (const e of entries) {
    const msg = e.t === "state" ? e : { ...load("state.empty.json"), heard: [e] };
    state = dispatch(msg, spy, state);
  }
  const calls = spy.callsTo("updateTorpedo");
  assert.ok(calls.length >= 20, `got ${calls.length}`);
  assert.ok(calls.at(-1)[0].pitch > calls[0][0].pitch);
});
