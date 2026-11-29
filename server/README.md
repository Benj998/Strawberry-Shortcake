# Part A: server and simulation

## Start the server

```bash
npm install
npm start                                  # = node server/index.js, port 3000
node server/index.js --port 3000 --seed 7  # fixed map seed (default: random per room)
```

Then open `http://<laptop-ip>:3000/?room=duel` in two browsers (the server prints the LAN addresses).
Spectator: `http://<ip>:3000/spectate.html?room=duel`.

## Tests

```bash
npm run test:a        # unit tests, PARTS A.3 tests 1-33 plus A.5 performance
npm run test:a:wire   # A.4: real websockets, in-process server on a free port
node tools/headless-client.js --print-truth --url ws://localhost:3000 --room duel   # A.6 eyeball check
```

Last measured: tick p99 ≈ 1.8 ms with 2 subs, 40 fish, 2 torpedoes and a fresh ping every tick (budget 5 ms). Wire test: 9 checks, 30.0 Hz and an echo after 0.96–0.99 s.

## Files

| File | What |
|---|---|
| `sim.js` | `createSim({seed, config})`: the whole game, pure and deterministic. Time only moves through `tick()`. |
| `world.js` | Seeded, point-mirrored map (`generateMap`), `castRay`, `lineBlocked` |
| `entities.js` | Reflector registry, generic reflector (test hook and the future decoy path), fish |
| `index.js` | HTTP static files (`shared/node/static.js`), websocket rooms, 30 Hz loop. A thin wrapper. |

Sim API (PARTS A.2), plus a few extras:

```js
sim.tick(); sim.time; sim.setInput(i, {turn, thrust}); sim.ping(i); sim.fire(i);
sim.messagesFor(i); sim.debugPlace({subs, rocks, fish, bounds}); sim.addReflector({...}); sim.snapshot();
sim.setConnected(i, bool)   // drives wait -> countdown and the disconnect forfeit
sim.setConfig(overrides)    // live config change (debug sliders)
sim.phase, sim.bounds, sim.scores, sim.roundNumber, sim.lastResult, sim.debug.*
```

## HTTP extras (not part of the frozen contract)

- `POST /api/config?room=ID` with a JSON body of `CONFIG` overrides, e.g. `{"VIEW_LAMP_RANGE":150}`. Applies on the next tick, no restart. Unknown keys return 400. This is the hook for B's `?debug=1` sliders. `TICK_HZ` cannot change on the fly.
- `GET /api/rooms` lists rooms, seeds, phases and seats.
- `GET /debug?room=ID` is a debug viewer (`server/debug.html`). `&as=player` drives a sub with the keyboard and draws echoes and heard bearings (which the real client never does), and `&as=spectator` shows the whole truth. It is not the game client.

## Behaviour other parts should know

All of these stay within the contract. They are only additive fields or choices the spec left open.

