# SONAR — Three parallel parts

`PLAN.md` describes the whole game. This file splits the work into **three parts that can be built and tested separately**, joined only by a frozen contract. Nobody needs another part to be finished before they can start or test.

The player sees a **first-person window** with a short light range, plus a small **global map that shows only the arena boundary and their own sub**. Everything outside the light is perceived through **spatial audio**, so audio is a full part of its own.

```
        ┌──────────────────────┐
        │  PART A: Server/Sim  │   world, physics, echoes, torpedoes, fish, rounds
        └──────────┬───────────┘
                   │  WebSocket protocol (frozen contract, section 1)
        ┌──────────┴───────────┐
        │ PART B: Client +     │   networking, input, state, first-person view,
        │   first-person view  │   HUD, end-of-round reveal, spectator
        └──────────┬───────────┘
                   │  module API (frozen contract, section 1.3)
        ┌──────────┴───────────┐
        │ PART C: Spatial      │   world-anchored panning, Doppler, timbres,
        │         audio        │   voice limiting, blind-test page
        └──────────────────────┘
```

| Part | Owner | Folder(s) | Runs without the others using |
|---|---|---|---|
| **A** Server and simulation | _name_ | `server/`, `tools/headless-client.js` | Headless test clients (no browser) |
| **B** Client, first-person view, HUD | _name_ | `client/main.js`, `client/net.js`, `client/state.js`, `client/view.js`, `client/hud.js`, `client/minimap.js`, `client/reveal.js`, `client/spectate.*`, `client/lib/` (B files), `client/test/view-test.html`, `tools/mock-server.js` | A mock server replaying fixtures |
| **C** Spatial audio | _name_ | `client/audio.js`, `client/lib/audio-map.js`, `client/test/audio-test.html` | A standalone test page with fake events |

**Shared (touch only by agreement):** `package.json`, `shared/**`, `fixtures/**`, `tools/gen-fixtures.js`, and this contract. Section 1 is implemented as code in those files (see `README.md`, "Contract files"), and `npm run test:shared` checks it.

---

## 1. The contract (freeze in the first 20 minutes)

Everyone reads this section, and nothing in it changes without all three owners agreeing. Adding optional fields is fine. Renaming or removing is not.

### 1.1 Coordinate and angle conventions
- `x` right, `y` down. Heading `h` in radians, forward vector `(cos h, sin h)`.
- Absolute bearing = `atan2(dy, dx)`. Relative angle `rel = wrap(bearing − h)` into [−π, π]. **Positive `rel` means to the right** of the sub, 0 means dead ahead.
- `shared/math.js` exports `wrapAngle(a)`, `relAngle(dx, dy, h)`, `bearing(from, to)`, `dist(a, b)`, so nobody re-implements these. It also has vectors, ray/segment-circle intersection, `rayRectInside`, a seeded `rng` and `hashString`.

### 1.2 Controls
Exactly four actions:

| Action | Keys | Message |
|---|---|---|
| Turn left / right | A / D, ← / → | `input.turn = −1 / +1` |
| Accelerate forwards / backwards (hold; when released the sub coasts to a stop at `SUB_DRAG`) | W / S, ↑ / ↓ | `input.thrust = +1 / −1` |
| Ping (omnidirectional) | Space | `{t:"ping"}` |
| Fire torpedo (straight ahead along current heading) | F | `{t:"fire"}` |

Key codes (`KeyboardEvent.code`) live in `shared/protocol.js` as `KEY_BINDINGS`.

### 1.3 WebSocket protocol
Connection: `ws://HOST:PORT/?room=ID&role=player|spectator`.

```
client → server
  {t:"input", turn:-1|0|1, thrust:-1|0|1}
  {t:"ping"} | {t:"fire"}
  {t:"ready", ready:true|false}                          // lobby only
  {t:"name", name}                                       // what to call me (server trims to 16 chars)

server → player, 30 Hz while you are in the match
  {t:"state",
     you:{x,y,h,speed,hp,cdPing,cdTorp,seat},            // cd* = seconds remaining, speed < 0 = reversing
     round:{n,scores:[one per seat],phase:"wait|countdown|play|over",timeLeft,shrink,bounds:{x0,y0,x1,y1}},  // bounds = current arena edge
     visible:[{id,kind:"sub|fish|rock|wreck|torpedo",x,y,h}],   // "decoy" reserved for later
     echoes:[{x,y,strength,pitch}],                      // echoes of YOUR ping arriving this tick
     heard:[{kind:"ping|torpedo|launch|collision",bearing,strength,pitch}] }
  {t:"result", winner, truth:{subs:[...], torpedoes:[...], pings:[...]}}

server → every connected seat, 5 Hz and on every change
  {t:"lobby", you: seat|null, phase:"lobby"|"match", players:[{seat, name, wins, ready, inMatch, connected}], min, max, scores}

server → a sunk player, 30 Hz until the round ends (as well as `state`)
  {t:"full", ...the spectator message..., lobby:{...you: seat}, spectating: true}

server → spectator, 30 Hz
  {t:"full", subs:[{x,y,h}], torpedoes:[...], fish:[...], rocks:[...],
     rings:[{x,y,t0,owner}], echoesHeard:[{player,x,y,age}], round:{...}}
```

