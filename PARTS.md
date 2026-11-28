# SONAR — Three parallel parts

`PLAN.md` describes the whole game. This file splits the work into **three parts that can be built and tested separately**, joined only by a frozen contract. Nobody needs another part to be finished before they can start or test.

```
        ┌──────────────────────┐
        │  PART A: Server/Sim  │   world, physics, echoes, torpedoes, rounds, bot
        └──────────┬───────────┘
                   │  WebSocket protocol (frozen contract, section 1)
        ┌──────────┴───────────┐
        │ PART B: Map client   │   networking, input, state, sonar map, HUD, spectator
        └──────────┬───────────┘
                   │  module APIs (frozen contract, section 1.3)
        ┌──────────┴───────────┐
        │ PART C: Audio +      │   spatial audio, Doppler, porthole view
        │         Porthole     │
        └──────────────────────┘
```

| Part | Owner | Folder(s) | Runs without the others using |
|---|---|---|---|
| **A** Server and simulation | _name_ | `server/`, `tools/headless-client.js` | Headless test clients (no browser) |
| **B** Map client, networking, HUD | _name_ | `client/main.js`, `client/net.js`, `client/state.js`, `client/map.js`, `client/hud.js`, `client/spectate.*`, `client/lib/` (B files), `tools/mock-server.js` | A mock server replaying fixtures |
| **C** Audio and porthole | _name_ | `client/audio.js`, `client/porthole.js`, `client/lib/audio-map.js`, `client/lib/porthole-math.js`, `client/test/*.html` | Standalone test pages with fake events |

**Shared (touch only by agreement):** `shared/config.js`, `shared/math.js`, `fixtures/`, and this contract.

---

## 1. The contract (freeze in the first 20 minutes)

Everyone reads this section, and nothing in it changes without all three owners agreeing. Adding optional fields is fine. Renaming or removing is not.

### 1.1 Coordinate and angle conventions
- `x` right, `y` down. Heading `h` in radians, forward vector `(cos h, sin h)`.
- Absolute bearing = `atan2(dy, dx)`. Relative angle `rel = wrap(bearing − h)` into [−π, π]. **Positive `rel` means to the right** of the sub, 0 means dead ahead.
- `shared/math.js` exports `wrapAngle(a)`, `relAngle(dx, dy, h)`, `dist(a, b)`, so nobody re-implements these.

### 1.2 WebSocket protocol
Connection: `ws://HOST:PORT/?room=ID&role=player|spectator[&bot=1]`.

```
client → server
  {t:"input", turn:-1|0|1, throttle:0..1}
  {t:"ping"} | {t:"fire"} | {t:"decoy"}

server → player, 30 Hz
  {t:"state",
     you:{x,y,h,speed,hp,cdPing,cdTorp,decoys},          // cd* = seconds remaining
     round:{n,scores:[a,b],phase:"wait|countdown|play|over",timeLeft,shrink},
     visible:[{id,kind:"sub|decoy|fish|rock|wreck|torpedo",x,y,h}],
     echoes:[{x,y,strength,pitch}],                      // echoes of YOUR ping arriving this tick
     heard:[{kind:"ping|torpedo|launch|collision",bearing,strength,pitch}] }
  {t:"result", winner, truth:{subs:[...], torpedoes:[...]}}

server → spectator, 30 Hz
  {t:"full", subs:[{x,y,h}], torpedoes:[...], decoys:[...], fish:[...], rocks:[...],
     rings:[{x,y,t0,owner}], beliefs:[{player,x,y,age}], round:{...}}
```

Rules:
- `echoes` and `heard` contain only things that **arrive on this tick**. The server does the delay, and clients never schedule or time-shift.
- `echoes` never include a kind. `heard.bearing` is **absolute** (client subtracts its heading).
- `pitch` is a frequency ratio (1.0 = unchanged), already clamped to [0.6, 1.6].
- The enemy's position is **never** sent except through `echoes`, `visible`, and (after a round) `result.truth`.

