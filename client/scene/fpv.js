// First-person 3D view: the camera sits in your sub's window. The water is black
// beyond the lamp, so you see only what the server lights (state.visible), plus
// the seabed, marine snow and the arena edge when you are close to it.

import * as THREE from "three";
import { CONFIG } from "../../shared/config.js";
import { snowField, updateSnow, SNOW_RADIUS } from "../lib/refs.js";
import { createFader, fpvModel } from "../lib/scene-model.js";
import { createWorld, PLAYER_COLORS, HOSTILE_COLOR } from "./world.js";

const EYE = 7; // camera height above the seabed
const DEG = Math.PI / 180;

/** Vertical FOV that gives `hFov` across the screen, kept sane on portrait/ultrawide screens. */
export function verticalFov(hFov, aspect) {
  const v = 2 * Math.atan(Math.tan(hFov / 2) / aspect);
  return Math.min(Math.max(v, 30 * DEG), 95 * DEG);
}

export function createFpv(canvas, cfg = CONFIG) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const water = new THREE.Color(0x010810);
  scene.background = water;
  scene.fog = new THREE.FogExp2(water, 0.011);

  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 900);
  scene.add(camera);

  // Very dim fill so the seabed right under you is just readable.
  scene.add(new THREE.HemisphereLight(0x2f5866, 0x0a0806, 0.35));

  // The forward lamp: a spotlight cone matching VIEW_LAMP_RANGE / VIEW_FOV.
  const lamp = new THREE.SpotLight(0xe8f6ff, 260, cfg.VIEW_LAMP_RANGE * 1.6, cfg.VIEW_FOV / 2, 0.45, 1.1);
  lamp.position.set(0, -1, 0);
  camera.add(lamp);
  const lampTarget = new THREE.Object3D();
  lampTarget.position.set(0, -6, -50);
  camera.add(lampTarget);
  lamp.target = lampTarget;

  // The ambient glow all round the hull (VIEW_AMBIENT).
  const glow = new THREE.PointLight(0x7fb9c9, 40, cfg.VIEW_AMBIENT * 2.4, 1.3);
  camera.add(glow);

  const world = createWorld({ mode: "fpv" });
  scene.add(world.root);

  // Marine snow, world-anchored (reuses the pure snow field).
  const snow = snowField(0x5ea5, cfg.SNOW_COUNT * 2);
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(snow.particles.length * 3), 3));
  const snowPts = new THREE.Points(
    snowGeo,
    new THREE.PointsMaterial({ color: 0xcfe6e6, size: 0.45, transparent: true, opacity: 0.75, depthWrite: false }),
  );
  snowPts.frustumCulled = false;
  scene.add(snowPts);

  const fader = createFader(0.3);
  const stats = { items: 0, ms: 0 };

  function resize(w, h) {
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.fov = verticalFov(cfg.VIEW_FOV + 20 * DEG, camera.aspect) / DEG; // a little wider than the lamp
    camera.updateProjectionMatrix();
  }

  /**
   * state: reducer state (reads visible and round only), you: predicted own sub,
   * now: seconds, liveCfg: the room's current config.
   */
  function render(state, you, now = 0, liveCfg = cfg) {
    const t0 = performance.now();
    if (!you) {
      renderer.render(scene, camera);
      return stats;
    }
    lamp.distance = liveCfg.VIEW_LAMP_RANGE * 1.6;
    lamp.angle = liveCfg.VIEW_FOV / 2;
    glow.distance = liveCfg.VIEW_AMBIENT * 2.4;

    const sway = Math.sin(now * 0.7) * 0.35;
    camera.position.set(you.x, EYE + sway, you.y);
    camera.lookAt(you.x + Math.cos(you.h) * 50, EYE - 2.5 + sway, you.y + Math.sin(you.h) * 50);

    const model = fpvModel(state, you, now, fader);
    const rocks = [];
    const fish = [];
    const subs = [];
    const torps = [];
    for (const { item, alpha } of model.items) {
      if (item.kind === "rock" || item.kind === "wreck") rocks.push({ ...item, alpha });
      else if (item.kind === "fish") fish.push({ ...item, alpha });
      else if (item.kind === "sub") subs.push({ ...item, player: item.player ?? 1, hp: 1, alpha });
      else if (item.kind === "torpedo") {
        // Yours in your colour with its running light; anyone else's in hostile red.
        const color = item.mine ? PLAYER_COLORS[state.myIndex ?? 0] : HOSTILE_COLOR;
        torps.push({ ...item, color, alpha });
      }
      else fish.push({ ...item, alpha }); // unknown/reserved kinds: a small shape, never a crash
    }
    world.syncRocks(rocks);
    world.syncFish(fish, now);
    // Other subs in the light, each in its seat's colour.
    world.syncSubs(subs, now);
    world.syncTorps(torps);
    world.syncRings([], []);
    const alpha = {};
    for (const w of model.walls) alpha[w.side] = w.alpha * 0.9;
    world.syncWalls(state.round?.bounds, alpha, model.shrinking, now);

    updateSnow(snow, you, SNOW_RADIUS);
    const p = snowGeo.attributes.position;
    snow.particles.forEach((s, i) => p.setXYZ(i, s.x, EYE + s.z * 6, s.y));
    p.needsUpdate = true;

    renderer.render(scene, camera);
    stats.items = model.items.length;
    stats.nearestEdge = model.nearestEdge;
    stats.ms = performance.now() - t0;
    return stats;
  }

  return { render, resize, stats, renderer };
}