Rules:
- `echoes` and `heard` contain only things that **arrive on this tick**. The server does the delay, and clients never schedule or time-shift.
- `echoes` never include a kind. `heard.bearing` is **absolute**.
- `echoes` are for audio only. **The player client never draws them.**
- `pitch` is a frequency ratio (1.0 = unchanged), already clamped to [0.6, 1.6].
- The enemy's position is **never** sent to a player except through `echoes`, `visible` (inside the light), and (after a round) `result.truth`.
- **Added after playtests (optional fields, nothing renamed):**
  - `state.config` / `full.config`: the room's live config overrides (the settings panel posts them to `POST /api/config?room=ID`). Sent once a second and right after a change; clients merge them with `withOverrides`.
  - `full.reflections: [{x, y, t0, owner, kind}]`: where and when a ping reached each reflector, for spectator reflection rings.
  - `result.replay: {fps, duration, arena, rocks, frames:[{t, s:[[x,y,h,hp]], tp:[[x,y,h,owner]], b:[x0,y0,x1,y1], f?:[[x,y]]}], rings, reflections}`: the round's truth for the fast-forward review (times are seconds since play started). Spectators also receive `result`.
  - `heard {kind:"torpedo"}` is now heard where the torpedo is **now** (no travel delay), every `TORP_NOISE_INTERVAL`, with pitch from its current radial speed. Pings, echoes, launches and collisions keep their delay.
  - `shared/config.js` also exports `PLAN_CONFIG`, the spec's numbers, which the tests use so retuning `CONFIG` never breaks them.
- **Free-for-all and lobby (added later, optional fields only):**
  - A room has `MAX_PLAYERS` (4) seats. Free-for-all: the last sub alive wins the round, first to `ROUNDS_TO_WIN` takes the match. Between matches the room is in the lobby (`round.phase "wait"`): a match starts when at least `MIN_PLAYERS` (2) connected players are all Ready. After a match (and its replay) everyone is back in the lobby; nothing restarts on its own.
  - Players open the same link and choose Play or Spectate. A player who joins during a match waits in the lobby (lobby messages only) for the next one. The ws URL takes an optional `&id=` per browser tab, so a refreshed tab gets its seat back.
  - `you.seat` is your seat (scores, colours). `round.scores` and `result.scores` have one entry per seat; `result.truth.subs[]`, `full.subs[]` and replay frames carry the seat as `player`.
  - `visible` extras: subs carry `player` (their colour); your own torpedo is always in your list with `mine: true`, however far it has gone; angler fish are `kind: "fish"` with `variant: "angler"`.
  - `heard {kind:"torpedo"}` carries the torpedo's `id`, and the launcher hears its own torpedo too. The audio API's `updateTorpedo` takes that `id`, one voice per torpedo.
  - `heard {kind:"collision"}`: once per new contact (rock or another sub), strength from the impact speed; the subs involved hear it on their own hull too.
  - `TORP_ARM_DIST` is 0: a point-blank shot kills. The launcher is never hurt by its own torpedo.
  - The client keeps each echo's point for `ECHO_FLASH_S` (1.2 s) to flash it on the minimap as it arrives; that is the only place echoes are ever drawn.
  - **Sunk subs are gone.** A sunk sub leaves the world for everyone else: no echoes off it, never in anyone's `visible`, no collisions. (`full.subs[]` still lists it with `hp: 0`, for spectators and the replay.)
  - **Sunk players watch.** While the round goes on, a sunk player also gets the spectator stream (`full` with `spectating: true` and their own `lobby.you`); they are out of the round, so fog of war no longer applies to them. The client shows it as a top-down view under a "Sunk · watching the rest of the round" banner and drops it when the next round starts (`you.hp > 0` again). A `full` without `spectating` on the player page still means every seat was taken.
  - **Names.** `{t:"name", name}` at any time; the server keeps letters, digits, spaces and `_.'!?-`, at most 16 characters, and clears the name when the seat empties (a reconnecting tab re-sends it). `lobby.players[].name` is the name, or `P1`-`P4` if none was set. Clients show names wherever a seat is named (lobby, HUD score line, win/lose card, replay, spectator).
  - **Match wins.** `lobby.players[].wins` counts matches won by that name in this room, kept in memory for as long as the server runs (not saved). `full.lobby` carries the same list for spectators.
- Reserved for the deferred decoy feature (do not use yet, do not reuse the names): `{t:"decoy"}`, `you.decoys`, `kind:"decoy"`.
- `shared/protocol.js` holds the enums, message builders and validators (`validateClientMsg`, `validateState`, `validateResult`, `validateFull`, `validateServerMsg`). A's tests run every outgoing message through them, and B's tests run every fixture through them.
- **URL layout:** both A's server and B's mock serve `client/` at `/`, `shared/` at `/shared/` and `fixtures/` at `/fixtures/`, using `shared/node/static.js`. Client code imports shared modules with relative paths (`../shared/config.js`).

