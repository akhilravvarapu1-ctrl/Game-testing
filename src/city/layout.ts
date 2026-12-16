/**
 * City layout: districts, the road network (lines -> nodes -> segments -> lanes),
 * the river, bridges and the city blocks between the roads.
 *
 * Coordinates: metres, Y up, north = -Z, east = +X. The city spans about
 * 3 km x 3 km: x, z in [-1500, 1500].
 */

export type District = 'market' | 'spire' | 'harbor' | 'river';

export const HALF = 1500;          // city extent
export const QUAY = 1450;          // east and south quay edge (sea beyond)
export const WALL = 1490;          // inner face of the north cliff and west floodwall
export const MAIN_START = -1350;
export const MAIN_STEP = 300;
export const MAIN_COUNT = 10;
export const MAIN_HW = 8;          // main road half-width (4 lanes of 3.5 m + shoulders)
export const SIDE_HW = 4.5;        // side street half-width (2 lanes)
export const MAIN_WALK = 5;        // sidewalk width along main roads
export const SIDE_WALK = 3.5;
export const LANE_W = 3.5;

export const RIVER = { x: 600, half: 35, waterY: -5.5 };
/** East-west main roads that cross the river. The one at z=-1350, in front of the waterfall, is the signature arch bridge. */
export const BRIDGES_Z = [-1350, -750, -150, 450, 1050];
export const SIGNATURE_BRIDGE_Z = -1350;
export const WATERFALL = { x: 600, z: -WALL, top: 68 };

export const mainLines = Array.from({ length: MAIN_COUNT }, (_, k) => MAIN_START + MAIN_STEP * k);

/** District of a 300 m superblock, by its column i (west->east) and row j (north->south). */
export function superDistrict(i: number, j: number): District {
  if (i === 6) return 'river';
  if (i >= 7) return 'harbor';
  if (j === 8 && i >= 3) return 'harbor';
  if (i <= 2) return 'market';
  return 'spire';
}

export function districtAt(x: number, z: number): District {
  const i = Math.max(0, Math.min(8, Math.floor((x - MAIN_START) / MAIN_STEP)));
  const j = Math.max(0, Math.min(8, Math.floor((z - MAIN_START) / MAIN_STEP)));
  if (x > QUAY - 120 || z > QUAY - 120) return x < -450 && z > 0 ? 'market' : 'harbor';
  if (x < MAIN_START) return 'market';
  if (z < MAIN_START) return i <= 2 ? 'market' : i === 6 ? 'river' : i >= 7 ? 'harbor' : 'spire';
  return superDistrict(i, j);
}

const SUBDIV: Record<District, number> = { market: 3, spire: 2, harbor: 1, river: 1 };

export interface Line {
  axis: 'x' | 'z';   // 'x': x is constant (road runs north-south); 'z': z constant (runs east-west)
  c: number;         // the constant coordinate
  a: number;         // extent along the road
  b: number;
  main: boolean;
}

export interface RoadNode {
  id: number;
  x: number;
  z: number;
  hwNS: number;      // half-width of the north-south road through this node (0 if none)
  hwEW: number;
  segs: number[];    // connected segment ids
  controlled: boolean; // traffic lights (main x main)
  /** Traffic light timing offset. */
  phase: number;
}

export interface Segment {
  id: number;
  a: number;         // node ids; a is west/north end
  b: number;
  axis: 'x' | 'z';
  main: boolean;
  hw: number;
  lanes: number;     // lanes per direction
  bridge: boolean;
}

export interface Block {
  x0: number; z0: number; x1: number; z1: number; // curb rectangle
  district: District;
  walk: number;                                   // sidewalk width
  /** Which sides face a main road: [north, east, south, west] */
  mainSide: [boolean, boolean, boolean, boolean];
  kind: 'normal' | 'park' | 'edge' | 'quay';
}

export interface Layout {
  lines: Line[];
  nodes: RoadNode[];
  segs: Segment[];
  blocks: Block[];
  nodeAt(x: number, z: number): RoadNode | undefined;
}