- **Round timer.** `ROUND_TIME = 150` s of play (server-local constant). The shrink starts at 60 s and reaches 400 × 300 at about 140 s. If nobody is hit by 150 s, the round is a draw (`result.winner = null`, nobody scores). `round.timeLeft` is 150 during `wait`/`countdown`, counts down in `play`, and freezes in `over`. `round.shrink` is how far the edge has moved in on each side, in units.
- **Seats, lobby and free-for-all.** A room has `MAX_PLAYERS` (4) seats. Between matches the room is in the lobby (`phase "wait"`): every connected seat gets `{t:"lobby"}` (5 Hz and on changes), sends `{t:"ready", ready}`, and the match starts once at least `MIN_PLAYERS` connected players are all ready. Only those players are in the match (`sim.isInMatch(i)`); anyone joining later waits in the lobby with lobby messages only. The last sub alive wins the round.
- **Match end.** After a best-of-3 is won the `over` reveal runs for `OVER_TIME`, then everyone goes back to the lobby (scores reset, ready flags cleared). Nothing restarts on its own.
- **Disconnect.** If a player is gone for `DISCONNECT_FORFEIT` s during `countdown`/`play`, their sub sinks; if only one player is left, the match is over. If everyone leaves, the room goes back to the lobby. Reconnecting before the timeout takes the seat (and the sub) back. The server pings every socket every 3 s and drops any that miss a pong, so a hotspot drop-out without a clean close still counts as a disconnect.
- **Page refresh.** The client sends a per-tab `&id=` in the ws URL. A connection with the id of a seat that is still held is the same tab reconnecting: it takes the seat over and the old socket is closed. Otherwise a joining player gets a free seat that is not in the current match, and if every seat is taken they watch as a spectator until one frees up.
- **Side swap.** Spawns rotate every round (a duel uses the two facing spawns, 3-4 players all four). Each round uses map seed `seed + n − 1`.
- **`result`** carries two extra fields, `scores` (after the round) and `matchOver`. `truth.torpedoes[].path` is sampled every 0.25 s, and `truth.pings[].at` is in seconds since the round's play started.
- **`visible`** entries for rocks and wrecks carry an extra `r` (radius). Visibility uses distance to the object's **surface**, and a big object counts as in the lamp cone if any part of it is inside. Small objects (subs, fish, torpedoes) behave exactly as in the spec. Torpedoes in the light (yours included) are visible.
- **`full`** (spectator) also gives `subs[].speed/hp`, and `fish[]` entries carry `id` and `kind`. Every reflector that isn't a sub is listed under `fish`.
- **Point-blank torpedo.** `TORP_ARM_DIST` is 0, so a torpedo kills anyone else inside `TORP_BLAST`, however close to the launcher (even at the moment of firing). The launcher is never hurt. Torpedoes die on the arena edge.
- **Your own torpedo** is always in your `visible` list (`mine: true`), and you hear it (`heard` torpedo entries carry the torpedo's `id`).
- **Angler fish.** One or two per round: `kind: "fish"` with `variant: "angler"`, slow and solitary.

## Playtest changes

- **Drag:** with thrust released the sub slows by `SUB_DRAG` u/s² to a stop.
- **Arena edge:** driving into it stops the sub, the same way a rock does, so it no longer grinds and stutters. The shrink still pushes subs inward.
- **Torpedoes:** speed is `min(TORP_SPEED, TORP_SPEED_RATIO × C)`, so a torpedo stays slower than sound. Its engine noise is heard where it is now (no delay), with the pitch sliding as it passes.
- **Fish** bounce off the full arena, not the shrinking edge, so they don't pile up.
- **Live settings:** `POST /api/config?room=ID` with a JSON body, `GET` to read, `POST /api/config/reset` to undo. Reflectivity is read live, so changes apply mid-round. The overrides reach clients as `state.config` / `full.config`.
- **Replay:** `result.replay` holds the round at `REPLAY_FPS`. `OVER_TIME` is 15 s so the review can play it back fast.
- **Tests** run on `PLAN_CONFIG` (the spec's numbers). Use `withOverrides(..., cfg)` from `server/test/helpers.js` for anything else.

## Decisions where the spec was ambiguous

1. **Echo Doppler** uses the target's velocity along the line of sight **at ping time**. With the target's position at hit time instead, a crossing target at 200 units gives 0.97, which fails test 14 (±0.02). Closing and receding targets give the same values either way.
2. **Torpedo noise cadence.** Noise is *emitted* every `TORP_NOISE_INTERVAL` (100 ms) and each burst takes its own travel time, so bursts arrive closer together as a torpedo closes: about 70 ms apart head-on at 120 u/s, about 100 ms when it isn't closing. C's `TORP_FADE` (0.3 s) covers both.
3. **Torpedo pitch.** `C / (C − v_s)` means a torpedo coming straight at you stays at ×1.43. One on a passing line starts high and *falls* as it draws level. The pitch only rises if the listener turns into its path. Test 27 checks ×1.43 head-on and that the sound gets louder as the torpedo closes.
4. **Collision thump** is sent once per new contact with a rock or another sub (a 2-unit margin means resting contact never re-triggers), never while you keep pushing. Strength follows the impact speed; under 3 u/s it is silent. The subs involved hear it on their own hull straight away; everyone else hears it travel.

## Manual checklist (A.6), needs a second person to sign

- [x] `--print-truth`: subs spawn about 1000 apart, map mirrored (seed 7: 12 rocks + 1 centre wreck, 28 fish)
- [x] `POST /api/config` changes apply live (checked with `VIEW_LAMP_RANGE`)
- [x] Killing a client mid-round does not crash the room (wire test step 6)
- [x] A refreshed tab gets its seat back (wire test step 5)
- [ ] Signed off by someone other than the author
- [ ] Re-check with `/spectate.html` once B has it