### 1.4 Client module API (B ↔ C)
B calls C. C never touches the network or the game state, it only receives plain values. All directions are **absolute bearings**; C rotates the listener itself.

```js
// client/audio.js  (Part C)
export async function initAudio()                  // call from a user click
export function setMuted(bool)
export function setHeading(h)                      // call every frame; keeps sounds world-anchored
export function playOwnPing()
export function playEcho({bearing, strength, pitch})
export function playEnemyPing({bearing, strength, pitch})
export function updateTorpedo({bearing, strength, pitch})   // called repeatedly while heard
export function playLaunch({bearing, strength})
export function playCollision({bearing, strength})
```

The names live in `shared/audio-api.js`. B's tests use its `createAudioSpy()`, and C's tests check `missingAudioExports(await import("../audio.js"))` is empty.

B converts protocol values to these calls in one place (`main.js → dispatch(msg)`):
- echo → `bearing = bearing(you, e)` (i.e. `atan2(e.y − you.y, e.x − you.x)`)
- heard → `bearing = h.bearing` (pass through)

### 1.5 Fixtures (commit first, 15 minutes)
`fixtures/` holds example messages used by all parts as test inputs:
- `state.play.json` — typical mid-round state with one echo, one heard ping, a rock and fish in `visible`
- `state.empty.json` — nothing visible, nothing heard
- `state.echoes-burst.json` — 120 terrain echoes in one tick (stress test for audio)
- `heard.torpedo-approach.json` — 20 consecutive `heard` messages of a torpedo closing (pitch rising from 1.0 to 1.43)
- `script.duel.json` — a scripted 60-second timeline `[{at, msg}, …]` for the mock server, including turning in place and reversing
- `full.sample.json` — spectator message
- `result.sample.json` — end-of-round reveal

Regenerate with `npm run fixtures` (deterministic). `script.duel.json` frames are at 10 Hz (the real server sends 30 Hz) and the mock replays them by `at`.

Minimal example:

```json
{"t":"state","you":{"x":200,"y":400,"h":0,"speed":30,"hp":1,"cdPing":0,"cdTorp":4.2},
 "round":{"n":1,"scores":[0,0],"phase":"play","timeLeft":120,"shrink":0,"bounds":{"x0":0,"y0":0,"x1":1200,"y1":800}},
 "visible":[{"id":"r1","kind":"rock","x":250,"y":410,"h":0}],
 "echoes":[{"x":600,"y":380,"strength":0.4,"pitch":1.29}],
 "heard":[{"kind":"ping","bearing":3.14,"strength":0.3,"pitch":0.9}]}
```

### 1.6 Test conventions
- Use Node's built-in runner: `node --test` (no extra dependencies). Test files live in `server/test/` and `client/test/` and end in `.test.js`.
- `npm test` runs everything. Each part also has its own script: `npm run test:a` (`server/test/**/*.test.js`), `test:b` (`client/test/**/b-*.test.js`), `test:c` (`client/test/**/c-*.test.js`), and `test:shared` for the contract. All pass with zero tests, so no part waits on another. Node 22+.
- **Keep logic pure.** Anything that can be a pure function (math, mapping, reducers, projection) must live in a file with no DOM, no `AudioContext`, no sockets, so Node can test it.
- A part is **"ready to integrate"** only when its automated tests pass, its manual checklist is ticked and signed by someone other than its author, and the performance budget is met.

---

# PART A — Server and simulation

**Goal:** a correct, deterministic, authoritative game server that two headless clients can play against, with no browser.

## A.1 Scope
`server/index.js` (static files + ws + rooms), `server/world.js` (seeded mirrored map, raycast), `server/entities.js` (reflector registry: sub, fish; decoys plug in later), `server/sim.js` (tick, subs, fish, torpedoes, pings, echoes, hearing, events queue, rounds, shrink), spectator `full` stream, `tools/headless-client.js`. **No bot.**

## A.2 Testable API (required, so tests don't need sockets or real time)
```js
import { createSim } from "./sim.js";
const sim = createSim({ seed: 1, config });      // no Date.now(), no timers: time only advances via tick()
sim.tick();                                      // advances 1/TICK_HZ seconds
sim.time                                         // seconds elapsed
sim.setInput(i, {turn, thrust});  sim.ping(i);  sim.fire(i);
sim.messagesFor(i)                               // drains and returns the messages for player i since last call
sim.debugPlace({subs:[{x,y,h,speed},{...}], rocks:[], fish:[]})   // deterministic test setup
sim.addReflector({kind, x, y, vx, vy, R, radius, absorbsTorpedo})  // test hook; also the future decoy path
sim.snapshot()                                   // full truth (spectator `full`)
```
`index.js` is a thin wrapper that maps websockets to these calls.

