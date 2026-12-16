import * as THREE from 'three';
import { GeoBuilder } from '../util/geo';
import { Piece } from '../util/instancing';
import { Rng } from '../util/rng';
import { District, Layout, RIVER, districtAt, laneSide, signalState } from './layout';
import { Plaza } from './buildings';
import { glow, radialTexture, std } from './materials';
import { SIDEWALK_Y, nodeInset } from './roads';

const LAMP: Record<District, { h: number; spacing: number; color: number; pool: number }> = {
  spire: { h: 9, spacing: 30, color: 0xc8e8ff, pool: 8.5 },
  market: { h: 6, spacing: 20, color: 0xffb35a, pool: 7.5 },
  harbor: { h: 12, spacing: 40, color: 0xff9a2e, pool: 14 },
  river: { h: 7, spacing: 24, color: 0x9fffe8, pool: 8 },
};

function lampPiece() {
  // 9 m reference pole; arm reaches 2.6 m towards the road (+z)
  const g = new GeoBuilder();
  g.add(new THREE.CylinderGeometry(0.08, 0.12, 9, 8), 0, new THREE.Matrix4().makeTranslation(0, 4.5, 0));
  g.boxAt([0, 8.9, 1.3], [0.12, 0.12, 2.6], 0);
  g.boxAt([0, 8.85, 2.55], [0.5, 0.22, 0.9], 0);
  const lens = new GeoBuilder();
  lens.boxAt([0, 8.72, 2.55], [0.42, 0.04, 0.8], 0);
  return new Piece('street lights', [
    { geometry: g.build(), material: std(0x23252b, 0.45, 0.6) },
    { geometry: lens.build(), material: glow(0xffffff, 3.2), colorSlot: 0 },
  ]);
}

function poolPiece() {
  const geo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    map: radialTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -4,
  });
  mat.color.setScalar(0.4);
  return new Piece('light pools', [{ geometry: geo, material: mat, colorSlot: 0 }]);
}

function treePiece() {
  const trunk = new GeoBuilder();
  trunk.add(new THREE.CylinderGeometry(0.12, 0.2, 3.4, 6), 0, new THREE.Matrix4().makeTranslation(0, 1.7, 0));
  const crown = new GeoBuilder();
  crown.add(new THREE.IcosahedronGeometry(2.1, 1), 0, new THREE.Matrix4().makeScale(1, 0.85, 1).setPosition(0, 4.6, 0));
  crown.add(new THREE.IcosahedronGeometry(1.4, 0), 0, new THREE.Matrix4().makeTranslation(0.7, 5.8, 0.3));
  return new Piece('trees', [
    { geometry: trunk.build(), material: std(0x2a1f18, 0.9) },
    { geometry: crown.build(), material: std(0xffffff, 0.85, 0, { flatShading: true, emissive: 0x0b1a10 }), colorSlot: 0 },
  ]);
}

function lanternPiece() {
  const g = new GeoBuilder();
  g.add(new THREE.CylinderGeometry(0.17, 0.17, 0.44, 6), 0);
  g.add(new THREE.CylinderGeometry(0.23, 0.23, 0.3, 6, 1, true), 0);
  return new Piece('lanterns', [{ geometry: g.build(), material: glow(0xffffff, 1.8), colorSlot: 0 }]);
}

