/**
 * The player's Halo GT in the scene: takes the loaded model, finds its moving parts and drives them
 * from the physics state every frame.
 *
 *   - wheels roll at the tyre speed (spin under power, stop when locked); front wheels steer
 *   - the steering wheel turns 7.5x the road-wheel angle; the driver's hands stay on it
 *   - the body leans in corners, squats under power and dives under braking (spring-damped)
 *   - brake lights brighten under braking; reversing lights; headlights light the road ahead
 *
 * The driver (torso, head, arms and gloved hands) is built here from simple shapes. The arms are
 * solved each frame (two-bone IK) from the shoulders to the hands on the wheel rim.
 */
import * as THREE from 'three';
import type { Vehicle } from './physics';
import { BODY_AHEAD } from './collision';

/** Cabin materials get a faint fill glow (cheaper than a real light, which every material in the city would pay for). */
const FILL: Record<string, number> = { Leather: 0.13, Alcantara: 0.13, Interior: 0.15, Trim: 0.1, Carbon: 0.09 };
/** Screens and the ambient strip are toned down: up close they would bloom over the view. */
const DIM: Record<string, number> = { Screen: 0.3, ScreenAccent: 0.35, AmbientLight: 0.3 };
const STEER_RATIO = 7.5;         // steering-wheel turns per road-wheel turn
const HAND_LIMIT = 0.85;         // hands follow the rim ~50 degrees, then slide on it (shuffle steering)

export class PlayerCar {
  root = new THREE.Group();      // at the car origin on the road
  sprung = new THREE.Group();    // the body on its springs
  driverHead: THREE.Object3D;
  driverBody: THREE.Object3D;
  /** Camera anchors in car space (attached to the sprung body). */
  anchors: Record<'driver' | 'hood', THREE.Object3D> = {} as any;
  private wheelSpin: THREE.Object3D[] = [];
  private steerPivots: THREE.Object3D[] = [];
  private steeringWheel: THREE.Object3D | null = null;
  private steeringBase = new THREE.Quaternion();
  private handPivot = new THREE.Group();
  private hands: THREE.Object3D[] = [];
  private arms: { upper: THREE.Mesh; fore: THREE.Mesh; shoulder: THREE.Vector3; side: number }[] = [];
  private tail: THREE.MeshStandardMaterial[] = [];
  private head: THREE.MeshStandardMaterial[] = [];
  private beam: THREE.Mesh;
  private shadow: THREE.Mesh;
  private reverseLights: THREE.Mesh;
  // body motion (spring-damped)
  private roll = 0; private rollV = 0;
  private pitch = 0; private pitchV = 0;
  private heave = 0; private heaveV = 0;