## A.3 Unit tests (`server/test/*.test.js`) — all required
**Movement and controls**
1. `thrust = +1` for 2 s from rest gives speed `min(80, SUB_MAX_SPEED)` = 50; `thrust = 0` afterwards keeps 50 (speed holds).
2. `thrust = −1` from rest reaches `−SUB_MAX_REVERSE` and the sub moves **backwards** along `−(cos h, sin h)`. From +50, `thrust = −1` brakes through 0 into reverse.
3. `turn = ±1` changes `h` at `SUB_TURN_RATE`, including while stationary.
4. Unknown fields in `input` (e.g. old `throttle`) are ignored without crashing; `thrust` values outside {−1,0,1} are clamped.

**Echo timing and strength**
5. Stationary target 200 units away: echo arrives at `t0 + 1.0 s` (±1 tick); strength ≈ `0.9·exp(−0.002·400)` = 0.40 (±0.01).
6. Echo position is the target's position **at the moment the ping hit it**, not at arrival. Target moving at 50 u/s perpendicular, 200 away: the echo is about 25 units from the target's position at echo arrival.
7. **Omnidirectional:** four stationary targets at 200 units ahead, behind, left and right all return echoes at the same delay.
8. Target beyond about 720 units: no echo. Rock R = 0.7: threshold about 660. Fish R = 0.4: about 520.
9. A rock between pinger and target: no echo from the target.
10. A ping reflected from the arena wall returns at `t0 + 2d/C`. Terrain rays cover the full 360°.
11. Terrain: with a rock of known position, at least one echo falls on the rock's near surface at the right delay, and all terrain echoes have `pitch === 1`.
12. A pinger cannot ping again before `PING_COOLDOWN` (second call ignored, `cdPing` reports the remaining time).

**Doppler**
13. Target closing at 50 u/s directly toward the pinger: `pitch ≈ 1.29` (±0.01). Receding: `≈ 0.78`.
14. Perpendicular motion: `pitch ≈ 1.00` (±0.02). Stationary: exactly 1.
15. Pitch is clamped to [0.6, 1.6] for extreme speeds (test-only config with a very fast target).

**Hearing**
16. Enemy at 300 units hears a direct ping at `t0 + 0.75 s` (±1 tick). `bearing` points at the **emission point**, not the pinger's current position.
17. A `heard` ping carries no emission time or exact distance field.
18. Direct-ping `pitch` follows `C / (C − v_s)`: emitter approaching at 50 → ≈ 1.14.

**Fog of war** (important)
19. Over a full simulated minute with random actions from both players, the enemy's position or velocity **never** appears in a message to the other player, except as `echoes`, `visible` inside the light, and `result.truth`. (Walk every message and check numeric fields against a position denylist.)
20. Rocks, fish and the enemy appear in `visible` only inside `VIEW_AMBIENT`, or inside `VIEW_LAMP_RANGE` and ±`VIEW_FOV/2`. An object 50 units directly **behind** is not visible.

**Torpedoes (forward only)**
21. A torpedo fired at heading `h` spawns at the nose and travels along `(cos h, sin h)` at `TORP_SPEED` regardless of the sub's speed (including when reversing), and is removed after `TORP_RANGE`.
22. Turning the sub immediately after firing does **not** change the torpedo's path.
23. A torpedo passing within `TORP_BLAST` of the enemy kills them, the round ends, and the score updates.
24. A point-blank torpedo kills (`TORP_ARM_DIST` is now 0); the launcher is never hurt. With `TORP_ARM_DIST` set back to 30, a close shot is a dud.
25. A rock destroys a torpedo and does not kill the enemy behind it. A fish destroys both without killing the enemy behind it.
26. Torpedo cooldown: `fire` before `TORP_COOLDOWN` is ignored.
27. The enemy receives `heard {kind:"launch"}` after `d/C`, and `heard {kind:"torpedo"}` about every 100 ms while it flies, with pitch rising as it approaches.

**Rounds, world and registry**
28. Map generation: same seed gives the same map. The map is mirrored. Spawns are not inside rocks and are at least 400 units apart.
29. Round flow: `wait (lobby) → countdown → play → over → next`. The match starts only when every connected player is Ready. Best of 3 ends the match and returns everyone to the lobby. A player who leaves sinks after a timeout; with one player left, the match is over.
30. Shrink: after `SHRINK_START` the bounds shrink at the configured rate, a sub outside is pushed back in, rays reflect off the new bounds, and every `state.round.bounds` matches the server's current bounds (full arena before shrinking).
31. Sub vs rock: the sub is pushed out, speed set to 0, and the enemy hears `collision`.
32. Fish: wander, bounce off walls, return echoes with `R = 0.4` and small Doppler.
33. **Extensibility:** `sim.addReflector({kind:"testdecoy", R:0.9, absorbsTorpedo:true, ...})` returns echoes like a sub and absorbs torpedoes, with **no** changes to `sim.js` beyond the registry. (This is the hook for future decoys.)

## A.4 Wire test (headless clients)
`tools/headless-client.js` opens two real websockets against `index.js` and runs a script (no browser). Required check (`npm run test:a:wire`):
- Both receive `state` at ~30 Hz (25–35 Hz over 5 s).
- Player 0 pings a placed stationary target at 200 units, and the echo message arrives **1.0 s ± 0.1 s** later in wall-clock time.
- A message with garbage JSON or an unknown type (including `{t:"decoy"}`) does not crash the server.

