import * as THREE from 'three';
import { GeoBuilder } from '../util/geo';
import { Piece } from '../util/instancing';
import { BEVEL_ATTRS } from './interior';
import { bevelled, facadeMaterial, glow, shopfrontMaterial, std } from './materials';

/**
 * The 12 reusable building pieces. Each is built once and drawn many times with
 * instancing; size, rotation and tint change per copy.
 *
 * Unit convention: footprint x in [-0.5, 0.5]; height y in [0, 1] unless a part is
 * fixed in metres (scaleMask). Pieces with a street front use z in [-1, 0] with the
 * front face at z = 0, so shop fronts, awnings and balconies stay a real-world size.
 */

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// roofs of rounded shells take the same bevel offsets as their walls
const roof = bevelled(std(0x0c0d10, 0.92));
const roofLight = bevelled(std(0x23242a, 0.85));
/** Builder for parts drawn with a facade (or bevelled) material: those read the bevel offsets. */
const facadeBuilder = () => new GeoBuilder(BEVEL_ATTRS);
const trim = std(0x3a3b40, 0.6);
const steel = std(0x2b2e33, 0.45, 0.6);

export const facades = {
  glass: facadeMaterial({ color: 0x0f1520, rough: 0.22, metal: 0.35, cell: [1.6, 3.8], frame: [0.06, 0.1], lit: 0.30,
                          colA: 0xb5e6ff, colB: 0xfff0d0, strength: 0.9, glass: 0x070b12,
                          margin: 0.6, topMargin: 0.6, recess: 0.05, room: 1, glassT: 0.6, reflK: 1.5 }),
  office: facadeMaterial({ color: 0x55565c, rough: 0.8, cell: [3.0, 3.6], frame: [0.04, 0.26], lit: 0.38,
                           colA: 0xfff2da, colB: 0xcfe8ff, strength: 0.8, margin: 0.9, topMargin: 1.6, recess: 0.18, bands: true, room: 1 }),
  podium: facadeMaterial({ color: 0x24252b, rough: 0.5, cell: [3.4, 4.6], frame: [0.05, 0.12], lit: 0.55,
                           colA: 0xffc98a, colB: 0xbfe0ff, strength: 0.55, margin: 0.8, topMargin: 1.4, recess: 0.25, room: 2, glassT: 0.9 }),
  brick: facadeMaterial({ color: 0xffffff, rough: 0.85, cell: [3.2, 3.2], frame: [0.26, 0.2], lit: 0.42,
                          colA: 0xffb060, colB: 0xff9fb8, strength: 0.8, zr: [-1, 0], margin: 0.7, topMargin: 1.4,
                          recess: 0.2, doors: true, bands: true }),
  brickTenement: facadeMaterial({ color: 0xffffff, rough: 0.85, cell: [3.2, 3.2], frame: [0.26, 0.2], lit: 0.42,
                          colA: 0xffb060, colB: 0xff9fb8, strength: 0.8, zr: [-1, 0], topMul: 20.0, margin: 0.7,
                          topMargin: 1.0, recess: 0.2, doors: true, bands: true }),
  shopUpper: facadeMaterial({ color: 0xffffff, rough: 0.85, cell: [2.8, 3.2], frame: [0.22, 0.22], lit: 0.45,
                              colA: 0xffc070, colB: 0xffe0b0, strength: 0.8, y0: 4.4, zr: [-1, 0], margin: 0.6,
                              topMargin: 1.2, recess: 0.18, bands: true }),
  warehouse: facadeMaterial({ color: 0x3d4046, rough: 0.75, metal: 0.2, cell: [7.0, 9.0], frame: [0.3, 0.72], lit: 0.25,
                              colA: 0xffb347, colB: 0xffd27a, strength: 0.8, y0: 1.0, topMul: 0.72, margin: 2.0,
                              topMargin: 0.4, recess: 0.1, room: 3, glassT: 0.7, reflK: 0.8 }),
};

/** Box shell with rounded corners and roof edge (radius r metres): walls with material 0, roof with material 1. */
function shell(g: GeoBuilder, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, r: number) {
  g.roundedBox([x0, y0, z0], [x1, y1, z1], r, 0, 1);
}

// 1. Glass tower body (Spire Row)
function glassTower(): Piece {
  const g = facadeBuilder();
  shell(g, -0.5, 0.5, 0, 1, -0.5, 0.5, 0.5);
  return new Piece('glassTower', [{ geometry: g.build(), material: [facades.glass, roof] }]);
}

