// SONAR shared config. Imported by the server (Node) and the client (browser),
// so this file must stay plain ES with no Node or DOM APIs.
//
// Contract rule (PARTS.md section 1): keys may be ADDED, never renamed or removed
// without all three owners agreeing. Values are starting guesses to tune.
//
// Units: distances in world units, times in seconds, angles in radians.

const DEG = Math.PI / 180;

export const CONFIG = Object.freeze({
  // --- Simulation ---
  TICK_HZ: 30,
  ARENA_W: 1200,
  ARENA_H: 800,
  C: 100, // speed of sound, units/s

  // --- Submarine (PLAN 5.1) ---
  SUB_MAX_SPEED: 50, // forwards
  SUB_MAX_REVERSE: 20, // backwards, stored as speed -20
  SUB_ACCEL: 40, // units/s^2 while thrust held
  SUB_DRAG: 30, // units/s^2: with thrust = 0 the sub coasts to a stop
  SUB_TURN_RATE: 1.2, // rad/s
  SUB_RADIUS: 8, // collision radius
  SPAWN_MIN_DIST: 400,

  // --- Ping and echoes (PLAN 5.3) ---
  PING_COOLDOWN: 3,
  PING_POWER: 1.0,
  ALPHA: 0.002, // absorption per unit of path
  ECHO_THRESHOLD: 0.05,
  HEARD_THRESHOLD: 0.04,
  // Reflectivity R per kind. A future "decoy" kind adds one entry here.
  REFLECT: Object.freeze({ sub: 0.7, rock: 0.0, wreck: 0.0, fish: 0.0, wall: 0.0 }),
  TERRAIN_RAYS: 180, // full 360 degrees, one per 2 degrees
  DOPPLER_CLAMP: Object.freeze([0.6, 1.6]),

  // --- Torpedo (PLAN 5.4), forward only ---
  TORP_SPEED: 120, // top speed; actual = min(TORP_SPEED, TORP_SPEED_RATIO * C)
  TORP_SPEED_RATIO: 0.8, // keeps torpedoes slower than sound when C is turned down
  TORP_RANGE: 600,
  TORP_COOLDOWN: 12,
  TORP_ARM_DIST: 0, // 0: a point-blank shot kills (the spec's 30 made close shots duds)
  TORP_BLAST: 25,
  TORP_NOISE_INTERVAL: 0.05, // heard {kind:"torpedo"} cadence (heard where the torpedo is now)
  TORP_NOISE_HISTORY: 2, // seconds of position history kept per torpedo
  TORP_NOISE_REF_DIST: 60, // torpedo noise halves (roughly) every time distance passes this again: loud close, faint far

  // --- World (PLAN 5.5) ---
  ROCK_COUNT: [8, 12],
  ROCK_RADIUS: [20, 60],
  WRECK_COUNT: [1, 2],
  WRECK_RADIUS: [50, 80],
  FISH_SCHOOLS: [6, 9], // more life in the water (was 3-5 schools of 6-10)
  FISH_PER_SCHOOL: [8, 13],
  FISH_RADIUS: 3,
  FISH_SPEED: 15,

  // --- Rounds and shrink (PLAN 2, 5.6) ---
  COUNTDOWN: 3,
  OVER_TIME: 15, // seconds between rounds: the fast-forward replay plays here
  REPLAY_FPS: 10, // replay frames recorded per second of play
  REPLAY_TARGET_S: 12, // the replay is sped up to fit about this long
  ROUNDS_TO_WIN: 2, // best of 3
  MAX_PLAYERS: 4, // free-for-all: last sub alive wins the round
  MIN_PLAYERS: 2, // a match starts when at least this many players are all Ready
  DISCONNECT_FORFEIT: 10, // seconds before a disconnected player forfeits
  SHRINK_START: 60,
  SHRINK_RATE: 5, // units/s per side
  SHRINK_MIN_W: 400,
  SHRINK_MIN_H: 300,

  // --- First-person view (PLAN 6.2) ---
  VIEW_AMBIENT: 30,
  VIEW_LAMP_RANGE: 100,
  VIEW_FOV: 70 * DEG, // full lamp cone width, i.e. +/-35 degrees
  SNOW_COUNT: 150,
  SEABED_STEP: 15 * DEG,
  HEADING_TICK_STEP: 10 * DEG,

  // --- Minimap (PLAN 6.4) ---
  MINIMAP_HEIGHT_FRAC: 0.2,

  // --- Client input (PARTS B.5) ---
  INPUT_HEARTBEAT_HZ: 10,

  // --- Audio (PLAN 6.5, PARTS C.2) ---
  BASE_PITCH: 880, // Hz
  TORP_WHINE_BASE: 300, // Hz
  ECHO_DECAY: 0.6,
  ENEMY_PING_DECAY: 0.25,
  ENEMY_PING_HIGHPASS: 400, // Hz
  ECHO_CUTOFF_BASE: 800, // Hz, cutoff = base + strength * span
  ECHO_CUTOFF_SPAN: 3000,
  TORP_FADE: 0.3, // seconds after the last updateTorpedo
  VOICE_WINDOW: 0.1, // seconds
  VOICE_MAX_PER_WINDOW: 3,
  VOICE_MAX_TOTAL: 12,
  PAN_DISTANCE: 1, // fixed k in pos = (cos b, 0, sin b) * k

  // --- Server ---
  PORT: 3000,
});

// Returns a new frozen config with some values replaced (tests, debug sliders).
// Unknown keys are rejected so typos fail loudly.
export function withOverrides(overrides = {}, base = CONFIG) {
  for (const k of Object.keys(overrides)) {
    if (!(k in base)) throw new Error(`Unknown config key: ${k}`);
  }
  return Object.freeze({ ...base, ...overrides });
}

// The values PLAN.md section 3 specifies. CONFIG above is the team's current tuning
// and may drift from these; tests that check the spec's numbers use PLAN_CONFIG so
// retuning the game never breaks them.
export const PLAN_VALUES = Object.freeze({
  C: 400,
  SUB_DRAG: 0, // the spec's "speed holds when released"
  TORP_NOISE_INTERVAL: 0.1,
  HEARD_THRESHOLD: 0.02,
  REFLECT: Object.freeze({ sub: 0.9, rock: 0.7, wreck: 0.7, fish: 0.4, wall: 0.7 }),
});
export const PLAN_CONFIG = withOverrides(PLAN_VALUES);

export default CONFIG;
