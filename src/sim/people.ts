import * as THREE from 'three';
import { GeoBuilder } from '../util/geo';
import { Rng } from '../util/rng';
import { Block, Layout, RIVER } from '../city/layout';
import { SIDEWALK_Y } from '../city/roads';
import { shared } from '../city/materials';

interface Walker {
  loop: { x0: number; z0: number; x1: number; z1: number; per: number };
  p: number;        // distance along the loop
  speed: number;    // m/s, signed (direction around the block); 0 = standing
  phase: number;
  umbrella: boolean;
  color: THREE.Color;
  umbColor: THREE.Color;
}

/**
 * Person built from rounded parts (capsules, a tapered coat, a head with hair) instead of boxes;
 * legs and arms swing in the vertex shader (aSwing = amplitude/sign, aPivot = joint height).
 */
function personGeometry() {
  const g = new GeoBuilder(['aSwing', 'aPivot', 'aKeep']);
  const set = (swing: number, pivot: number, keep: number, col: [number, number, number]) => {
    g.extra = { aSwing: swing, aPivot: pivot, aKeep: keep };
    g.color = col;
  };
  const T = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
  const PANTS: [number, number, number] = [0.07, 0.07, 0.09];
  const SHOE: [number, number, number] = [0.03, 0.03, 0.03];
  const SKIN: [number, number, number] = [0.72, 0.55, 0.44];
  const HAIR: [number, number, number] = [0.04, 0.03, 0.03];
  for (const sx of [-1, 1]) {
    set(sx, 0.92, 1, PANTS);
    g.add(new THREE.CapsuleGeometry(0.068, 0.72, 2, 7), 0, T(sx * 0.095, 0.5, 0));
    set(sx, 0.92, 1, SHOE);
    g.add(new THREE.CapsuleGeometry(0.055, 0.12, 2, 6), 0, new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(sx * 0.095, 0.06, 0.05));
  }
  // coat: tapered, slightly flattened front-to-back, with rounded shoulders
  set(0, 0, 0, [1, 1, 1]);
  g.add(new THREE.CylinderGeometry(0.2, 0.235, 0.72, 10), 0, new THREE.Matrix4().makeScale(1, 1, 0.68).setPosition(0, 1.12, 0));
  g.add(new THREE.SphereGeometry(0.2, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), 0, new THREE.Matrix4().makeScale(1.02, 0.45, 0.7).setPosition(0, 1.47, 0));
  for (const sx of [-1, 1]) {
    set(-sx * 0.8, 1.45, 0, [1, 1, 1]);
    g.add(new THREE.CapsuleGeometry(0.052, 0.5, 2, 6), 0, T(sx * 0.245, 1.18, 0));
    set(-sx * 0.8, 1.45, 1, SKIN);
    g.add(new THREE.SphereGeometry(0.045, 6, 4), 0, T(sx * 0.245, 0.88, 0.01));
  }
  set(0, 0, 1, SKIN);
  g.add(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 6), 0, T(0, 1.53, 0));
  g.add(new THREE.SphereGeometry(0.105, 10, 7), 0, new THREE.Matrix4().makeScale(0.92, 1.08, 1).setPosition(0, 1.65, 0.005));
  set(0, 0, 1, HAIR);
  g.add(new THREE.SphereGeometry(0.11, 10, 5, 0, Math.PI * 2, 0, Math.PI * 0.55), 0, new THREE.Matrix4().makeScale(0.95, 1.05, 1.04).setPosition(0, 1.665, -0.012));
  return g.build();
}

/** Umbrella: a domed canopy with eight panels and ribs, a shaft and a handle. */
function umbrellaGeometry() {
  const g = new GeoBuilder();
  const canopy = new THREE.SphereGeometry(0.62, 16, 4, 0, Math.PI * 2, 0, Math.PI * 0.36);
  // pull the edge of every second panel seam in a little: scalloped panels like real fabric between ribs
  const p = canopy.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), y = p.getY(i);
    const a = Math.atan2(z, x);
    const k = 1 - 0.035 * (0.5 + 0.5 * Math.cos(a * 8)) * (1 - y / 0.62);
    p.setXYZ(i, x * k, y, z * k);
  }
  canopy.computeVertexNormals();
  g.add(canopy, 0, new THREE.Matrix4().makeScale(1, 0.62, 1).setPosition(0, 1.84, 0.05));
  g.add(new THREE.CylinderGeometry(0.008, 0.008, 0.82, 4), 1, new THREE.Matrix4().makeTranslation(0.0, 1.62, 0.05));
  g.add(new THREE.SphereGeometry(0.02, 4, 3), 1, new THREE.Matrix4().makeTranslation(0.0, 2.24, 0.05));
  return g.build();
}

function personMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aSwing; attribute float aPivot; attribute float aKeep; attribute vec2 aWalk;
        uniform float uTime;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float wAng = aSwing * sin(uTime * 7.5 + aWalk.x) * 0.5 * aWalk.y;
        if (aSwing != 0.0) {
          vec3 pv = transformed - vec3(0.0, aPivot, 0.0);
          float cs = cos(wAng), sn = sin(wAng);
          transformed = vec3(pv.x, pv.y * cs - pv.z * sn, pv.y * sn + pv.z * cs) + vec3(0.0, aPivot, 0.0);
        }
        transformed.y += abs(sin(uTime * 7.5 + aWalk.x)) * 0.035 * aWalk.y;`)
      .replace('#include <color_vertex>', `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb = mix(vColor.rgb, color.rgb, aKeep);
        #endif`);
  };
  m.customProgramCacheKey = () => 'person';
  return m;
}

