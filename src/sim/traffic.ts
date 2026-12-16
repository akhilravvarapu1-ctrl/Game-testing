import * as THREE from 'three';
import { GeoBuilder } from '../util/geo';
import { Rng } from '../util/rng';
import { Layout, Segment, laneOffset, laneSide, signalState } from '../city/layout';
import { CROSSWALK_LEN, nodeInset } from '../city/roads';

interface Lane {
  seg: Segment;
  dir: number;
  k: number;
  sx: number; sz: number; ex: number; ez: number;
  dx: number; dz: number;
  len: number;
  startNode: number;
  endNode: number;
  vmax: number;
  cars: Car[];
  turns: Turn[];
}

interface Turn {
  from: Lane;
  to: Lane;
  p0: THREE.Vector2; p1: THREE.Vector2; p2: THREE.Vector2;
  len: number;
  kind: 'L' | 'S' | 'R' | 'U';
  inside: Car[];
}

interface Car {
  lane: Lane;
  turn: Turn | null;
  next: Turn;
  s: number;
  v: number;
  speedK: number;
  variant: number;
  color: THREE.Color;
  x: number; z: number; heading: number;
}

const CAR_LEN = 5.0;

// ------------------------------------------------------------------ car meshes
function carGeometry(kind: 'sedan' | 'hatch' | 'van' | 'taxi') {
  const body = new GeoBuilder();
  const lights = new GeoBuilder();
  const BODY: [number, number, number] = [1, 1, 1];
  const GLASS: [number, number, number] = [0.04, 0.05, 0.07];
  const TIRE: [number, number, number] = [0.03, 0.03, 0.03];
  const TRIM: [number, number, number] = [0.12, 0.12, 0.13];
  const L = kind === 'van' ? 4.9 : kind === 'hatch' ? 3.9 : 4.5;
  const W = kind === 'van' ? 1.95 : 1.8;
  const hl = L / 2;
  body.color = BODY;
  if (kind === 'van') {
    body.boxAt([0, 1.2, 0], [W, 1.8, L], 0);
    body.color = GLASS;
    body.boxAt([0, 1.65, hl - 0.25], [W - 0.12, 0.65, 0.52], 0);
    body.boxAt([0, 1.65, -0.2], [W + 0.02, 0.5, L - 1.4], 0);
  } else {
    body.boxAt([0, 0.6, 0], [W, 0.6, L], 0);
    const cabL = kind === 'hatch' ? 2.2 : 2.3, cabZ = kind === 'hatch' ? -0.55 : -0.25;
    body.color = GLASS;
    body.boxAt([0, 1.12, cabZ], [W - 0.14, 0.48, cabL], 0);
    body.color = BODY;
    body.boxAt([0, 1.39, cabZ - 0.05], [W - 0.2, 0.07, cabL - 0.45], 0);
  }
  body.color = TRIM;
  body.boxAt([0, 0.38, hl - 0.02], [W - 0.05, 0.2, 0.1], 0);
  body.boxAt([0, 0.38, -hl + 0.02], [W - 0.05, 0.2, 0.1], 0);
  body.color = TIRE;
  const wheelZ = hl - (kind === 'hatch' ? 0.75 : 0.85);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const m = new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(sx * (W / 2 - 0.08), 0.33, sz * wheelZ);
    body.add(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 10), 0, m);
  }
  // lights: white at the front, red at the back
  lights.color = [1, 0.95, 0.85];
  for (const sx of [-1, 1]) lights.boxAt([sx * (W / 2 - 0.3), kind === 'van' ? 0.85 : 0.72, hl + 0.01], [0.38, 0.12, 0.04], 0);
  lights.color = [1, 0.05, 0.06];
  lights.boxAt([0, kind === 'van' ? 1.0 : 0.8, -hl - 0.01], [W - 0.25, 0.1, 0.04], 0);
  if (kind === 'taxi') {
    lights.color = [1, 0.75, 0.15];
    lights.boxAt([0, 1.55, -0.25], [0.55, 0.22, 0.3], 0);
  }
  return { body: body.build(), lights: lights.build() };
}

