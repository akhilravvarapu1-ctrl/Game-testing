/**
 * The four driving cameras.
 *
 *   chase   - behind the car on a soft spring; swings toward the slide in a drift, widens with speed
 *   hood    - on the bonnet, fixed to the body (feels every lean and dive)
 *   cockpit - the driver's eyes, hands on the wheel; the head leans against the g-forces
 *             and looks a little into the turn
 *   movie   - cinematic: long-lens trackside shots and low tracking shots, letterboxed,
 *             cutting to a new shot when the car has gone by
 */
import * as THREE from 'three';
import type { Vehicle } from './physics';
import type { PlayerCar } from './car';
import type { World, OBox } from './collision';

export type CamMode = 'chase' | 'hood' | 'cockpit' | 'movie';
export const CAM_MODES: CamMode[] = ['chase', 'hood', 'cockpit', 'movie'];
export const CAM_LABEL: Record<CamMode, string> = { chase: 'Chase', hood: 'Hood', cockpit: 'Cockpit', movie: 'Movie' };

interface Shot { kind: 'trackside' | 'tracking' | 'low'; pos: THREE.Vector3; age: number; side: number; seed: number }

export class DriveCameras {
  mode: CamMode = 'chase';
  private yaw = 0;             // smoothed chase yaw
  private chasePos = new THREE.Vector3();
  private lookPos = new THREE.Vector3();
  private fov = 62;
  private shake = 0;
  private headOff = new THREE.Vector2();
  private shot: Shot | null = null;
  private shotCount = 0;
  private init = false;

  /** Traffic cars near the player (set by the game each frame): the chase camera keeps out of them. */
  boxes: OBox[] = [];
  constructor(private camera: THREE.PerspectiveCamera, private world: World) {}

  /** Is the point inside one of the traffic cars (with a margin)? */
  private inTraffic(px: number, pz: number, m: number) {
    for (const b of this.boxes) {
      const dx = px - b.x, dz = pz - b.z;
      if (dx * dx + dz * dz > 49) continue;
      const sh = Math.sin(b.h), ch = Math.cos(b.h);
      if (Math.abs(dx * sh + dz * ch) < b.hl + m && Math.abs(dx * ch - dz * sh) < b.hw + m) return true;
    }
    return false;
  }

  set(mode: CamMode) {
    this.mode = mode;
    this.shot = null;
    this.init = false;
  }

  bump(strength: number) { this.shake = Math.min(1, this.shake + strength); }