## A.5 Performance budget
- One tick with 2 subs, 40 fish, 2 torpedoes and a fresh 180-ray ping stays under **5 ms** (measure 1000 ticks and report p99).
- No memory growth over a 10-minute simulated match (event queue and histories are bounded).

## A.6 Manual checklist
- [ ] Open `/spectate.html` (once B has it) or run `tools/headless-client.js --print-truth` and eyeball: subs spawn apart, map is mirrored.
- [ ] `?debug=1` config changes (sliders) apply without a restart.
- [ ] Killing a client mid-round does not crash the room.

## A.7 Done when
All of A.3 pass, A.4 passes, A.5 is within budget, A.6 is ticked, and `server/README.md` lists the exact command to start the server.

## A.8 Order of work
1. `createSim` skeleton, subs moving forwards and backwards, tests 1–4, 28, 31 (until ~15:45).
2. Ping, echoes, hearing, visible list, tests 5–20 (until ~17:15).
3. Torpedoes, rounds, tests 21–29 (until ~18:30).
4. Evening: fish and registry (32–33), shrink (30), wire test, perf.
5. Sunday: spectator `full` stream with `echoesHeard`, `result.truth` for the reveal, tuning.

---

# PART B — Client, first-person view, HUD, spectator

**Goal:** a playable client that connects, sends input, draws the **first-person window**, the boundary-only **minimap** and HUD from `state` messages, and routes every echo and heard event to audio. **Developed and tested against a mock server**, never needing Part A.

## B.1 Scope
`client/index.html` (full-screen view canvas + HUD overlay + "Click to dive"), `client/net.js` (ws connect/reconnect, send), `client/state.js` (pure reducer), `client/main.js` (input, loop, `dispatch`), `client/view.js` (first-person renderer), `client/lib/view-math.js` (pure projection), `client/lib/refs.js` (pure world-anchored reference points), `client/hud.js`, `client/minimap.js` (global map: boundary + own sub only), `client/reveal.js` (end-of-round top-down), `client/spectate.html/.js`, `client/lib/transform.js` (world↔screen for minimap, reveal and spectator), `client/test/view-test.html`, and `tools/mock-server.js`.

## B.2 Mock server (build first, 45 minutes)
`node tools/mock-server.js --script fixtures/script.duel.json --speed 1` serves `client/` and a websocket that replays the scripted messages with the right timing and logs player inputs. It also accepts `--loop` and `--speed 4`. It also has a `--free` mode that integrates `turn/thrust` locally so the view can be driven by keyboard with scripted rocks and fish around. Part C's test page can reuse it too.

## B.3 First-person view requirements
- Full-screen window, black outside the light. Ambient radius `VIEW_AMBIENT` (30), lamp `VIEW_LAMP_RANGE` (100) over `VIEW_FOV` (±35°).
- Fixed centre crosshair = torpedo line.
- **Reference points so turning and speed are visible on an otherwise black screen** (all world-anchored, cosmetic, seeded on the client, carrying no game information):
  - **Marine snow:** ~150 particles in world coordinates around the sub, respawned at the far edge as it moves. They slide sideways when turning, stream toward you when moving forwards and away when reversing.
  - **Seabed:** dim floor below a horizon line, with ridges/ripples anchored at fixed world bearings (every 15°) and distances, so they sweep sideways on turns and scroll with speed.
  - **Heading tape:** ticks every 10° with labels every 45° (N/E/S/W) along the top of the frame, scrolling with `h`.
- Shapes: sub (dark ellipse + tower + dim cabin light), fish (bright-edged ellipses), rock/wreck (jagged polygons seeded by id), torpedo (thin cylinder, dull red tail), decoy (reserved placeholder buoy).
- **No blips, no bearing markers** during play. Echoes are never drawn.

**Global map (minimap):** a corner inset drawing the arena boundary (original edge faint, current `round.bounds` bright), your own sub as a heading triangle, and a quick flash at each of **your** echo points as it arrives (fades within 1.2 s). Its render function takes `(you, bounds, flashes)` and nothing else. No rocks, fish, enemy, torpedoes or ping rings.

## B.4 Pure functions (tested in Node, no DOM)
- `state.js`: `applyMessage(state, msg) → {state, audioCalls}` handles `state` (updates `you`, `round`, `visible`; turns every `echoes`/`heard` entry into an audio call list; does **not** keep echoes), and `result`.
- `view-math.js`: `project(item, you, cfg) → {visible, screenX, size, alpha}` (`screenX` in [0..1] across the window).
- `refs.js`: `snowField(seed, n)`, `updateSnow(field, you, radius)` (respawn far particles), `headingTicks(h, fov, stepDeg) → [{screenX, label?}]`, `seabedLines(you, cfg) → [{screenX, y, alpha}]`.
- `lib/transform.js`: `worldToScreen(p, canvasSize, arena)` and `screenToWorld` (reveal and spectator only).
- `inputFromKeys(keysDown) → {turn, thrust}`.
- `hud.js`: `cooldownFraction(remaining, total)`, `speedGauge(speed, cfg) → [−1..1]`.
- `minimap.js`: `minimapShapes(you, bounds, arena, size) → [{type:"rect"|"sub", ...}]` (pure; the canvas code only draws this list).