// 2. Tower crown: tapered top with light strips along the edges and an aircraft beacon
function towerCrown(): Piece {
  const body = facadeBuilder();
  const t = 0.72; // top size ratio
  const corners = (s: number, y: number) => [V(-s / 2, y, s / 2), V(s / 2, y, s / 2), V(s / 2, y, -s / 2), V(-s / 2, y, -s / 2)];
  const b0 = corners(1, 0), b1 = corners(t, 1);
  for (let k = 0; k < 4; k++) body.quad(b0[k], b0[(k + 1) % 4], b1[(k + 1) % 4], b1[k], 0);
  body.quad(b1[0], b1[1], b1[2], b1[3], 1);
  const lights = new GeoBuilder();
  const w = 0.025;
  for (let k = 0; k < 4; k++) {
    // vertical edge strips follow the taper
    const a = b0[k], c = b1[k];
    const mid = a.clone().lerp(c, 0.5);
    const dir = c.clone().sub(a);
    const len = dir.length();
    const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), dir.normalize(), new THREE.Vector3(0, 0, 1));
    m.setPosition(mid);
    lights.add(new THREE.BoxGeometry(w, w, len), 0, m);
    // top rim
    const n = b1[(k + 1) % 4];
    const rm = b1[k].clone().lerp(n, 0.5);
    const horiz = Math.abs(n.x - b1[k].x) > 0.01;
    lights.boxAt([rm.x, 1.0, rm.z], horiz ? [t, w, w] : [w, w, t], 0);
  }
  // mast
  const beacon = new GeoBuilder();
  body.boxAt([0, 1.25, 0], [0.03, 0.5, 0.03], 1);
  beacon.boxAt([0, 1.52, 0], [0.06, 0.05, 0.06], 0);
  return new Piece('towerCrown', [
    { geometry: body.build(), material: [facades.glass, steel] },
    { geometry: lights.build(), material: glow(0xffffff, 2.2), colorSlot: 0 },
    { geometry: beacon.build(), material: glow(0xff1a2a, 4) },
  ]);
}

// 3. Office slab with ribbon windows and a parapet
function officeSlab(): Piece {
  const g = facadeBuilder();
  shell(g, -0.5, 0.5, 0, 1, -0.5, 0.5, 0.4);
  g.box([-0.5, 1, -0.5], [0.5, 1.015, -0.48], 2);
  g.box([-0.5, 1, 0.48], [0.5, 1.015, 0.5], 2);
  g.box([-0.5, 1, -0.5], [-0.48, 1.015, 0.5], 2);
  g.box([0.48, 1, -0.5], [0.5, 1.015, 0.5], 2);
  return new Piece('officeSlab', [{ geometry: g.build(), material: [facades.office, roofLight, trim], colorSlot: 0 }]);
}

// 4. Podium: wide base with tall, mostly lit lobby and retail floors
function podium(): Piece {
  const g = facadeBuilder();
  shell(g, -0.5, 0.5, 0, 1, -0.5, 0.5, 0.35);
  const lip = new GeoBuilder();
  lip.box([-0.51, 0.93, -0.51], [0.51, 1.0, 0.51], 0, 'px nx pz nz py');
  return new Piece('podium', [
    { geometry: g.build(), material: [facades.podium, roofLight] },
    { geometry: lip.build(), material: trim },
  ]);
}

// 5. Walk-up: 4-8 storey residential block with a cornice (Lantern Market)
function walkUp(): Piece {
  const g = facadeBuilder();
  shell(g, -0.5, 0.5, 0, 1, -1, 0, 0.12);
  g.box([-0.52, 0.965, -1.02], [0.52, 1.0, 0.02], 2, 'px nx pz nz py ny');
  return new Piece('walkUp', [{ geometry: g.build(), material: [facades.brick, roof, trim], colorSlot: 0 }]);
}

// 6. Shop house: lit ground-floor shop front, awning, flats above
function shopHouse(): Piece {
  const body = facadeBuilder();
  shell(body, -0.5, 0.5, 0, 1, -1, 0, 0.1);
  const front = new GeoBuilder();
  front.quad(V(-0.46, 0.25, 0.03), V(0.46, 0.25, 0.03), V(0.46, 3.5, 0.03), V(-0.46, 3.5, 0.03), 0);
  const awning = new GeoBuilder();
  awning.quad(V(-0.48, 4.1, 0.02), V(0.48, 4.1, 0.02), V(0.48, 3.55, 1.7), V(-0.48, 3.55, 1.7), 0);
  awning.quad(V(-0.48, 3.55, 1.7), V(0.48, 3.55, 1.7), V(0.48, 4.1, 0.02), V(-0.48, 4.1, 0.02), 0);
  awning.quad(V(-0.48, 3.3, 1.7), V(0.48, 3.3, 1.7), V(0.48, 3.55, 1.7), V(-0.48, 3.55, 1.7), 0);
  return new Piece('shopHouse', [
    { geometry: body.build(), material: [facades.shopUpper, roof], colorSlot: 0 },
    { geometry: front.build(), material: shopfrontMaterial(0.6), colorSlot: 1, scaleMask: [1, 0, 0] },
    { geometry: awning.build(), material: std(0xffffff, 0.6), colorSlot: 2, scaleMask: [1, 0, 0] },
  ]);
}