### 1.3 Client module APIs (B ↔ C)
B calls C. C never touches the network or the game state, it only receives plain values.

```js
// client/audio.js  (Part C)
export async function initAudio()                  // call from a user click
export function setMuted(bool)
export function playOwnPing()
export function playEcho({rel, strength, pitch})          // rel from relAngle()
export function playEnemyPing({rel, strength, pitch})
export function updateTorpedo({rel, strength, pitch})     // called repeatedly while heard
export function playLaunch({rel, strength})
export function playCollision({rel, strength})

// client/porthole.js  (Part C)
export function createPorthole(canvas)             // returns { render(you, visible, dtSeconds) }
//   you:     {x, y, h}
//   visible: [{id, kind, x, y, h}]                // exactly as in the state message
```

B converts protocol values to these calls in one place (`main.js → dispatch(msg)`):
- echo → `rel = relAngle(e.x − you.x, e.y − you.y, you.h)`
- heard → `rel = wrapAngle(h.bearing − you.h)`

### 1.4 Fixtures (commit first, 15 minutes)
`fixtures/` holds example messages used by all parts as test inputs:
- `state.play.json` — typical mid-round state with one echo and one heard ping
- `state.empty.json` — nothing visible, nothing heard
- `state.echoes-burst.json` — 120 terrain echoes in one tick (stress test for audio and map)
- `heard.torpedo-approach.json` — 20 consecutive `heard` messages of a torpedo closing (pitch rising from 1.0 to 1.43)
- `script.duel.json` — a scripted 60-second timeline `[{at, msg}, …]` for the mock server
- `full.sample.json` — spectator message

Minimal examples:

```json
{"t":"state","you":{"x":200,"y":400,"h":0,"speed":30,"hp":1,"cdPing":0,"cdTorp":4.2,"decoys":2},
 "round":{"n":1,"scores":[0,0],"phase":"play","timeLeft":120,"shrink":0},
 "visible":[{"id":"r1","kind":"rock","x":250,"y":410,"h":0}],
 "echoes":[{"x":600,"y":380,"strength":0.4,"pitch":1.29}],
 "heard":[{"kind":"ping","bearing":3.14,"strength":0.3,"pitch":0.9}]}
```

### 1.5 Test conventions
- Use Node's built-in runner: `node --test` (no extra dependencies). Test files live in `server/test/` and `client/test/` and end in `.test.js`.
- `npm test` runs everything. Each part also has its own script: `npm run test:a`, `test:b`, `test:c`.
- **Keep logic pure.** Anything that can be a pure function (math, mapping, reducers) must live in a file with no DOM, no `AudioContext`, no sockets, so Node can test it.
- A part is **"ready to integrate"** only when its automated tests pass, its manual checklist is ticked and signed by someone other than its author, and the performance budget is met.

---

# PART A — Server and simulation

**Goal:** a correct, deterministic, authoritative game server that two headless clients can play against, with no browser.

## A.1 Scope
`server/index.js` (static files + ws + rooms), `server/world.js` (seeded mirrored map, raycast), `server/sim.js` (tick, subs, fish, decoys, torpedoes, pings, echoes, hearing, events queue, rounds, shrink), `server/bot.js` (last, optional), spectator `full` stream, `tools/headless-client.js`.

## A.2 Testable API (required, so tests don't need sockets or real time)
```js
import { createSim } from "./sim.js";
const sim = createSim({ seed: 1, config });      // no Date.now(), no timers: time only advances via tick()
sim.tick();                                      // advances 1/TICK_HZ seconds
sim.time                                         // seconds elapsed
sim.setInput(i, {turn, throttle});  sim.ping(i);  sim.fire(i);  sim.decoy(i);
sim.messagesFor(i)                               // drains and returns the messages for player i since last call
sim.debugPlace({subs:[{x,y,h,speed},{...}], rocks:[], fish:[], decoys:[]})   // deterministic test setup
sim.snapshot()                                   // full truth (spectator `full`)
```
`index.js` is a thin wrapper that maps websockets to these calls.

