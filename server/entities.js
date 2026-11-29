// Reflector registry (PLAN 5.5). Every moving thing that can return an echo or
// absorb a torpedo is one entry here. Pings, torpedo checks, the visible list and
// the spectator stream iterate the registry, never a hard-coded list of kinds,
// so a future decoy is one new kind plus a way to spawn it.
//
// Entry shape:
//   { id, kind, x, y, vx, vy, h, R, radius, absorbsTorpedo, visibleAs, alive,
//     update(dt, ctx) }
//   visibleAs: the protocol `visible.kind` to show it as, or null to never show it.

import { VISIBLE_KINDS } from "../shared/protocol.js";
import { wrapAngle, clamp } from "../shared/math.js";

export function createRegistry() {
  const items = [];
  let nextId = 1;
  return {
    add(entry) {
      if (entry.id == null) entry.id = `${entry.kind[0]}${nextId++}`;
      items.push(entry);
      return entry;
    },
    remove(entry) {
      entry.alive = false;
      const i = items.indexOf(entry);
      if (i >= 0) items.splice(i, 1);
    },
    all() {
      return items;
    },
    ofKind(kind) {
      return items.filter((e) => e.kind === kind);
    },
    clear(keep = () => false) {
      for (let i = items.length - 1; i >= 0; i--) if (!keep(items[i])) items.splice(i, 1);
    },
  };
}

/** Generic reflector with constant velocity. Also the test hook / decoy path. */
export function makeReflector(cfg, o) {
  const kind = o.kind;
  const vx = o.vx ?? 0;
  const vy = o.vy ?? 0;
  return {
    id: o.id ?? null,
    kind,
    x: o.x,
    y: o.y,
    vx,
    vy,
    h: o.h ?? (vx || vy ? Math.atan2(vy, vx) : 0),
    R: o.R ?? cfg.REFLECT[kind] ?? 0.5,
    fixedR: o.R !== undefined, // an explicit R wins; otherwise the sim reads cfg.REFLECT live
    radius: o.radius ?? 3,
    absorbsTorpedo: !!o.absorbsTorpedo,
    visibleAs: o.visibleAs !== undefined ? o.visibleAs : VISIBLE_KINDS.includes(kind) ? kind : null,
    alive: true,
    update:
      o.update ??
      function (dt) {
        this.x += this.vx * dt;
        this.y += this.vy * dt;
      },
  };
}

/**
 * A fish. Wanders with a slowly changing heading, loosely follows its school,
 * bounces off the arena edge and rocks.
 */
export function makeFish(cfg, { x, y, h, school, rand }) {
  const fish = makeReflector(cfg, {
    kind: "fish",
    x,
    y,
    h,
    radius: cfg.FISH_RADIUS,
    absorbsTorpedo: true,
  });
  fish.school = school;
  fish.speedK = 0.7 + rand() * 0.6;
  fish.update = function (dt, ctx) {
    const s = this.school;
    // Steer toward the school's heading and a little toward its centre.
    let target = s.h;
    const dx = s.cx - this.x;
    const dy = s.cy - this.y;
    if (dx * dx + dy * dy > 30 * 30) target = Math.atan2(dy, dx);
    const turn = clamp(wrapAngle(target - this.h), -1.5 * dt, 1.5 * dt);
    this.h = wrapAngle(this.h + turn + (ctx.rand() - 0.5) * 0.4 * dt);
    const sp = cfg.FISH_SPEED * this.speedK;
    this.vx = Math.cos(this.h) * sp;
    this.vy = Math.sin(this.h) * sp;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    // Bounce off the current arena edge.
    const b = ctx.bounds;
    const r = this.radius;
    if (this.x < b.x0 + r || this.x > b.x1 - r) {
      this.x = clamp(this.x, b.x0 + r, b.x1 - r);
      this.vx = -this.vx;
      this.h = Math.atan2(this.vy, this.vx);
    }
    if (this.y < b.y0 + r || this.y > b.y1 - r) {
      this.y = clamp(this.y, b.y0 + r, b.y1 - r);
      this.vy = -this.vy;
      this.h = Math.atan2(this.vy, this.vx);
    }
    // Bounce off rocks.
    for (const rk of ctx.rocks) {
      const ox = this.x - rk.x;
      const oy = this.y - rk.y;
      const d = Math.hypot(ox, oy);
      const min = rk.r + r;
      if (d < min && d > 0) {
        this.x = rk.x + (ox / d) * min;
        this.y = rk.y + (oy / d) * min;
        this.h = Math.atan2(oy, ox);
        this.vx = Math.cos(this.h) * sp;
        this.vy = Math.sin(this.h) * sp;
      }
    }
  };
  return fish;
}