// 7. Tenement: six storeys with a balcony on every floor (fixed height, stretched in width/depth)
const TEN_FLOORS = 6;
const FLOOR_H = 3.2;
function tenement(): Piece {
  const H = TEN_FLOORS * FLOOR_H + 0.8;
  const body = facadeBuilder();
  shell(body, -0.5, 0.5, 0, H, -1, 0, 0.12);
  const balc = new GeoBuilder();
  for (let f = 1; f < TEN_FLOORS; f++) {
    const y = f * FLOOR_H;
    for (const cx of [-0.25, 0.25]) {
      balc.box([cx - 0.18, y, 0], [cx + 0.18, y + 0.18, 1.3], 0);           // slab
      balc.box([cx - 0.18, y + 0.18, 1.22], [cx + 0.18, y + 1.1, 1.3], 0, 'pz nz px nx py'); // railing
      balc.boxAt([cx + 0.1, y + 0.55, 0.45], [0.06, 0.7, 0.55], 1);          // AC unit
    }
  }
  return new Piece('tenement', [
    { geometry: body.build(), material: [facades.brickTenement, roof], colorSlot: 0, scaleMask: [1, 0, 1] },
    { geometry: balc.build(), material: [std(0x45464b, 0.8), std(0x9a9ca0, 0.5, 0.3)], scaleMask: [1, 0, 0] },
  ]);
}

// 8. Roof clutter: water tank on legs, AC units, antenna, warning light (metres)
function roofClutter(): Piece {
  const g = new GeoBuilder();
  const tank = new THREE.CylinderGeometry(1.4, 1.4, 2.6, 10);
  g.add(tank, 0, new THREE.Matrix4().makeTranslation(-2, 3.0, 0));
  g.add(new THREE.ConeGeometry(1.5, 0.8, 10), 0, new THREE.Matrix4().makeTranslation(-2, 4.7, 0));
  for (const [x, z] of [[-3, -1], [-1, -1], [-3, 1], [-1, 1]]) g.boxAt([x, 0.85, z], [0.15, 1.7, 0.15], 1);
  g.boxAt([2.0, 0.6, -1.2], [2.2, 1.2, 1.4], 1);
  g.boxAt([2.0, 0.6, 1.2], [2.2, 1.2, 1.4], 1);
  g.boxAt([0.6, 4, 1.8], [0.08, 8, 0.08], 1);
  const light = new GeoBuilder();
  light.boxAt([0.6, 8.05, 1.8], [0.25, 0.2, 0.25], 0);
  return new Piece('roofClutter', [
    { geometry: g.build(), material: [std(0x4a3a30, 0.8), std(0x56585e, 0.6, 0.3)] },
    { geometry: light.build(), material: glow(0xff2030, 3) },
  ]);
}

// 9. Warehouse with a saw-tooth roof and glowing skylights (Harbor Works)
function warehouse(): Piece {
  const g = facadeBuilder();
  const wallTop = 0.72;
  g.box([-0.5, 0, -0.5], [0.5, wallTop, 0.5], 1, 'px nx pz nz', 0);
  const teeth = 5;
  const sky = new GeoBuilder();
  for (let k = 0; k < teeth; k++) {
    const x0 = -0.5 + k / teeth, x1 = x0 + 1 / teeth;
    // sloped roof face
    g.quad(V(x0, wallTop, 0.5), V(x1, 1, 0.5), V(x1, 1, -0.5), V(x0, wallTop, -0.5), 1);
    // vertical glazed face (skylight)
    sky.quad(V(x1, wallTop, -0.5), V(x1, wallTop, 0.5), V(x1, 1, 0.5), V(x1, 1, -0.5), 0);
    // gable ends
    g.quad(V(x0, wallTop, 0.5), V(x1, wallTop, 0.5), V(x1, 1, 0.5), V(x1, 1, 0.5), 0);
    g.quad(V(x1, wallTop, -0.5), V(x0, wallTop, -0.5), V(x1, 1, -0.5), V(x1, 1, -0.5), 0);
  }
  return new Piece('warehouse', [
    { geometry: g.build(), material: [facades.warehouse, std(0x2c2f34, 0.6, 0.4)], colorSlot: 0 },
    { geometry: sky.build(), material: glow(0xffb45a, 0.9) },
  ]);
}