## A.3 Unit tests (`server/test/*.test.js`) — all required
**Echo timing and strength**
1. Stationary target 200 units away: echo arrives at `t0 + 1.0 s` (±1 tick) at the pinger's tick-stream; strength ≈ `0.9·exp(−0.002·400)` = 0.40 (±0.01).
2. Echo position is the target's position **at the moment the ping hit it**, not at arrival. Target moving at 50 u/s perpendicular, 200 away: the echo is about 25 units (50 × 0.5 s) away from the target's position at echo arrival.
3. Target beyond about 720 units: no echo (below `ECHO_THRESHOLD`). Rock R = 0.7: threshold about 660. Fish R = 0.4: about 520.
4. A rock between pinger and target: no echo from the target.
5. A ping reflected from the arena wall returns at `t0 + 2d/C`.
6. Terrain: with a rock of known position, at least one echo falls on the rock's near surface at the right delay, and all terrain echoes have `pitch === 1`.
7. A pinger cannot ping again before `PING_COOLDOWN` (second call ignored, `cdPing` reports the remaining time).

**Doppler**
8. Target closing at 50 u/s directly toward the pinger: `pitch ≈ 1.29` (±0.01). Receding: `≈ 0.78`.
9. Perpendicular motion: `pitch ≈ 1.00` (±0.02). Stationary: exactly 1.
10. Pitch is clamped to [0.6, 1.6] for extreme speeds (use a test-only config with a very fast target).

**Hearing**
11. Enemy at 300 units hears a direct ping at `t0 + 0.75 s` (±1 tick). `bearing` points at the **emission point**, not the pinger's current position (move the pinger away after pinging, and re-check).
12. A `heard` ping carries no emission time or exact distance field.
13. Direct-ping `pitch` follows `C / (C − v_s)`: emitter approaching at 50 → ≈ 1.14.

**Fog of war** (important, add a test for it)
14. Over a full simulated minute with random actions from both players, the enemy's position or velocity **never** appears in a message to the other player, except as `echoes`, `visible` within the porthole radius, and `result.truth`. (Walk every message and check numeric fields against a position denylist.)
15. Rocks appear in `visible` only inside the porthole light radius and field of view.

**Torpedoes**
16. Torpedo travels `TORP_SPEED` per second and is removed after `TORP_RANGE`.
17. A torpedo passing within `TORP_BLAST` of the enemy kills them, the round ends, and the score updates.
18. A torpedo detonating within `TORP_ARM_DIST` of its launcher does not kill anyone.
19. A rock destroys a torpedo and does not kill the enemy behind it. A decoy or fish destroys both without killing the enemy behind it.
20. Torpedo cooldown: `fire` before `TORP_COOLDOWN` is ignored.
21. The enemy receives `heard {kind:"launch"}` after `d/C`, and `heard {kind:"torpedo"}` about every 100 ms while it flies, with pitch rising as it approaches.

**Rounds and world**
22. Map generation: same seed gives the same map. The map is mirrored (every rock has a mirror rock). Spawn positions are not inside rocks and are at least 400 units apart.
23. Round flow: `wait → countdown → play → over → next`. Best of 3 ends the match. A disconnected player forfeits after a timeout.
24. Shrink: after `SHRINK_START` the arena bounds shrink at the configured rate, and a sub outside the bounds is pushed back in. Rays reflect off the new bounds.
25. Sub vs rock: the sub is pushed out, speed set to 0, and the enemy hears `collision`.
26. Decoy: drifts, expires after `DECOY_LIFE`, max `DECOY_CHARGES` per round, returns echoes like a sub (`R = 0.9`) but with small Doppler.

## A.4 Wire test (headless clients)
`tools/headless-client.js` opens two real websockets against `index.js` and runs a script (no browser). Required check (`npm run test:a:wire`):
- Both receive `state` at ~30 Hz (25–35 Hz over 5 s).
- Player 0 pings a placed stationary target at 200 units, and the echo message arrives **1.0 s ± 0.1 s** later in wall-clock time.
- A message with garbage JSON or an unknown type does not crash the server.

