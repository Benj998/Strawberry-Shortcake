# SONAR — Implementation Plan

> **Splitting the work:** see `PARTS.md` for the three parallel parts (A server/sim, B map client, C audio + porthole), the frozen contract between them, and the per-part test requirements.

Two submarines hunt each other in the dark. Everything you see and hear is old: pings show where the enemy *was*, not where they are.

Theme: **Out of sync** (CamHack 2026). Judging: Concept 30% / Execution 50% / Presentation 20%. Demo is 3 minutes max, so the game must be understood in seconds.

---

## 0. Schedule and constraints

- Hacking ends **Sun 14:30**. Judging 14:45–16:45. Shortlist presentations 17:00 (5 min, strict).
- Venue: **no staying overnight, leave by 18:30**. Evening work happens elsewhere (allowed: "keep working elsewhere after the venue closes"). All code must be **started at the event**, so create the repo now and commit from the first minute.
- Submission is on **camhack.org** from the team page. Check the requirements on the site before Sunday noon.
- Network: venue wifi will be crowded. Run the server on one team laptop and connect everyone over a phone hotspot or the laptop's own hotspot. Game delays are seconds long, so network lag of tens of ms does not matter.

| Time | Goal |
|---|---|
| Sat 14:50–16:15 | **M1** Skeleton: server, two clients, subs move |
| Sat 16:15–18:30 | **M2** Playable duel: ping, delayed echoes, torpedo, win (ugly is fine) |
| Sat 17:30 | Dinner break (Maccaruna), 30 min max, talk through M2 playtest |
| Sat evening (elsewhere) | **M3** Audio: spatial echoes, Doppler, two ping timbres |
| Sun 10:00–12:00 | **M4** Porthole view, fish and decoys, spectator view, rounds |
| Sun 12:00–12:30 | **M5** Bot, tutorial, tuning |
| **Sun 12:30** | **FEATURE FREEZE** |
| Sun 12:30–14:30 | Bug fixes, demo rehearsal, backup video, submission |

---

## 1. Tech stack

- **Node 20+**, ES modules, one dependency: `ws`.
- **Client:** vanilla JS, `<canvas>`, Web Audio API. No framework, no build step. The server serves `client/` as static files.
- **Server is authoritative.** Clients send inputs only. Fog of war is enforced on the server: the enemy's position is never sent except through echoes.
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
    bot.js                // server-side bot player
  client/
    index.html            // layout: map canvas, porthole canvas, HUD, start overlay
    main.js               // net, input, game loop, state
    map.js                // sonar map renderer
    porthole.js           // first-person window renderer
    audio.js              // spatial audio engine
    hud.js                // cooldowns, score, messages
    debug.js              // ?debug=1 panel (sliders for config, mock events)
    spectate.html / spectate.js   // god view
  tools/
    echo-test.js          // sanity tests for echo timing and Doppler