  constructor(model: THREE.Object3D, shadowTex: THREE.Texture) {
    const car = model;
    this.root.name = 'player car';
    this.root.add(car);
    // sprung group pivots about the centre of gravity
    this.sprung.position.set(0, 0.47, BODY_AHEAD);
    car.add(this.sprung);
    car.updateMatrixWorld(true);
    const byName = (n: string) => car.getObjectByName(n);
    for (const n of ['Body', 'Cabin', 'Interior', 'SteeringColumn', 'Cam_Driver', 'Cam_Hood']) {
      const o = byName(n);
      if (o) this.sprung.attach(o);
    }
    for (const t of ['FL', 'FR', 'RL', 'RR']) {
      const w = byName(`Wheel_${t}`);
      if (w) this.wheelSpin.push(w);
    }
    for (const t of ['FL', 'FR']) {
      const p = byName(`Wheel_${t}_Steer`);
      if (p) this.steerPivots.push(p);
    }
    this.steeringWheel = byName('SteeringWheel') ?? null;
    if (this.steeringWheel) this.steeringBase.copy(this.steeringWheel.quaternion);
    this.anchors.driver = byName('Cam_Driver')!;
    this.anchors.hood = byName('Cam_Hood')!;

    // own copies of the light materials so only this car's lights change
    car.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.frustumCulled = false;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const out = mats.map((mat) => {
        const sm = mat as THREE.MeshStandardMaterial;
        const name = sm.name;
        if (name === 'TailLight' || name === 'Headlight' || name === 'DRL') {
          const c = sm.clone();
          (name === 'TailLight' ? this.tail : this.head).push(c);
          c.userData.base = c.emissiveIntensity;
          if (name !== 'TailLight') c.emissiveIntensity *= 0.45;
          return c;
        }
        if (FILL[name] !== undefined || DIM[name] !== undefined) {
          const c = sm.clone();
          if (FILL[name] !== undefined) {
            // the cabin at night: faint light from the street and the screens
            c.emissive = new THREE.Color(0x6a6090).multiplyScalar(FILL[name]);
            c.emissiveIntensity = 1;
          } else c.emissiveIntensity *= DIM[name];
          return c;
        }
        return sm;
      });
      m.material = Array.isArray(m.material) ? out : out[0];
    });

    // soft contact shadow
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.7, 5.5).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0, map: shadowTex, transparent: true, opacity: 0.92, depthWrite: false,
                                    polygonOffset: true, polygonOffsetFactor: -6 }),
    );
    this.shadow.position.set(0, 0.02, 0);
    this.root.add(this.shadow);

    // headlight pool on the road ahead (additive decal)
    this.beam = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      map: beamTexture(), color: 0xdfeaff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, fog: true,
    }));
    this.beam.scale.set(9, 1, 26);
    this.beam.position.set(0, 0.03, -2.3 - 13);
    this.root.add(this.beam);
    this.reverseLights = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      map: beamTexture(), color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8,
    }));
    this.reverseLights.scale.set(4, 1, 7);
    this.reverseLights.rotation.y = Math.PI;
    this.reverseLights.position.set(0, 0.03, 2.3 + 3.5);
    this.root.add(this.reverseLights);

    // ---------------------------------------------------------------- the driver
    const skin = new THREE.MeshStandardMaterial({ color: 0x8a5a44, roughness: 0.6 });
    const jacket = new THREE.MeshStandardMaterial({ color: 0x2a2f3c, roughness: 0.75, emissive: 0x23202f });
    const glove = new THREE.MeshStandardMaterial({ color: 0x23242b, roughness: 0.45, emissive: 0x1c1a24 });
    const hair = new THREE.MeshStandardMaterial({ color: 0x0d0b0b, roughness: 0.8 });
    const body = new THREE.Group();
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.32, 6, 16), jacket);
    torso.scale.set(1.15, 1, 0.72);
    torso.position.set(0, 0.52, 0.56);
    torso.rotation.x = -0.32;                          // reclined sports seat
    body.add(torso);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.1, 12), skin);
    neck.position.set(0, 0.8, 0.5);
    body.add(neck);
    body.position.x = -0.36;
    this.sprung.add(body);
    body.position.sub(this.sprung.position);
    this.driverBody = body;
    const head = new THREE.Group();
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.1, 24, 16), skin);
    skull.scale.set(0.9, 1.1, 1.0);
    head.add(skull);
    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.104, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hair);
    hairCap.scale.set(0.92, 1.1, 1.04);
    hairCap.rotation.x = 0.35;
    hairCap.position.set(0, 0.01, 0.01);
    head.add(hairCap);
    head.position.set(-0.36, 0.93, 0.47);
    this.sprung.add(head);
    head.position.sub(this.sprung.position);
    this.driverHead = head;

    // hands ride on a pivot that copies the steering wheel's turn (limited: hands shuffle past it)
    const col = byName('SteeringColumn');
    if (col) {
      col.add(this.handPivot);
      for (const side of [-1, 1]) {
        const hand = new THREE.Group();
        const palm = new THREE.Mesh(new THREE.CapsuleGeometry(0.03, 0.05, 4, 10), glove);
        palm.rotation.z = Math.PI / 2;
        palm.position.set(side * 0.01, 0, 0.03);
        hand.add(palm);
        // fingers wrapped round the rim (a part torus around the rim's cross-section)
        const fingers = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.016, 8, 12, Math.PI * 1.3), glove);
        fingers.rotation.set(Math.PI / 2, 0, -Math.PI * 0.15);
        fingers.rotation.y = Math.PI / 2;
        hand.add(fingers);
        const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.03, 4, 8), glove);
        thumb.position.set(-side * 0.02, 0.03, 0.02);
        thumb.rotation.z = side * 0.9;
        hand.add(thumb);
        // the rim is a circle of radius 0.172 in the column's local XY plane (three.js); grip at 9 and 3
        hand.position.set(side * 0.172, -0.005, 0);
        this.handPivot.add(hand);
        this.hands.push(hand);
      }
    }
    const armGeo = new THREE.CylinderGeometry(1, 1, 1, 14).translate(0, 0.5, 0).rotateX(Math.PI / 2);
    for (const side of [-1, 1]) {
      const upper = new THREE.Mesh(armGeo, jacket);
      const fore = new THREE.Mesh(armGeo, jacket);
      this.sprung.add(upper, fore);
      const shoulder = new THREE.Vector3(-0.36 + side * 0.19, 0.76, 0.44).sub(this.sprung.position);
      this.arms.push({ upper, fore, shoulder, side });
    }
    this.root.updateMatrixWorld(true);
  }

  setDriverHeadVisible(v: boolean) { this.driverHead.visible = v; this.driverBody.visible = v; }

  /** Pose everything for a frame. x, z, h: interpolated position of the CG and heading. */
  update(v: Vehicle, x: number, z: number, h: number, dt: number, braking: boolean) {
    const fx = Math.sin(h), fz = Math.cos(h);
    // the model's origin is BODY_AHEAD in front of the CG; the model faces -Z, so rotate by h + PI
    this.root.position.set(x + fx * BODY_AHEAD, 0, z + fz * BODY_AHEAD);
    this.root.rotation.y = h + Math.PI;

    // body motion: spring-damper towards the lean the accelerations ask for
    const k = 140, c = 15;
    const tRoll = -v.ayF * 0.0042, tPitch = v.axF * 0.0032, tHeave = -Math.abs(v.ayF) * 0.0012;
    const sub = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h2 = dt / sub;
    for (let i = 0; i < sub; i++) {
      this.rollV += (k * (tRoll - this.roll) - c * this.rollV) * h2; this.roll += this.rollV * h2;
      this.pitchV += (k * (tPitch - this.pitch) - c * this.pitchV) * h2; this.pitch += this.pitchV * h2;
      this.heaveV += (k * (tHeave - this.heave) - c * this.heaveV) * h2; this.heave += this.heaveV * h2;
    }
    // positive roll = lean right (z axis points backwards in the car frame); nose dips on braking
    this.sprung.rotation.set(this.pitch, 0, this.roll, 'YXZ');
    this.sprung.position.y = 0.47 + this.heave;

    // wheels
    this.wheelSpin.forEach((w, i) => { w.rotation.x = v.wheels[i].spin; });
    for (const p of this.steerPivots) p.rotation.y = v.steer;
    const sw = v.steer * STEER_RATIO;
    if (this.steeringWheel) {
      this.steeringWheel.quaternion.copy(this.steeringBase).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), sw));
    }
    this.handPivot.rotation.z = Math.max(-HAND_LIMIT, Math.min(HAND_LIMIT, sw));
    this.solveArms();

    // lights
    for (const m of this.tail) m.emissiveIntensity = m.userData.base * (braking ? 1.6 : 0.35);
    (this.reverseLights.material as THREE.MeshBasicMaterial).opacity = v.gear < 0 ? 0.5 : 0;
    this.root.updateMatrixWorld(true);
  }

  private solveArms() {
    this.sprung.updateWorldMatrix(true, true);   // parents too: the car has moved this frame
    const inv = new THREE.Matrix4().copy(this.sprung.matrixWorld).invert();
    const handPos = new THREE.Vector3();
    const L1 = 0.31, L2 = 0.30;
    this.arms.forEach((a, i) => {
      // hand grip point in sprung-body space (the arm reaches the back of the palm)
      this.hands[i]?.getWorldPosition(handPos);
      handPos.applyMatrix4(inv);
      handPos.z += 0.035;
      const S = a.shoulder;
      const d = new THREE.Vector3().subVectors(handPos, S);
      let len = d.length();
      const reach = L1 + L2 - 0.005;
      const dir = d.clone().normalize();
      if (len > reach) len = reach;
      // elbow: bends outwards and down
      const pole = new THREE.Vector3(a.side * 0.8, -1, 0.15).normalize();
      const pPerp = pole.sub(dir.clone().multiplyScalar(pole.dot(dir))).normalize();
      const x = (L1 * L1 - L2 * L2 + len * len) / (2 * len);
      const y = Math.sqrt(Math.max(0, L1 * L1 - x * x));
      const elbow = S.clone().add(dir.clone().multiplyScalar(x)).add(pPerp.multiplyScalar(y));
      const hand = S.clone().add(dir.clone().multiplyScalar(len));
      place(a.upper, S, elbow, 0.048, 0.042);
      place(a.fore, elbow, hand, 0.042, 0.034);
    });
  }
}

function place(m: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number) {
  // geometry: unit cylinder along +Z from 0 to 1
  const d = new THREE.Vector3().subVectors(b, a);
  m.position.copy(a);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.clone().normalize());
  const r = (r0 + r1) / 2;
  m.scale.set(r, r, d.length());
}

let beamTex: THREE.Texture | null = null;
/** Headlight pool: bright near the car, fading and widening ahead. */
function beamTexture() {
  if (beamTex) return beamTex;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const g = c.getContext('2d')!;
  const img = g.createImageData(64, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
    const v = y / 127;                 // 0 = far end, 1 = at the car
    const u = (x - 31.5) / 32;
    const width = 0.35 + 0.65 * (1 - v);
    const side = Math.max(0, 1 - Math.pow(Math.abs(u) / width, 2));
    const along = Math.pow(v, 0.7) * Math.min(1, (1 - v) * 6) * (0.4 + 0.6 * Math.min(1, (1 - v) * 1.5));
    const a = side * along;
    const i = (y * 64 + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.round(255 * a);
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  beamTex = new THREE.CanvasTexture(c);
  beamTex.colorSpace = THREE.SRGBColorSpace;
  return beamTex;
}
