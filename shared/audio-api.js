// The B <-> C audio module contract (PARTS.md 1.4), as code.
//
// Part C implements these exports in client/audio.js. Part B calls them from
// main.js -> dispatch(msg). Both sides test against this file so they cannot drift:
//   - C: a test asserts client/audio.js exports every name in AUDIO_API.
//   - B: tests use createAudioSpy() in place of the real module.
//
// All directions are ABSOLUTE bearings (radians, world frame). C rotates the
// listener itself from setHeading(h).

export const AUDIO_API = Object.freeze({
  initAudio: [], // async, call from a user click
  setMuted: ["muted"],
  setHeading: ["h"], // every frame
  playOwnPing: [],
  playEcho: ["bearing", "strength", "pitch"],
  playEnemyPing: ["bearing", "strength", "pitch"],
  updateTorpedo: ["bearing", "strength", "pitch", "id"], // repeatedly while heard; id tells torpedoes apart (yours and theirs)
  playLaunch: ["bearing", "strength"],
  playCollision: ["bearing", "strength"],
});

export const AUDIO_FUNCTIONS = Object.freeze(Object.keys(AUDIO_API));

/** Which audio function a `heard.kind` maps to. */
export const HEARD_TO_AUDIO = Object.freeze({
  ping: "playEnemyPing",
  torpedo: "updateTorpedo",
  launch: "playLaunch",
  collision: "playCollision",
});

/**
 * A drop-in fake for client/audio.js. Every function records its call.
 * spy.calls -> [{fn, args}], spy.callsTo(name) -> args list, spy.reset().
 */
export function createAudioSpy() {
  const calls = [];
  const spy = { calls };
  for (const fn of AUDIO_FUNCTIONS) {
    spy[fn] = (...args) => {
      calls.push({ fn, args });
      return fn === "initAudio" ? Promise.resolve() : undefined;
    };
  }
  spy.callsTo = (fn) => calls.filter((c) => c.fn === fn).map((c) => c.args);
  spy.reset = () => {
    calls.length = 0;
  };
  return spy;
}

/** Returns the names in AUDIO_FUNCTIONS that `mod` does not export as functions. */
export function missingAudioExports(mod) {
  return AUDIO_FUNCTIONS.filter((fn) => typeof mod[fn] !== "function");
}
