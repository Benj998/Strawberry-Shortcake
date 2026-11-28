# SONAR — Implementation Plan

> **Splitting the work:** see `PARTS.md` for the three parallel parts (A server/sim, B client and first-person view, C spatial audio), the frozen contract between them, and the per-part test requirements.

Two submarines hunt each other in the dark. You only ever see a few metres out of your own window. Everything beyond that reaches you as **sound**, and every sound is old: an echo tells you where the enemy *was*, not where they are.

Theme: **Out of sync** (CamHack 2026). Judging: Concept 30% / Execution 50% / Presentation 20%. Demo is 3 minutes max, so the game must be understood in seconds.

---

## 0. Schedule and constraints

- Hacking ends **Sun 14:30**. Judging 14:45–16:45. Shortlist presentations 17:00 (5 min, strict).
- Venue: **no staying overnight, leave by 18:30**. Evening work happens elsewhere (allowed: "keep working elsewhere after the venue closes"). All code must be **started at the event**, so create the repo now and commit from the first minute.
- Submission is on **camhack.org** from the team page. Check the requirements on the site before Sunday noon.
- Network: venue wifi will be crowded. Run the server on one team laptop and connect everyone over a phone hotspot or the laptop's own hotspot. Game delays are seconds long, so network lag of tens of ms does not matter.
- **Headphones are required to play.** Audio is the only long-range sense, so stereo/HRTF panning must work.

| Time | Goal |
|---|---|
| Sat 14:50–16:15 | **M1** Skeleton: server, two clients, subs move, first-person view shows nearby rocks |
| Sat 16:15–18:30 | **M2** Playable duel: ping, delayed echoes (audible), torpedo, win (ugly is fine) |
| Sat 17:30 | Dinner break (Maccaruna), 30 min max, talk through M2 playtest |
| Sat evening (elsewhere) | **M3** Audio: spatial echoes, Doppler, two ping timbres, torpedo whine |
| Sun 10:00–12:00 | **M4** First-person polish, fish, spectator view, rounds, end-of-round reveal |
| Sun 12:00–12:30 | **M5** Tutorial, tuning |
| **Sun 12:30** | **FEATURE FREEZE** |
| Sun 12:30–14:30 | Bug fixes, demo rehearsal, backup video, submission |

---

## 1. Tech stack

- **Node 20+**, ES modules, one dependency: `ws`.
- **Client:** vanilla JS, `<canvas>`, Web Audio API. No framework, no build step. The server serves `client/` as static files.
- **Server is authoritative.** Clients send inputs only. Fog of war is enforced on the server: the enemy's position is never sent except through echoes and the short-range `visible` list.
- Shared constants live in `shared/config.js`, imported by both server and client.

```
sonar/
  package.json            // "type": "module", dependency: ws
  README.md               // how to run (see section 12)
  shared/
    config.js             // all tunables (section 3)
    math.js               // vec helpers, wrap angle, segment/circle intersection
  server/
    index.js              // http static + ws, rooms, matchmaking
    world.js              // map generation from seed, obstacles, raycast
    sim.js                // tick loop, entities, pings, echoes, torpedoes
    entities.js           // reflector registry: sub, fish (decoy kinds plug in here later)
  client/
    index.html            // layout: full-screen first-person canvas, HUD overlay, start overlay
    main.js               // net, input, game loop, state, dispatch to audio
    view.js               // first-person window renderer (the only in-game view)
    audio.js              // spatial audio engine
    hud.js                // cooldowns, speed, heading, score, messages
    minimap.js            // global map: arena boundary + your own sub ONLY
    reveal.js             // end-of-round top-down truth (only in phase "over")
    debug.js              // ?debug=1 panel (sliders for config, mock events)
    spectate.html / spectate.js   // god view for the audience, never shown to players
  tools/
    echo-test.js          // sanity tests for echo timing and Doppler
```

---

## 2. Game rules (frozen for the hackathon)

- Arena **1200 × 800**, mirrored map from a shared seed so neither side is favoured. Contents: rocks (circles), a few wrecks (large circles), fish schools.
- **Two players, no bot.** Two subs spawn on opposite sides.
- **Controls (four actions, nothing else):**

  | Action | Keys |
  |---|---|
  | Turn left / right | A / D or ← / → |
  | Accelerate forwards / backwards | W / S or ↑ / ↓ (hold). Speed holds when released, so S is also the brake. |
  | Ping (sonar, all directions) | Space |
  | Fire torpedo (straight ahead only) | F |