```

---

## 2. Game rules (frozen for the hackathon)

- Arena **1200 × 800**, mirrored map from a shared seed so neither side is favoured. Contents: rocks (circles), a few wrecks (large circles), fish schools.
- Two subs, spawn on opposite sides. Controls: steer left/right, throttle up/down, **ping** (Space), **torpedo** (F or click), **decoy** (E), toggle layout (Tab).
- **1 hit kills.** Best of 3 rounds.
- The map screen is **black**. You always see your own sub, your own expanding ring, and whatever echoes are still fading.
- **Pinging gives you away.** The enemy hears your ping when it reaches them (bearing and loudness, no exact position, and no way to know when you pinged).
- Torpedo launch is loud. The enemy hears a burst with a bearing.
- **Anti-stall:** after 60 s the arena shrinks by 5 units/s per side down to 400 × 300. The edges reflect pings.

---

## 3. Config (shared/config.js)

All numbers in one object. Everything below is a **starting guess to tune in playtests**.

| Key | Value | Notes |
|---|---|---|
| `TICK_HZ` | 30 | Server sim rate |
| `ARENA_W`, `ARENA_H` | 1200, 800 | |
| `C` | 400 | Speed of sound, units/s |
| `SUB_MAX_SPEED` | 50 | units/s |
| `SUB_ACCEL` | 40 | units/s² |
| `SUB_TURN_RATE` | 1.2 | rad/s |
| `PING_COOLDOWN` | 3 | s |
| `PING_POWER` | 1.0 | |
| `ALPHA` | 0.002 | Absorption per unit of path |
| `ECHO_THRESHOLD` | 0.05 | Below this, no echo is produced |
| `HEARD_THRESHOLD` | 0.02 | One-way sounds are audible further |
| `REFLECT` | sub 0.9, decoy 0.9, rock 0.7, wreck 0.7, fish 0.4, wall 0.7 | Reflectivity R |
| `TERRAIN_RAYS` | 180 | One per 2° |
| `TORP_SPEED` | 120 | |
| `TORP_RANGE` | 600 | |
| `TORP_COOLDOWN` | 12 | s |
| `TORP_ARM_DIST` | 30 | No explosion within this distance of the launcher |
| `TORP_BLAST` | 25 | Kill radius |
| `DECOY_CHARGES` | 2 | Per round |
| `DECOY_SPEED` | 8 | Drifts slowly |
| `DECOY_LIFE` | 40 | s |
| `SHRINK_START` | 60 | s |
| `PORTHOLE_AMBIENT` | 30 | Light radius all round |
| `PORTHOLE_LAMP_RANGE` | 100 | Forward cone |
| `ECHO_FADE` | 5 | s, blip fade time on the map |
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
  {t:"input", turn:-1|0|1, throttle:0..1}     // sent on change and at 10 Hz
  {t:"ping"} | {t:"fire"} | {t:"decoy"}

server → player (30 Hz)
  {t:"state",
     you:{x,y,h,speed,hp,cdPing,cdTorp,decoys},
     round:{n, scores:[a,b], phase:"wait|countdown|play|over", timeLeft, shrink},
     visible:[{id,kind,x,y,h}],               // only what the porthole light reaches
     echoes:[{x,y,strength,pitch}],           // your echoes that arrive THIS tick
     heard:[{kind:"ping|torpedo|launch|collision", bearing, strength, pitch}] }
  {t:"result", winner, truth:{...}}           // end-of-round reveal

server → spectator (30 Hz)
  {t:"full", subs:[...], torpedoes:[...], decoys:[...], fish:[...], rings:[...],
     beliefs:[{player, x, y, age}]}           // each player's latest enemy-like blip
```

Notes:
- `bearing` is **absolute** (radians, world frame). The client subtracts its heading. Convention: `x` right, `y` down, heading `h` points along `(cos h, sin h)`, and relative angle `rel = atan2(dy,dx) − h` is positive to the **right**.
- `echoes` never include `kind`. Players must infer type from strength, pitch and the porthole.
- Rocks and wrecks are sent only through `visible` (porthole range). The client has no map data in advance.

---

## 5. Server simulation

### 5.1 Tick loop
Fixed `dt = 1/30`. Each tick: apply inputs, move subs/fish/decoys/torpedoes, resolve collisions, deliver due events, shrink arena, check win, broadcast.

### 5.2 Event queue
A priority queue (or sorted array) of `{deliverAt, to, type, payload}`. Each tick, pop everything with `deliverAt <= now` and batch it into that player's `state` message.

### 5.3 Ping
On ping at time `t0` from emitter position `E` (velocity `Ve`):

**Echo from a target (enemy sub, decoy, fish):**
1. Solve the hit time `t1` (two iterations): `t1 = |E − P(t0)| / C`, then `P1 = P(t0) + V·t1`, then `t1 = |E − P1| / C`.
2. Skip if line of sight from `E` to `P1` crosses a rock or wreck.
3. Return leg to the emitter's position at arrival: `tBack = |P1 − (E + Ve·(t1))| / C` (one refinement is enough).
4. `strength = PING_POWER · R · exp(−ALPHA · (d_out + d_back))`. Skip if below `ECHO_THRESHOLD`.
5. **Doppler:** `v_r` = target velocity component **toward** the emitter. `pitch = (C + v_r) / (C − v_r)`, clamped.
6. Schedule `echo {x: P1.x, y: P1.y, strength, pitch}` for the emitter at `t0 + t1 + tBack`.

**Echo from terrain:**
- Cast `TERRAIN_RAYS` rays from `E` against circles and the arena rectangle. For each hit at distance `d`: `strength = PING_POWER · R · exp(−ALPHA · 2d)`, delivered at `t0 + 2d/C`, `pitch = 1`.
- Terrain echoes make a ping draw a faint outline of the map. Stretch: a second bounce at ×0.5 strength.

