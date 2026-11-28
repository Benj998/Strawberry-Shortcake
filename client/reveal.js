// End-of-round review (PLAN 6.7): a fast-forward replay of the spectator view from
// result.replay, sped up to fit about REPLAY_TARGET_S seconds. Play/pause, scrub and
// skip. This is the only time a player sees anything but their own window.

import { CONFIG } from "../shared/config.js";
import { createReplayClock, replayFrameAt, replaySpeed } from "./lib/scene-model.js";

/** A one-frame "replay" from result.truth, for results without a recording. */
export function replayFromTruth(result) {
  const t = result?.truth;
  if (!t) return null;
  return {
    fps: 1,
    duration: 0,
    rocks: [],
    frames: [{ t: 0, s: (t.subs ?? []).map((s) => [s.x, s.y, s.h, 1]), tp: [], b: null }],
    rings: (t.pings ?? []).map((p) => ({ x: p.x, y: p.y, t0: -0.4, owner: p.owner })),
    reflections: [],
  };
}

/**
 * createReveal(root, {cfg}) -> {show(result, {myIndex, title}), hide(), frame(now), visible}
 * The 3D overview is created on first show (one WebGL context, reused every round).
 */
export function createReveal(root, { cfg = CONFIG } = {}) {
  root.classList.add("reveal");
  root.hidden = true;
  root.innerHTML = `
    <header><h2 class="title"></h2><p class="sub">What really happened <span class="speed"></span></p></header>
    <div class="stage"><canvas></canvas><div class="labels"></div></div>
    <footer>
      <button class="play" aria-label="Pause">❚❚</button>
      <input class="scrub" type="range" min="0" max="1" step="0.01" value="0" aria-label="Replay position">
      <span class="clock">0:00</span>
      <button class="skip">Skip ▶▶</button>
    </footer>`;
  const titleEl = root.querySelector(".title");
  const speedEl = root.querySelector(".speed");
  const scrub = root.querySelector(".scrub");
  const clockEl = root.querySelector(".clock");
  const playBtn = root.querySelector(".play");
  const canvas = root.querySelector("canvas");
  const labels = root.querySelector(".labels");

  let overview = null;
  let overviewLoading = null;
  let current = null; // {result, replay, clock, myIndex, paused, pausedAt}

  async function ensureOverview() {
    if (overview) return overview;
    overviewLoading ??= import("./scene/overview.js").then(({ createOverview }) => {
      overview = createOverview(canvas, { interactive: true, labels, cfg });
      resize();
      return overview;
    });
    return overviewLoading;
  }

  function resize() {
    if (!overview) return;
    const r = canvas.parentElement.getBoundingClientRect();
    overview.resize(Math.max(1, r.width), Math.max(1, r.height));
  }
  addEventListener("resize", resize);

  const now = () => performance.now() / 1000;

  scrub.addEventListener("input", () => {
    if (!current) return;
    current.clock.seek(Number(scrub.value) * current.replay.duration, now());
  });
  playBtn.addEventListener("click", () => {
    if (!current) return;
    if (current.paused) {
      current.clock.seek(current.pausedAt, now());
      current.paused = false;
    } else {
      current.pausedAt = current.clock.at(now()).t;
      current.paused = true;
    }
    playBtn.textContent = current.paused ? "▶" : "❚❚";
    playBtn.setAttribute("aria-label", current.paused ? "Play" : "Pause");
  });
  root.querySelector(".skip").addEventListener("click", () => current?.clock.skip());
  // Keys on the replay controls must not steer the sub.
  root.addEventListener("keydown", (e) => e.stopPropagation());

  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return {
    get visible() {
      return !root.hidden;
    },
    show(result, { myIndex = null, title = "Round over" } = {}) {
      titleEl.textContent = title;
      root.hidden = false;
      if (current?.result === result) return;
      const replay = result?.replay?.frames?.length ? result.replay : replayFromTruth(result);
      if (!replay) return;
      const duration = replay.duration ?? replay.frames.at(-1).t;
      const speed = replaySpeed(duration, cfg.REPLAY_TARGET_S);
      current = { result, replay, myIndex, clock: createReplayClock(duration, speed, now()), paused: false, pausedAt: 0 };
      speedEl.textContent = duration > 0 ? `· ×${speed.toFixed(speed < 10 ? 1 : 0)}` : "";
      playBtn.textContent = "❚❚";
      ensureOverview().then(() => {
        resize();
        overview.frameArena();
      });
    },
    hide() {
      root.hidden = true;
      current = null;
    },
    frame(t = now()) {
      if (root.hidden || !current || !overview) return;
      const { replay, clock, myIndex } = current;
      const at = current.paused ? { t: current.pausedAt, done: false } : clock.at(t);
      const frame = replayFrameAt(replay, at.t, replay.C ?? cfg.C);
      if (replay.duration > 0) {
        scrub.value = String(at.t / replay.duration);
        clockEl.textContent = `${fmt(at.t)} / ${fmt(replay.duration)}`;
      }
      const label = (i) => (myIndex === null || myIndex === undefined ? `P${i + 1}` : i === myIndex ? "YOU" : "THEM");
      overview.render(frame, t, cfg, { labelsFor: label });
    },
  };
}
