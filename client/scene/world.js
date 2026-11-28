// Shared three.js meshes for the first-person view and the overview (spectator and
// replay). Everything here is drawing only: what to draw comes from the pure
// models in client/lib/scene-model.js.
//
// World -> 3D: world (x, y) -> three (X = x, Z = y), three Y is up.
// A heading h points along (cos h, 0, sin h); rotation.y = -h turns +X onto it.

import * as THREE from "three";
import { hashString, rng } from "../../shared/math.js";

export const PLAYER_COLORS = [0x78e6ff, 0xff966e];
const FISH_MAX = 160;
const SEABED_SIZE = 6000;

// --- Textures -------------------------------------------------------------------

function sandTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  const rand = rng(0x5a4d);
  g.fillStyle = "#3a3a30";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    const v = 40 + rand() * 40;
    g.fillStyle = `rgba(${v + 18}, ${v + 16}, ${v}, ${0.25 + rand() * 0.3})`;
    g.fillRect(rand() * 256, rand() * 256, 1 + rand() * 3, 1 + rand() * 2);
  }
  // Ripples.
  g.strokeStyle = "rgba(20, 22, 18, 0.35)";
  g.lineWidth = 2;
  for (let y = 0; y < 256; y += 16) {
    g.beginPath();
    for (let x = 0; x <= 256; x += 8) g.lineTo(x, y + Math.sin((x / 256) * Math.PI * 4 + y) * 3);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(SEABED_SIZE / 60, SEABED_SIZE / 60);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// --- Geometry ---------------------------------------------------------------------

/** A lumpy rock, the same shape every time for the same id. Unit radius. */
function rockGeometry(id) {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const rand = rng(hashString(String(id)));
  const bumps = Array.from({ length: 6 }, () => {
    const v = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1).normalize();
    return { v, w: 0.15 + rand() * 0.35 };
  });
  const pos = geo.attributes.position;
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    n.fromBufferAttribute(pos, i).normalize();
    let k = 0.85;
    for (const b of bumps) k += b.w * Math.max(0, n.dot(b.v)) ** 3;
    pos.setXYZ(i, n.x * k, n.y * k * 0.7, n.z * k);
  }
  geo.computeVertexNormals();
  return geo;
}

function subModel(color) {
  const g = new THREE.Group();
  const hull = new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.35, emissive: color, emissiveIntensity: 0.12 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1b2328, roughness: 0.7, metalness: 0.4 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(3, 12, 6, 14), hull);
  body.rotation.z = Math.PI / 2; // capsule axis Y -> X (forward)
  g.add(body);
  const sail = new THREE.Mesh(new THREE.BoxGeometry(4.5, 4, 1.6), hull);
  sail.position.set(1.5, 4, 0);
  g.add(sail);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.4, 7), dark);
  fin.position.set(-8, 0, 0);
  g.add(fin);
  const rudder = new THREE.Mesh(new THREE.BoxGeometry(2.5, 5, 0.4), dark);
  rudder.position.set(-8, 0, 0);
  g.add(rudder);
  // Lamp at the nose.
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfff6d8 }));
  lamp.position.set(9.2, 0, 0);
  g.add(lamp);
  g.userData.materials = [hull, dark, lamp.material];
  return g;
}

function torpedoModel(color) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.7, 0.7, 6, 10),
    new THREE.MeshStandardMaterial({ color: 0x9aa4a8, metalness: 0.6, roughness: 0.35 }),
  );
  body.rotation.z = Math.PI / 2;
  g.add(body);
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(1.3, 10, 8),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  glow.position.x = -3.5; // propeller wash
  g.add(glow);
  return g;
}