**Direct sound to the enemy:**
- Arrival time `t0 + |E − Q| / C` where `Q` is the listener's position (one refinement for movement).
- `bearing` = angle from the listener's position **at arrival** to `E`. `strength = PING_POWER · exp(−ALPHA · d)`, skip below `HEARD_THRESHOLD`.
- `pitch = C / (C − v_s)` where `v_s` is the emitter's speed toward the listener (clamped). Positive when approaching.
- Kind `"ping"`. It carries no emission time, so the listener has no delay cue.

### 5.4 Torpedoes
- Spawn at the sub, heading `h`, speed `TORP_SPEED`, life `TORP_RANGE / TORP_SPEED`.
- Each tick: move, then check collisions in this order: rock/wreck (torpedo destroyed), decoy or fish within `TORP_BLAST` (both destroyed, torpedo wasted), enemy sub within `TORP_BLAST` and farther than `TORP_ARM_DIST` from the launcher (**kill**).
- Launch: send `heard {kind:"launch"}` to the enemy with delay `d / C`.
- **Torpedo noise:** keep a 2-second position history per torpedo. Every 100 ms, send the enemy `heard {kind:"torpedo"}` using the torpedo's position at `now − d/C`, with `pitch = C / (C − v_s)` (a torpedo closing at 120 gives about ×1.43, which is the rising whine). First version may skip the delay and use current position, then add the history.

### 5.5 Fish, decoys, rocks
- **Fish:** 3–5 schools of 6–10, wander with a slowly changing heading, bounce off walls. Radius about 3.
- **Decoy:** dropped at the sub's position, drifts at `DECOY_SPEED` on a fixed random heading, lasts `DECOY_LIFE`. Echo reflectivity equals a sub's.
- **Rocks:** 8–12 circles of radius 20–60, mirrored across the arena centre. 1–2 wrecks, radius 50–80.
- **Collision:** sub vs rock pushes the sub out, sets speed to 0, and sends `heard {kind:"collision"}` to the enemy.

### 5.6 Rounds
`wait` → `countdown (3 s)` → `play` → `over (5 s, reveal)`. First to 2 wins. A rematch button on the end screen.

### 5.7 Visible list (porthole)
Each tick, for each player, include entities (including rocks, fish, decoys, torpedoes, the enemy sub) within `PORTHOLE_AMBIENT`, or within `PORTHOLE_LAMP_RANGE` and within ±35° of the heading.

---

## 6. Client

### 6.1 Main loop (main.js)
- Connect, send inputs, keep local arrays: `rings` (own pings: `{x,y,t0}`), `blips` (`{x,y,strength,born}`), `markers` (heard bearings), `visible`.
- No clock sync needed. Events arrive at the moment they should be perceived, and fade uses local time.

### 6.2 Map renderer (map.js)
- Black background. World fits the canvas (uniform scale).
- Own sub: small triangle with heading, always visible.
- Own ring: circle with radius `C · (now − t0)` until it passes max range, thin and faint.
- Blips: glowing dots (additive blend), alpha = `strength` × fade over `ECHO_FADE`, and an age label ("2.4s"). Terrain echoes are small dots, so a ping sketches walls and rocks.
- Heard markers: a **red** line from your sub along the bearing, length scaled by strength, fading over about 3 s. Torpedo whine markers are shorter and orange.
- Echo bearing hint: a **green** tick at the screen edge of the blip direction (fallback when audio is unavailable).
- Optional: uncertainty circle around the newest strong blip with radius `SUB_MAX_SPEED × age`.
- HUD: ping and torpedo cooldown bars, decoy count, score, round timer, "shrinking" warning.

### 6.3 Porthole (porthole.js)
- Circular window with a frame (rivets drawn in canvas), mostly **black**.
- For each `visible` item: `rel = atan2(dy,dx) − h`, `dist`. Skip if `|rel| > 35°` (or inside ambient radius, where `rel` can be anything and the item is drawn at the edge). `x = centre + rel/fov · width`, `size = k / dist`, `alpha = 1 − dist / lampRange`.
- Shapes (original, simple):
  - **Sub:** dark elongated ellipse with a conning tower and a dim cabin light.
  - **Decoy:** a buoy cylinder with a slow **amber blink** (the tell).
  - **Fish:** small bright-edged ellipses.
  - **Rock:** a jagged polygon, seeded by id.
  - **Torpedo:** a thin cylinder with a dull red tail.
- Atmosphere: marine snow particles drifting through the light, a vignette, and a subtle sway.