## A.5 Performance budget
- One tick with 2 subs, 40 fish, 2 decoys, 2 torpedoes and a fresh 180-ray ping stays under **5 ms** (measure 1000 ticks and report p99).
- No memory growth over a 10-minute simulated match (event queue and histories are bounded).

## A.6 Manual checklist
- [ ] Open `/spectate.html` (once B has it) or run `tools/headless-client.js --print-truth` and eyeball: subs spawn apart, map is mirrored.
- [ ] `?debug=1` config changes (sliders) apply without a restart.
- [ ] Killing a client mid-round does not crash the room.

## A.7 Done when
All of A.3 pass, A.4 passes, A.5 is within budget, A.6 is ticked, and `server/README.md` lists the exact command to start the server.

## A.8 Order of work
1. `createSim` skeleton, subs moving, tests 22 and 25 (until ~15:45).
2. Ping, echoes, hearing, tests 1–15 (until ~17:15).
3. Torpedoes, rounds, tests 16–24 (until ~18:30).
4. Evening: tests 25–26, wire test, perf, fish and decoys polish.
5. Sunday: bot (`bot.js`, uses the same `setInput/ping/fire` API), shrink tuning, spectator `full` stream.

---

# PART B — Map client, networking, HUD, spectator

**Goal:** a playable client that connects, sends input, and draws the sonar map and HUD from `state` messages, **developed and tested against a mock server**, never needing Part A.

## B.1 Scope
`client/index.html` layout, `client/net.js` (ws connect/reconnect, send), `client/state.js` (pure reducer), `client/main.js` (input, loop, `dispatch`), `client/map.js` (canvas renderer), `client/hud.js`, `client/spectate.html/.js`, `client/lib/transform.js`, and `tools/mock-server.js`.

## B.2 Mock server (build first, 45 minutes)
`node tools/mock-server.js --script fixtures/script.duel.json --speed 1` serves `client/` and a websocket that replays the scripted messages with the right timing and echoes player inputs into a log. It also accepts `--loop` and `--speed 4`. Part C's test pages can reuse it too.

## B.3 Pure functions (tested in Node, no DOM)
- `state.js`: `applyMessage(state, msg, nowMs) → state` handles `state` (updates `you`, `round`, `visible`; echoes become **blips** `{x,y,strength,born:nowMs}`; `heard` becomes **markers** `{angle,strength,kind,born}`), `result`, and own pings (client-side ring `{x,y,t0}`).
- `lib/transform.js`: `worldToScreen(p, canvasSize, arena)` and `screenToWorld`.
- `fade(born, nowMs, fadeMs)` → alpha in [0,1].
- `ageLabel(born, nowMs)` → `"2.4s"`.
- `inputFromKeys(keysDown)` → `{turn, throttle}` (throttle steps with W/S and stays sticky).
- `hud.js`: `cooldownFraction(remaining, total)`.

## B.4 Unit tests (`client/test/b-*.test.js`) — all required
1. Reducer: `fixtures/state.play.json` produces one blip at `(600,380)` with `strength 0.4` and one marker with the right absolute angle.
2. Reducer: blips older than `ECHO_FADE` are pruned (`prune(state, now)`), and the list never exceeds a cap (e.g. 600), even with `state.echoes-burst.json` applied 20 times.
3. `fade`: 1 at born, 0 at `ECHO_FADE`, monotonic non-increasing, clamped.
4. `ageLabel`: 0 → `"0.0s"`, 2400 ms → `"2.4s"`.
5. `worldToScreen` and `screenToWorld` are inverses for random points, arena corners map to canvas corners, aspect ratio is preserved (no stretching).
6. `inputFromKeys`: A/D and arrows give turn −1/+1, both gives 0, W/S step throttle by 0.25 clamped to [0,1].
7. Input sender: sends only on change plus a 10 Hz heartbeat (count messages over a simulated 5 s of unchanged input: 49–51).
8. Own ping creates a client ring with `t0`, and ring radius at time `t` equals `C × (t − t0)` (uses `config.C`).
9. `dispatch` conversion (the B→C boundary): for a state with `you = {x:100,y:100,h:0}` and an echo at `(200,100)`, `playEcho` is called with `rel ≈ 0`. An echo at `(100,200)` gives `rel ≈ +π/2` (to the right). A `heard` with `bearing = π` gives `rel ≈ ±π`. Use a fake audio module (spy) in the test.
10. Spectator belief line: given `beliefs` and true positions, `beliefLine(player)` returns a segment from the belief point to the true point and an age label.
11. Phase handling: `round.phase` changes drive the correct overlay text (`wait`, `countdown 3`, `over`) and clear blips on a new round.

