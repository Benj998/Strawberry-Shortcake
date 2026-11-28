// Pure input handling (PARTS 1.2, B.4). Exactly four actions:
// turn, thrust (both held), ping and fire (key presses).

import { KEY_BINDINGS, msgInput, msgPing, msgFire } from "../../shared/protocol.js";

const any = (keys, codes) => codes.some((c) => (keys.has ? keys.has(c) : keys.includes(c)));

/** keysDown: a Set (or array) of KeyboardEvent.code values. Returns {turn, thrust}. */
export function inputFromKeys(keysDown) {
  const left = any(keysDown, KEY_BINDINGS.turnLeft);
  const right = any(keysDown, KEY_BINDINGS.turnRight);
  const fwd = any(keysDown, KEY_BINDINGS.thrustForward);
  const back = any(keysDown, KEY_BINDINGS.thrustBackward);
  return { turn: (right ? 1 : 0) - (left ? 1 : 0), thrust: (fwd ? 1 : 0) - (back ? 1 : 0) };
}

/** The one-shot message for a key press, or null. Only Space (ping) and F (fire). */
export function actionForKeyDown(code) {
  if (KEY_BINDINGS.ping.includes(code)) return msgPing();
  if (KEY_BINDINGS.fire.includes(code)) return msgFire();
  return null;
}

/** All key codes the game uses (so the page can preventDefault only those). */
export const GAME_KEYS = Object.freeze(new Set(Object.values(KEY_BINDINGS).flat()));

/**
 * Sends {t:"input"} only when the input changes, plus a heartbeat at `hz`.
 * update(input, nowSeconds) returns true when it sent.
 */
export function createInputSender(send, hz = 10) {
  const period = 1 / hz;
  let last = null;
  let lastSent = -Infinity;
  return {
    update(input, now) {
      const changed = !last || last.turn !== input.turn || last.thrust !== input.thrust;
      if (!changed && now - lastSent < period - 1e-6) return false;
      last = { turn: input.turn, thrust: input.thrust };
      // Heartbeats keep a fixed 1/hz schedule (no drift at frame rates that don't divide it);
      // a change, or a long gap, restarts the schedule from now.
      lastSent = !changed && now - lastSent < 2 * period ? lastSent + period : now;
      send(msgInput(input.turn, input.thrust));
      return true;
    },
    reset() {
      last = null;
      lastSent = -Infinity;
    },
  };
}