### 6.4 Audio (audio.js)
Set up once on the "Click to dive" button (browsers block audio before a user gesture). One `AudioContext`, one shared `ConvolverNode` reverb (generate an impulse from decaying noise, no file needed), a master gain.

The listener stays fixed at the origin facing −z. We compute relative angles ourselves, so no need to move the listener:
`pos = (sin(rel), 0, −cos(rel)) × k` where `k` is a fixed distance (volume carries distance, not the panner).

| Sound | Source | Gain | Filter | Pitch | Timbre |
|---|---|---|---|---|---|
| **Own ping** (local) | You | Fixed | None | Base | Short low thump + tone, centred |
| **Echo** | `echoes[]` | `strength` | Low-pass, cutoff `800 + strength·3000` Hz | `BASE_PITCH × pitch` | Sine + a quiet 2nd harmonic, 0.6 s decay, **reverb wet** |
| **Enemy ping** | `heard kind=ping` | `strength` | High-pass ~400 Hz, no low-pass | `BASE_PITCH × pitch` | Triangle + square mix, fast attack, 0.25 s, **dry (no reverb)** |
| **Torpedo** | `heard kind=torpedo` | `strength` | None | Whine at `300 × pitch` Hz | Sawtooth + noise, a persistent oscillator whose frequency and gain are updated per message and faded out if no message arrives for 300 ms |
| **Launch / collision** | `heard` | `strength` | Low-pass | Low | Thump with noise burst |

Design rules:
- **Distance = volume + delay** (echoes) or volume only (enemy pings).
- **Pitch = Doppler only.** Static terrain returns exactly the base pitch, so anything that moves sounds sharp (approaching) or flat (receding). A sub standing still sounds like a rock, so hiding works at the cost of not moving.
- Enemy pings must be recognisable instantly: **dry, bright and sharp** versus echoes that are **dark and washed in reverb**.
- Always pair a sound with a matching map marker (green for echoes, red for enemy pings), so the game still works in a noisy venue or without headphones.

### 6.5 Debug panel (debug.js, `?debug=1`)
- Sliders bound to config values, applied live on the server (dev only).
- "Mock events" buttons: fire a fake echo at a chosen bearing, strength and pitch, a fake enemy ping, a fake torpedo whine. **This lets the audio person work with no server.**
- Toggle god view, show the `visible` list, show message rate.

### 6.6 Spectator (spectate.html)
- Full truth: both subs, torpedoes, decoys, fish, rocks, rings expanding.
- Each player's current belief of the enemy (their newest enemy-like blip) with a dotted line to where the enemy really is, labelled with the age. This is the **demo view**: it makes the delay obvious in two seconds.

---

## 7. Bot (bot.js)

Runs server-side as a normal player using the same input API.
- Patrol between random waypoints at moderate speed.
- Ping every 6–10 s (random).
- Keep the last two echoes that could be the enemy (strong, not terrain-like). Estimate velocity from them, and fire at the predicted position when the torpedo is off cooldown and the range is under `TORP_RANGE`.
- React to being pinged: turn away from the bearing and stop pinging for a few seconds.
- Difficulty knob: aim noise.

---

## 8. Milestones and acceptance tests

Roles (adjust to team size): **A** server/sim, **B** map renderer/HUD, **C** audio/porthole, **D** terrain/decoys/bot/polish. With fewer people, merge A+D and B+C.

**Agree the protocol (section 4) and config first, then work in parallel.**

### M1 Skeleton (Sat 14:50–16:15)
- A: `index.js` with static serving and ws rooms. `sim.js` ticks, moves subs from inputs. `world.js` generates the mirrored map from a seed.
- B: canvas map, own sub drawn, keyboard input sent.
- C: audio engine skeleton with the "Click to dive" button, one test tone, and the debug panel with mock buttons.
- D: repo, README, `shared/config.js`, `math.js`.
- **Accept:** two browser tabs join one room, each steers its own sub, nobody sees the other.

### M2 Playable duel (Sat 16:15–18:30)
- A: ping, delayed echoes (entities and terrain), direct enemy pings, torpedoes, hit detection, rounds.
- B: render rings, blips with age labels, red and green markers, cooldown HUD, results screen.
- C: first-person porthole with placeholder shapes, wired to `visible`.
- D: fish and decoys on the server, tools/echo-test.js.
- **Accept:** a stationary target at distance 200 returns its echo at **t = 1.0 s** (2·200/400). Pinging reveals the enemy a few seconds late. A torpedo kill ends a round. Two people can play a full match.