## B.5 Visual and behaviour checks (manual, against the mock server)
- [ ] Screen is black except your own sub, your own ring and fading blips.
- [ ] Blip fades smoothly over `ECHO_FADE`, age label counts up.
- [ ] Own ring expands at `C` units per second (time it against the grid: crossing 400 units takes 1 s).
- [ ] Red heard markers point the right way (use `heard` with bearings 0, π/2, π, −π/2 and see them at right/down/left/up on the map for a sub with `h = 0`).
- [ ] Green edge tick shows the echo direction.
- [ ] Cooldown bars drain and refill, decoy count updates.
- [ ] Round states: waiting, countdown, game over reveal with true positions.
- [ ] Spectator page shows both subs, rings, belief-to-truth dotted lines.
- [ ] Reconnect: killing and restarting the mock server reconnects within 3 s without a page reload.
- [ ] Works at 1280×720 and on a projector resolution (1920×1080), and the layout does not overlap the porthole inset.

## B.6 Performance budget
- 60 fps with 300 blips, 3 rings and the HUD on a mid laptop (Chrome performance panel: frame time under 12 ms). Use `state.echoes-burst.json` on a loop to verify.
- No memory growth over a 10-minute loop of `script.duel.json`.

## B.7 Done when
B.4 passes, B.5 is ticked and signed by someone else, B.6 is within budget, and the page works end to end with `tools/mock-server.js` for the whole duel script.

## B.8 Order of work
1. Mock server and fixtures (until ~15:30), then `net.js`, input, drawing your own sub moving (M1).
2. Blips, rings, markers, HUD, tests 1–9 (until ~18:30).
3. Evening: spectator, round overlays, reconnect, `dispatch` wiring to C's real audio when it lands.
4. Sunday: layout polish, tutorial text, projector layout.

---

# PART C — Audio and porthole

**Goal:** the senses. Spatial audio that lets you tell enemy pings from echoes and approaching from receding, plus the dark porthole, **developed on standalone test pages with fake events**, never needing A or B.

## C.1 Scope
`client/audio.js`, `client/lib/audio-map.js` (pure parameter mapping), `client/porthole.js`, `client/lib/porthole-math.js` (pure projection), and manual harness pages `client/test/audio-test.html` and `client/test/porthole-test.html`.

## C.2 Design requirements (from PLAN.md section 6)
- Distance = **volume + delay** for echoes (delay comes from the server) and volume only for enemy pings.
- Pitch = **Doppler only**: `freq = BASE_PITCH × pitch`. Terrain gives exactly the base pitch.
- Echo: darker (low-pass cutoff `800 + strength·3000` Hz), reverb wet, 0.6 s decay.
- Enemy ping: bright, dry (no reverb), sharp, 0.25 s, high-pass around 400 Hz.
- Torpedo: a persistent oscillator that follows each `updateTorpedo` message and fades out 300 ms after the last one.
- **Voice limiting:** a ping's terrain echoes arrive as a stream, up to 120 in a burst. Audio must not play them all. Per 100 ms window play at most 3 of the strongest, and at most 12 voices overall.
- Panning uses `PannerNode` (HRTF): `pos = (sin rel, 0, −cos rel) × k` with a fixed `k`, listener fixed at the origin facing −z.
- Porthole: circular window, black outside light. Ambient light radius 30, forward lamp cone 100 units and ±35°. Decoys blink amber, subs are dark silhouettes, rocks are jagged polygons, plus marine snow.

