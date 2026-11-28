// Spectator / projector view (PLAN 6.8), in 3D: the whole truth from `full`
// messages. Both subs with their lamp cones, torpedoes, fish, rocks, ping rings,
// reflection rings off subs, and for each player a dashed line from where their
// recent enemy echo came from to where the enemy really is now. After each round
// it plays the fast-forward replay.

import { CONFIG, withOverrides } from "../shared/config.js";
import { wsUrl, parseConnectQuery } from "../shared/protocol.js";
import { liveFrame } from "./lib/scene-model.js";
import { formatTime } from "./hud.js";
import { createNet } from "./net.js";
import { createOverview } from "./scene/overview.js";
import { createReveal } from "./reveal.js";
import { createSettings } from "./settings.js";

const { room } = parseConnectQuery(location.search);
const canvas = document.getElementById("map");
const statusEl = document.getElementById("status");
const scoreEl = document.querySelector(".spec-head .score");
const phaseEl = document.querySelector(".spec-head .phase");

let full = null;
let lastResult = null;
let liveCfg = CONFIG;
let liveCfgKey = "{}";

const overview = createOverview(canvas, { interactive: true, labels: document.getElementById("labels"), cfg: CONFIG });
const reveal = createReveal(document.getElementById("reveal"), { cfg: CONFIG });
const settings = createSettings({ room, getConfig: () => liveCfg });
settings.refresh(liveCfg);
canvas.addEventListener("dblclick", () => overview.frameArena());

createNet({
  url: wsUrl(location.host, room, "spectator", location.protocol === "https:"),
  onMessage: (msg) => {
    if (msg.t === "full") {
      full = msg;
      const key = JSON.stringify(msg.config ?? {});
      if (key !== liveCfgKey) {
        liveCfgKey = key;
        try {
          liveCfg = withOverrides(msg.config ?? {}, CONFIG);
          settings.refresh(liveCfg);
        } catch (err) {
          console.warn("ignoring bad room config", err);
        }
      }
    } else if (msg.t === "result") lastResult = msg;
  },
  onStatus: (s) => (statusEl.textContent = s === "open" ? "" : `${s}…`),
});

function resize() {
  overview.resize(innerWidth, innerHeight);
}
addEventListener("resize", resize);
resize();

function frame() {
  const now = performance.now() / 1000;
  const rd = full?.round;
  if (rd) {
    scoreEl.innerHTML = `ROUND ${rd.n} &nbsp; <span class="p0">P1 ${rd.scores[0]}</span> – <span class="p1">${rd.scores[1]} P2</span> &nbsp; ${formatTime(rd.timeLeft)}`;
    const won = lastResult && rd.phase === "over" ? (lastResult.winner === null ? "draw" : `P${lastResult.winner + 1} wins`) : "";
    phaseEl.textContent = rd.phase === "over" ? `round over · ${won}` : rd.phase;
  } else {
    scoreEl.textContent = "Waiting for the game…";
    phaseEl.textContent = "";
  }

  // During the between-rounds pause, play the round's replay over the live view.
  if (rd?.phase === "over" && lastResult) {
    const title = lastResult.winner === null ? "Draw" : `Player ${lastResult.winner + 1} won the round`;
    reveal.show(lastResult, { myIndex: null, title });
    reveal.frame(now);
  } else {
    if (reveal.visible) reveal.hide();
    overview.render(full ? liveFrame(full, liveCfg.C) : null, now, liveCfg);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