// 10. Shipping container, 12.2 x 2.6 x 2.44 m, ribbed sides
function container(): Piece {
  const g = new GeoBuilder();
  g.boxAt([0, 1.3, 0], [12.2, 2.6, 2.44], 0);
  for (let k = 0; k < 14; k++) {
    const x = -5.6 + k * 0.86;
    g.boxAt([x, 1.3, 1.24], [0.22, 2.3, 0.06], 0);
    g.boxAt([x, 1.3, -1.24], [0.22, 2.3, 0.06], 0);
  }
  return new Piece('container', [{ geometry: g.build(), material: std(0xffffff, 0.65, 0.35), colorSlot: 0 }]);
}

// 11. Storage tank with a domed roof and a lit gallery ring (unit radius, unit height)
function tank(): Piece {
  const g = new GeoBuilder();
  g.add(new THREE.CylinderGeometry(0.5, 0.5, 1, 20, 1, true), 0, new THREE.Matrix4().makeTranslation(0, 0.5, 0));
  g.add(new THREE.SphereGeometry(0.5, 20, 4, 0, Math.PI * 2, 0, 0.5), 1, new THREE.Matrix4().makeTranslation(0, 0.78, 0));
  const ring = new GeoBuilder();
  ring.add(new THREE.TorusGeometry(0.505, 0.006, 4, 32), 0, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(0, 0.98, 0));
  return new Piece('tank', [
    { geometry: g.build(), material: [std(0xb9bcc0, 0.5, 0.2), std(0x8d9095, 0.5, 0.3)] },
    { geometry: ring.build(), material: glow(0x7dff9a, 2.5) },
  ]);
}

// 12. Ship-to-shore gantry crane (metres, ~58 m tall), boom reaching over the water (+x)
function crane(): Piece {
  const g = new GeoBuilder();
  const leg = (x: number, z: number) => g.boxAt([x, 22, z], [1.4, 44, 1.4], 0);
  for (const x of [-9, 9]) for (const z of [-7, 7]) leg(x, z);
  g.boxAt([0, 44, -7], [20, 2.2, 1.4], 0);
  g.boxAt([0, 44, 7], [20, 2.2, 1.4], 0);
  g.boxAt([0, 8, -7], [20, 1.2, 1.2], 0);
  g.boxAt([0, 8, 7], [20, 1.2, 1.2], 0);
  // boom over the water and back-reach
  g.boxAt([16, 46.5, -4.5], [68, 1.6, 1.2], 0);
  g.boxAt([16, 46.5, 4.5], [68, 1.6, 1.2], 0);
  g.boxAt([-9, 55, 0], [1.6, 20, 1.6], 0);
  g.boxAt([9, 55, 0], [1.6, 20, 1.6], 0);
  g.boxAt([0, 64.5, 0], [20, 1.4, 1.6], 0);
  // stays from apex to boom tip
  const stay = (ax: number, ay: number, bx: number, by: number) => {
    const a = new THREE.Vector3(ax, ay, 0), b = new THREE.Vector3(bx, by, 0);
    const len = a.distanceTo(b);
    const m = new THREE.Matrix4().lookAt(a, b, new THREE.Vector3(0, 0, 1)).setPosition(a.clone().lerp(b, 0.5));
    g.add(new THREE.BoxGeometry(0.4, 0.4, len), 0, m);
  };
  stay(9, 64, 48, 47);
  stay(-9, 64, -16, 47);
  g.boxAt([4, 42, 0], [4, 3, 3], 1); // operator cab
  const lights = new GeoBuilder();
  for (const x of [-16, 9, 48]) lights.boxAt([x, 66 - (x === 48 ? 18.5 : 0), 0], [0.6, 0.6, 0.6], 0);
  return new Piece('crane', [
    { geometry: g.build(), material: [std(0xffffff, 0.55, 0.3), std(0x1c2a33, 0.3, 0.2)], colorSlot: 0 },
    { geometry: lights.build(), material: glow(0xff2a2a, 4) },
  ]);
}

export function makePieces() {
  const pieces = {
    glassTower: glassTower(),
    towerCrown: towerCrown(),
    officeSlab: officeSlab(),
    podium: podium(),
    walkUp: walkUp(),
    shopHouse: shopHouse(),
    tenement: tenement(),
    roofClutter: roofClutter(),
    warehouse: warehouse(),
    container: container(),
    tank: tank(),
    crane: crane(),
  };
  // small, numerous pieces: finer chunks, drawn only within a distance where they are still visible through the rain/fog
  for (const [p, d] of [[pieces.roofClutter, 550], [pieces.container, 900], [pieces.tenement, 1000]] as const) {
    p.chunk = 250;
    p.drawDistance = d;
  }
  return pieces;
}
export type Pieces = ReturnType<typeof makePieces>;
export const TENEMENT_HEIGHT = TEN_FLOORS * FLOOR_H + 0.8;