## B.5 Unit tests (`client/test/b-*.test.js`) — all required
**State and dispatch**
1. Reducer: `fixtures/state.play.json` updates `you` and `visible`, produces exactly one `playEcho` and one `playEnemyPing` call, and stores **no** echo/blip list in state.
2. `dispatch` conversion (the B→C boundary): `you = {x:100,y:100,h:0}`, echo at `(200,100)` → `playEcho` with `bearing ≈ 0`; echo at `(100,200)` → `bearing ≈ +π/2`. A `heard` with `bearing = π` is passed through as `π`. Use a fake audio module (spy).
3. `setHeading` is called every frame with `you.h`.
4. Phase handling: `round.phase` changes drive the correct overlay (`wait`, `countdown 3`, `over` → reveal shown; next `countdown` → reveal hidden).

**Input**
5. `inputFromKeys`: A/D and ←/→ give turn −1/+1, both gives 0. W/↑ gives thrust +1, S/↓ gives −1, both or neither gives 0. No other keys produce messages except Space → `ping` and F → `fire`.
6. Input sender: sends only on change plus a 10 Hz heartbeat (count messages over a simulated 5 s of unchanged input: 49–51).

**View projection**
7. `project`: item dead ahead at 50 units → `screenX ≈ 0.5`, visible. Item behind beyond ambient radius → not visible. Inside the ambient radius, visible at any angle (clamped to the edge).
8. `size` decreases monotonically with distance. `alpha` is 1 at 0 and 0 at lamp range and beyond.
9. Item at `rel = +20°` → `screenX > 0.5`; at `−20°` → `< 0.5` (right is right).
10. Items outside the cone and beyond ambient radius are skipped.

**Reference points**
11. `headingTicks`: for `h = 0`, the "E" label is at `screenX = 0.5` (heading 0 = +x = east); turning right by 10° moves every tick **left** by `10°/FOV` of the width.
12. Snow: turning in place right moves the projected `screenX` of every visible particle **left**; moving forwards decreases their distance; reversing increases it. `updateSnow` keeps the particle count constant and all particles within the radius.
13. Seabed lines are anchored in the world: the same `(you)` gives the same lines, and turning shifts them by the same amount as `headingTicks`.
14. Reference generators take no game input other than `you` (pass a state with an enemy in it and check the output is identical without it).

**Minimap**
15. `minimapShapes` returns exactly the outer edge, the current bounds and one `sub` shape, and nothing else, for any input.
16. Own sub at the arena centre with `h = 0` → triangle at the inset centre pointing right; at `(0,0)` → top-left corner. Shrinking `bounds` shrink the inner rectangle proportionally.
17. Leak check: calling the minimap code path with a full `state` containing `visible`, `echoes` and `heard` produces output identical to calling it with only `you` and `bounds`.

**HUD, reveal, spectator**
18. `cooldownFraction` clamped to [0,1]; `speedGauge` maps `−SUB_MAX_REVERSE..SUB_MAX_SPEED` onto `−1..1` with 0 at rest.
19. `worldToScreen` and `screenToWorld` are inverses, arena corners map to canvas corners, aspect ratio preserved.
20. Spectator line: given `echoesHeard` and true positions, `echoLine(player)` returns a segment from the echo point to the true point and an age label (`"2.4s"`).

## B.6 Visual and behaviour checks (manual, against the mock server)
- [ ] Screen is black except the lit area, snow, seabed, heading tape and the minimap. No blips, no markers.
- [ ] Minimap shows only the boundary and your sub; the triangle moves and turns with you, and the inner edge shrinks after `SHRINK_START`. Nothing appears on it when you ping, get pinged, or a torpedo passes.
- [ ] Turning in place with nothing lit is still obvious (snow, seabed and tape slide). Speeding up and reversing are obvious from the snow.
- [ ] Rocks and fish appear only when inside the lamp cone or ambient glow, on the correct side, and stay stable between frames.
- [ ] Crosshair matches where a torpedo goes (check with `--free` mode and a scripted rock).
- [ ] Cooldown bars drain and refill, speed gauge shows reverse.
- [ ] Round states: waiting, countdown, end-of-round reveal (top-down truth), reveal disappears on the next round.
- [ ] Spectator page shows both subs, rings, echo-to-truth dotted lines.
- [ ] Reconnect: killing and restarting the mock server reconnects within 3 s without a page reload.
- [ ] Works at 1280×720 and 1920×1080.

## B.7 Performance budget
- 60 fps with 40 visible items, 150 snow particles, seabed and HUD on a mid laptop (view under 6 ms/frame).
- No memory growth over a 10-minute loop of `script.duel.json`.

## B.8 Done when
B.5 passes, B.6 is ticked and signed by someone else, B.7 is within budget, and the page works end to end with `tools/mock-server.js` for the whole duel script.

