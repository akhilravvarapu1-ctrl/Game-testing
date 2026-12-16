import * as THREE from 'three';
import { Rng } from '../util/rng';
import { Block, Layout, QUAY, RIVER } from './layout';
import { Pieces, TENEMENT_HEIGHT } from './pieces';
import { SIDEWALK_Y } from './roads';

export interface Frontage {
  x: number; z: number;   // point on the facade, at street level
  nx: number; nz: number; // outward normal (towards the street)
  width: number;
  kind: 'shop' | 'blade' | 'billboard';
  y: number;              // centre height of the sign
  district: Block['district'];
}

export interface Plaza { x0: number; z0: number; x1: number; z1: number; }

const C = (h: number) => new THREE.Color(h);
const FACADE_MARKET = [0x8a4a3c, 0x9b7b4f, 0x4d7a78, 0xb7a993, 0x7a7d84, 0x8f5d6e, 0x5e6b8a, 0xa36b45].map(C);
const SHOP_LIGHT = [0xffd28a, 0xfff1d6, 0xff9ec7, 0x9ff0ff, 0xffb070, 0xc8ffb0].map(C);
const AWNING = [0xb3243a, 0x1f6f6a, 0x2c3f8f, 0xc98b1b, 0x6b2a7a, 0x1c1c22, 0xd04f2a].map(C);
const CROWN = [0x6ff3ff, 0xffffff, 0xff4fb8, 0xffb24a, 0x8f7bff].map(C);
const OFFICE = [0xbfc3c9, 0x8f949c, 0xc9b9a0, 0x6f747c].map(C);
const CONTAINER = [0xa8372b, 0x2a5aa0, 0x2f7d4a, 0xd0812a, 0x8a8f96, 0x6a2a5a, 0xc9b43a].map(C);
const CRANE = [0xe0a21b, 0xd8d8d0, 0x2f6fa8].map(C);

/** Facing angle so a piece's local +Z (its front) points along (nx, nz). */
const face = (nx: number, nz: number) => Math.atan2(nx, nz);

export function buildBuildings(layout: Layout, P: Pieces, rng: Rng) {
  const fronts: Frontage[] = [];
  const plazas: Plaza[] = [];
  for (const bl of layout.blocks) {
    const r = rng.fork(Math.round(bl.x0 * 7 + bl.z0 * 13));
    if (bl.kind === 'park') continue;
    if (bl.kind === 'quay') quay(bl, P, r);
    else if (bl.district === 'market') market(bl, P, r, fronts);
    else if (bl.district === 'spire') spire(bl, P, r, fronts, plazas);
    else if (bl.district === 'harbor') harbor(bl, P, r, fronts);
  }
  return { fronts, plazas };
}

/** Lot rectangle inside the sidewalk. */
function lot(bl: Block) {
  return { x0: bl.x0 + bl.walk, x1: bl.x1 - bl.walk, z0: bl.z0 + bl.walk, z1: bl.z1 - bl.walk };
}