- **1 hit kills.** Best of 3 rounds.
- **First person only.** The screen is the view out of your window: mostly **black**. You see only what your ambient glow (30 units, all round) or forward lamp (100 units, ±35°) lights up. Anything further away is known only through spatial audio: direction from panning, distance from delay and loudness, motion from pitch.
- **Global map (minimap):** a small corner map that shows **only the arena boundary (including the shrinking edge) and your own sub** (position and heading). It never shows rocks, fish, the enemy, torpedoes, echoes or anything else from pings. It tells you where you are, not what is around you.
- **Ping** is omnidirectional. It goes out in all directions and you hear its echoes come back from wherever they bounced.
- **Torpedo** fires only along your current heading and travels in a straight line. To aim, you turn the whole sub, which means you have to point at where you *think* the enemy will be.
- **Pinging gives you away.** The enemy hears your ping when it reaches them (bearing and loudness, no exact position, and no way to know when you pinged).
- Torpedo launch is loud. The enemy hears a burst with a bearing.
- **Fish** are the only decoys for now: they return weak echoes, wander, and absorb torpedoes. The server keeps reflectors in one registry so player-dropped decoys (or other fake targets) can be added later without changing the protocol.
- **Anti-stall:** after 60 s the arena shrinks by 5 units/s per side down to 400 × 300. The edges reflect pings.

---

## 3. Config (shared/config.js)

All numbers in one object. Everything below is a **starting guess to tune in playtests**.

| Key | Value | Notes |
|---|---|---|
| `TICK_HZ` | 30 | Server sim rate |
| `ARENA_W`, `ARENA_H` | 1200, 800 | |
| `C` | 400 | Speed of sound, units/s |
| `SUB_MAX_SPEED` | 50 | units/s, forwards |
| `SUB_MAX_REVERSE` | 20 | units/s, backwards (stored as speed −20) |
| `SUB_ACCEL` | 40 | units/s², while W or S is held |
| `SUB_TURN_RATE` | 1.2 | rad/s |
| `PING_COOLDOWN` | 3 | s |
| `PING_POWER` | 1.0 | |
| `ALPHA` | 0.002 | Absorption per unit of path |
| `ECHO_THRESHOLD` | 0.05 | Below this, no echo is produced |
| `HEARD_THRESHOLD` | 0.02 | One-way sounds are audible further |
| `REFLECT` | sub 0.9, rock 0.7, wreck 0.7, fish 0.4, wall 0.7 | Reflectivity R. A future `decoy` kind adds one entry here. |
| `TERRAIN_RAYS` | 180 | One per 2° |
| `TORP_SPEED` | 120 | |
| `TORP_RANGE` | 600 | |
| `TORP_COOLDOWN` | 12 | s |
| `TORP_ARM_DIST` | 30 | No explosion within this distance of the launcher |
| `TORP_BLAST` | 25 | Kill radius |
| `SHRINK_START` | 60 | s |
| `VIEW_AMBIENT` | 30 | Light radius all round |
| `VIEW_LAMP_RANGE` | 100 | Forward cone |
| `VIEW_FOV` | 70° | Lamp cone width (±35°) |
| `DOPPLER_CLAMP` | [0.6, 1.6] | Pitch ratio limits |
| `BASE_PITCH` | 880 | Hz |

Why `ALPHA = 0.002`: an enemy sub (R = 0.9) stays above the 0.05 threshold up to a round-trip path of ln(0.9/0.05)/0.002 ≈ 1445, which means a distance of about 720 (60% of arena width). Rocks reach about 660 and fish about 520.

Tuning targets:
- Typical echo delay: **1–3 s**.
- Enemy displacement during that delay: **50–150 units**, enough that you must lead.
- Round length: **1.5–3 min**.

---

## 4. Protocol

Connection: `ws://HOST:PORT/?room=ID&role=player|spectator`. The first two players in a room are matched. A third connection with `role=spectator` gets the god view.

