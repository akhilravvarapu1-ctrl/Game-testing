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

/** Low-poly person; legs and arms swing in the vertex shader (aSwing = amplitude/sign, aPivot = joint height). */
function personGeometry() {
  const g = new GeoBuilder(['aSwing', 'aPivot', 'aKeep']);
  const set = (swing: number, pivot: number, keep: number, col: [number, number, number]) => {
    g.extra = { aSwing: swing, aPivot: pivot, aKeep: keep };
    g.color = col;
  };
  const PANTS: [number, number, number] = [0.08, 0.08, 0.1];
  set(1, 0.9, 1, PANTS);
  g.boxAt([-0.1, 0.45, 0], [0.15, 0.9, 0.17], 0);
  set(-1, 0.9, 1, PANTS);
  g.boxAt([0.1, 0.45, 0], [0.15, 0.9, 0.17], 0);
  set(0, 0, 0, [1, 1, 1]);
  g.boxAt([0, 1.2, 0], [0.42, 0.62, 0.24], 0);
  set(-0.8, 1.45, 0, [1, 1, 1]);
  g.boxAt([-0.27, 1.17, 0], [0.1, 0.58, 0.12], 0);
  set(0.8, 1.45, 0, [1, 1, 1]);
  g.boxAt([0.27, 1.17, 0], [0.1, 0.58, 0.12], 0);
  set(0, 0, 1, [0.78, 0.6, 0.48]);
  g.boxAt([0, 1.66, 0], [0.2, 0.25, 0.22], 0);
  set(0, 0, 1, [0.05, 0.04, 0.04]);
  g.boxAt([0, 1.8, -0.01], [0.22, 0.06, 0.24], 0);
  return g.build();
}

function umbrellaGeometry() {
  const g = new GeoBuilder();
  g.add(new THREE.ConeGeometry(0.62, 0.32, 8, 1, true), 0, new THREE.Matrix4().makeTranslation(0, 2.12, 0.05));
  g.add(new THREE.CylinderGeometry(0.012, 0.012, 0.75, 4), 1, new THREE.Matrix4().makeTranslation(0.0, 1.75, 0.05));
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
  maxVisible = 2500;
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
