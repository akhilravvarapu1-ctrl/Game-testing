import * as THREE from 'three';
import { QuadSoup } from '../util/geo';
import { asphaltMaterial, std } from './materials';
import { Layout, RIVER, Segment, laneSide } from './layout';

const WHITE: [number, number, number] = [0.85, 0.86, 0.88];
const YELLOW: [number, number, number] = [0.95, 0.72, 0.15];
export const SIDEWALK_Y = 0.15;
export const CROSSWALK_LEN = 3.2;

/** Road inset at a node end: the half-width of the crossing road. */
export function nodeInset(layout: Layout, seg: Segment, end: 'a' | 'b') {
  const n = layout.nodes[end === 'a' ? seg.a : seg.b];
  return seg.axis === 'z' ? n.hwNS : n.hwEW;
}

export function buildRoads(layout: Layout, parent: THREE.Object3D) {
  const asphalt = new QuadSoup();
  const marks = new QuadSoup();
  const walks = new QuadSoup();
  const { nodes, segs } = layout;

  // intersections
  for (const n of nodes) {
    if (!n.segs.length) continue;
    const hx = n.hwNS || n.hwEW, hz = n.hwEW || n.hwNS;
    asphalt.rect(n.x - hx, n.z - hz, n.x + hx, n.z + hz, 0, [1, 1, 1]);
  }

  for (const s of segs) {
    const A = nodes[s.a], B = nodes[s.b];
    const ia = nodeInset(layout, s, 'a'), ib = nodeInset(layout, s, 'b');
    const dx = s.axis === 'z' ? 1 : 0, dz = s.axis === 'x' ? 1 : 0;
    const a = (s.axis === 'z' ? A.x : A.z) + ia;
    const b = (s.axis === 'z' ? B.x : B.z) - ib;
    const c = s.axis === 'z' ? A.z : A.x;
    if (b <= a) continue;
    if (s.axis === 'z') asphalt.rect(a, c - s.hw, b, c + s.hw, 0);
    else asphalt.rect(c - s.hw, a, c + s.hw, b, 0);
    const mid = (a + b) / 2, half = (b - a) / 2;
    const at = (t: number, off: number): [number, number] => (s.axis === 'z' ? [t, c + off] : [c + off, t]);
    const y = 0.012;
    const line = (off: number, w: number, col: [number, number, number], from = a, to = b) => {
      const m = (from + to) / 2;
      const [cx, cz] = at(m, off);
      marks.orientedRect(cx, cz, dx, dz, (to - from) / 2, w / 2, y, col);
    };
    const dashed = (off: number, col: [number, number, number], dash = 3, gap = 6) => {
      for (let t = a + CROSSWALK_LEN + 1; t + dash < b - CROSSWALK_LEN - 1; t += dash + gap) line(off, 0.14, col, t, t + dash);
    };
    const inner = [a + CROSSWALK_LEN + 0.6, b - CROSSWALK_LEN - 0.6] as const;
    if (s.main) {
      line(-0.18, 0.12, YELLOW, ...inner);
      line(0.18, 0.12, YELLOW, ...inner);
      dashed(-3.5, WHITE);
      dashed(3.5, WHITE);
      line(-7.0, 0.15, WHITE, ...inner);
      line(7.0, 0.15, WHITE, ...inner);
    } else {
      dashed(0, YELLOW, 2.5, 4);
    }
    // crosswalks (zebra) and stop lines at both ends where the road meets a junction
    for (const [end, t0, sgn] of [['a', a, 1], ['b', b, -1]] as const) {
      const node = nodes[end === 'a' ? s.a : s.b];
      if (node.segs.length < 3) continue;
      const tc = t0 + sgn * (CROSSWALK_LEN / 2 + 0.3);
      for (let off = -s.hw + 0.6; off <= s.hw - 0.6; off += 1.1) {
        const [cx, cz] = at(tc, off);
        marks.orientedRect(cx, cz, dx, dz, CROSSWALK_LEN / 2, 0.27, y, WHITE);
      }
      // stop line across the lanes arriving at this end (right-hand traffic)
      const ts = t0 + sgn * (CROSSWALK_LEN + 0.9);
      const side = laneSide(s.axis, end === 'a' ? -1 : 1); // traffic arriving at 'a' moves towards -t
      const [sx, sz] = at(ts, side * s.hw / 2);
      marks.orientedRect(sx, sz, dx, dz, 0.25, s.hw / 2 - 0.3, y, WHITE);
    }
  }

  // sidewalks: one raised slab per block (park blocks are split by the river channel)
  for (const bl of layout.blocks) {
    const col: [number, number, number] =
      bl.kind === 'park' ? [0.55, 0.62, 0.5] : bl.kind === 'quay' ? [0.85, 0.85, 0.82] : [1, 1, 1];
    if (bl.kind === 'park' && bl.x0 < RIVER.x && bl.x1 > RIVER.x) {
      walks.slab(bl.x0, bl.z0, RIVER.x - RIVER.half, bl.z1, -0.2, SIDEWALK_Y, col);
      walks.slab(RIVER.x + RIVER.half, bl.z0, bl.x1, bl.z1, -0.2, SIDEWALK_Y, col);
    } else {
      walks.slab(bl.x0, bl.z0, bl.x1, bl.z1, -0.2, SIDEWALK_Y, col);
    }
  }

  const roadMesh = new THREE.Mesh(asphalt.build(), asphaltMaterial());
  roadMesh.name = 'roads';
  const markMat = std(0xffffff, 0.55, 0, { vertexColors: true, emissive: 0x222222 });
  markMat.polygonOffset = true;
  markMat.polygonOffsetFactor = -2;
  const markMesh = new THREE.Mesh(marks.build(), markMat);
  markMesh.name = 'lane markings';
  const walkMesh = new THREE.Mesh(walks.build(), std(0x2b2c31, 0.55, 0, { vertexColors: true }));
  walkMesh.name = 'sidewalks';
  for (const m of [roadMesh, markMesh, walkMesh]) {
    m.matrixAutoUpdate = false;
    parent.add(m);
  }
  return { quads: asphalt.pos.length / 18 + marks.pos.length / 18 };
}