## B.9 Order of work
1. Mock server and fixtures (until ~15:30), then `net.js`, input, view canvas with heading tape and snow so movement is visible, minimap (M1).
2. `project`, placeholder shapes, crosshair, `dispatch` to a stub audio, HUD, tests 1–12 (until ~18:30).
3. Evening: round overlays, reveal, reconnect, wire `dispatch` to C's real audio when it lands.
4. Sunday: seabed, shape and atmosphere polish, spectator, tests 13–20, tutorial text.

---

# PART C — Spatial audio

**Goal:** the main sense. The minimap shows only the boundary and yourself, so players must be able to find the enemy, tell it from fish and rocks, and judge its motion **by ear alone**. Developed on a standalone test page with fake events, never needing A or B.

## C.1 Scope
`client/audio.js`, `client/lib/audio-map.js` (pure parameter mapping), and the manual harness page `client/test/audio-test.html`.

## C.2 Design requirements (from PLAN.md section 6.4)
- **Direction = panning**, **distance = volume + delay** for echoes (delay comes from the server), volume only for enemy pings.
- **World-anchored:** sources are placed by absolute bearing, `pos = (cos b, 0, sin b) × k`; `setHeading(h)` sets the listener forward to `(cos h, 0, sin h)`, up `(0,1,0)`. A sound still ringing moves across the ears as the player turns. `PannerNode` with HRTF.
- Pitch = **Doppler only**: `freq = BASE_PITCH × pitch`. Terrain gives exactly the base pitch.
- Echo: darker (low-pass `800 + strength·3000` Hz), reverb wet, 0.6 s decay.
- Enemy ping: bright, dry (no reverb), sharp, 0.25 s, high-pass around 400 Hz.
- Torpedo: one persistent oscillator per torpedo that follows each `updateTorpedo` (frequency, gain and bearing) and fades out 300 ms after the last one.
- **Voice limiting:** a ping's terrain echoes arrive as a stream, up to 120 in a burst. Per 100 ms window play at most 3 of the strongest, and at most 12 voices overall. A strong (likely sub) echo is never dropped.
- No visual fallback exists, so this part's blind test is the acceptance test for the whole game's readability.

## C.3 Pure functions (tested in Node)
```js
// lib/audio-map.js
sourcePos(bearing, k)                          → {x, y:0, z}
listenerOrientation(h)                         → {forward:{x,y,z}, up:{x,y,z}}
listenerFrame(bearing, h)                      → {right, front}     // where the sound is relative to the ears
echoParams({bearing, strength, pitch}, cfg)      → {gain, cutoffHz, freqHz, pos, reverbWet, decayS}
enemyPingParams({bearing, strength, pitch}, cfg) → {gain, highpassHz, freqHz, pos, reverbWet:0, decayS}
torpedoParams({bearing, strength, pitch}, cfg)   → {gain, freqHz, pos}
selectVoices(events, windowMs, maxPerWindow, maxTotal) → events to actually play
```

## C.4 Unit tests (`client/test/c-*.test.js`) — all required
**Panning and orientation**
1. `listenerFrame(bearing = h, h)` → in front (`front > 0, right ≈ 0`) for several `h`. `bearing = h + π/2` → to the right (`right > 0`). `h − π/2` → left. `h + π` → behind (`front < 0`).
2. World-anchoring: a fixed source at bearing 0 is in front for `h = 0`, on the **left** for `h = +π/2` (player turned right), and behind for `h = π`.
3. `sourcePos` and `listenerOrientation` agree with `listenerFrame` (dot products of `pos` with forward and with the derived right vector `forward × up` give the same signs).

**Parameter mapping**
4. `echoParams`: gain monotonic non-decreasing in `strength`, 0 at 0, never above 1. Cutoff at strength 0.05 ≈ 950 Hz, at 1.0 ≈ 3800 Hz.
5. `freqHz = 880 × pitch`: pitch 1.29 → ≈ 1135 Hz, 1.0 → exactly 880. Out-of-range pitch is clamped to [0.6, 1.6].
6. `enemyPingParams` has `reverbWet === 0` and `highpassHz > 0`, while `echoParams` has `reverbWet > 0`. They differ in at least three parameters (reverb, filter type, envelope length).
7. `torpedoParams`: for `heard.torpedo-approach.json`, `freqHz` rises monotonically to about `300 × 1.43`, and gain rises with strength.

**Voice limiting**
8. `selectVoices`: 120 echoes in one 100 ms window → at most 3, the three strongest. Echoes spread over 2 s never exceed `maxTotal` active. Order and timing of kept events are preserved. A single strong echo is never dropped.