// ---------------------------------------------------------------- Lantern Market
function market(bl: Block, P: Pieces, r: Rng, fronts: Frontage[]) {
  const L = lot(bl);
  const y = SIDEWALK_Y;
  // west edge strip: only the side facing the main road (east) is built as a street front
  const sides: { nx: number; nz: number }[] = bl.kind === 'edge'
    ? [{ nx: 1, nz: 0 }, { nx: 0, nz: 1 }, { nx: 0, nz: -1 }]
    : [{ nx: 0, nz: -1 }, { nx: 1, nz: 0 }, { nx: 0, nz: 1 }, { nx: -1, nz: 0 }];
  const depthN = r.range(13, 18), depthS = r.range(13, 18);
  for (const sd of sides) {
    const depth = sd.nz !== 0 ? (sd.nz < 0 ? depthN : depthS) : r.range(13, 18);
    // run along the side; north/south sides span the full width, east/west fit between them
    let a: number, b: number, fx: number, fz: number;
    if (sd.nz !== 0) {
      a = L.x0; b = L.x1;
      fz = sd.nz < 0 ? L.z0 : L.z1;
      fx = 0;
    } else {
      a = L.z0 + depthN; b = L.z1 - depthS;
      fx = sd.nx < 0 ? L.x0 : L.x1;
      fz = 0;
    }
    let t = a;
    while (b - t > 5) {
      let w = r.range(7, 13);
      if (b - (t + w) < 6) w = b - t;
      const mid = t + w / 2;
      const x = sd.nz !== 0 ? mid : fx;
      const z = sd.nz !== 0 ? fz : mid;
      const rot = face(sd.nx, sd.nz);
      const roll = r.next();
      const facade = r.pick(FACADE_MARKET);
      let h: number;
      if (roll < 0.55) {
        h = r.range(8.5, 15);
        P.shopHouse.place(x, y, z, rot, w - 0.25, h, depth, [facade, r.pick(SHOP_LIGHT), r.pick(AWNING)]);
        fronts.push({ x, z, nx: sd.nx, nz: sd.nz, width: w, kind: 'shop', y: y + 5.2, district: 'market' });
      } else if (roll < 0.83) {
        h = r.range(13, 27);
        P.walkUp.place(x, y, z, rot, w - 0.25, h, depth, [facade]);
      } else {
        h = TENEMENT_HEIGHT;
        P.tenement.place(x, y, z, rot, w - 0.25, 1, depth, [facade]);
      }
      if (roll >= 0.55 && r.chance(0.55)) {
        // vertical blade sign near one edge of the facade
        const edge = (w / 2 - 0.9) * (r.chance(0.5) ? 1 : -1);
        const tx = sd.nz !== 0 ? edge : 0, tz = sd.nz !== 0 ? 0 : edge;
        fronts.push({ x: x + tx, z: z + tz, nx: sd.nx, nz: sd.nz, width: 1.3, kind: 'blade',
                      y: y + Math.min(h - 4, r.range(7.5, 11)), district: 'market' });
      }
      if (r.chance(0.3)) {
        const cx = x - sd.nx * depth / 2, cz = z - sd.nz * depth / 2;
        P.roofClutter.place(cx, y + h, cz, rot + Math.PI / 2, 0.8, 0.8, 0.8);
      }
      t += w;
    }
  }
  // courtyard infill
  const ix0 = L.x0 + 20, ix1 = L.x1 - 20, iz0 = L.z0 + 20, iz1 = L.z1 - 20;
  if (ix1 - ix0 > 14 && iz1 - iz0 > 14 && r.chance(0.75)) {
    const w = (ix1 - ix0) * r.range(0.5, 0.9), d = (iz1 - iz0) * r.range(0.5, 0.9);
    const h = r.range(18, 34);
    P.walkUp.place((ix0 + ix1) / 2, y, (iz0 + iz1) / 2 + d / 2, 0, w, h, d, [r.pick(FACADE_MARKET)]);
    P.roofClutter.place((ix0 + ix1) / 2, y + h, (iz0 + iz1) / 2, 0, 1, 1, 1);
  }
}

// ---------------------------------------------------------------- Spire Row
function spire(bl: Block, P: Pieces, r: Rng, fronts: Frontage[], plazas: Plaza[]) {
  const L = lot(bl);
  const y = SIDEWALK_Y;
  const cx = (L.x0 + L.x1) / 2, cz = (L.z0 + L.z1) / 2;
  const W = L.x1 - L.x0, D = L.z1 - L.z0;
  if (bl.kind === 'normal' && r.chance(0.12)) {
    plazas.push({ ...L });
    return;
  }
  // taller towards the centre-north of the district
  const dist = Math.hypot(cx - 0, cz + 650);
  const f = Math.max(0, 1 - dist / 1300);
  const heightFor = () => (45 + 190 * Math.pow(f, 1.3)) * r.range(0.6, 1.2);
  const ph = r.range(9, 16);
  const offices = r.chance(0.3) || bl.kind === 'edge';
  if (!offices) {
    P.podium.place(cx, y, cz, 0, W - 2, ph, D - 2);
    const n = r.chance(0.45) ? 1 : r.int(2, 4);
    const spots = n === 1 ? [[0, 0]] : [[-0.25, -0.25], [0.25, 0.25], [0.25, -0.25], [-0.25, 0.25]].slice(0, n);
    for (const [ox, oz] of spots) {
      const s = n === 1 ? r.range(0.38, 0.5) * Math.min(W, D) : r.range(0.26, 0.36) * Math.min(W, D);
      const tx = cx + ox * W, tz = cz + oz * D;
      const h = heightFor();
      const sx = s * r.range(0.85, 1.15), sz = s * r.range(0.85, 1.15);
      P.glassTower.place(tx, y + ph, tz, 0, sx, h, sz);
      const ch = r.range(6, 16);
      P.towerCrown.place(tx, y + ph + h, tz, 0, sx, ch, sz, [r.pick(CROWN)]);
    }
    // big screens and shop signs on the podium, facing each main road
    const faces = [
      { nx: 0, nz: -1, x: cx, z: L.z0 + 1, len: W }, { nx: 1, nz: 0, x: L.x1 - 1, z: cz, len: D },
      { nx: 0, nz: 1, x: cx, z: L.z1 - 1, len: W }, { nx: -1, nz: 0, x: L.x0 + 1, z: cz, len: D },
    ];
    for (const fc of faces) {
      if (r.chance(0.5)) fronts.push({ x: fc.x, z: fc.z, nx: fc.nx, nz: fc.nz, width: 18, kind: 'billboard', y: y + ph - 4.5, district: 'spire' });
      for (const off of [-0.3, 0.3]) {
        if (!r.chance(0.6)) continue;
        const along = off * fc.len;
        fronts.push({ x: fc.x + (fc.nz !== 0 ? along : 0), z: fc.z + (fc.nx !== 0 ? along : 0), nx: fc.nx, nz: fc.nz,
                      width: 9, kind: 'shop', y: y + 4.2, district: 'spire' });
      }
    }
  } else {
    // a row of office slabs along the longer side
    const along = W >= D ? 'x' : 'z';
    const len = along === 'x' ? W : D, dep = along === 'x' ? D : W;
    const n = len > 90 ? 3 : 2;
    const gap = 6;
    const w = (len - gap * (n - 1)) / n;
    for (let k = 0; k < n; k++) {
      const t = -len / 2 + w / 2 + k * (w + gap);
      const h = heightFor() * 0.55 + 18;
      const px = along === 'x' ? cx + t : cx, pz = along === 'x' ? cz : cz + t;
      const sx = along === 'x' ? w : dep * 0.8, sz = along === 'x' ? dep * 0.8 : w;
      P.officeSlab.place(px, y, pz, 0, sx, h, sz, [r.pick(OFFICE)]);
      P.roofClutter.place(px, y + h * 1.015, pz, r.next() * 3, 1.2, 1.2, 1.2);
    }
  }
}