### M3 Audio (Sat evening)
- C: echo, enemy ping and torpedo voices per section 6.4, with Doppler. Test with mock events.
- A: torpedo position history and delayed torpedo noise.
- B/D: tuning pass using the debug panel and playtests.
- **Accept:** blindfolded-ish test (map hidden): a teammate can tell **enemy ping vs echo** and **approaching vs receding** by sound alone, at least 8 out of 10.

### M4 Presentation (Sun 10:00–12:00)
- C: porthole polish (marine snow, frame, blinking decoys).
- B: spectator view with belief-vs-truth lines.
- D: tutorial level, round flow, shrinking arena, sudden-death text.
- **Accept:** a person who has never seen the game can play round 1 with a 30-second verbal explanation.

### M5 Bot, tuning, freeze (Sun 12:00–12:30)
- D: bot. All: final tuning against the targets in section 3.
- **Accept:** a judge can play the bot solo, and a full match fits in about 3 minutes.

---

## 9. Sanity tests (tools/echo-test.js)

Run with `node tools/echo-test.js`. Each prints PASS or FAIL.
1. Stationary target at 200 units → echo delivered at `t0 + 1.0 s` (±1 tick), strength `0.9·exp(−0.002·400) ≈ 0.40`.
2. Target moving toward the emitter at 50 u/s → pitch ≈ **1.29**. Receding → **0.78**.
3. Target moving perpendicular → pitch ≈ **1.00**.
4. Rock between emitter and target → no echo from the target.
5. Target farther than about 720 units → no echo (below threshold).
6. Enemy listener at 300 units hears a direct ping at `t0 + 0.75 s` with a bearing pointing at the emission point, not the emitter's current position.
7. Torpedo passing through a decoy destroys both and does not kill the enemy behind it.

---

## 10. Risks and cuts

| Risk | Mitigation |
|---|---|
| Three sounds blur together | Distinct timbres, reverb vs dry, visual markers, test early with someone outside the team |
| Hard to hit | Blast radius, torpedo speed, uncertainty circle and age labels, 2-ping velocity estimate, playtest |
| Stalling | Shrinking arena |
| Players don't realise blips are old | Age labels, spectator view. **Never cut these.** |
| Venue wifi | Local server on a hotspot, test before Sunday |
| Autoplay audio | "Click to dive" overlay |
| Scope creep | Freeze Sun 12:30. Anything not done by then is cut. |

**Cut order (first to go):** second-order bounces → lamp toggle → focused cone ping → proximity engine noise → thermal layers → decoy ability (keep fish) → porthole (keep map + audio).

---

## 11. Demo (3 minutes)

Setup: 2 laptops for players with headphones, 1 laptop on the projector or screen running `/spectate`, a phone hotspot for networking.

1. **0:00–0:20** — "Everything you see and hear is old." Show the spectator view beside a player view.
2. **0:20–1:20** — A judge plays the bot with headphones. Point out: sharp pitch means it's approaching, a dry bright ping means it pinged you.
3. **1:20–2:30** — Two teammates duel with the spectator view up. A torpedo hits empty water (it was aimed at an old blip), then a lead shot lands.
4. **2:30–3:00** — The end-of-round reveal of true positions.

Checklist before judging (Sun 14:30):
- [ ] Server starts with one command, hotspot tested
- [ ] Headphones plus a splitter
- [ ] Backup screen recording of a full round
- [ ] Bot mode works on a single laptop in case networking fails
- [ ] Submission made on camhack.org

---

## 12. Running it (README)

```
npm install
node server/index.js          # serves client on http://<laptop-ip>:3000
# player 1: http://<ip>:3000/?room=duel
# player 2: http://<ip>:3000/?room=duel
# spectator: http://<ip>:3000/spectate.html?room=duel
# solo vs bot: http://<ip>:3000/?room=solo&bot=1
# debug panel: add &debug=1
```

---

## 13. Working agreements

- Commit small and often, merge to `main` at least every hour. Branch per area (`server`, `map`, `audio`, `porthole`).
- Do not change `shared/config.js` keys or the protocol without telling the team. Adding keys is fine.
- Playtest after every milestone with someone who hasn't seen the game, and write down what confused them.
- Keep an `ISSUES.md` with a short list of known bugs and the cut list, updated at each milestone.
