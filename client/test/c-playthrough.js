// Part C: turns an example playthrough (fixtures/script.duel.json) into the
// exact sequence of audio calls Part B will make, so the audio can be checked
// against a real-looking game before A and B exist. Pure: no DOM, no Web Audio.
//
// Conversion follows PARTS.md 1.4:
//   echo  -> playEcho({ bearing: bearing(you, echo), strength, pitch })
//   heard -> HEARD_TO_AUDIO[kind]({ bearing, strength, pitch })   (bearing passed through)
//   your own ping (cdPing jumps up) -> playOwnPing()
// Every call also gets a plain-English `expect` line saying what you should hear.

import { HEARD_TO_AUDIO } from "../../shared/audio-api.js";
import { bearing as bearingBetween, dist, wrapAngle } from "../../shared/math.js";
import { listenerFrame } from "../lib/audio-map.js";

/** Pitch more than this far from 1.0 is heard as motion. */
const MOTION_THRESHOLD = 0.02;

/** "ahead", "ahead-right", "right", ... for a sound at bearing b heard facing h. */
export function sideName(b, h) {
  const { right, front } = listenerFrame(b, h);
  const fb = front > 0.38 ? "ahead" : front < -0.38 ? "behind" : "";
  const lr = right > 0.38 ? "right" : right < -0.38 ? "left" : "";
  return [fb, lr].filter(Boolean).join("-") || "ahead";
}

export function motionName(pitch) {
  if (pitch > 1 + MOTION_THRESHOLD) return "approaching (sharp)";
  if (pitch < 1 - MOTION_THRESHOLD) return "receding (flat)";
  return "still (base pitch)";
}

const HEARD_LABEL = {
  ping: "ENEMY PING: bright, dry, short",
  torpedo: "TORPEDO whine",
  launch: "LAUNCH thump",
  collision: "COLLISION thump",
};

/**
 * Builds the playthrough.
 * Returns {
 *   duration,                       // seconds
 *   frames: [{ at, you, visible }], // for drawing and for heading
 *   calls:  [{ at, fn, args, kind, expect, point? }]  // in time order
 * }
 * `kind` is "ownPing", "terrainEcho", "movingEcho" or the heard kind.
 * `point` is where an echo came from (for the test page's truth view).
 */
export function buildPlaythrough(script) {
  const frames = [];
  const calls = [];
  let previousCdPing = null;

  for (const { at, msg } of script) {
    if (msg.t !== "state") continue;
    const { you } = msg;
    frames.push({ at, you, visible: msg.visible });

    if (previousCdPing !== null && you.cdPing > previousCdPing + 1e-6) {
      calls.push({ at, fn: "playOwnPing", args: undefined, kind: "ownPing", expect: "YOUR PING: low thump + tone, centred" });
    }
    previousCdPing = you.cdPing;

    for (const e of msg.echoes) {
      const args = { bearing: bearingBetween(you, e), strength: e.strength, pitch: e.pitch };
      const moving = Math.abs(e.pitch - 1) > MOTION_THRESHOLD;
      const what = moving ? "MOVING ECHO" : "echo";
      calls.push({
        at,
        fn: "playEcho",
        args,
        kind: moving ? "movingEcho" : "terrainEcho",
        point: { x: e.x, y: e.y },
        expect: `${what}: dark + reverb, ${sideName(args.bearing, you.h)}, ` +
          `${Math.round(dist(you, e))} units, ${motionName(e.pitch)}`,
      });
    }

    for (const h of msg.heard) {
      const args = { bearing: h.bearing, strength: h.strength, pitch: h.pitch };
      calls.push({
        at,
        fn: HEARD_TO_AUDIO[h.kind],
        args,
        kind: h.kind,
        expect: `${HEARD_LABEL[h.kind]}, ${sideName(h.bearing, you.h)}, ${motionName(h.pitch)}`,
      });
    }
  }

  return { duration: frames.at(-1)?.at ?? 0, frames, calls };
}

/**
 * The frame in effect at time t, with the heading interpolated between frames
 * (the fixture is 10 Hz; the page turns the listener every animation frame).
 */
export function frameAt(frames, t) {
  if (frames.length === 0) return null;
  if (t <= frames[0].at) return frames[0];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1];
    const b = frames[i];
    if (t < b.at) {
      const k = (t - a.at) / (b.at - a.at);
      const h = wrapAngle(a.you.h + wrapAngle(b.you.h - a.you.h) * k);
      return { ...a, you: { ...a.you, h } };
    }
  }
  return frames.at(-1);
}
