import * as THREE from 'three';

export const CHUNK = 500;

export interface Part {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  /** Per-instance colour slot to use for this part (index into the instance's colours). */
  colorSlot?: number;
  /** Which instance scale axes apply to this part (1 = scaled, 0 = kept at 1). Default all. */
  scaleMask?: [number, number, number];
}

/** Meshes of small pieces that are only drawn within their piece's draw distance of the camera. */
const distanceCulled: { mesh: THREE.InstancedMesh; center: THREE.Vector3; radius: number; dist: number }[] = [];

/** Hide small-prop chunks that are further from the camera than their draw distance (or show all). */
export function updateDrawDistance(cam: THREE.Vector3, enabled = true) {
  for (const d of distanceCulled) d.mesh.visible = !enabled || d.center.distanceTo(cam) - d.radius < d.dist;
}

interface Inst {
  x: number; y: number; z: number; rot: number;
  sx: number; sy: number; sz: number;
  colors: THREE.Color[];
  extra?: number[];
}

/**
 * A reusable building piece (or prop): one or more parts (geometry + material) that
 * share each instance's position/rotation/scale. Instances are bucketed into 500 m
 * chunks, and every (chunk, part) pair becomes one InstancedMesh, so the GPU draws
 * thousands of copies in one call and whole chunks are skipped when off screen.
 */
export class Piece {
  readonly name: string;
  readonly parts: Part[];
  private chunks = new Map<string, Inst[]>();
  count = 0;
  extraAttr?: { name: string; size: number };
  /** Chunk size in metres; small props use smaller chunks so distance culling is finer. Set before place(). */
  chunk = CHUNK;
  /** If set, chunks further than this from the camera are not drawn (fog hides them anyway). */
  drawDistance?: number;

  constructor(name: string, parts: Part[], extraAttr?: { name: string; size: number }) {
    this.name = name;
    this.parts = parts;
    this.extraAttr = extraAttr;
  }

  place(x: number, y: number, z: number, rot: number, sx = 1, sy = 1, sz = 1, colors: THREE.Color[] = [], extra?: number[]) {
    const key = `${Math.floor(x / this.chunk)},${Math.floor(z / this.chunk)}`;
    let list = this.chunks.get(key);
    if (!list) this.chunks.set(key, (list = []));
    list.push({ x, y, z, rot, sx, sy, sz, colors, extra });
    this.count++;
  }

  build(parent: THREE.Object3D) {
    const group = new THREE.Group();
    group.name = this.name;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const white = new THREE.Color(1, 1, 1);
    for (const [, list] of this.chunks) {
      for (const part of this.parts) {
        let geometry = part.geometry;
        if (this.extraAttr) {
          const { name, size } = this.extraAttr;
          const arr = new Float32Array(list.length * size);
          list.forEach((inst, i) => arr.set(inst.extra ?? new Array(size).fill(0), i * size));
          geometry = part.geometry.clone();
          geometry.setAttribute(name, new THREE.InstancedBufferAttribute(arr, size));
        }
        const mesh = new THREE.InstancedMesh(geometry, part.material, list.length);
        const mask = part.scaleMask ?? [1, 1, 1];
        list.forEach((inst, i) => {
          q.setFromAxisAngle(up, inst.rot);
          p.set(inst.x, inst.y, inst.z);
          s.set(mask[0] ? inst.sx : 1, mask[1] ? inst.sy : 1, mask[2] ? inst.sz : 1);
          m.compose(p, q, s);
          mesh.setMatrixAt(i, m);
          if (part.colorSlot !== undefined) mesh.setColorAt(i, inst.colors[part.colorSlot] ?? white);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.name = this.name;
        mesh.matrixAutoUpdate = false;
        if (this.drawDistance !== undefined) {
          const bs = mesh.boundingSphere!;
          distanceCulled.push({ mesh, center: bs.center.clone(), radius: bs.radius, dist: this.drawDistance });
        }
        group.add(mesh);
      }
    }
    group.matrixAutoUpdate = false;
    parent.add(group);
    return group;
  }
}