/**
 * An angler fish: big, solitary and slow, with a glowing lure (the client draws it).
 * Counts as a fish for echoes and torpedoes; `variant` tells the view what to draw.
 */
export function makeAngler(cfg, { x, y, h, rand }) {
  const fish = makeReflector(cfg, { kind: "fish", x, y, h, radius: ANGLER_RADIUS, absorbsTorpedo: true });
  fish.variant = "angler";
  fish.update = function (dt, ctx) {
    // Drift on a slowly wandering heading, turning away from edges and rocks.
    this.h = wrapAngle(this.h + (ctx.rand() - 0.5) * 0.6 * dt);
    const b = ctx.bounds;
    const m = 50;
    if (this.x < b.x0 + m || this.x > b.x1 - m || this.y < b.y0 + m || this.y > b.y1 - m) {
      const toMid = Math.atan2((b.y0 + b.y1) / 2 - this.y, (b.x0 + b.x1) / 2 - this.x);
      this.h = wrapAngle(this.h + clamp(wrapAngle(toMid - this.h), -dt, dt));
    }
    for (const rk of ctx.rocks) {
      const ox = this.x - rk.x;
      const oy = this.y - rk.y;
      const d = Math.hypot(ox, oy);
      if (d < rk.r + this.radius + 10 && d > 0) this.h = wrapAngle(this.h + clamp(wrapAngle(Math.atan2(oy, ox) - this.h), -2 * dt, 2 * dt));
    }
    this.vx = Math.cos(this.h) * ANGLER_SPEED;
    this.vy = Math.sin(this.h) * ANGLER_SPEED;
    this.x = clamp(this.x + this.vx * dt, b.x0 + this.radius, b.x1 - this.radius);
    this.y = clamp(this.y + this.vy * dt, b.y0 + this.radius, b.y1 - this.radius);
  };
  return fish;
}
const ANGLER_RADIUS = 6;
const ANGLER_SPEED = 6;

/** Updates the shared school state (centroid and slowly wandering heading). */
export function updateSchools(schools, fish, dt, rand, bounds) {
  for (const s of schools) {
    let n = 0;
    let sx = 0;
    let sy = 0;
    for (const f of fish) {
      if (f.school !== s || !f.alive) continue;
      sx += f.x;
      sy += f.y;
      n++;
    }
    if (n > 0) {
      s.cx = sx / n;
      s.cy = sy / n;
    }
    s.h = wrapAngle(s.h + (rand() - 0.5) * 0.8 * dt);
    // Near the edge, the school turns back toward the middle.
    if (bounds) {
      const m = 60;
      if (s.cx < bounds.x0 + m || s.cx > bounds.x1 - m || s.cy < bounds.y0 + m || s.cy > bounds.y1 - m) {
        const toMid = Math.atan2((bounds.y0 + bounds.y1) / 2 - s.cy, (bounds.x0 + bounds.x1) / 2 - s.cx);
        s.h = wrapAngle(s.h + clamp(wrapAngle(toMid - s.h), -1.5 * dt, 1.5 * dt));
      }
    }
  }
}