```
client → server
  {t:"input", turn:-1|0|1, thrust:-1|0|1}     // sent on change and at 10 Hz
  {t:"ping"} | {t:"fire"}

server → player (30 Hz)
  {t:"state",
     you:{x,y,h,speed,hp,cdPing,cdTorp},
     round:{n, scores:[a,b], phase:"wait|countdown|play|over", timeLeft, shrink,
            bounds:{x0,y0,x1,y1}},          // current (shrinking) arena edge, for the minimap
     visible:[{id,kind,x,y,h}],               // only what the window light reaches
     echoes:[{x,y,strength,pitch}],           // your echoes that arrive THIS tick
     heard:[{kind:"ping|torpedo|launch|collision", bearing, strength, pitch}] }
  {t:"result", winner, truth:{...}}           // end-of-round reveal

server → spectator (30 Hz)
  {t:"full", subs:[...], torpedoes:[...], fish:[...], rocks:[...], rings:[...],
     echoesHeard:[{player, x, y, age}], round:{...}}   // where each player's recent enemy echoes came from
```

Notes:
- `bearing` is **absolute** (radians, world frame). Convention: `x` right, `y` down, heading `h` points along `(cos h, sin h)`, and relative angle `rel = atan2(dy,dx) − h` is positive to the **right**.
- `echoes` never include `kind`. Players must infer type from loudness, pitch and what shows up in the window.
- `echoes` still carry `x,y` so the client can compute bearing. The client **does not draw them**; they only drive audio.
- Rocks and wrecks are sent only through `visible` (window range). The client has no map data in advance. The minimap uses only `you` and `round.bounds`.
- `visible.kind` is one of `sub|fish|rock|wreck|torpedo`. `decoy` is reserved for later.

---

## 5. Server simulation

### 5.1 Tick loop
Fixed `dt = 1/30`. Each tick: apply inputs, move subs/fish/torpedoes, resolve collisions, deliver due events, shrink arena, check win, broadcast.

**Sub movement:** `speed += thrust · SUB_ACCEL · dt`, clamped to `[−SUB_MAX_REVERSE, SUB_MAX_SPEED]`. With `thrust = 0` the speed holds. `h += turn · SUB_TURN_RATE · dt`. Position moves along `(cos h, sin h) · speed`, so negative speed moves backwards.

### 5.2 Event queue
A priority queue (or sorted array) of `{deliverAt, to, type, payload}`. Each tick, pop everything with `deliverAt <= now` and batch it into that player's `state` message.

### 5.3 Ping (omnidirectional)
On ping at time `t0` from emitter position `E` (velocity `Ve`), every reflector in the arena is considered, in every direction.

**Echo from a target (enemy sub, fish, any registered reflector):**
1. Solve the hit time `t1` (two iterations): `t1 = |E − P(t0)| / C`, then `P1 = P(t0) + V·t1`, then `t1 = |E − P1| / C`.
2. Skip if line of sight from `E` to `P1` crosses a rock or wreck.
3. Return leg to the emitter's position at arrival: `tBack = |P1 − (E + Ve·(t1))| / C` (one refinement is enough).
4. `strength = PING_POWER · R · exp(−ALPHA · (d_out + d_back))`. Skip if below `ECHO_THRESHOLD`.
5. **Doppler:** `v_r` = target velocity component **toward** the emitter. `pitch = (C + v_r) / (C − v_r)`, clamped.
6. Schedule `echo {x: P1.x, y: P1.y, strength, pitch}` for the emitter at `t0 + t1 + tBack`.

**Echo from terrain:**
- Cast `TERRAIN_RAYS` rays (full 360°) from `E` against circles and the arena rectangle. For each hit at distance `d`: `strength = PING_POWER · R · exp(−ALPHA · 2d)`, delivered at `t0 + 2d/C`, `pitch = 1`.
- Terrain echoes are how a player "hears" walls and rocks around them. Stretch: a second bounce at ×0.5 strength.

**Direct sound to the enemy:**
- Arrival time `t0 + |E − Q| / C` where `Q` is the listener's position (one refinement for movement).
- `bearing` = angle from the listener's position **at arrival** to `E`. `strength = PING_POWER · exp(−ALPHA · d)`, skip below `HEARD_THRESHOLD`.
- `pitch = C / (C − v_s)` where `v_s` is the emitter's speed toward the listener (clamped). Positive when approaching.
- Kind `"ping"`. It carries no emission time, so the listener has no delay cue.

