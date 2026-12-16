import * as THREE from 'three';

/**
 * Builds a non-indexed BufferGeometry out of boxes, quads and three.js primitives,
 * grouped by material index, so one mesh can carry several materials with as few
 * draw calls as possible. Optional per-vertex extras (colour, custom floats) are kept.
 */
export class GeoBuilder {
  private parts = new Map<number, { pos: number[]; nrm: number[]; col: number[]; extra: Record<string, number[]> }>();
  private extraNames: string[];
  color: [number, number, number] = [1, 1, 1];
  extra: Record<string, number> = {};

  constructor(extraNames: string[] = []) {
    this.extraNames = extraNames;
  }

  private bucket(mat: number) {
    let b = this.parts.get(mat);
    if (!b) {
      b = { pos: [], nrm: [], col: [], extra: {} };
      for (const n of this.extraNames) b.extra[n] = [];
      this.parts.set(mat, b);
    }
    return b;
  }

  private vert(b: ReturnType<GeoBuilder['bucket']>, p: THREE.Vector3, n: THREE.Vector3) {
    b.pos.push(p.x, p.y, p.z);
    b.nrm.push(n.x, n.y, n.z);
    b.col.push(...this.color);
    for (const k of this.extraNames) b.extra[k].push(this.extra[k] ?? 0);
  }

