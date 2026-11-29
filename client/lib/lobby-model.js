// Pure models for the lobby panel and the free-for-all scoreboard (no DOM).
//
// The server sends {t:"lobby", you, phase:"lobby"|"match", players:[{seat, name, wins,
// ready, inMatch, connected}], min, max, scores} a few times a second. `you` is your
// seat, or null when every seat is taken and you are only watching. `wins` counts
// matches won in this room so far (kept by the server until it restarts).

/** Seat colours, as CSS. Same order as the 3D views' PLAYER_COLORS. */
export const SEAT_COLORS = Object.freeze(["#78e6ff", "#ff966e", "#a6f07c", "#e29cff"]);

/** A seat's display name: the player's chosen name if we know it, else P1-P4. */
export const seatName = (seat, names = {}) => names[seat] || `P${seat + 1}`;

/** {seat: name} from a lobby message (empty if none). */
export function namesFrom(lobby) {
  const out = {};
  for (const p of lobby?.players ?? []) if (p.name) out[p.seat] = p.name;
  return out;
}

/**
 * What the lobby panel shows. Returns null when it should be hidden (you are
 * playing in the current match, or there is no lobby info yet).
 *   {mode: "lobby"|"next"|"full", title, note, players: [...], canReady, ready, startHint}
 *   mode "lobby": between matches, ready up.  "next": a match is on without you.
 *   mode "full": every seat is taken; you can only watch.
 */
export function lobbyView(lobby) {
  if (!lobby) return null;
  const me = lobby.you;
  const mine = lobby.players.find((p) => p.seat === me);
  if (lobby.phase === "match" && mine?.inMatch) return null;

  const players = lobby.players
    .filter((p) => p.connected)
    .map((p) => ({
      seat: p.seat,
      name: p.name || seatName(p.seat),
      wins: p.wins ?? 0,
      color: SEAT_COLORS[p.seat] ?? "#ffffff",
      you: p.seat === me,
      ready: p.ready,
      inMatch: p.inMatch,
      status: lobby.phase === "match" ? (p.inMatch ? "playing" : "waiting") : p.ready ? "ready" : "not ready",
    }));
  const count = `${players.length} / ${lobby.max} players`;

  if (me === null || me === undefined) {
    return { mode: "full", title: "All seats are taken", note: `${count}. You can watch as a spectator.`, players, canReady: false, ready: false, startHint: "" };
  }
  if (lobby.phase === "match") {
    return {
      mode: "next",
      title: "A match is in progress",
      note: "You'll play in the next one. Ready up here when it ends, or watch it as a spectator.",
      players,
      canReady: false,
      ready: false,
      startHint: "",
    };
  }
  const here = players.length;
  const waitingOn = players.filter((p) => !p.ready).length;
  let startHint;
  if (here < lobby.min) startHint = `Waiting for at least ${lobby.min} players…`;
  else if (waitingOn > 0) startHint = `Starts when everyone is ready (${here - waitingOn} / ${here}).`;
  else startHint = "Starting…";
  return { mode: "lobby", title: "Lobby", note: count, players, canReady: true, ready: !!mine?.ready, startHint };
}

/**
 * The HUD score line for everyone in the match: "YOU 1 · P2 0 · P3 1".
 * `seats` are the seats in the match (from the lobby); falls back to every seat
 * that has a score slot when the lobby is unknown.
 */
export function scoreLine(scores, seats, me, names = {}) {
  const list = seats?.length ? seats : scores.map((_, i) => i).slice(0, 2);
  return list.map((s) => `${s === me ? "YOU" : seatName(s, names)} ${scores[s] ?? 0}`).join(" · ");
}

/** Seats in the current match, from the latest lobby message. */
export function matchSeats(lobby) {
  return (lobby?.players ?? []).filter((p) => p.inMatch).map((p) => p.seat);
}

/** Who won, in words, for a viewer at seat `me` (null for spectators). */
export function winnerText(winner, me, names = {}) {
  if (winner === null || winner === undefined) return "Draw";
  if (winner === me) return "You won the round";
  return `${seatName(winner, names)} won the round`;
}

/** "Ana sunk Ben" (or "YOU sunk Ben", "Ana sunk YOU", "Ben sank" if they left). */
export function sunkText({ victim, killer }, me, names = {}) {
  const who = (s) => (s === me ? "YOU" : seatName(s, names));
  return killer === null || killer === undefined ? `${who(victim)} sank` : `${who(killer)} sunk ${who(victim)}`;
}

/** "Ana 2 · Ben 1 · P3 0": matches won in this room, most first, for everyone connected. */
export function winsLine(lobby) {
  const here = (lobby?.players ?? []).filter((p) => p.connected);
  if (!here.some((p) => p.wins)) return "";
  return here
    .slice()
    .sort((a, b) => (b.wins ?? 0) - (a.wins ?? 0))
    .map((p) => `${p.name || seatName(p.seat)} ${p.wins ?? 0}`)
    .join(" · ");
}