## C.5 Standalone test page (manual, no server needed)
**`audio-test.html`** — "Click to dive" button, then:
- Buttons: fire an echo (sliders for bearing, strength, pitch), an enemy ping (same sliders), a torpedo approach (plays the fixture sequence), launch, collision, a **burst of 120 echoes** (voice limiter test).
- A heading slider and A/D keys that call `setHeading` live, to check sounds stay anchored while turning.
- **Blind test mode** (the real acceptance test), screen hidden, headphones on. The page plays random sounds from a hidden set and the tester answers:
  - *Enemy ping or echo?* (20 trials)
  - *Approaching, receding or still?* (20 trials, echoes with pitch 1.29 vs 0.78 vs 1.0)
  - *Ahead, behind, left or right?* (20 trials)
  - *Find it:* a repeating echo at a hidden bearing; the tester turns with A/D until it is dead ahead and presses Space. Score = angular error (20 trials).
  - *Near or far?* (20 trials, strength 0.4 vs 0.08)
- Results are printed at the end.

## C.6 Manual checklist
- [ ] Blind test, **someone who didn't write it**, with headphones: enemy ping vs echo ≥ **18/20**, approaching/receding/still ≥ **16/20**, ahead/behind/left/right ≥ **17/20**, near/far ≥ **17/20**, "find it" median error ≤ **20°**. If it misses, change the timbre, the clamp or the panning before moving on.
- [ ] The 120-echo burst sounds like a sweep, not a wall of noise; no clicks, pops or clipping.
- [ ] Reverb tail on echoes is audible and none on enemy pings.
- [ ] Turning while an echo rings moves it smoothly across the ears, with no zipper noise.
- [ ] Torpedo whine rises smoothly, falls after "passing", fades 300 ms after the last update.
- [ ] Audio does nothing (no errors) before the "Click to dive" click, and `setMuted` silences everything instantly.
- [ ] Works in Chrome and one other browser (Firefox or Safari), whichever the team will demo on.

## C.7 Performance budget
- No more than 12 simultaneous voices, CPU stays low (no sustained glitches on a mid laptop with headphones).
- `setHeading` every frame costs under 0.2 ms.
- Reverb impulse generated in under 100 ms at startup.

## C.8 Done when
C.4 passes, C.5 blind-test scores are met by an outside tester, C.6 is ticked, and B can call every function in section 1.4 without changes.

## C.9 Order of work
1. `audio.js` skeleton, click-to-start, one panned tone, `setHeading`, `audio-map.js` with tests 1–3 (until ~16:00).
2. Echo and enemy-ping voices, tests 4–6, test page with the heading slider (until ~18:30).
3. Evening: voice limiter (test 8), torpedo whine (test 7), launch and collision, blind test mode, tune until it passes.
4. Sunday: cross-browser check, final tuning with real game sessions.

---

# Integration

Start once **each part is "ready to integrate"** (all its tests green and its manual checklist ticked). Integrate in this order, one pair at a time.

## I.1 Integration order
1. **A + B** (view and HUD, audio stubbed).
2. **B + C** (A not needed: use B's mock server and C's real audio).
3. **All three together.**

## I.2 Integration tests
| # | Test | Pass condition |
|---|---|---|
| I1 | Two real browsers join one room against the real server | Both steer forwards and backwards, turning is visible from the reference points, nobody sees the other outside the light |
| I2 | Place a stationary enemy 200 units away (debug placement), then ping | An echo is **heard** 1.0 s ± 0.15 s after the ping, and nothing is drawn on either screen |
| I3 | Enemy placed to the right of the pinger | Echo pans **right**; after turning right 90° and pinging again it is dead ahead |
| I4 | Enemy pings while the other player is stationary | The dry bright ping comes from the emission point's direction, no reverb |
| I5 | Torpedo fired toward a player | Rising whine from the right direction, pitch falls as it passes |
| I6 | Torpedo aim | A torpedo fired with a rock under the crosshair hits that rock |
| I7a | Minimap | Your triangle on the minimap matches your true position and heading on the spectator view; the minimap shows nothing else during a full round |
| I7 | View vs truth | An object visible at left/right in the window is at the matching side on the dev god view |
| I8 | Full match | Best of 3 completes, reveal shows true positions, spectator matches, score updates, then everyone is back in the lobby |
| I9 | Fog of war (end to end) | With devtools open, the enemy's position never appears in any received message except echoes, `visible` inside the light, and `result.truth` |
| I10 | Soak | 10 minutes, two clients and a spectator, server p99 tick under 5 ms, no client memory growth, no crashes |
| I11 | Venue network | Everything above works over the phone hotspot, not just localhost |

## I.3 Rules for the integration phase
- Bugs found in integration are filed as `[A]`, `[B]` or `[C]` in `ISSUES.md` and fixed **by the part's owner** with a regression test added to that part's suite first.
- Contract changes during integration need all three owners and a fixture update in the same commit.
- Nobody commits a change to another part's folder without telling its owner.

## I.4 Schedule
| When | Milestone |
|---|---|
| Sat 15:15 | Contract and fixtures committed, all three parts have started |
| Sat 18:30 | A: tests 1–27 pass. B: tests 1–12 pass against the mock. C: tests 1–6 pass. **First integration: I1–I3** |
| Sat evening | I4–I6, tuning |
| Sun 10:00–12:00 | I7–I9, spectator, reveal |
| **Sun 12:30** | **Feature freeze.** Only bug fixes after this. I10 and I11 run now |
| Sun 14:30 | Submission |
