// The overview: a tilted 3D view of the whole arena, used by the spectator page and
// the end-of-round replay. Orbit with the mouse (drag to rotate, wheel to zoom,
// right-drag to pan). Draws a frame from scene-model.js liveFrame / replayFrameAt.

import * as THREE from "three";
import { OrbitControls } from "../vendor/OrbitControls.js";
import { CONFIG } from "../../shared/config.js";
import { createWorld, PLAYER_COLORS } from "./world.js";

const CENTER = new THREE.Vector3(CONFIG.ARENA_W / 2, 0, CONFIG.ARENA_H / 2);

export function createOverview(canvas, { interactive = true, labels = null, cfg = CONFIG } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const water = new THREE.Color(0x03121a);
  scene.background = water;
  scene.fog = new THREE.Fog(water, 1600, 4200);

  scene.add(new THREE.HemisphereLight(0x9fd0e0, 0x1b1712, 1.6));
  const sun = new THREE.DirectionalLight(0xd8f2ff, 1.8);
  sun.position.set(300, 900, 100);
  scene.add(sun);

  const world = createWorld({ mode: "overview" });
  scene.add(world.root);

  // The original arena outline, always shown faintly.
  const outline = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(
      [
        [0, 0],
        [cfg.ARENA_W, 0],
        [cfg.ARENA_W, cfg.ARENA_H],
        [0, cfg.ARENA_H],
      ].map(([x, z]) => new THREE.Vector3(x, 0.8, z)),
    ),
    new THREE.LineBasicMaterial({ color: 0x5fa8c0, transparent: true, opacity: 0.35 }),
  );
  scene.add(outline);

  const camera = new THREE.PerspectiveCamera(42, 16 / 9, 5, 8000);
  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(CENTER);
  controls.enableDamping = true;
  controls.maxPolarAngle = 1.32; // never below the seabed
  controls.minDistance = 150;
  controls.maxDistance = 3500;
  controls.enabled = interactive;

  // P1-P4 name tags, as DOM elements over the canvas.
  const tags = labels
    ? PLAYER_COLORS.map((_, i) => {
        const el = document.createElement("div");
        el.className = `tag p${i}`;
        el.textContent = `P${i + 1}`;
        labels.appendChild(el);
        return el;
      })
    : [];

  let fitted = false;
  /** Puts the camera where the whole arena fits the current aspect ratio. */
  function frameArena() {
    const vFov = (camera.fov * Math.PI) / 180;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    const needW = (cfg.ARENA_W * 1.12) / 2 / Math.tan(hFov / 2);
    const needH = (cfg.ARENA_H * 1.25) / 2 / Math.tan(vFov / 2);
    const d = Math.max(needW, needH);
    const tilt = 0.62; // radians from straight down
    camera.position.set(CENTER.x, Math.cos(tilt) * d, CENTER.z + Math.sin(tilt) * d);
    controls.target.copy(CENTER);
    controls.update();
  }

  function resize(w, h) {
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    if (!fitted || !interactive) {
      frameArena();
      fitted = true;
    }
  }

  const v = new THREE.Vector3();
  /** frame: {subs, torpedoes, fish, rocks, bounds, rings, reflections, echoLines, round}. */
  function render(frame, now = 0, liveCfg = cfg, { labelsFor = null } = {}) {
    if (frame) {
      world.syncRocks(frame.rocks.map((r) => ({ ...r })));
      world.syncFish(frame.fish, now);
      world.syncSubs(
        frame.subs.map((s, i) => ({ ...s, player: s.player ?? i })),
        now,
        { range: liveCfg.VIEW_LAMP_RANGE, fov: liveCfg.VIEW_FOV },
      );
      world.syncTorps(frame.torpedoes);
      world.syncRings(frame.rings, frame.reflections);
      const shrinking = !!frame.bounds && (frame.bounds.x0 > 0.5 || frame.bounds.y0 > 0.5);
      const a = 0.55;
      world.syncWalls(frame.bounds, { west: a, east: a, north: a, south: a }, shrinking, now);
      world.syncEchoLines(frame.echoLines);
    }
    controls.update();
    renderer.render(scene, camera);

    // Name tags follow the subs on screen.
    const rect = canvas.getBoundingClientRect();
    tags.forEach((el, i) => {
      const s = frame?.subs?.find((x, k) => (x.player ?? k) === i);
      if (!s) {
        el.style.display = "none";
        return;
      }
      v.set(s.x, 22, s.y).project(camera);
      const behind = v.z > 1;
      el.style.display = behind ? "none" : "";
      el.style.transform = `translate(${((v.x + 1) / 2) * rect.width}px, ${((1 - v.y) / 2) * rect.height}px) translate(-50%, -100%)`;
      el.textContent = labelsFor ? labelsFor(i) : `P${i + 1}`;
      el.style.color = `#${PLAYER_COLORS[i].toString(16).padStart(6, "0")}`;
    });
  }

  return { render, resize, frameArena, controls, renderer };
}
