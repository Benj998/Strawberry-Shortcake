// Pure helpers for the spectator page (PARTS B.5 test 20).
// The spectator sees full truth. For each player it draws where their recent
// enemy echoes came from, with a dotted line to where the enemy really is now.

/** "2.4s" */
export function ageLabel(age) {
  return `${(Math.round(age * 10) / 10).toFixed(1)}s`;
}

/**
 * One echo-to-truth line. `echo` = {player, x, y, age}; the enemy of `player`
 * is subs[1 - player]. Returns {player, x0, y0, x1, y1, label} or null.
 */
export function echoLine(echo, subs) {
  const enemy = subs?.[1 - echo.player];
  if (!enemy) return null;
  return { player: echo.player, x0: echo.x, y0: echo.y, x1: enemy.x, y1: enemy.y, label: ageLabel(echo.age) };
}

/** All echo lines in a `full` message, optionally for one player only. */
export function echoLines(full, player) {
  const out = [];
  for (const e of full?.echoesHeard ?? []) {
    if (player !== undefined && e.player !== player) continue;
    const l = echoLine(e, full.subs);
    if (l) out.push(l);
  }
  return out;
}

/**
 * Ping rings. The `full` message gives ring centres and server t0. Radius is
 * C * (serverNow - t0) when the server sends `time`, otherwise it is timed from
 * when the ring was first seen locally. Returns a tracker: update(full, now) -> [{x, y, r, owner}].
 */
export function createRingTracker(C, maxRadius = 1500) {
  const seen = new Map();
  return {
    update(full, now) {
      const out = [];
      const live = new Set();
      for (const ring of full?.rings ?? []) {
        const key = `${ring.owner}:${ring.t0}:${ring.x}:${ring.y}`;
        live.add(key);
        if (!seen.has(key)) seen.set(key, now);
        const age = typeof full.time === "number" ? full.time - ring.t0 : now - seen.get(key);
        const r = Math.max(0, age) * C;
        if (r <= maxRadius) out.push({ x: ring.x, y: ring.y, r, owner: ring.owner });
      }
      for (const k of seen.keys()) if (!live.has(k)) seen.delete(k);
      return out;
    },
  };
}