## C.3 Pure functions (tested in Node)
```js
// lib/audio-map.js
echoParams({rel, strength, pitch}, cfg)      → {gain, cutoffHz, freqHz, pan:{x,y,z}, reverbWet}
enemyPingParams({rel, strength, pitch}, cfg) → {gain, highpassHz, freqHz, pan, reverbWet:0}
torpedoParams({rel, strength, pitch}, cfg)   → {gain, freqHz, pan}
selectVoices(events, windowMs, maxPerWindow, maxTotal) → events to actually play

// lib/porthole-math.js
project(item, you, cfg) → {visible, screenX, size, alpha}   // screenX in [0..1] across the window
```

## C.4 Unit tests (`client/test/c-*.test.js`) — all required
**Audio mapping**
1. `echoParams`: gain is monotonic non-decreasing in `strength`, 0 at strength 0, never above 1. Cutoff at strength 0.05 ≈ 950 Hz, at 1.0 ≈ 3800 Hz.
2. `freqHz = 880 × pitch` for pitch 1.29 gives about 1135 Hz. For pitch 1.0 exactly 880. Clamps to the `[0.6, 1.6]` range if given out-of-range input.
3. Pan: `rel = 0` → `x≈0, z<0` (in front). `rel = +π/2` → `x>0, z≈0` (right). `rel = −π/2` → `x<0`. `rel = π` → `z>0` (behind).
4. `enemyPingParams` has `reverbWet === 0` and `highpassHz > 0`, while `echoParams` has `reverbWet > 0`. They must differ in at least three parameters (reverb, filter type, envelope length), so they cannot sound alike.
5. `torpedoParams`: for the `heard.torpedo-approach.json` fixture, `freqHz` rises monotonically, ending at about `300 × 1.43`, and gain rises with strength.
6. `selectVoices`: given 120 echoes in one 100 ms window, returns at most 3, the three strongest. Given echoes spread over 2 s, never returns more than `maxTotal` active at once. Order and timing of kept events are preserved. A single strong echo is never dropped.

**Porthole math**
7. `project`: an item dead ahead at 50 units → `screenX ≈ 0.5`, `visible`. An item behind the sub, further than the ambient radius → not visible. Inside the ambient radius (30), visible regardless of angle (clamped to the edge).
8. `size` decreases monotonically with distance. `alpha` is 1 at distance 0 and 0 at lamp range, and 0 beyond.
9. An item at `rel = +20°` has `screenX > 0.5`, and at `−20°` has `screenX < 0.5` (left/right matches the map convention).
10. Items outside the ±35° cone and beyond ambient radius are skipped.

## C.5 Standalone test pages (manual, no server needed)
**`audio-test.html`** — "Click to dive" button, then:
- Buttons: fire an echo (sliders for rel, strength, pitch), an enemy ping (same sliders), a torpedo approach (plays the fixture sequence), launch, collision, a **burst of 120 echoes** (voice limiter test).
- **Blind test mode** (the real acceptance test): the page plays random sounds from a hidden set and the tester answers:
  - *Enemy ping or echo?* (20 trials)
  - *Approaching or receding?* (20 trials, echoes with pitch 1.29 vs 0.78 vs 1.0)
  - *Left, right, ahead or behind?* (20 trials, with headphones)
- Results are printed at the end.

**`porthole-test.html`** — a scripted scene with a fake `you` moved by WASD, with rocks, a decoy, fish and a sub placed around. Sliders for lamp range and field of view.