export function buildLayout(): Layout {
  const lines: Line[] = [];
  const lo = mainLines[0];
  const hi = mainLines[MAIN_COUNT - 1];
  for (const c of mainLines) {
    lines.push({ axis: 'x', c, a: lo, b: hi, main: true });
    lines.push({ axis: 'z', c, a: lo, b: hi, main: true });
  }
  // side streets inside each superblock
  for (let i = 0; i < MAIN_COUNT - 1; i++) {
    for (let j = 0; j < MAIN_COUNT - 1; j++) {
      const n = SUBDIV[superDistrict(i, j)];
      const x0 = mainLines[i], z0 = mainLines[j];
      for (let m = 1; m < n; m++) {
        const off = (MAIN_STEP * m) / n;
        lines.push({ axis: 'x', c: x0 + off, a: z0, b: z0 + MAIN_STEP, main: false });
        lines.push({ axis: 'z', c: z0 + off, a: x0, b: x0 + MAIN_STEP, main: false });
      }
    }
  }

  // nodes where an x-line meets a z-line
  const nodes: RoadNode[] = [];
  const nodeMap = new Map<string, RoadNode>();
  const key = (x: number, z: number) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
  const eps = 0.01;
  const xl = lines.filter((l) => l.axis === 'x');
  const zl = lines.filter((l) => l.axis === 'z');
  for (const L of xl) {
    for (const M of zl) {
      if (L.c < M.a - eps || L.c > M.b + eps || M.c < L.a - eps || M.c > L.b + eps) continue;
      const k = key(L.c, M.c);
      if (!nodeMap.has(k)) {
        const nd: RoadNode = { id: nodes.length, x: L.c, z: M.c, hwNS: 0, hwEW: 0, segs: [], controlled: false, phase: 0 };
        nodes.push(nd);
        nodeMap.set(k, nd);
      }
    }
  }

  // segments: consecutive nodes along each line
  const segs: Segment[] = [];
  const segKeys = new Set<string>();
  for (const L of lines) {
    const on = nodes
      .filter((n) => (L.axis === 'x' ? Math.abs(n.x - L.c) < eps && n.z >= L.a - eps && n.z <= L.b + eps
                                       : Math.abs(n.z - L.c) < eps && n.x >= L.a - eps && n.x <= L.b + eps))
      .sort((p, q) => (L.axis === 'x' ? p.z - q.z : p.x - q.x));
    for (let k = 0; k + 1 < on.length; k++) {
      const A = on[k], B = on[k + 1];
      const sk = `${A.id}-${B.id}`;
      if (segKeys.has(sk)) continue;
      // river: only bridges cross between x=450 and x=750
      if (L.axis === 'z' && A.x < RIVER.x && B.x > RIVER.x && !BRIDGES_Z.includes(L.c)) continue;
      segKeys.add(sk);
      const hw = L.main ? MAIN_HW : SIDE_HW;
      const s: Segment = {
        id: segs.length, a: A.id, b: B.id, axis: L.axis, main: L.main, hw,
        lanes: L.main ? 2 : 1,
        bridge: L.axis === 'z' && A.x < RIVER.x && B.x > RIVER.x,
      };
      segs.push(s);
      A.segs.push(s.id);
      B.segs.push(s.id);
      if (L.axis === 'x') {
        A.hwNS = Math.max(A.hwNS, hw);
        B.hwNS = Math.max(B.hwNS, hw);
      } else {
        A.hwEW = Math.max(A.hwEW, hw);
        B.hwEW = Math.max(B.hwEW, hw);
      }
    }
  }
  for (const n of nodes) {
    const mainNS = n.segs.some((s) => segs[s].main && segs[s].axis === 'x');
    const mainEW = n.segs.some((s) => segs[s].main && segs[s].axis === 'z');
    n.controlled = mainNS && mainEW && n.segs.length >= 3;
    n.phase = ((n.x * 0.013 + n.z * 0.007) % 1 + 1) % 1;
  }

  const blocks = buildBlocks();
  return { lines, nodes, segs, blocks, nodeAt: (x, z) => nodeMap.get(key(x, z)) };
}

