# SONAR

Two submarines hunt each other in the dark. You see only a few metres out of your window; everything else is sound, and every sound is old.

- `PLAN.md`: the whole game.
- `PARTS.md`: the three parallel parts (A server, B client and first-person view, C spatial audio) and the **frozen contract** between them (section 1).

## Requirements

Node **22+** (the test scripts use `node --test` globs). One dependency: `ws`.

```bash
npm install
```

## Running

```bash
npm start                      # Part A server on http://<laptop-ip>:3000 (once A exists)
npm run mock                   # Part B mock server replaying fixtures/script.duel.json (once B exists)
```

- Player 1 and 2: `http://<ip>:3000/?room=duel`
- Spectator: `http://<ip>:3000/spectate.html?room=duel`
- Debug panel: add `&debug=1`

Headphones are required to play.

## Tests

```bash
npm test                       # everything
npm run test:shared            # the contract (shared/ + fixtures)
npm run test:a                 # server/test/**/*.test.js
npm run test:b                 # client/test/**/b-*.test.js
npm run test:c                 # client/test/**/c-*.test.js
```

A part's script passes with zero tests, so every part can start from an empty folder.

## Who owns what

Edit only your own part's files. **Shared files change only with all three owners agreeing**, and a contract change updates the fixtures in the same commit.

| Owner | Files |
|---|---|
| Shared (contract) | `package.json`, `shared/**`, `fixtures/**`, `tools/gen-fixtures.js`, `PARTS.md` section 1 |
| A | `server/**`, `tools/headless-client.js` |
| B | `client/index.html`, `client/main.js`, `client/net.js`, `client/state.js`, `client/view.js`, `client/hud.js`, `client/minimap.js`, `client/reveal.js`, `client/debug.js`, `client/spectate.*`, `client/scene/**` (three.js 3D views), `client/overlay.js`, `client/settings.js`, `client/ui.css`, `client/vendor/**` (three.js r170, MIT), `client/lib/**` except `audio-map.js`, `client/test/b-*`, `client/test/view-test.html`, `tools/mock-server.js` |
| C | `client/audio.js`, `client/lib/audio-map.js`, `client/test/c-*`, `client/test/audio-test.html` |

`package.json` already has every script the parts need, so nobody has to edit it. If a part needs a new dependency, ask first.

## Contract files (section 1 of PARTS.md, as code)

| File | What it holds |
|---|---|
| `shared/config.js` | `CONFIG` (all tunables, frozen) and `withOverrides()` for tests and debug sliders |
| `shared/math.js` | `wrapAngle`, `relAngle`, `bearing`, `dist`, vectors, ray/segment intersection, seeded `rng`, `hashString` |
| `shared/protocol.js` | Enums, `KEY_BINDINGS`, message builders, validators (`validateClientMsg`, `validateState`, `validateServerMsg`, ...) |
| `shared/audio-api.js` | The B to C audio API names, `HEARD_TO_AUDIO`, `createAudioSpy()` for B's tests, `missingAudioExports()` for C's |
| `shared/node/static.js` | Node only. Static serving used by both A's server and B's mock, so the URL layout is identical |
| `fixtures/*.json` | Example messages. Regenerate with `npm run fixtures` (deterministic) |

### URL layout and imports

Both servers serve `client/` at `/`, `shared/` at `/shared/` and `fixtures/` at `/fixtures/` (via `shared/node/static.js`).

Client code imports shared modules with **relative** paths, for example `import { CONFIG } from "../shared/config.js"` from `client/main.js`, or `"../../shared/math.js"` from `client/lib/x.js`. The same import then works in the browser and in Node tests.

### Rules every part can rely on

- `echoes` and `heard` contain only what arrives this tick. Clients never schedule or time-shift.
- `echoes` have no `kind` and are never drawn. They drive audio only.
- All audio API directions are absolute bearings. C rotates the listener from `setHeading(h)`.
- `decoy` is reserved (message type, `you.decoys`, visible kind). Don't use it yet.