## C.6 Manual checklist
- [ ] Blind test, **someone who didn't write it**, with headphones: enemy-ping vs echo ≥ **18/20**, approaching vs receding ≥ **17/20**, left/right ≥ **18/20**. If it misses, change the timbre or the clamp before moving on.
- [ ] The 120-echo burst sounds like a ping sweep and not a wall of noise, no clicks or pops, no clipping (master gain headroom).
- [ ] Reverb tail on echoes is audible and none on enemy pings.
- [ ] Torpedo whine rises smoothly, falls after "passing", and fades 300 ms after the last update, with no zipper noise.
- [ ] Audio does nothing (no errors) before the "Click to dive" click, and `setMuted` silences everything instantly.
- [ ] Porthole: black outside the light, decoys blink amber, subs read as dark shapes, rocks are jagged and stable between frames (seeded by id), a decoy and a fish are distinguishable at 60 units.
- [ ] Works in Chrome and one other browser (Firefox or Safari), whichever the team will demo on.

## C.7 Performance budget
- Porthole renders under **4 ms/frame** with 40 visible items.
- Audio: no more than 12 simultaneous voices, CPU stays low (no sustained glitches on a mid laptop with headphones).
- Impulse response for reverb is generated in under 100 ms at startup.

## C.8 Done when
C.4 passes, C.5 blind-test scores are met by an outside tester, C.6 is ticked, and B can call every function in section 1.3 without changes.

## C.9 Order of work
1. `audio.js` skeleton, click-to-start, one ping voice, `audio-map.js` with tests 1–4 (until ~16:00).
2. Echo and enemy-ping voices, voice limiter, tests 5–6, blind test page (until ~18:30).
3. Evening: torpedo whine, launch and collision, tune timbres until the blind test passes.
4. Sunday: porthole polish (marine snow, frame, blinking decoys), tests 7–10, cross-browser check.

---

# Integration

Start once **each part is "ready to integrate"** (all its tests green and its manual checklist ticked). Integrate in this order, one pair at a time.

## I.1 Integration order
1. **A + B** (no audio, no porthole).
2. **B + C audio** (A not needed: use B's mock server and C's real audio).
3. **B + C porthole.**
4. **All three together.**

## I.2 Integration tests
| # | Test | Pass condition |
|---|---|---|
| I1 | Two real browsers join one room against the real server | Both see their own sub, can steer, nobody sees the other |
| I2 | Place a stationary enemy 200 units away (debug placement), then ping | A blip appears on the pinger's map **1.0 s ± 0.15 s** after the ping, at the enemy's position, and **not** on the enemy's map |
| I3 | Enemy placed to the right of the pinger | Echo audio pans **right**, and the blip is to the right on the map |
| I4 | Enemy pings while the other player is stationary | Red marker points at the emission point, the dry bright ping sounds from the matching direction, no echo-style reverb |
| I5 | Torpedo fired toward a player | Orange marker and rising whine, the pitch changes as it passes |
| I6 | Porthole vs map | An object visible in the porthole at left/right is at the matching side on a debug god view |
| I7 | Full match | Best of 3 completes, reveal shows true positions, spectator matches, score updates |
| I8 | Fog of war (end to end) | With devtools open on one client, the enemy's position never appears in any received message except via echoes and porthole `visible` |
| I9 | Soak | 10 minutes, two clients plus a bot and a spectator, server p99 tick under 5 ms, no client memory growth, no crashes |
| I10 | Venue network | Everything above works over the phone hotspot, not just localhost |

## I.3 Rules for the integration phase
- Bugs found in integration are filed as `[A]`, `[B]` or `[C]` in `ISSUES.md` and fixed **by the part's owner** with a regression test added to that part's suite first.
- Contract changes during integration need all three owners and a fixture update in the same commit.
- Nobody commits a change to another part's folder without telling its owner.

## I.4 Schedule
| When | Milestone |
|---|---|
| Sat 15:15 | Contract and fixtures committed, all three parts have started |
| Sat 18:30 | A: tests 1–21 pass. B: tests 1–9 pass against the mock. C: tests 1–6 pass. **First integration: I1–I3** |
| Sat evening | I4–I5, tuning |
| Sun 10:00–12:00 | I6–I8, porthole integration, spectator |
| **Sun 12:30** | **Feature freeze.** Only bug fixes after this. I9 and I10 run now |
| Sun 14:30 | Submission |