export function buildProps(layout: Layout, plazas: Plaza[], rng: Rng, parent: THREE.Object3D) {
  const lamps = lampPiece();
  const pools = poolPiece();
  const trees = treePiece();
  const lanterns = lanternPiece();
  // small props use 250 m chunks and are only drawn near the camera
  for (const [p, d] of [[lamps, 650], [pools, 420], [trees, 650], [lanterns, 320]] as const) {
    p.chunk = 250;
    p.drawDistance = d;
  }
  const treeCols = [0x1f3b2a, 0x26462f, 0x2f4a24, 0x1c3a35].map((c) => new THREE.Color(c));
  const lanternCols = [0xff3040, 0xff7a2a, 0xffb040, 0xff4fa0].map((c) => new THREE.Color(c));
  const r = rng.fork(11);

  for (const s of layout.segs) {
    const A = layout.nodes[s.a], B = layout.nodes[s.b];
    const a = (s.axis === 'z' ? A.x : A.z) + nodeInset(layout, s, 'a') + 5;
    const b = (s.axis === 'z' ? B.x : B.z) - nodeInset(layout, s, 'b') - 5;
    const c = s.axis === 'z' ? A.z : A.x;
    const at = (t: number, off: number): [number, number] => (s.axis === 'z' ? [t, c + off] : [c + off, t]);
    const midD = districtAt(...at((a + b) / 2, 0));
    const spec = LAMP[midD];
    for (const side of [-1, 1]) {
      const phase = side > 0 ? 0 : spec.spacing / 2;
      for (let t = a + phase; t <= b; t += spec.spacing) {
        const [x, z] = at(t, side * (s.hw + 0.7));
        const d = districtAt(x, z);
        const L = LAMP[d];
        const k = L.h / 9;
        const armX = s.axis === 'x' ? -side : 0, armZ = s.axis === 'z' ? -side : 0;
        const rot = Math.atan2(armX, armZ);
        lamps.place(x, SIDEWALK_Y, z, rot, k, k, k, [new THREE.Color(L.color)]);
        pools.place(x + armX * 2.55 * k, 0.03, z + armZ * 2.55 * k, 0, L.pool, 1, L.pool, [new THREE.Color(L.color)]);
        // boulevard trees between the lamps on Spire Row main roads
        if (d === 'spire' && s.main && !s.bridge) {
          const [tx, tz] = at(t + spec.spacing / 2, side * (s.hw + 2.9));
          if (t + spec.spacing / 2 < b) trees.place(tx, SIDEWALK_Y, tz, r.next() * 6, 1, r.range(0.85, 1.2), 1, [r.pick(treeCols)]);
        }
      }
    }
    // lantern strings across Lantern Market side streets
    if (!s.main && midD === 'market') {
      for (let t = a + 4; t < b; t += 13) {
        const span = s.hw + 2.0;
        for (let k = 0; k <= 5; k++) {
          const u = k / 5;
          const off = -span + 2 * span * u;
          const sag = 1.1 * (1 - (2 * u - 1) ** 2);
          const [x, z] = at(t, off);
          lanterns.place(x, 7.2 - sag, z, 0, 1, 1, 1, [r.pick(lanternCols)]);
        }
      }
    }
  }

  // river parks and plazas: trees and path lamps
  for (const bl of layout.blocks) {
    if (bl.kind !== 'park') continue;
    const area = (bl.x1 - bl.x0) * (bl.z1 - bl.z0);
    const n = Math.floor(area / 260);
    for (let k = 0; k < n; k++) {
      const x = r.range(bl.x0 + 4, bl.x1 - 4), z = r.range(bl.z0 + 4, bl.z1 - 4);
      if (Math.abs(x - RIVER.x) < RIVER.half + 6) continue;
      trees.place(x, SIDEWALK_Y, z, r.next() * 6, r.range(0.8, 1.4), r.range(0.8, 1.3), r.range(0.8, 1.4), [r.pick(treeCols)]);
    }
    // riverside promenade lamps
    for (const side of [-1, 1]) {
      const x = RIVER.x + side * (RIVER.half + 2.5);
      for (let z = bl.z0 + 6; z < bl.z1 - 6; z += 22) {
        lamps.place(x, SIDEWALK_Y, z, Math.atan2(side, 0) + Math.PI, 0.7, 0.7, 0.7, [new THREE.Color(LAMP.river.color)]);
        pools.place(x - side * 1.8, 0.2, z, 0, 7, 1, 7, [new THREE.Color(LAMP.river.color)]);
      }
    }
  }
  for (const p of plazas) {
    for (let x = p.x0 + 8; x < p.x1 - 4; x += 14) {
      for (let z = p.z0 + 8; z < p.z1 - 4; z += 14) {
        if (r.chance(0.8)) trees.place(x + r.range(-2, 2), SIDEWALK_Y, z + r.range(-2, 2), r.next() * 6, 1.1, r.range(0.9, 1.3), 1.1, [r.pick(treeCols)]);
      }
    }
  }

  const signals = buildSignals(layout);
  for (const p of [lamps, pools, trees, lanterns]) p.build(parent);
  signals.poles.build(parent);
  parent.add(signals.heads);
  return {
    counts: { lamps: lamps.count, trees: trees.count, lanterns: lanterns.count, signals: signals.count },
    update: signals.update,
  };
}