  update(dt: number, v: Vehicle, car: PlayerCar, x: number, z: number, h: number, time: number) {
    const cam = this.camera;
    const fx = Math.sin(h), fz = Math.cos(h);
    const speed = v.speed;
    this.shake = Math.max(0, this.shake - dt * 2.2);
    let near = 0.3, fov = 62;

    if (this.mode === 'chase') {
      // the camera yaw follows the car's heading, pulled toward the direction of travel in a slide
      const velYaw = speed > 3 ? Math.atan2(v.vx, v.vz) : h;
      let target = h + angleDiff(velYaw, h) * 0.45;
      if (v.fwdSpeed < -1) target = h; // reversing: stay behind the nose
      if (!this.init) { this.yaw = target; }
      this.yaw += angleDiff(target, this.yaw) * (1 - Math.exp(-dt * 4.5));
      const dist = 6.3 + Math.min(1.6, speed / 40);
      const height = 1.95 + Math.min(0.5, speed / 120);
      const want = new THREE.Vector3(x - Math.sin(this.yaw) * dist, height, z - Math.cos(this.yaw) * dist);
      const p = { x: want.x, z: want.z };
      this.world.clampPoint(p, 0.4);
      want.x = p.x; want.z = p.z;
      if (!this.init) this.chasePos.copy(want);
      // stiff along the car, softer sideways: the car moves around in the frame a little
      this.chasePos.lerp(want, 1 - Math.exp(-dt * 10));
      const look = new THREE.Vector3(x + fx * 2.5, 1.05, z + fz * 2.5);
      if (!this.init) this.lookPos.copy(look);
      this.lookPos.lerp(look, 1 - Math.exp(-dt * 14));
      cam.position.copy(this.chasePos);
      // a car right behind: slide the camera in along the boom and up over its roof, never inside it
      for (let k = 0; k < 16 && this.inTraffic(cam.position.x, cam.position.z, 0.5); k++) {
        cam.position.x += (x - cam.position.x) * 0.12;
        cam.position.z += (z - cam.position.z) * 0.12;
        cam.position.y = Math.max(cam.position.y, 2.4);
      }
      cam.up.set(0, 1, 0);
      cam.lookAt(this.lookPos);
      fov = 60 + Math.min(14, speed * 0.2);
    } else if (this.mode === 'hood' || this.mode === 'cockpit') {
      const anchor = car.anchors[this.mode === 'hood' ? 'hood' : 'driver'];
      anchor.updateWorldMatrix(true, false);
      const m = anchor.matrixWorld;
      const pos = new THREE.Vector3().setFromMatrixPosition(m);
      if (this.mode === 'hood') pos.add(new THREE.Vector3(0, 0.16, 0.25).applyQuaternion(new THREE.Quaternion().setFromRotationMatrix(car.sprung.matrixWorld)));
      const q = new THREE.Quaternion().setFromRotationMatrix(car.sprung.matrixWorld);
      // anchors have no rotation of their own: look down the car's nose (-Z), slightly down in the cockpit
      const look = new THREE.Quaternion();
      if (this.mode === 'cockpit') {
        // head: leans against lateral g, eases back under braking, glances into the turn
        const tx = THREE.MathUtils.clamp(v.ayF * 0.0045, -0.05, 0.05);   // +x = car's right
        const tz = THREE.MathUtils.clamp(v.axF * 0.003, -0.04, 0.04);    // -z = forward
        this.headOff.x += (tx - this.headOff.x) * (1 - Math.exp(-dt * 6));
        this.headOff.y += (tz - this.headOff.y) * (1 - Math.exp(-dt * 6));
        const local = new THREE.Vector3(this.headOff.x, 0, this.headOff.y).applyQuaternion(q);
        pos.add(local);
        look.setFromEuler(new THREE.Euler(-0.1, v.steer * 0.35, 0, 'YXZ'));
        near = 0.05;
        fov = 66;
      } else {
        look.setFromEuler(new THREE.Euler(-0.045, 0, 0, 'YXZ'));
        near = 0.1;
        fov = 68 + Math.min(8, speed * 0.1);
      }
      cam.position.copy(pos);
      cam.quaternion.copy(q).multiply(look);
    } else {
      this.movie(dt, v, x, z, h);
      fov = this.fov;
    }

    // impact shake and a little road buzz at speed
    const s = this.shake * 0.12 + Math.min(1, speed / 80) * (this.mode === 'chase' ? 0.006 : this.mode === 'movie' ? 0 : 0.0025);
    if (s > 0) {
      cam.position.x += (Math.sin(time * 61.3) + Math.sin(time * 37.1)) * s * 0.5;
      cam.position.y += (Math.sin(time * 53.7) + Math.sin(time * 29.3)) * s * 0.5;
    }
    car.setDriverHeadVisible(this.mode !== 'cockpit');
    if (cam.near !== near || Math.abs(cam.fov - fov) > 0.01) {
      cam.near = near;
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    this.init = true;
  }

  private movie(dt: number, v: Vehicle, x: number, z: number, h: number) {
    const cam = this.camera;
    const car = new THREE.Vector3(x, 0.9, z);
    const vel = new THREE.Vector3(v.vx, 0, v.vz);
    const speed = vel.length();
    const dir = speed > 2 ? vel.clone().normalize() : new THREE.Vector3(Math.sin(h), 0, Math.cos(h));
    const right = new THREE.Vector3(-dir.z, 0, dir.x);
    let sh = this.shot;
    const toCar = sh ? car.clone().sub(sh.pos) : null;
    const passed = sh && toCar && toCar.dot(dir) > 0 && toCar.length() > 35;
    if (!sh || sh.age > 9 || passed || (sh && toCar!.length() > 90)) {
      const kinds: Shot['kind'][] = ['trackside', 'low', 'tracking', 'trackside'];
      const kind = kinds[this.shotCount++ % kinds.length];
      const seed = Math.random();
      const side = seed < 0.5 ? -1 : 1;
      let pos: THREE.Vector3;
      if (kind === 'tracking') pos = new THREE.Vector3();
      else {
        // a spot ahead on the car's path, off to one side of the road
        const lead = Math.max(25, Math.min(70, speed * 2.4));
        const off = kind === 'low' ? 3.5 + seed * 2 : 6 + seed * 4;
        pos = car.clone().addScaledVector(dir, lead).addScaledVector(right, side * off);
        const p = { x: pos.x, z: pos.z };
        this.world.clampPoint(p, 0.8);
        pos.x = p.x; pos.z = p.z;
        pos.y = kind === 'low' ? 0.45 : 1.4 + seed * 2.2;
      }
      sh = this.shot = { kind, pos, age: 0, side, seed };
    }
    sh.age += dt;
    if (sh.kind === 'tracking') {
      // a camera car alongside and slightly ahead, drifting back over the shot
      const along = 4 - sh.age * 1.4;
      const want = car.clone().addScaledVector(dir, along).addScaledVector(right, sh.side * 5.5);
      want.y = 1.1;
      const p = { x: want.x, z: want.z };
      this.world.clampPoint(p, 0.5);
      want.x = p.x; want.z = p.z;
      if (sh.age < dt * 1.5) sh.pos.copy(want);
      sh.pos.lerp(want, 1 - Math.exp(-dt * 3));
      this.fov = 34;
    } else {
      // long lens: keep the car a steady size in frame
      const d = sh.pos.distanceTo(car);
      this.fov = THREE.MathUtils.clamp(2 * Math.atan(5.5 / d) * 57.3, 9, 45);
    }
    cam.position.copy(sh.pos);
    cam.up.set(0, 1, 0);
    cam.lookAt(car.x + dir.x * 1.2, 0.85, car.z + dir.z * 1.2);
  }
}

function angleDiff(a: number, b: number) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
