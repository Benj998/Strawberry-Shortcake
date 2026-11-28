// First-person view (PLAN 6.2, PARTS B.3), now in 3D: see client/scene/fpv.js.
// Kept as the entry point main.js imports. The view draws only what the server
// lights (state.visible), the seabed, marine snow and the arena edge; it never
// reads echoes or heard (client/lib/scene-model.js fpvModel, tested in Node).
//
// createView(canvas, cfg) -> {render(state, you, now, liveCfg) -> stats, resize(w, h)}

export { createFpv as createView } from "./scene/fpv.js";