function buildBlocks(): Block[] {
  const blocks: Block[] = [];
  for (let i = 0; i < MAIN_COUNT - 1; i++) {
    for (let j = 0; j < MAIN_COUNT - 1; j++) {
      const d = superDistrict(i, j);
      const n = SUBDIV[d];
      const x0 = mainLines[i], z0 = mainLines[j];
      const w = MAIN_STEP / n;
      for (let u = 0; u < n; u++) {
        for (let v = 0; v < n; v++) {
          const mN = v === 0, mS = v === n - 1, mW = u === 0, mE = u === n - 1;
          const bx0 = x0 + u * w + (mW ? MAIN_HW : SIDE_HW);
          const bx1 = x0 + (u + 1) * w - (mE ? MAIN_HW : SIDE_HW);
          const bz0 = z0 + v * w + (mN ? MAIN_HW : SIDE_HW);
          const bz1 = z0 + (v + 1) * w - (mS ? MAIN_HW : SIDE_HW);
          blocks.push({
            x0: bx0, x1: bx1, z0: bz0, z1: bz1, district: d,
            walk: mN || mS || mW || mE ? MAIN_WALK : SIDE_WALK,
            mainSide: [mN, mE, mS, mW],
            kind: d === 'river' ? 'park' : 'normal',
          });
        }
      }
    }
  }
  // edge strips: west floodwall and north cliff (buildings), east and south quays (docks)
  const lo = mainLines[0], hi = mainLines[MAIN_COUNT - 1];
  for (let k = 0; k < MAIN_COUNT - 1; k++) {
    const a = mainLines[k] + MAIN_HW, b = mainLines[k + 1] - MAIN_HW;
    blocks.push({ x0: -WALL + 4, x1: lo - MAIN_HW, z0: a, z1: b, district: 'market', walk: MAIN_WALK,
                  mainSide: [true, true, true, false], kind: 'edge' });
    const dN = superDistrict(k, 0);
    blocks.push({ x0: a, x1: b, z0: -WALL + 4, z1: lo - MAIN_HW, district: dN, walk: MAIN_WALK,
                  mainSide: [false, true, true, true], kind: dN === 'river' ? 'park' : 'edge' });
    blocks.push({ x0: hi + MAIN_HW, x1: QUAY, z0: a, z1: b, district: 'harbor', walk: MAIN_WALK,
                  mainSide: [true, false, true, true], kind: 'quay' });
    const dS = k === 6 ? 'river' : 'harbor';
    blocks.push({ x0: a, x1: b, z0: hi + MAIN_HW, z1: QUAY, district: dS, walk: MAIN_WALK,
                  mainSide: [true, true, false, true], kind: dS === 'river' ? 'park' : 'quay' });
  }
  return blocks;
}

/** Lane centre offset (to the right of travel direction) for lane index k (0 = inner). */
export function laneOffset(k: number): number {
  return LANE_W * (k + 0.5);
}

/**
 * Which side of the centre line (in the road's cross coordinate) carries traffic
 * moving in dirSign (+1 = increasing x or z). Right-hand traffic.
 * Cross coordinate is +z for east-west roads and +x for north-south roads.
 */
export function laneSide(axis: 'x' | 'z', dirSign: number): number {
  return axis === 'z' ? dirSign : -dirSign;
}

export const SIGNAL_CYCLE = 26;
/** Traffic light state for traffic on a road along `axis` through node n at time t (seconds). */
export function signalState(n: RoadNode, axis: 'x' | 'z', t: number): 'G' | 'A' | 'R' {
  if (!n.controlled) return 'G';
  const c = (((t / SIGNAL_CYCLE + n.phase) % 1) + 1) % 1 * SIGNAL_CYCLE;
  const ns = axis === 'x';
  if (c < 11) return ns ? 'G' : 'R';
  if (c < 13) return ns ? 'A' : 'R';
  if (c < 24) return ns ? 'R' : 'G';
  return ns ? 'R' : 'A';
}
