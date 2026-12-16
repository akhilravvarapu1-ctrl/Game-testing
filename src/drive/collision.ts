/**
 * What the player's car can hit: the curb lines of every city block (sidewalks, buildings, parks),
 * the river channel away from the bridges, the edge of the street grid, and the traffic cars.
 *
 * The car is a box (2.06 m x 4.64 m). Contacts are found by testing the car's corners and edge
 * points against each obstacle and the obstacle's corners against the car, and are resolved with
 * a position push-out plus an impulse (restitution and friction) that also spins the car.
 */
import { BRIDGES_Z, Layout, MAIN_HW, RIVER, mainLines } from '../city/layout';
import type { Vehicle } from './physics';

export interface Rect { x0: number; z0: number; x1: number; z1: number }
/** An oriented box: centre, heading (forward = (sin h, cos h)), half length and half width. */
export interface OBox { x: number; z: number; h: number; hl: number; hw: number; vx?: number; vz?: number }
export interface Contact { px: number; pz: number; nx: number; nz: number; depth: number; ovx: number; ovz: number }

export const CAR_HALF_LEN = 2.32;
export const CAR_HALF_WID = 1.03;
/** The car body is centred 0.17 m ahead of the centre of gravity. */
export const BODY_AHEAD = 0.17;

const CELL = 60;
export const GRID_LIMIT = mainLines[mainLines.length - 1] + MAIN_HW;

export class World {
  rects: Rect[] = [];
  private grid = new Map<number, number[]>();

  constructor(layout: Layout) {
    for (const b of layout.blocks) this.rects.push({ x0: b.x0, z0: b.z0, x1: b.x1, z1: b.z1 });
    // the river runs through the park blocks; close the gaps where no bridge crosses
    const rx0 = RIVER.x - 150 + MAIN_HW, rx1 = RIVER.x + 150 - MAIN_HW;
    for (const c of mainLines) {
      if (BRIDGES_Z.includes(c)) continue;
      this.rects.push({ x0: rx0, x1: rx1, z0: c - MAIN_HW - 0.5, z1: c + MAIN_HW + 0.5 });
    }
    // the street grid ends at the outer main roads
    const L = GRID_LIMIT, F = 400;
    this.rects.push({ x0: -L - F, x1: -L, z0: -L - F, z1: L + F });
    this.rects.push({ x0: L, x1: L + F, z0: -L - F, z1: L + F });
    this.rects.push({ x0: -L - F, x1: L + F, z0: -L - F, z1: -L });
    this.rects.push({ x0: -L - F, x1: L + F, z0: L, z1: L + F });
    this.rects.forEach((r, i) => {
      for (let gx = Math.floor(r.x0 / CELL); gx <= Math.floor(r.x1 / CELL); gx++)
        for (let gz = Math.floor(r.z0 / CELL); gz <= Math.floor(r.z1 / CELL); gz++) {
          const k = this.key(gx, gz);
          let a = this.grid.get(k);
          if (!a) this.grid.set(k, (a = []));
          a.push(i);
        }
    });
  }

  private key(gx: number, gz: number) { return (gx + 1000) * 4096 + (gz + 1000); }

  /** Rects that may touch a circle. */
  near(x: number, z: number, r: number, out: Set<number>) {
    out.clear();
    for (let gx = Math.floor((x - r) / CELL); gx <= Math.floor((x + r) / CELL); gx++)
      for (let gz = Math.floor((z - r) / CELL); gz <= Math.floor((z + r) / CELL); gz++) {
        const a = this.grid.get(this.key(gx, gz));
        if (a) for (const i of a) out.add(i);
      }
    return out;
  }

  /** Is a point on open road (not inside any block)? */
  free(x: number, z: number, margin = 0) {
    const s = this.near(x, z, margin + 1, new Set());
    for (const i of s) {
      const r = this.rects[i];
      if (x > r.x0 - margin && x < r.x1 + margin && z > r.z0 - margin && z < r.z1 + margin) return false;
    }
    return true;
  }