const CLOTHES = [0x8a1d2a, 0x1f3b6e, 0x2d2d33, 0x6b6f76, 0xc9b28f, 0x1e5c4f, 0x5a2d6b, 0xb5542a, 0xd8d8d8, 0x223322].map((c) => new THREE.Color(c));
const UMB = [0x111111, 0x0d0d12, 0xd12a4a, 0x2ac0d8, 0xf2c230, 0xffffff, 0x7a3ad8].map((c) => new THREE.Color(c));

export class People {
  walkers: Walker[] = [];
  private body: THREE.InstancedMesh;
  private umb: THREE.InstancedMesh;
  private walkAttr: THREE.InstancedBufferAttribute;
  visibleRadius = 220;
  maxVisible = 1800;
  visible = 0;

  constructor(layout: Layout, rng: Rng, parent: THREE.Object3D) {
    const per: Record<Block['district'], number> = { market: 30, spire: 22, harbor: 3, river: 8 };
    for (const bl of layout.blocks) {
      if (bl.kind === 'quay') continue;
      const n = per[bl.district] + (bl.kind === 'edge' ? -6 : 0);
      for (let k = 0; k < n; k++) {
        const inset = rng.range(0.9, Math.max(1.0, bl.walk - 0.7));
        const loop = { x0: bl.x0 + inset, z0: bl.z0 + inset, x1: bl.x1 - inset, z1: bl.z1 - inset, per: 0 };
        loop.per = 2 * (loop.x1 - loop.x0 + loop.z1 - loop.z0);
        // park blocks: keep people out of the river channel
        if (bl.kind === 'park' && bl.x0 < RIVER.x && bl.x1 > RIVER.x) {
          if (rng.chance(0.5)) loop.x1 = RIVER.x - RIVER.half - 2;
          else loop.x0 = RIVER.x + RIVER.half + 2;
          loop.per = 2 * (loop.x1 - loop.x0 + loop.z1 - loop.z0);
        }
        const standing = rng.chance(0.12);
        this.walkers.push({
          loop, p: rng.range(0, loop.per),
          speed: standing ? 0 : rng.range(1.0, 1.6) * (rng.chance(0.5) ? 1 : -1),
          phase: rng.range(0, 6.28), umbrella: rng.chance(0.45),
          color: rng.pick(CLOTHES), umbColor: rng.pick(UMB),
        });
      }
    }
    const geo = personGeometry();
    this.walkAttr = new THREE.InstancedBufferAttribute(new Float32Array(this.maxVisible * 2), 2);
    this.walkAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aWalk', this.walkAttr);
    this.body = new THREE.InstancedMesh(geo, personMaterial(), this.maxVisible);
    this.umb = new THREE.InstancedMesh(umbrellaGeometry(),
      [new THREE.MeshStandardMaterial({ roughness: 0.35, side: THREE.DoubleSide }), new THREE.MeshStandardMaterial({ color: 0x222222 })],
      this.maxVisible);
    for (const m of [this.body, this.umb]) {
      m.frustumCulled = false;
      m.count = 0;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, new THREE.Color());
      parent.add(m);
    }
    this.body.name = 'people';
    this.umb.name = 'umbrellas';
  }

  update(dt: number, cam: THREE.Vector3) {
    dt = Math.min(dt, 0.1);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    const r2 = this.visibleRadius * this.visibleRadius;
    let n = 0, u = 0;
    for (const w of this.walkers) {
      const L = w.loop;
      w.p = (((w.p + w.speed * dt) % L.per) + L.per) % L.per;
      // position and facing along the rectangle loop (N edge -> E edge -> S edge -> W edge)
      const wx = L.x1 - L.x0, wz = L.z1 - L.z0;
      let x: number, z: number, dx: number, dz: number;
      let p = w.p;
      if (p < wx) { x = L.x0 + p; z = L.z0; dx = 1; dz = 0; }
      else if ((p -= wx) < wz) { x = L.x1; z = L.z0 + p; dx = 0; dz = 1; }
      else if ((p -= wz) < wx) { x = L.x1 - p; z = L.z1; dx = -1; dz = 0; }
      else { p -= wx; x = L.x0; z = L.z1 - p; dx = 0; dz = -1; }
      const ddx = x - cam.x, ddz = z - cam.z;
      if (n >= this.maxVisible || ddx * ddx + ddz * ddz > r2) continue;
      const sgn = w.speed < 0 ? -1 : 1;
      const heading = w.speed === 0 ? w.phase : Math.atan2(dx * sgn, dz * sgn);
      q.setFromAxisAngle(up, heading);
      pos.set(x, SIDEWALK_Y, z);
      m.compose(pos, q, one);
      this.body.setMatrixAt(n, m);
      this.body.setColorAt(n, w.color);
      this.walkAttr.setXY(n, w.phase, w.speed === 0 ? 0 : 1);
      n++;
      if (w.umbrella) {
        this.umb.setMatrixAt(u, m);
        this.umb.setColorAt(u, w.umbColor);
        u++;
      }
    }
    this.body.count = n;
    this.umb.count = u;
    this.visible = n;
    for (const mesh of [this.body, this.umb]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.walkAttr.needsUpdate = true;
  }
}