const PAINT = [0x1a1c22, 0x2b2f38, 0xb9bcc2, 0xe8e8ea, 0x5b0f16, 0x14254a, 0x0f4a4a, 0x3a3f46, 0x6a5a3a, 0x30123a].map((c) => new THREE.Color(c));
const TAXI = new THREE.Color(0xf2b705);

export class Traffic {
  lanes: Lane[] = [];
  cars: Car[] = [];
  private meshes: { body: THREE.InstancedMesh; lights: THREE.InstancedMesh }[] = [];
  private layout: Layout;
  private rng: Rng;
  private tmp = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);
  visibleRadius = 450;
  visible = 0;

  constructor(layout: Layout, rng: Rng, count: number, parent: THREE.Object3D) {
    this.layout = layout;
    this.rng = rng;
    this.buildLanes();
    this.buildTurns();
    const kinds = ['sedan', 'hatch', 'van', 'taxi'] as const;
    const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.35 });
    const lightMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    lightMat.color.setScalar(3.2);
    for (const k of kinds) {
      const g = carGeometry(k);
      const body = new THREE.InstancedMesh(g.body, bodyMat, count);
      const lights = new THREE.InstancedMesh(g.lights, lightMat, count);
      for (const m of [body, lights]) {
        m.frustumCulled = false;
        m.count = 0;
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.name = `traffic ${k}`;
        parent.add(m);
      }
      body.setColorAt(0, new THREE.Color());
      this.meshes.push({ body, lights });
    }
    this.spawn(count);
  }

  private buildLanes() {
    const L = this.layout;
    for (const seg of L.segs) {
      const A = L.nodes[seg.a], B = L.nodes[seg.b];
      const c = seg.axis === 'z' ? A.z : A.x;
      const ta = (seg.axis === 'z' ? A.x : A.z), tb = (seg.axis === 'z' ? B.x : B.z);
      const ia = nodeInset(L, seg, 'a') + CROSSWALK_LEN + 1.4;
      const ib = nodeInset(L, seg, 'b') + CROSSWALK_LEN + 1.4;
      for (const dir of [1, -1]) {
        for (let k = 0; k < seg.lanes; k++) {
          const off = laneSide(seg.axis, dir) * laneOffset(k);
          const t0 = dir > 0 ? ta + ia : tb - ib;
          const t1 = dir > 0 ? tb - ib : ta + ia;
          const at = (t: number): [number, number] => (seg.axis === 'z' ? [t, c + off] : [c + off, t]);
          const [sx, sz] = at(t0), [ex, ez] = at(t1);
          const len = Math.abs(t1 - t0);
          if (len < 4) continue;
          this.lanes.push({
            seg, dir, k, sx, sz, ex, ez,
            dx: seg.axis === 'z' ? dir : 0, dz: seg.axis === 'x' ? dir : 0,
            len, startNode: dir > 0 ? seg.a : seg.b, endNode: dir > 0 ? seg.b : seg.a,
            vmax: seg.main ? 13.5 : 8.5, cars: [], turns: [],
          });
        }
      }
    }
  }

  private buildTurns() {
    const starting = new Map<number, Lane[]>();
    for (const l of this.lanes) {
      if (!starting.has(l.startNode)) starting.set(l.startNode, []);
      starting.get(l.startNode)!.push(l);
    }
    for (const from of this.lanes) {
      const outs = starting.get(from.endNode) ?? [];
      for (const to of outs) {
        const cross = from.dx * to.dz - from.dz * to.dx;
        const dot = from.dx * to.dx + from.dz * to.dz;
        let kind: Turn['kind'];
        if (to.seg === from.seg) kind = 'U';
        else if (dot > 0.5) kind = 'S';
        else kind = cross > 0 ? 'R' : 'L';
        // lane discipline: right turns from/to the outer lane, left turns from/to the inner lane
        const outerFrom = from.k === from.seg.lanes - 1, outerTo = to.k === to.seg.lanes - 1;
        if (kind === 'R' && !(outerFrom && outerTo)) continue;
        if (kind === 'L' && !(from.k === 0 && to.k === 0)) continue;
        if (kind === 'S' && to.k !== Math.min(from.k, to.seg.lanes - 1)) continue;
        if (kind === 'U' && to.k !== 0) continue;
        const p0 = new THREE.Vector2(from.ex, from.ez);
        const p2 = new THREE.Vector2(to.sx, to.sz);
        let p1: THREE.Vector2;
        if (kind === 'S' || kind === 'U') {
          p1 = p0.clone().lerp(p2, 0.5);
          if (kind === 'U') p1.add(new THREE.Vector2(from.dx, from.dz).multiplyScalar(8));
        } else {
          // intersection of the two lane lines
          const den = from.dx * to.dz - from.dz * to.dx;
          const t = ((p2.x - p0.x) * to.dz - (p2.y - p0.y) * to.dx) / den;
          p1 = new THREE.Vector2(p0.x + from.dx * t, p0.y + from.dz * t);
        }
        let len = 0;
        let prev = p0.clone();
        for (let i = 1; i <= 10; i++) {
          const p = bez(p0, p1, p2, i / 10);
          len += p.distanceTo(prev);
          prev = p;
        }
        from.turns.push({ from, to, p0, p1, p2, len, kind, inside: [] });
      }
    }
  }

  private pickTurn(l: Lane): Turn {
    const opts = l.turns.filter((t) => t.kind !== 'U');
    const pool = opts.length ? opts : l.turns;
    if (!pool.length) {
      // dead end: should not happen in this grid, but stay safe
      return { from: l, to: l, p0: new THREE.Vector2(l.ex, l.ez), p1: new THREE.Vector2(l.ex, l.ez), p2: new THREE.Vector2(l.sx, l.sz), len: 1, kind: 'U', inside: [] };
    }
    let total = 0;
    const w = pool.map((t) => (t.kind === 'S' ? 2 : 1));
    for (const x of w) total += x;
    let r = this.rng.next() * total;
    for (let i = 0; i < pool.length; i++) {
      r -= w[i];
      if (r <= 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  private spawn(n: number) {
    const lanes = this.lanes.filter((l) => l.len > 25);
    let guard = 0;
    while (this.cars.length < n && guard++ < n * 20) {
      const l = this.rng.pick(lanes);
      const s = this.rng.range(2, l.len - 4);
      if (l.cars.some((c) => Math.abs(c.s - s) < 9)) continue;
      const variant = this.rng.chance(0.12) ? 3 : this.rng.chance(0.15) ? 2 : this.rng.chance(0.3) ? 1 : 0;
      const car: Car = {
        lane: l, turn: null, next: this.pickTurn(l), s, v: l.vmax * 0.6, speedK: this.rng.range(0.85, 1.1),
        variant, color: variant === 3 ? TAXI : this.rng.pick(PAINT), x: 0, z: 0, heading: 0,
      };
      l.cars.push(car);
      this.cars.push(car);
    }
  }

  update(dt: number, time: number, cam: THREE.Vector3) {
    dt = Math.min(dt, 0.1);
    for (const l of this.lanes) if (l.cars.length > 1) l.cars.sort((a, b) => b.s - a.s);
    const nodes = this.layout.nodes;
    for (const l of this.lanes) {
      for (let i = 0; i < l.cars.length; i++) {
        const c = l.cars[i];
        const v0 = l.vmax * c.speedK;
        let gap = Infinity;
        if (i > 0) gap = l.cars[i - 1].s - c.s - CAR_LEN - 1.5;
        const toEnd = l.len - c.s;
        // obstacles at the end of the lane: red light, or no room after the junction
        const node = nodes[l.endNode];
        const st = signalState(node, l.seg.axis, time);
        const stopDist = (c.v * c.v) / (2 * 5) + 1;
        let mustStop = st === 'R' || (st === 'A' && toEnd > stopDist);
        const nx = c.next;
        if (!mustStop) {
          const lastIn = nx.to.cars.length ? nx.to.cars[nx.to.cars.length - 1].s : Infinity;
          const turnBusy = nx.inside.some((o) => o.s < CAR_LEN + 2);
          if (lastIn < CAR_LEN + 2 || turnBusy) mustStop = true;
          else gap = Math.min(gap, toEnd + Math.max(0, lastIn) - 1);
        }
        if (mustStop) gap = Math.min(gap, toEnd - 0.5);
        const target = Math.min(v0, Math.sqrt(Math.max(0, 2 * 5 * Math.max(0, gap - 0.5))));
        const a = THREE.MathUtils.clamp((target - c.v) * 2.0, -9, 2.6);
        c.v = Math.max(0, c.v + a * dt);
        c.s += c.v * dt;
      }
    }
    // move cars between lanes and junction turns
    for (const c of this.cars) {
      if (c.turn) {
        const t = c.turn;
        const vTurn = t.kind === 'S' ? t.from.vmax : 7;
        c.v = Math.min(c.v + 2 * dt, vTurn * c.speedK);
        c.s += c.v * dt;
        if (c.s >= t.len) {
          t.inside.splice(t.inside.indexOf(c), 1);
          c.turn = null;
          c.lane = t.to;
          c.s -= t.len;
          t.to.cars.push(c);
          c.next = this.pickTurn(t.to);
        }
      } else if (c.s >= c.lane.len) {
        const l = c.lane;
        l.cars.splice(l.cars.indexOf(c), 1);
        c.turn = c.next;
        c.s -= l.len;
        c.turn.inside.push(c);
      }
    }
    // pose + upload the cars near the camera
    const counts = [0, 0, 0, 0];
    const r2 = this.visibleRadius * this.visibleRadius;
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3(1, 1, 1);
    for (const c of this.cars) {
      if (c.turn) {
        const u = Math.min(1, c.s / c.turn.len);
        const p = bez(c.turn.p0, c.turn.p1, c.turn.p2, u);
        const d = bezD(c.turn.p0, c.turn.p1, c.turn.p2, u);
        c.x = p.x; c.z = p.y;
        if (d.lengthSq() > 1e-6) c.heading = Math.atan2(d.x, d.y);
      } else {
        const l = c.lane;
        c.x = l.sx + l.dx * c.s;
        c.z = l.sz + l.dz * c.s;
        c.heading = Math.atan2(l.dx, l.dz);
      }
      const dx = c.x - cam.x, dz = c.z - cam.z;
      if (dx * dx + dz * dz > r2) continue;
      const m = this.meshes[c.variant];
      const i = counts[c.variant]++;
      this.q.setFromAxisAngle(this.up, c.heading);
      pos.set(c.x, 0, c.z);
      this.tmp.compose(pos, this.q, scl);
      m.body.setMatrixAt(i, this.tmp);
      m.lights.setMatrixAt(i, this.tmp);
      m.body.setColorAt(i, c.color);
    }
    this.visible = 0;
    this.meshes.forEach((m, k) => {
      m.body.count = m.lights.count = counts[k];
      this.visible += counts[k];
      m.body.instanceMatrix.needsUpdate = true;
      m.lights.instanceMatrix.needsUpdate = true;
      if (m.body.instanceColor) m.body.instanceColor.needsUpdate = true;
    });
  }

  /** Cars within r metres of a point (for placing the camera next to traffic). */
  near(x: number, z: number, r: number) {
    return this.cars.filter((c) => Math.hypot(c.x - x, c.z - z) < r);
  }
}

function bez(p0: THREE.Vector2, p1: THREE.Vector2, p2: THREE.Vector2, t: number) {
  const a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
  return new THREE.Vector2(a * p0.x + b * p1.x + c * p2.x, a * p0.y + b * p1.y + c * p2.y);
}
function bezD(p0: THREE.Vector2, p1: THREE.Vector2, p2: THREE.Vector2, t: number) {
  return new THREE.Vector2(
    2 * (1 - t) * (p1.x - p0.x) + 2 * t * (p2.x - p1.x),
    2 * (1 - t) * (p1.y - p0.y) + 2 * t * (p2.y - p1.y),
  );
}