/** Traffic signals at main-road junctions: a pole per approach with a mast arm over the lanes. */
function buildSignals(layout: Layout) {
  const pole = new GeoBuilder();
  pole.add(new THREE.CylinderGeometry(0.1, 0.14, 6.2, 8), 0, new THREE.Matrix4().makeTranslation(0, 3.1, 0));
  pole.boxAt([0, 6.0, -3.2], [0.12, 0.12, 6.4], 0);           // arm points along local -z (over the road)
  pole.boxAt([0, 5.2, -5.2], [0.45, 1.3, 0.35], 1);           // signal housing hanging from the arm
  const poles = new Piece('traffic lights', [{ geometry: pole.build(), material: [std(0x2a2c31, 0.5, 0.5), std(0x111215, 0.6)] }]);
  poles.chunk = 250;
  poles.drawDistance = 500;
  const heads: { node: number; axis: 'x' | 'z'; m: THREE.Matrix4 }[] = [];
  for (const n of layout.nodes) {
    if (!n.controlled) continue;
    for (const sid of n.segs) {
      const s = layout.segs[sid];
      const dirSign = s.a === n.id ? -1 : 1;                   // direction of traffic arriving at n
      const dx = s.axis === 'z' ? dirSign : 0, dz = s.axis === 'x' ? dirSign : 0;
      const side = laneSide(s.axis, dirSign);
      const inset = nodeInset(layout, s, s.a === n.id ? 'a' : 'b');
      // right-hand curb corner before the junction
      const crossX = s.axis === 'x' ? 1 : 0, crossZ = s.axis === 'z' ? 1 : 0;
      const px = n.x - dx * (inset + 1.5) + crossX * side * (s.hw + 1.2);
      const pz = n.z - dz * (inset + 1.5) + crossZ * side * (s.hw + 1.2);
      // local -z of the pole must point from the curb towards the road centre
      const ax = -crossX * side, az = -crossZ * side;
      const rot = Math.atan2(-ax, -az);
      poles.place(px, 0.15, pz, rot, 1, 1, 1);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot);
      const local = new THREE.Vector3(0, 5.2, -5.2).applyQuaternion(q);
      // the lamp face looks back at the arriving drivers
      const faceRot = Math.atan2(-dx, -dz);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(px + local.x - dx * 0.2, 0.15 + local.y, pz + local.z - dz * 0.2),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), faceRot),
        new THREE.Vector3(1, 1, 1),
      );
      heads.push({ node: n.id, axis: s.axis, m });
    }
  }
  const lampGeo = new THREE.BoxGeometry(0.3, 0.3, 0.05);
  lampGeo.translate(0, 0, 0.2);
  const mesh = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ toneMapped: false }), heads.length);
  mesh.name = 'signal lamps';
  heads.forEach((h, i) => {
    mesh.setMatrixAt(i, h.m);
    mesh.setColorAt(i, new THREE.Color(0, 0, 0));
  });
  mesh.computeBoundingSphere();
  const G = new THREE.Color(0.2, 3, 1.2), A = new THREE.Color(3, 1.6, 0.1), R = new THREE.Color(3.2, 0.15, 0.15);
  const update = (time: number) => {
    heads.forEach((h, i) => {
      const st = signalState(layout.nodes[h.node], h.axis, time);
      mesh.setColorAt(i, st === 'G' ? G : st === 'A' ? A : R);
    });
    mesh.instanceColor!.needsUpdate = true;
  };
  return { poles, heads: mesh, update, count: heads.length };
}