  /** Push a point (a camera) out of blocks so it stays over the road. */
  clampPoint(p: { x: number; z: number }, margin = 0.6) {
    const s = this.near(p.x, p.z, margin + 1, new Set());
    for (const i of s) {
      const r = this.rects[i];
      const x0 = r.x0 - margin, x1 = r.x1 + margin, z0 = r.z0 - margin, z1 = r.z1 + margin;
      if (p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1) {
        const dl = p.x - x0, dr = x1 - p.x, dt = p.z - z0, db = z1 - p.z;
        const m = Math.min(dl, dr, dt, db);
        if (m === dl) p.x = x0; else if (m === dr) p.x = x1; else if (m === dt) p.z = z0; else p.z = z1;
      }
    }
  }
}

function corners(b: OBox, extra: boolean) {
  const fx = Math.sin(b.h), fz = Math.cos(b.h);
  const rx = -fz, rz = fx; // right
  const pts: [number, number][] = [];
  const us = extra ? [-1, -0.5, 0, 0.5, 1] : [-1, 1];
  for (const sl of us) for (const sw of [-1, 1]) {
    pts.push([b.x + fx * b.hl * sl + rx * b.hw * sw, b.z + fz * b.hl * sl + rz * b.hw * sw]);
  }
  if (extra) { pts.push([b.x + fx * b.hl, b.z + fz * b.hl], [b.x - fx * b.hl, b.z - fz * b.hl]); }
  return pts;
}

/** Deepest point of `car` inside rect r, or rect corner inside the car. Normal points from the obstacle to the car. */
function rectContact(car: OBox, r: Rect, out: Contact): boolean {
  let best = 0;
  for (const [px, pz] of corners(car, true)) {
    if (px <= r.x0 || px >= r.x1 || pz <= r.z0 || pz >= r.z1) continue;
    const d = [px - r.x0, r.x1 - px, pz - r.z0, r.z1 - pz];
    const m = Math.min(...d);
    if (m > best) {
      best = m;
      const k = d.indexOf(m);
      out.px = px; out.pz = pz; out.depth = m;
      out.nx = k === 0 ? -1 : k === 1 ? 1 : 0;
      out.nz = k === 2 ? -1 : k === 3 ? 1 : 0;
    }
  }
  // rect corners poking into the side of the car
  const fx = Math.sin(car.h), fz = Math.cos(car.h);
  for (const [px, pz] of [[r.x0, r.z0], [r.x1, r.z0], [r.x0, r.z1], [r.x1, r.z1]]) {
    const dx = px - car.x, dz = pz - car.z;
    const u = dx * fx + dz * fz, v = dx * -fz + dz * fx;
    if (Math.abs(u) >= car.hl || Math.abs(v) >= car.hw) continue;
    const du = car.hl - Math.abs(u), dv = car.hw - Math.abs(v);
    const m = Math.min(du, dv);
    if (m > best) {
      best = m;
      out.px = px; out.pz = pz; out.depth = m;
      // push the car away from the corner along its own axis
      if (du < dv) { out.nx = -Math.sign(u) * fx; out.nz = -Math.sign(u) * fz; }
      else { out.nx = Math.sign(v) * fz; out.nz = -Math.sign(v) * fx; }
    }
  }
  out.ovx = out.ovz = 0;
  return best > 0;
}

