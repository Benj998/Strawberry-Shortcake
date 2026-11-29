// Spectator / projector view (PLAN 6.8), in 3D: the whole truth from `full`
// messages. Both subs with their lamp cones, torpedoes, fish, rocks, ping rings,
// reflection rings off subs, and for each player a dashed line from where their
// recent enemy echo came from to where the enemy really is now. After each round
// it plays the fast-forward replay.

import { CONFIG, withOverrides } from "../shared/config.js";
import { wsUrl, parseConnectQuery } from "../shared/protocol.js";
import { liveFrame } from "./lib/scene-model.js";
import { formatTime } from "./hud.js";
import { matchSeats, seatName, winnerText, namesFrom, winsLine, sunkText } from "./lib/lobby-model.js";
import { renderNews } from "./news.js";
import { createNet } from "./net.js";
import { createOverview } from "./scene/overview.js";
import { createReveal } from "./reveal.js";
import { createSettings } from "./settings.js";

const { room } = parseConnectQuery(location.search);
const canvas = document.getElementById("map");
const statusEl = document.getElementById("status");
const scoreEl = document.querySelector(".spec-head .score");
const phaseEl = document.querySelector(".spec-head .phase");
document.querySelector(".spec-head .join").href = `./?room=${encodeURIComponent(room)}`;

let full = null;
const seenSunk = new Set();
const news = [];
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

/** Player names go into innerHTML for the coloured score line. */
const escapeHtml = (t) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function resize() {
  overview.resize(innerWidth, innerHeight);
}
addEventListener("resize", resize);
resize();

function frame() {
  const now = performance.now() / 1000;
  const rd = full?.round;
  const names = namesFrom(full?.lobby);
  // Sinkings: the stream repeats recent ones for a few seconds; show each once, timed locally.
  for (const e of full?.sunk ?? []) {
    if (!seenSunk.has(e.at)) {
      seenSunk.add(e.at);
      news.push({ ...e, at: now, key: e.at });
    }
  }
  renderNews(document.getElementById("news"), news, now, (n) => sunkText(n, null, names));
  if (rd?.phase === "wait") {
    // Between matches: who is in the lobby and who is ready.
    const here = (full.lobby?.players ?? []).filter((p) => p.connected);
    scoreEl.textContent = here.length ? `LOBBY  ${here.map((p) => `${seatName(p.seat, names)} ${p.ready ? "ready" : "…"}`).join(" · ")}` : "LOBBY  (nobody yet)";
    const wins = winsLine(full.lobby);
    phaseEl.textContent = wins ? `matches won: ${wins}` : "waiting for every player to be ready";
  } else if (rd) {
    const seats = matchSeats(full.lobby);
    const scores = (seats.length ? seats : [0, 1]).map((s) => `<span class="p${s}">${escapeHtml(seatName(s, names))} ${rd.scores[s] ?? 0}</span>`);
    scoreEl.innerHTML = `ROUND ${rd.n} &nbsp; ${scores.join(" · ")} &nbsp; ${formatTime(rd.timeLeft)}`;
    const won = lastResult && rd.phase === "over" ? winnerText(lastResult.winner, null, names) : "";
    phaseEl.textContent = rd.phase === "over" ? `round over · ${won}` : rd.phase;
  } else {
    scoreEl.textContent = "Waiting for the game…";
    phaseEl.textContent = "";
  }

  // During the between-rounds pause, play the round's replay over the live view.
  if (rd?.phase === "over" && lastResult) {
    const title = winnerText(lastResult.winner, null, names);
    reveal.show(lastResult, { myIndex: null, title, names });
    reveal.frame(now);
  } else {
    if (reveal.visible) reveal.hide();
    overview.render(full ? liveFrame(full, liveCfg.C) : null, now, liveCfg, { labelsFor: (seat) => seatName(seat, names) });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