  /** Quad from four corners in counter-clockwise order (seen from the front). */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, mat = 0) {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a)).normalize();
    const bk = this.bucket(mat);
    for (const p of [a, b, c, a, c, d]) this.vert(bk, p, n);
  }

  /** Axis-aligned box given min/max corners. `faces` filters sides: px nx py ny pz nz. */
  box(min: [number, number, number], max: [number, number, number], mat = 0, faces = 'px nx py ny pz nz', sideMat?: number) {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const sm = sideMat ?? mat;
    if (faces.includes('pz')) this.quad(V(x0, y0, z1), V(x1, y0, z1), V(x1, y1, z1), V(x0, y1, z1), sm);
    if (faces.includes('nz')) this.quad(V(x1, y0, z0), V(x0, y0, z0), V(x0, y1, z0), V(x1, y1, z0), sm);
    if (faces.includes('px')) this.quad(V(x1, y0, z1), V(x1, y0, z0), V(x1, y1, z0), V(x1, y1, z1), sm);
    if (faces.includes('nx')) this.quad(V(x0, y0, z0), V(x0, y0, z1), V(x0, y1, z1), V(x0, y1, z0), sm);
    if (faces.includes('py')) this.quad(V(x0, y1, z1), V(x1, y1, z1), V(x1, y1, z0), V(x0, y1, z0), mat);
    if (faces.includes('ny')) this.quad(V(x0, y0, z0), V(x1, y0, z0), V(x1, y0, z1), V(x0, y0, z1), mat);
  }

  /**
   * Box with rounded vertical and top edges (radius r in metres; the bottom stays square), for pieces that are
   * stretched per copy. Each vertex keeps its box corner in piece units in `position` and a metric offset in the
   * extras aBx/aBy/aBz (the builder must be made with them); a bevelled material adds offset / instance scale
   * in the vertex shader, so edges stay r metres round at any size. Normals are smooth across the rounding.
   * Walls use `wallMat`, the roof and its half of the rim `roofMat`.
   */
  roundedBox(min: [number, number, number], max: [number, number, number], r: number, wallMat = 0, roofMat = 1) {
    if (!this.extraNames.includes('aBx')) throw new Error('roundedBox needs a GeoBuilder made with the bevel extras');
    // stations along each axis: (unit coordinate, metric offset from it, which end's rounding applies)
    type St = { b: number; m: number; side: number };
    const k = Math.tan(Math.PI / 8); // one mid-station per face half: rounding is split 45° / 45° between two faces
    const axis = (lo: number, hi: number, roundLo: boolean): St[] => [
      ...(roundLo ? [{ b: lo, m: 0, side: -1 }, { b: lo, m: r * (1 - k), side: -1 }, { b: lo, m: r, side: -1 }] : [{ b: lo, m: 0, side: 0 }]),
      { b: hi, m: -r, side: 1 }, { b: hi, m: -r * (1 - k), side: 1 }, { b: hi, m: 0, side: 1 },
    ];
    const ax = [axis(min[0], max[0], true), axis(min[1], max[1], false), axis(min[2], max[2], true)];
    const corner = (st: St[]) => {
      const off = [0, 0, 0], d = [0, 0, 0];
      const inner = [0, 0, 0];
      st.forEach((s, i) => {
        inner[i] = s.side === 0 ? s.m : s.side < 0 ? Math.max(s.m, r) : Math.min(s.m, -r);
        d[i] = s.m - inner[i];
      });
      const len = Math.hypot(d[0], d[1], d[2]);
      const n = len > 1e-9 ? d.map((v) => v / len) : [0, 0, 0];
      for (let i = 0; i < 3; i++) off[i] = inner[i] + n[i] * r;
      return { p: new THREE.Vector3(st[0].b, st[1].b, st[2].b), off, n: new THREE.Vector3(n[0], n[1], n[2]) };
    };
    // faces: [normal axis, end (0 low / last high), material]
    const faces: [number, number, number][] = [[0, 0, wallMat], [0, 1, wallMat], [2, 0, wallMat], [2, 1, wallMat], [1, 1, roofMat]];
    for (const [na, end, mat] of faces) {
      const [ia, ja] = [0, 1, 2].filter((a) => a !== na);
      const nSt = end ? ax[na][ax[na].length - 1] : ax[na][0];
      const bk = this.bucket(mat);
      const at = (i: number, j: number) => {
        const st: St[] = [];
        st[na] = nSt; st[ia] = ax[ia][i]; st[ja] = ax[ja][j];
        return corner(st);
      };
      const outward = end ? 1 : -1;
      for (let i = 0; i < ax[ia].length - 1; i++) {
        for (let j = 0; j < ax[ja].length - 1; j++) {
          const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
          // winding: the quad's face normal (judged at a nominal 20 m size) must point out of the box
          const P = q.map((c) => new THREE.Vector3(c.p.x * 20 + c.off[0], c.p.y * 20 + c.off[1], c.p.z * 20 + c.off[2]));
          const fn = new THREE.Vector3().subVectors(P[1], P[0]).cross(new THREE.Vector3().subVectors(P[3], P[0]));
          const order = fn.getComponent(na) * outward >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
          for (const o of order) {
            const c = q[o];
            const nn = c.n.lengthSq() > 0 ? c.n : new THREE.Vector3().setComponent(na, outward);
            b_push(this, bk, c.p, nn, c.off);
          }
        }
      }
    }
    function b_push(g: GeoBuilder, bk: ReturnType<GeoBuilder['bucket']>, p: THREE.Vector3, n: THREE.Vector3, off: number[]) {
      const save = { ...g.extra };
      g.extra.aBx = off[0]; g.extra.aBy = off[1]; g.extra.aBz = off[2];
      g.vert(bk, p, n);
      g.extra = save;
    }
  }

  /** Box centred at c with size s, rotated by matrix m (optional). */
  boxAt(c: [number, number, number], s: [number, number, number], mat = 0, m?: THREE.Matrix4, faces?: string) {
    if (!m) {
      this.box([c[0] - s[0] / 2, c[1] - s[1] / 2, c[2] - s[2] / 2], [c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2], mat, faces);
      return;
    }
    const g = new THREE.BoxGeometry(s[0], s[1], s[2]);
    g.applyMatrix4(new THREE.Matrix4().makeTranslation(c[0], c[1], c[2]).premultiply(m));
    this.add(g, mat);
  }

  /** Append any three.js geometry (transformed by m) under material `mat`. */
  add(g: THREE.BufferGeometry, mat = 0, m?: THREE.Matrix4) {
    let geo = g.index ? g.toNonIndexed() : g.clone();
    if (m) geo.applyMatrix4(m);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const p = geo.attributes.position;
    const n = geo.attributes.normal;
    const bk = this.bucket(mat);
    const vp = new THREE.Vector3();
    const vn = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      vp.fromBufferAttribute(p, i);
      vn.fromBufferAttribute(n, i);
      this.vert(bk, vp, vn);
    }
    geo.dispose();
  }

  build(): THREE.BufferGeometry {
    const mats = [...this.parts.keys()].sort((a, b) => a - b);
    const pos: number[] = [];
    const nrm: number[] = [];
    const col: number[] = [];
    const extra: Record<string, number[]> = {};
    for (const n of this.extraNames) extra[n] = [];
    const geo = new THREE.BufferGeometry();
    let start = 0;
    for (const m of mats) {
      const b = this.parts.get(m)!;
      pos.push(...b.pos);
      nrm.push(...b.nrm);
      col.push(...b.col);
      for (const k of this.extraNames) extra[k].push(...b.extra[k]);
      const count = b.pos.length / 3;
      geo.addGroup(start, count, m);
      start += count;
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    for (const k of this.extraNames) geo.setAttribute(k, new THREE.Float32BufferAttribute(extra[k], 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

/** Merge many simple quads into one big mesh quickly (used for roads, markings, sidewalks). */
export class QuadSoup {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  /** Horizontal rectangle at height y. */
  rect(x0: number, z0: number, x1: number, z1: number, y: number, c: [number, number, number] = [1, 1, 1]) {
    this.pos.push(x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0);
    for (let i = 0; i < 6; i++) {
      this.nrm.push(0, 1, 0);
      this.col.push(...c);
    }
  }
  /** Horizontal rotated rectangle: centre, half-length along dir, half-width across. */
  orientedRect(cx: number, cz: number, dx: number, dz: number, hl: number, hw: number, y: number, c: [number, number, number] = [1, 1, 1]) {
    const px = -dz, pz = dx;
    const p = (a: number, b: number) => [cx + dx * a + px * b, y, cz + dz * a + pz * b];
    const A = p(-hl, -hw), B = p(-hl, hw), C = p(hl, hw), D = p(hl, -hw);
    // keep the winding facing up
    const up = (B[0] - A[0]) * (D[2] - A[2]) - (B[2] - A[2]) * (D[0] - A[0]) > 0;
    const tri = up ? [A, D, C, A, C, B] : [A, B, C, A, C, D];
    for (const v of tri) this.pos.push(v[0], v[1], v[2]);
    for (let i = 0; i < 6; i++) {
      this.nrm.push(0, 1, 0);
      this.col.push(...c);
    }
  }
  /** Raised slab (top and four sides), e.g. a sidewalk, with its top edge bevelled by b metres (a worn curb). */
  slab(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, c: [number, number, number] = [1, 1, 1], b = 0.05) {
    this.rect(x0 + b, z0 + b, x1 - b, z1 - b, y1, c);
    const yb = y1 - b;
    const push = (pts: number[][], n: number[]) => {
      for (const p of pts) this.pos.push(p[0], p[1], p[2]);
      for (let i = 0; i < pts.length; i++) {
        this.nrm.push(n[0], n[1], n[2]);
        this.col.push(...c);
      }
    };
    const side = (ax: number, az: number, bx: number, bz: number, nx: number, nz: number) => {
      // vertical face up to the bevel, then a 45° strip that meets the top, mitred at the corners
      push([[ax, y0, az], [bx, y0, bz], [bx, yb, bz], [ax, y0, az], [bx, yb, bz], [ax, yb, az]], [nx, 0, nz]);
      const ia = [ax - nx * b + (bx - ax === 0 ? 0 : Math.sign(bx - ax) * b), az - nz * b + (bz - az === 0 ? 0 : Math.sign(bz - az) * b)];
      const ib = [bx - nx * b - (bx - ax === 0 ? 0 : Math.sign(bx - ax) * b), bz - nz * b - (bz - az === 0 ? 0 : Math.sign(bz - az) * b)];
      const k = Math.SQRT1_2;
      push([[ax, yb, az], [bx, yb, bz], [ib[0], y1, ib[1]], [ax, yb, az], [ib[0], y1, ib[1]], [ia[0], y1, ia[1]]], [nx * k, k, nz * k]);
    };
    side(x0, z1, x1, z1, 0, 1);
    side(x1, z0, x0, z0, 0, -1);
    side(x1, z1, x1, z0, 1, 0);
    side(x0, z0, x0, z1, -1, 0);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}