// ---------------------------------------------------------------- Harbor Works
function harbor(bl: Block, P: Pieces, r: Rng, fronts: Frontage[]) {
  const L = lot(bl);
  const y = SIDEWALK_Y;
  const W = L.x1 - L.x0, D = L.z1 - L.z0;
  if (W < 40 || D < 40) return;
  const tanks = r.chance(0.22) && W > 150 && D > 150;
  const cols = W > 200 ? 2 : 1, rows = D > 200 ? 3 : D > 100 ? 2 : 1;
  const cw = W / cols, rd = D / rows;
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x0 = L.x0 + i * cw, z0 = L.z0 + j * rd;
      const cx = x0 + cw / 2, cz = z0 + rd / 2;
      const roll = r.next();
      if (tanks && i === 0 && j === 0) {
        for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
          const s = r.range(16, 24);
          P.tank.place(x0 + cw * (0.27 + 0.46 * a), y, z0 + rd * (0.27 + 0.46 * b), 0, s, r.range(12, 20), s);
        }
      } else if (roll < 0.62) {
        const w = cw * r.range(0.62, 0.85), d = rd * r.range(0.55, 0.8);
        const h = r.range(10, 15);
        P.warehouse.place(cx, y, cz, 0, w, h, d, [C(r.pick([0x8b8f96, 0x6f7a6c, 0x7c6a5c, 0x4f6478]))]);
        if (r.chance(0.35)) fronts.push({ x: cx, z: cz + d / 2, nx: 0, nz: 1, width: 12, kind: 'shop', y: y + h * 0.62, district: 'harbor' });
      } else {
        containerYard(P, r, x0 + 6, z0 + 6, x0 + cw - 6, z0 + rd - 6);
      }
    }
  }
}

function containerYard(P: Pieces, r: Rng, x0: number, z0: number, x1: number, z1: number) {
  const y = SIDEWALK_Y;
  for (let z = z0 + 2; z + 2.5 < z1; z += 2.8) {
    if (r.chance(0.12)) { z += 4; continue; }
    for (let x = x0 + 6.2; x + 6.2 < x1; x += 12.6) {
      const hgt = r.int(0, 4);
      for (let k = 0; k < hgt; k++) P.container.place(x, y + k * 2.6, z, 0, 1, 1, 1, [r.pick(CONTAINER)]);
    }
  }
}

function quay(bl: Block, P: Pieces, r: Rng) {
  const L = lot(bl);
  const east = bl.x1 >= QUAY - 1 && bl.x0 > 0 && bl.z1 < QUAY - 1;
  const y = SIDEWALK_Y;
  if (east) {
    for (let z = L.z0 + 25; z < L.z1 - 20; z += r.range(60, 85)) {
      P.crane.place(QUAY - 22, y, z, 0, 1, 1, 1, [r.pick(CRANE)]);
    }
    containerYard(P, r, L.x0 + 4, L.z0 + 4, QUAY - 40, L.z1 - 4);
  } else {
    if (Math.abs((bl.x0 + bl.x1) / 2 - RIVER.x) < 200) return;
    for (let x = L.x0 + 25; x < L.x1 - 20; x += r.range(60, 85)) {
      P.crane.place(x, y, QUAY - 22, -Math.PI / 2, 1, 1, 1, [r.pick(CRANE)]);
    }
    containerYard(P, r, L.x0 + 4, L.z0 + 4, L.x1 - 4, QUAY - 40);
  }
}