function boxContact(car: OBox, o: OBox, out: Contact): boolean {
  let best = 0;
  const test = (a: OBox, b: OBox, flip: boolean, extra: boolean) => {
    const fx = Math.sin(b.h), fz = Math.cos(b.h);
    for (const [px, pz] of corners(a, extra)) {
      const dx = px - b.x, dz = pz - b.z;
      const u = dx * fx + dz * fz, v = dx * -fz + dz * fx;
      if (Math.abs(u) >= b.hl || Math.abs(v) >= b.hw) continue;
      const du = b.hl - Math.abs(u), dv = b.hw - Math.abs(v);
      const m = Math.min(du, dv);
      if (m <= best) continue;
      best = m;
      let nx: number, nz: number;
      if (du < dv) { nx = Math.sign(u) * fx; nz = Math.sign(u) * fz; }
      else { nx = Math.sign(v) * -fz; nz = Math.sign(v) * fx; }
      // (nx, nz) points out of b through the point; we want obstacle -> car
      if (flip) { nx = -nx; nz = -nz; }
      out.px = px; out.pz = pz; out.depth = m; out.nx = nx; out.nz = nz;
    }
  };
  test(car, o, false, true);   // car points inside the other car: push the car outwards
  test(o, car, true, false);   // other car's corners inside ours: push the car away from them
  out.ovx = o.vx ?? 0; out.ovz = o.vz ?? 0;
  return best > 0;
}

/**
 * Resolve contacts for the vehicle against the world and nearby boxes.
 * Returns the hardest impact speed (m/s, along the contact normal) this step.
 */
export function collide(v: Vehicle, world: World, boxes: OBox[], tmp: Set<number>): number {
  const c: Contact = { px: 0, pz: 0, nx: 0, nz: 0, depth: 0, ovx: 0, ovz: 0 };
  let impact = 0;
  for (let iter = 0; iter < 3; iter++) {
    const fx = Math.sin(v.h), fz = Math.cos(v.h);
    const car: OBox = { x: v.x + fx * BODY_AHEAD, z: v.z + fz * BODY_AHEAD, h: v.h, hl: CAR_HALF_LEN, hw: CAR_HALF_WID };
    let found = false;
    let deepest: Contact | null = null;
    world.near(car.x, car.z, 4, tmp);
    for (const i of tmp) {
      if (rectContact(car, world.rects[i], c) && (!deepest || c.depth > deepest.depth)) deepest = { ...c };
    }
    for (const o of boxes) {
      const dx = o.x - car.x, dz = o.z - car.z;
      if (dx * dx + dz * dz > 64) continue;
      if (boxContact(car, o, c) && (!deepest || c.depth > deepest.depth)) deepest = { ...c };
    }
    if (deepest) {
      found = true;
      impact = Math.max(impact, resolve(v, deepest, deepest.ovx !== 0 || deepest.ovz !== 0 ? 0.25 : 0.12));
    }
    if (!found) break;
  }
  return impact;
}

function resolve(v: Vehicle, c: Contact, e: number) {
  const s = v.spec;
  // push out
  v.x += c.nx * (c.depth + 0.002);
  v.z += c.nz * (c.depth + 0.002);
  // impulse at the contact point (2D rigid body; yaw + = turning left)
  const rx = c.px - v.x, rz = c.pz - v.z;
  // velocity of the contact point: v + omega x r, with omega x r = yaw * (rz, -rx)
  const pvx = v.vx + v.yawRate * rz - c.ovx;
  const pvz = v.vz - v.yawRate * rx - c.ovz;
  const vn = pvx * c.nx + pvz * c.nz;
  if (vn >= 0) return 0;
  const crossN = rz * c.nx - rx * c.nz;
  const jn = (-(1 + e) * vn) / (1 / s.mass + (crossN * crossN) / s.izz);
  v.vx += (jn * c.nx) / s.mass;
  v.vz += (jn * c.nz) / s.mass;
  v.yawRate += (crossN * jn) / s.izz;
  // friction along the wall
  const tx = -c.nz, tz = c.nx;
  const vt = pvx * tx + pvz * tz;
  const crossT = rz * tx - rx * tz;
  let jt = -vt / (1 / s.mass + (crossT * crossT) / s.izz);
  const lim = 0.3 * jn;
  jt = Math.max(-lim, Math.min(lim, jt));
  v.vx += (jt * tx) / s.mass;
  v.vz += (jt * tz) / s.mass;
  v.yawRate += (crossT * jt) / s.izz;
  return -vn;
}