const wallVertex = `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const wallFragment = `
  uniform vec3 color; uniform float opacity; uniform float time; uniform vec2 size;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv * size / 12.0;
    vec2 g = abs(fract(p - 0.5) - 0.5) / fwidth(p);
    float line = 1.0 - min(min(g.x, g.y), 1.0);
    float scan = 0.5 + 0.5 * sin(vUv.y * 30.0 - time * 3.0);
    float fadeUp = 1.0 - smoothstep(0.55, 1.0, vUv.y);
    float a = opacity * fadeUp * (0.18 + 0.7 * line + 0.12 * scan);
    gl_FragColor = vec4(color, a);
  }`;

function wallMesh() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(0x7fdcff) }, opacity: { value: 0 }, time: { value: 0 }, size: { value: new THREE.Vector2(100, 60) } },
    vertexShader: wallVertex,
    fragmentShader: wallFragment,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  return new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
}

// --- The world ----------------------------------------------------------------------

/**
 * createWorld({mode}) -> {root, sync*(…)}. mode: "fpv" (dark, lamp-lit, fades) or
 * "overview" (lit from above, lamp cones, trails).
 */
export function createWorld({ mode = "overview" } = {}) {
  const root = new THREE.Group();
  const overview = mode === "overview";

  // Seabed.
  const seabed = new THREE.Mesh(
    new THREE.PlaneGeometry(SEABED_SIZE, SEABED_SIZE),
    new THREE.MeshStandardMaterial({ map: sandTexture(), roughness: 1, metalness: 0, color: overview ? 0x8a9a94 : 0xffffff }),
  );
  seabed.rotation.x = -Math.PI / 2;
  seabed.position.set(600, 0, 400);
  root.add(seabed);

  // --- Rocks and wrecks, keyed by id.
  const rocks = new Map();
  const rockMat = () => new THREE.MeshStandardMaterial({ color: 0x6b6156, roughness: 0.95, flatShading: true });
  const wreckMat = () => new THREE.MeshStandardMaterial({ color: 0x5a4636, roughness: 0.8, metalness: 0.45, flatShading: true });
  function makeRock(r) {
    if (r.kind === "wreck") {
      const g = new THREE.Group();
      const rand = rng(hashString(String(r.id)));
      const m = wreckMat();
      const hull = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 1.3, 4, 10), m);
      hull.rotation.z = Math.PI / 2 + (rand() - 0.5) * 0.3;
      hull.rotation.x = (rand() - 0.5) * 0.6;
      hull.position.y = 0.12;
      g.add(hull);
      const tower = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.4, 0.18), m);
      tower.position.set(0.1, 0.45, 0);
      tower.rotation.z = (rand() - 0.5) * 0.5;
      g.add(tower);
      g.rotation.y = rand() * Math.PI * 2;
      g.userData.materials = [m];
      return g;
    }
    const mesh = new THREE.Mesh(rockGeometry(r.id), rockMat());
    mesh.rotation.y = rng(hashString(String(r.id)) ^ 7)() * Math.PI * 2;
    mesh.userData.materials = [mesh.material];
    return mesh;
  }
  function setAlpha(obj, alpha) {
    for (const m of obj.userData.materials ?? []) {
      m.transparent = alpha < 1;
      m.opacity = alpha;
      m.depthWrite = alpha >= 1;
    }
    obj.visible = alpha > 0.001;
  }

  /** rocks: [{id, kind, x, y, r, alpha?}] */
  function syncRocks(list) {
    const live = new Set();
    for (const r of list) {
      const id = String(r.id);
      live.add(id);
      let obj = rocks.get(id);
      if (!obj) {
        obj = makeRock(r);
        rocks.set(id, obj);
        root.add(obj);
      }
      const rad = r.r ?? 20;
      obj.scale.set(rad, rad, rad);
      obj.position.set(r.x, r.kind === "wreck" ? 0 : rad * 0.25, r.y);
      setAlpha(obj, r.alpha ?? 1);
    }
    for (const [id, obj] of rocks) {
      if (live.has(id)) continue;
      root.remove(obj);
      obj.traverse((o) => o.geometry?.dispose());
      rocks.delete(id);
    }
  }

  // --- Fish: one instanced mesh.
  const fishGeo = new THREE.ConeGeometry(1.2, 4.5, 6);
  fishGeo.rotateZ(-Math.PI / 2); // tip along +X
  const fishMesh = new THREE.InstancedMesh(
    fishGeo,
    new THREE.MeshStandardMaterial({ color: 0x9fe8d8, emissive: 0x2a8f86, emissiveIntensity: overview ? 0.6 : 0.25, roughness: 0.5 }),
    FISH_MAX,
  );
  fishMesh.count = 0;
  fishMesh.frustumCulled = false;
  root.add(fishMesh);
  const tmp = new THREE.Object3D();
  /** fish: [{x, y, h, alpha?}] */
  function syncFish(list, now = 0) {
    const n = Math.min(list.length, FISH_MAX);
    for (let i = 0; i < n; i++) {
      const f = list[i];
      const a = f.alpha ?? 1;
      tmp.position.set(f.x, 5 + Math.sin(now * 2 + i) * 0.8, f.y);
      tmp.rotation.set(0, -(f.h ?? 0), Math.sin(now * 6 + i * 1.7) * 0.15);
      const s = overview ? 1.6 * a : a;
      tmp.scale.set(s, s, s);
      tmp.updateMatrix();
      fishMesh.setMatrixAt(i, tmp.matrix);
    }
    fishMesh.count = n;
    fishMesh.instanceMatrix.needsUpdate = true;
  }

  // --- Subs, by player index.
  const subs = [subModel(PLAYER_COLORS[0]), subModel(PLAYER_COLORS[1])];
  const lampCones = [];
  for (let i = 0; i < 2; i++) {
    subs[i].visible = false;
    root.add(subs[i]);
    if (overview) {
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(1, 1, 24, 1, true),
        new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[i], transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
      );
      cone.geometry.translate(0, -0.5, 0); // apex at origin
      cone.geometry.rotateZ(Math.PI / 2); // opens along +X
      cone.visible = false;
      lampCones.push(cone);
      root.add(cone);
    }
  }
  /** subs: [{x, y, h, hp, player, alpha?}]; lamp: {range, fov} for overview cones. */
  function syncSubs(list, now = 0, lamp = null) {
    for (let i = 0; i < 2; i++) {
      const s = list.find((x) => (x.player ?? list.indexOf(x)) === i);
      const m = subs[i];
      if (!s) {
        m.visible = false;
        if (lampCones[i]) lampCones[i].visible = false;
        continue;
      }
      m.position.set(s.x, 8 + Math.sin(now * 1.3 + i) * 0.6, s.y);
      m.rotation.set(s.hp === 0 ? 0.9 : 0, -s.h, s.hp === 0 ? 0.6 : 0);
      setAlpha(m, s.alpha ?? 1);
      m.visible = (s.alpha ?? 1) > 0.001;
      const cone = lampCones[i];
      if (cone && lamp) {
        const w = Math.tan(lamp.fov / 2) * lamp.range;
        cone.position.copy(m.position);
        cone.rotation.set(0, -s.h, 0);
        cone.scale.set(lamp.range, w, w);
        cone.visible = s.hp !== 0;
      }
    }
  }

  // --- Torpedoes (pooled), with short trails in the overview.
  const torps = [];
  const trails = [];
  function syncTorps(list) {
    while (torps.length < list.length) {
      const t = torpedoModel(PLAYER_COLORS[torps.length % 2]);
      torps.push(t);
      root.add(t);
    }
    torps.forEach((t, i) => {
      const d = list[i];
      t.visible = !!d;
      if (!d) return;
      t.children[1].material.color.setHex(PLAYER_COLORS[d.owner] ?? 0xffffff);
      t.position.set(d.x, 7, d.y);
      t.rotation.set(0, -d.h, 0);
      setAlpha(t, d.alpha ?? 1);
      t.visible = (d.alpha ?? 1) > 0.001;
    });
    if (!overview) return;
    while (trails.length < list.length) {
      const geo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(2 * 3), 3));
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ transparent: true, opacity: 0.7 }));
      trails.push(line);
      root.add(line);
    }
    trails.forEach((line, i) => {
      const d = list[i];
      line.visible = !!d;
      if (!d) return;
      const p = line.geometry.attributes.position;
      p.setXYZ(0, d.x, 7, d.y);
      p.setXYZ(1, d.x - Math.cos(d.h) * 60, 7, d.y - Math.sin(d.h) * 60);
      p.needsUpdate = true;
      line.material.color.setHex(PLAYER_COLORS[d.owner] ?? 0xffffff);
    });
  }

  // --- Rings on the seabed: pings (thick) and reflections (thin, brighter).
  const ringGeo = new THREE.RingGeometry(0.985, 1, 160);
  ringGeo.rotateX(-Math.PI / 2);
  const reflGeo = new THREE.RingGeometry(0.975, 1, 120);
  reflGeo.rotateX(-Math.PI / 2);
  const ringPool = [];
  function syncRings(pings, reflections) {
    const all = [...pings.map((r) => ({ ...r, refl: false })), ...reflections.map((r) => ({ ...r, refl: true }))];
    while (ringPool.length < all.length) {
      const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      ringPool.push(m);
      root.add(m);
    }
    ringPool.forEach((m, i) => {
      const r = all[i];
      m.visible = !!r && r.r > 0.5;
      if (!m.visible) return;
      m.geometry = r.refl ? reflGeo : ringGeo;
      m.position.set(r.x, r.refl ? 2.5 : 1.5, r.y);
      m.scale.set(r.r, 1, r.r);
      const c = new THREE.Color(PLAYER_COLORS[r.owner] ?? 0xffffff);
      if (r.refl) c.lerp(new THREE.Color(0xffffff), 0.5);
      m.material.color.copy(c);
      m.material.opacity = (r.refl ? 0.9 : 0.75) * Math.max(0, r.fade ?? 1);
    });
  }

  // --- Arena edge: four glowing grid walls.
  const walls = { west: wallMesh(), east: wallMesh(), north: wallMesh(), south: wallMesh() };
  for (const w of Object.values(walls)) root.add(w);
  const WALL_H = overview ? 40 : 70;
  /** bounds {x0,y0,x1,y1}; alpha per side (0..1); shrinking turns them orange. */
  function syncWalls(bounds, alpha = {}, shrinking = false, now = 0) {
    if (!bounds) {
      for (const w of Object.values(walls)) w.visible = false;
      return;
    }
    const W = bounds.x1 - bounds.x0;
    const H = bounds.y1 - bounds.y0;
    const place = (w, x, z, len, rotY) => {
      w.position.set(x, WALL_H / 2, z);
      w.rotation.set(0, rotY, 0);
      w.scale.set(len, WALL_H, 1);
      w.material.uniforms.size.value.set(len, WALL_H);
    };
    place(walls.north, bounds.x0 + W / 2, bounds.y0, W, 0);
    place(walls.south, bounds.x0 + W / 2, bounds.y1, W, 0);
    place(walls.west, bounds.x0, bounds.y0 + H / 2, H, Math.PI / 2);
    place(walls.east, bounds.x1, bounds.y0 + H / 2, H, Math.PI / 2);
    for (const [side, w] of Object.entries(walls)) {
      const a = alpha[side] ?? 0;
      w.visible = a > 0.001;
      w.material.uniforms.opacity.value = a;
      w.material.uniforms.time.value = now;
      w.material.uniforms.color.value.setHex(shrinking ? 0xffa04a : 0x7fdcff);
    }
  }

  // --- Echo -> truth lines (overview only).
  const echoGroup = new THREE.Group();
  root.add(echoGroup);
  function syncEchoLines(lines) {
    while (echoGroup.children.length) {
      const c = echoGroup.children.pop();
      c.geometry.dispose();
      c.material.dispose();
    }
    for (const l of lines ?? []) {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(l.x0, 9, l.y0), new THREE.Vector3(l.x1, 9, l.y1)]);
      const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: PLAYER_COLORS[l.player] ?? 0xffffff, dashSize: 8, gapSize: 6, transparent: true, opacity: 0.85 }));
      line.computeLineDistances();
      const dot = new THREE.Mesh(new THREE.SphereGeometry(3, 8, 6), new THREE.MeshBasicMaterial({ color: PLAYER_COLORS[l.player] ?? 0xffffff, transparent: true, opacity: 0.8 }));
      dot.position.set(l.x0, 9, l.y0);
      echoGroup.add(line, dot);
    }
  }

  return { root, seabed, subs, syncRocks, syncFish, syncSubs, syncTorps, syncRings, syncWalls, syncEchoLines };
}