### 5.4 Torpedoes (forward only)
- Spawn at the sub's nose, heading **exactly** the sub's `h` at the moment of firing, speed `TORP_SPEED` (independent of the sub's speed), life `TORP_RANGE / TORP_SPEED`. It never turns or homes; turning the sub after launch has no effect on it.
- Each tick: move, then check collisions in this order: rock/wreck (torpedo destroyed), fish (or any future decoy) within `TORP_BLAST` (both destroyed, torpedo wasted), enemy sub within `TORP_BLAST` and farther than `TORP_ARM_DIST` from the launcher (**kill**).
- Launch: send `heard {kind:"launch"}` to the enemy with delay `d / C`.
- **Torpedo noise:** keep a 2-second position history per torpedo. Every 100 ms, send the enemy `heard {kind:"torpedo"}` using the torpedo's position at `now − d/C`, with `pitch = C / (C − v_s)` (a torpedo closing at 120 gives about ×1.43, which is the rising whine). First version may skip the delay and use current position, then add the history.

### 5.5 Fish, rocks, and the reflector registry
- **Reflector registry (`entities.js`):** every moving thing that can return an echo or absorb a torpedo is an entry `{kind, R, radius, absorbsTorpedo, update(dt)}`. Pings, torpedo checks and the `visible` list iterate the registry, never a hard-coded list of kinds. Adding decoys later = one new kind plus a way to spawn it.
- **Fish:** 3–5 schools of 6–10, wander with a slowly changing heading, bounce off walls. Radius about 3, `R = 0.4`, absorb torpedoes. Their echoes have small Doppler, so a moving school can be confused with a slow sub.
- **Rocks:** 8–12 circles of radius 20–60, mirrored across the arena centre. 1–2 wrecks, radius 50–80.
- **Collision:** sub vs rock pushes the sub out, sets speed to 0, and sends `heard {kind:"collision"}` to the enemy.

### 5.6 Rounds
`wait` → `countdown (3 s)` → `play` → `over (5 s, reveal)`. First to 2 wins. A rematch button on the end screen.

### 5.7 Visible list (first-person view)
Each tick, for each player, include entities (rocks, wrecks, fish, torpedoes, the enemy sub) within `VIEW_AMBIENT`, or within `VIEW_LAMP_RANGE` and within ±`VIEW_FOV/2` of the heading. Nothing else is ever sent as a position.

---

## 6. Client

### 6.1 Main loop (main.js)
- Connect, send inputs, keep `you`, `round`, `visible`.
- Each `state` message: pass `visible` to the view, pass only `you` and `round.bounds` to the minimap, and pass every `echoes` and `heard` entry straight to audio (`dispatch`). Echoes are **not stored or drawn**.
- Each frame: `audio.setHeading(you.h)` so sounds stay anchored in the world while you turn.
- No clock sync needed. Events arrive at the moment they should be perceived.

### 6.2 First-person view (view.js) — the main in-game view
- Full-screen canvas showing the window, framed by a hull/porthole ring (rivets drawn in canvas), mostly **black**.
- For each `visible` item: `rel = atan2(dy,dx) − h`, `dist`. Skip if `|rel| > FOV/2` unless inside the ambient radius (then draw it clamped to the window edge, as a dim shape at the side). `x = centre + rel/FOV · width`, `size = k / dist`, `alpha = 1 − dist / lampRange`.
- Shapes (original, simple):
  - **Sub:** dark elongated ellipse with a conning tower and a dim cabin light.
  - **Fish:** small bright-edged ellipses, schooling.
  - **Rock / wreck:** jagged polygons, seeded by id so they are stable.
  - **Torpedo:** a thin cylinder with a dull red tail.
  - **Decoy (reserved):** placeholder buoy shape so the view does not break when the kind is added.
- A fixed **crosshair** at the centre: this is exactly where a torpedo will go.
- **Motion reference points** (so turning and moving are visible even when nothing is lit). All of these are anchored in the **world**, not the screen, so they slide across the window as you turn and stream past as you move:
  - **Marine snow:** ~150 particles kept in world coordinates in a ring around the sub (respawned at the far edge as you move). Projected with the same maths as `visible`, so they drift sideways when you turn and grow and rush past when you speed up. Reversing makes them recede.
  - **Seabed:** a dim floor below the horizon line with world-anchored ridge lines / sand ripples every 15° of bearing and at fixed distances, so turning sweeps them sideways and forward speed scrolls them toward you.
  - **Heading tape:** a tick scale along the top of the window frame (a tick every 10°, a label every 45°, N/E/S/W), scrolling as you turn. It shows only your own heading, never contacts.
  - These are purely cosmetic and generated on the client from a fixed seed. They carry **no information** about the enemy, rocks or fish.
- Atmosphere: a vignette, a subtle sway, and a faint lamp cone.
- **No blips, no bearing markers.** Apart from the minimap's boundary and own-sub marker (6.4), nothing on screen tells you where anything outside the light is.

### 6.3 HUD (hud.js)
Overlay on the view: ping and torpedo cooldown bars, speed gauge (including reverse), score, round timer, "arena shrinking" warning, round overlays (waiting, countdown, over).

### 6.4 Global map (minimap.js)
- A small top-down inset in a corner (about 20% of the screen height), uniform scale, arena aspect ratio preserved.
- Draws **exactly two things**: the arena boundary rectangle from `round.bounds` (the original 1200 × 800 edge faint, the current shrinking edge bright, flashing when shrinking starts), and your own sub as a triangle at `you.x, you.y` pointing along `you.h`.
- Inputs are only `you` and `round.bounds`. It is never passed `visible`, `echoes`, `heard` or anything else, so it cannot leak contacts even by accident.
- No grid, no rocks, no fish, no enemy, no torpedoes, no ping rings, no echo points. Those may be added later as an explicit design change, not quietly.

### 6.5 Audio (audio.js) — the main sense
Set up once on the "Click to dive" button (browsers block audio before a user gesture). One `AudioContext`, one shared `ConvolverNode` reverb (generate an impulse from decaying noise, no file needed), a master gain with headroom.

**World-anchored panning:** sources are placed in the world by absolute bearing, `pos = (cos b, 0, sin b) × k` (world `x → x`, world `y → z`), with a fixed `k` (volume carries distance, not the panner). The listener sits at the origin and its orientation is set every frame from the heading: forward `(cos h, 0, sin h)`, up `(0, 1, 0)`. This makes a sound at `rel > 0` come from the right, and a sound that is still ringing **moves across your ears when you turn**, so turning toward a sound is a natural way to find it. Panner: `PannerNode` with HRTF.

| Sound | Source | Gain | Filter | Pitch | Timbre |
|---|---|---|---|---|---|
| **Own ping** (local) | You | Fixed | None | Base | Short low thump + tone, centred |
| **Echo** | `echoes[]` | `strength` | Low-pass, cutoff `800 + strength·3000` Hz | `BASE_PITCH × pitch` | Sine + a quiet 2nd harmonic, 0.6 s decay, **reverb wet** |
| **Enemy ping** | `heard kind=ping` | `strength` | High-pass ~400 Hz, no low-pass | `BASE_PITCH × pitch` | Triangle + square mix, fast attack, 0.25 s, **dry (no reverb)** |
| **Torpedo** | `heard kind=torpedo` | `strength` | None | Whine at `300 × pitch` Hz | Sawtooth + noise, a persistent oscillator whose frequency, gain and bearing are updated per message and faded out if no message arrives for 300 ms |
| **Launch / collision** | `heard` | `strength` | Low-pass | Low | Thump with noise burst |

Design rules:
- **Direction = panning. Distance = volume + delay** (echoes) or volume only (enemy pings).
- **Pitch = Doppler only.** Static terrain returns exactly the base pitch, so anything that moves sounds sharp (approaching) or flat (receding). A sub standing still sounds like a rock, so hiding works at the cost of not moving.
- Enemy pings must be recognisable instantly: **dry, bright and sharp** versus echoes that are **dark and washed in reverb**.
- Terrain echoes are many and weak: voice-limit them (see PARTS.md C.2) so a ping sounds like a sweep that sketches the surroundings, not a wall of noise.
- There is **no visual fallback**. If the audio is not clear enough to play blind, fix the audio.

### 6.6 Debug panel (debug.js, `?debug=1`)
- Sliders bound to config values, applied live on the server (dev only).
- "Mock events" buttons: fire a fake echo at a chosen bearing, strength and pitch, a fake enemy ping, a fake torpedo whine. **This lets the audio person work with no server.**
- Dev-only top-down god view overlay (never enabled in the demo build), show the `visible` list, show message rate.

### 6.7 End-of-round reveal (reveal.js)
Only in phase `over`: a top-down picture of `result.truth` (both subs, torpedo paths, where each of your pings' echoes actually came from). This is the "aha" moment and the only time a player sees anything other than the boundary and themselves on a map. It disappears when the next countdown starts.

### 6.8 Spectator (spectate.html)
- For the audience and projector only. Full truth: both subs, torpedoes, fish, rocks, rings expanding.
- For each player, the points their recent enemy echoes came from (`echoesHeard`), with a dotted line to where the enemy really is now, labelled with the age. This is the **demo view**: it makes the delay obvious in two seconds while the players themselves only have a window and their ears.

---

## 7. Decoys (deferred)

Not built for now. Hooks left in place so they can be added in an hour:
- `REFLECT.decoy` and `visible.kind = "decoy"` are reserved names.
- The reflector registry (5.5) means a decoy is one new kind (`R ≈ 0.9`, absorbs torpedoes, drifts slowly, finite life).
- Adding a control for it later is a new optional message `{t:"decoy"}` and an optional `you.decoys` field, both allowed under the "adding is fine" contract rule.

---

## 8. Milestones and acceptance tests

Roles (adjust to team size): **A** server/sim, **B** client, first-person view, HUD, spectator, **C** spatial audio. With two people, one does A and the other does B + C.

**Agree the protocol (section 4) and config first, then work in parallel.**

### M1 Skeleton (Sat 14:50–16:15)
- A: `index.js` with static serving and ws rooms. `sim.js` ticks, moves subs from turn/thrust inputs (forwards and backwards). `world.js` generates the mirrored map from a seed.
- B: full-screen view canvas, keyboard input sent, rocks in `visible` drawn as placeholder shapes, heading tape and world-anchored marine snow (so turning is visible from minute one), HUD speed, minimap with boundary and own sub.
- C: audio engine skeleton with the "Click to dive" button, one test tone panned by bearing, `setHeading` rotating the listener, and the debug panel with mock buttons.
- **Accept:** two browser tabs join one room, each steers its own sub forwards and backwards, turning visibly slides the snow and heading tape, rocks appear in the window when close, nobody sees the other unless within lamp range.

### M2 Playable duel (Sat 16:15–18:30)
- A: ping, delayed echoes (entities and terrain), direct enemy pings, forward-only torpedoes, hit detection, rounds, fish.
- B: dispatch echoes and heard events to audio, crosshair, cooldown HUD, round overlays, placeholder reveal.
- C: echo and enemy-ping voices with panning and Doppler (rough timbres are fine).
- **Accept:** a stationary target at distance 200 returns its echo at **t = 1.0 s** (2·200/400), heard from the correct side. A torpedo goes exactly where the crosshair points. A torpedo kill ends a round. Two people can play a full match using only the window and their ears.

### M3 Audio (Sat evening)
- C: echo, enemy ping and torpedo voices per section 6.5, voice limiting, reverb. Test with mock events.
- A: torpedo position history and delayed torpedo noise.
- B: tuning pass using the debug panel and playtests.
- **Accept:** blind test (screen off, headphones on): a teammate can tell **enemy ping vs echo**, **approaching vs receding**, and **left / right / ahead / behind** by sound alone, at least 8 out of 10 each.

### M4 Presentation (Sun 10:00–12:00)
- B: view polish (seabed ridges, frame, lamp cone, sway), spectator view with echo-vs-truth lines, end-of-round reveal.
- A: shrinking arena, round flow, sudden-death text.
- C: torpedo whine polish, launch and collision sounds.
- **Accept:** a person who has never seen the game can play round 1 with a 30-second verbal explanation.

### M5 Tutorial and tuning (Sun 12:00–12:30)
- A short on-screen tutorial (controls plus "sharp = coming at you, dark echo = your ping, bright dry ping = they pinged you").
- All: final tuning against the targets in section 3.
- **Accept:** a full match fits in about 3 minutes.

---

## 9. Sanity tests (tools/echo-test.js)

Run with `node tools/echo-test.js`. Each prints PASS or FAIL.
1. Stationary target at 200 units → echo delivered at `t0 + 1.0 s` (±1 tick), strength `0.9·exp(−0.002·400) ≈ 0.40`.
2. Target moving toward the emitter at 50 u/s → pitch ≈ **1.29**. Receding → **0.78**.
3. Target moving perpendicular → pitch ≈ **1.00**.
4. Rock between emitter and target → no echo from the target.
5. Target farther than about 720 units → no echo (below threshold).
6. Enemy listener at 300 units hears a direct ping at `t0 + 0.75 s` with a bearing pointing at the emission point, not the emitter's current position.
7. Targets placed ahead, behind, left and right all return echoes (ping is omnidirectional).
8. A torpedo fired at heading `h` stays on heading `h` even if the sub turns right after firing.
9. Torpedo passing through a fish school destroys the fish and the torpedo, and does not kill the enemy behind it.

---

## 10. Risks and cuts

| Risk | Mitigation |
|---|---|
| Players can't locate anything by ear | World-anchored panning (turn toward the sound), HRTF, strong timbre contrast, blind test early with someone outside the team. Headphones mandatory. |
| Three sounds blur together | Distinct timbres, reverb vs dry, voice limiting on terrain echoes |
| Hard to hit with a forward-only torpedo | Crosshair, blast radius, torpedo speed, playtest the turn rate |
| Stalling | Shrinking arena |
| Players don't realise echoes are old | Tutorial line, end-of-round reveal, spectator view. **Never cut the reveal.** |
| Too disorienting | Minimap shows where you are in the arena, world-anchored snow, seabed and heading tape show turning and speed, terrain echoes sketch the surroundings, collision thump. If playtests still fail, widen `VIEW_LAMP_RANGE` before adding anything else to the minimap. |
| Venue wifi | Local server on a hotspot, test before Sunday |
| Autoplay audio | "Click to dive" overlay |
| Scope creep | Freeze Sun 12:30. Anything not done by then is cut. |

**Cut order (first to go):** second-order bounces → proximity engine noise → thermal layers → view atmosphere: vignette, sway (keep shapes, snow and heading tape) → spectator echo lines (keep plain god view). Audio and the reveal are never cut.

---

## 11. Demo (3 minutes)

Setup: 2 laptops for players with headphones, 1 laptop on the projector or screen running `/spectate`, a phone hotspot for networking.

1. **0:00–0:20** — "You can only see a few metres. Everything else is sound, and every sound is old." Show a player's black window beside the spectator view.
2. **0:20–1:20** — A judge plays a teammate with headphones. Point out: sharp pitch means it's approaching, a dry bright ping means they pinged you, the torpedo only goes where you point.
3. **1:20–2:30** — Two players duel with the spectator view up. A torpedo hits empty water (aimed at an old echo), then a lead shot lands.
4. **2:30–3:00** — The end-of-round reveal of true positions.

Checklist before judging (Sun 14:30):
- [ ] Server starts with one command, hotspot tested
- [ ] Two pairs of headphones (one per player laptop)
- [ ] Backup screen recording of a full round, with audio
- [ ] Fallback if networking fails: server and both clients on one laptop (two browser windows), with the backup video for the audio side, since one laptop has one audio output
- [ ] Submission made on camhack.org

---

## 12. Running it (README)

```
npm install
node server/index.js          # serves client on http://<laptop-ip>:3000
# player 1: http://<ip>:3000/?room=duel
# player 2: http://<ip>:3000/?room=duel
# spectator: http://<ip>:3000/spectate.html?room=duel
# debug panel: add &debug=1
```

---

## 13. Working agreements

- Commit small and often, merge to `main` at least every hour. Branch per area (`server`, `client`, `audio`).
- Do not change `shared/config.js` keys or the protocol without telling the team. Adding keys is fine.
- Playtest after every milestone with someone who hasn't seen the game, and write down what confused them.
- Keep an `ISSUES.md` with a short list of known bugs and the cut list, updated at each milestone.
