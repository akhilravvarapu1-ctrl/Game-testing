/**
 * Driving mode: owns the player's car and runs the game loop for it.
 *
 * Physics runs at a fixed 240 steps per second, whatever the frame rate: each frame adds its time
 * to an accumulator and takes as many fixed steps as fit. The car is drawn between the last two
 * physics states (interpolated), so motion stays smooth at any refresh rate.
 */
import * as THREE from 'three';
import { Vehicle, PHYS_HZ, Controls } from './physics';
import { World, collide, OBox } from './collision';
import { PlayerCar } from './car';
import { DriveCameras, CamMode, CAM_MODES, CAM_LABEL } from './cameras';
import { DriveHud } from './hud';
import { DriftScore } from './drift';
import { Input } from './input';
import { CarAudio } from './audio';
import { type CarDef, paintCar } from './cars';
import type { Layout } from '../city/layout';
import type { Traffic } from '../sim/traffic';

const STEP = 1 / PHYS_HZ;
const TRAFFIC_SIZE = [[2.3, 0.91], [1.98, 0.87], [2.45, 0.98], [2.3, 0.91]]; // half length, half width per variant

export const START = { x: -948.25, z: -40, h: Math.PI }; // Lantern Market high street (a side street), northbound lane

export class DriveGame {
  v = new Vehicle();
  world: World;
  car: PlayerCar;
  cams: DriveCameras;
  hud: DriveHud;
  drift = new DriftScore();
  input = new Input(window);
  audio = new CarAudio();
  /** When set (automated tests), used instead of the keyboard. */
  override: Controls | null = null;
  controls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private acc = 0;
  private prev = { x: 0, z: 0, h: 0 };
  private boxes: OBox[] = [];
  private tmp = new Set<number>();
  private clock = 0;
  private lastImpact = 0;
  pose = { x: 0, z: 0, h: 0 };

  constructor(scene: THREE.Scene, private camera: THREE.PerspectiveCamera, layout: Layout,
              private traffic: Traffic, model: THREE.Object3D, shadowTex: THREE.Texture) {
    this.world = new World(layout);
    this.car = new PlayerCar(model, shadowTex);
    scene.add(this.car.root);
    this.cams = new DriveCameras(camera, this.world);
    this.cams.boxes = this.boxes;
    this.hud = new DriveHud(layout);
    this.place(START.x, START.z, START.h);
    this.setCamera('chase');
    // browsers allow sound only after a click or key press
    const go = () => { this.audio.start(); window.focus(); };
    window.addEventListener('keydown', go);
    window.addEventListener('pointerdown', go);
  }

  /** Swap to another of the four cars where this one stands: handling, paint and engine note. */
  setCar(def: CarDef) {
    this.def = def;
    this.v.spec = def.spec;
    this.v.rpm = Math.max(this.v.rpm, def.spec.idle);
    paintCar(this.car.root, def);
    this.audio.setEngine(def.engine);
  }
  def: CarDef | null = null;

  /** Called when driving starts or resumes: drop keys pressed meanwhile, show the keys once. */
  begin(firstTime: boolean) {
    this.input.takePressed();
    this.acc = 0;
    this.setCamera(this.cams.mode);
    if (firstTime) this.hud.showHelp(12, performance.now() / 1000);
  }

  /** A frame while not driving (menu, city tour): the car stands, its sounds fade out. */
  idle(dt: number) {
    this.input.takePressed();
    const p = this.pose;
    this.car.update(this.v, p.x, p.z, p.h, dt, false);
    this.audio.update(this.v.spec.idle, 0, 0, 0, 0);
  }

  place(x: number, z: number, h: number) {
    this.v.place(x, z, h);
    this.prev = { x, z, h };
    this.pose = { x, z, h };
    this.acc = 0;
    this.cams.set(this.cams.mode);
  }

  setCamera(m: CamMode) {
    this.cams.set(m);
    this.hud.setCamera(CAM_LABEL[m], m === 'movie');
  }

  setVisible(on: boolean) {
    this.hud.root.style.display = on ? '' : 'none';
  }

  /**
   * Put the car back on the nearest lane, pointing the way that lane runs, on a stretch clear of
   * traffic (a little further along if a car is standing there).
   */
  resetToRoad() {
    const v = this.v;
    const fx = Math.sin(v.h), fz = Math.cos(v.h);
    const cands: { l: Traffic["lanes"][number]; t: number; d: number }[] = [];
    for (const l of this.traffic.lanes) {
      const t = Math.max(8, Math.min(l.len - 8, (v.x - l.sx) * l.dx + (v.z - l.sz) * l.dz));
      const px = l.sx + l.dx * t, pz = l.sz + l.dz * t;
      // prefer lanes running the way the car points
      cands.push({ l, t, d: Math.hypot(px - v.x, pz - v.z) + (l.dx * fx + l.dz * fz < 0 ? 12 : 0) });
    }
    cands.sort((a, b) => a.d - b.d);
    const clear = (x: number, z: number) => this.traffic.cars.every((c) => (c.x - x) ** 2 + (c.z - z) ** 2 > 81);
    for (const { l, t } of cands.slice(0, 8)) {
      for (const off of [0, 12, 24, -12, 36]) {
        const tt = t + off;
        if (tt < 6 || tt > l.len - 6) continue;
        const x = l.sx + l.dx * tt, z = l.sz + l.dz * tt;
        if (!clear(x, z)) continue;
        this.place(x, z, Math.atan2(l.dx, l.dz));
        this.drift.crash(this.clock);
        return;
      }
    }
    if (cands[0]) { const { l, t } = cands[0]; this.place(l.sx + l.dx * t, l.sz + l.dz * t, Math.atan2(l.dx, l.dz)); }
    this.drift.crash(this.clock);
  }

  /** One frame. */
  update(dt: number, simTime: number) {
    const now = performance.now() / 1000;
    this.clock = simTime;
    // ------------------------------------------------ one-shot keys
    for (const k of this.input.takePressed()) {
      if (k === 'KeyC') this.setCamera(CAM_MODES[(CAM_MODES.indexOf(this.cams.mode) + 1) % CAM_MODES.length]);
      else if (k === 'Digit1' || k === 'Digit2' || k === 'Digit3' || k === 'Digit4') this.setCamera(CAM_MODES[Number(k[5]) - 1]);
      else if (k === 'KeyR') { this.resetToRoad(); this.hud.say('BACK ON THE ROAD', now); }
      else if (k === 'KeyH') this.hud.toggleHelp(now);
      else if (k === 'KeyM') { this.audio.setMuted(!this.audio.muted); this.hud.say(this.audio.muted ? 'SOUND OFF' : 'SOUND ON', now); }
      else if (k === 'KeyT') {
        this.v.assist = this.v.assist > 0.5 ? 0.25 : 0.85;
        this.hud.say(this.v.assist > 0.5 ? 'DRIFT ASSIST ON' : 'DRIFT ASSIST OFF', now);
      }
    }
    this.controls = this.override ?? this.input.read(dt, this.v.speed);

    // ------------------------------------------------ traffic near the car, as moving boxes
    this.boxes.length = 0;
    for (const c of this.traffic.cars) {
      if (c.ghost) continue;          // gave up waiting for the stopped player: drives through
      const dx = c.x - this.v.x, dz = c.z - this.v.z;
      if (dx * dx + dz * dz > 45 * 45) continue;
      const [hl, hw] = TRAFFIC_SIZE[c.variant] ?? TRAFFIC_SIZE[0];
      this.boxes.push({ x: c.x, z: c.z, h: c.heading, hl, hw, vx: Math.sin(c.heading) * c.v, vz: Math.cos(c.heading) * c.v });
    }

    // ------------------------------------------------ fixed-rate physics
    this.acc = Math.min(this.acc + dt, 0.25);
    let impact = 0, t = 0;
    while (this.acc >= STEP) {
      this.prev.x = this.v.x; this.prev.z = this.v.z; this.prev.h = this.v.h;
      this.v.step(STEP, this.controls);
      // traffic moves on during the frame
      for (const b of this.boxes) { b.x += b.vx! * STEP; b.z += b.vz! * STEP; }
      impact = Math.max(impact, collide(this.v, this.world, this.boxes, this.tmp));
      // sliding counts only going forwards (reversing is not a 180-degree drift)
      this.drift.update(STEP, this.v.gear > 0 && this.v.fwdSpeed > 0 ? this.v.beta : 0, this.v.speed, simTime + t);
      this.acc -= STEP;
      t += STEP;
    }
    if (impact > 1.2 && simTime - this.lastImpact > 0.25) {
      this.lastImpact = simTime;
      this.cams.bump(Math.min(1, impact / 10));
      this.audio.thud(impact);
      if (impact > 3.5) this.drift.crash(simTime);
    }
    this.traffic.player = { x: this.v.x, z: this.v.z, v: this.v.speed };

    // ------------------------------------------------ draw between the last two physics states
    const a = this.acc / STEP;
    let dh = this.v.h - this.prev.h;
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    const x = this.prev.x + (this.v.x - this.prev.x) * a;
    const z = this.prev.z + (this.v.z - this.prev.z) * a;
    const h = this.prev.h + dh * a;
    this.pose = { x, z, h };
    const braking = this.v.gear > 0 ? this.controls.brake > 0.1 : this.controls.throttle > 0.1;
    this.car.update(this.v, x, z, h, dt, braking || this.controls.handbrake);
    this.cams.update(dt, this.v, this.car, x, z, h, simTime);
    this.hud.update(this.v, this.drift, x, z, h, this.traffic.near(x, z, 400), now, simTime);
    this.audio.update(this.v.rpm, this.controls.throttle, this.v.speed, this.v.skid(), 1, this.cams.mode === 'cockpit');
  }

  /** Run the car without drawing (for automated tests): seconds of driving with fixed controls. */
  simulate(seconds: number, c: Controls | ((t: number, v: Vehicle) => Controls)) {
    const n = Math.round(seconds * PHYS_HZ);
    for (let i = 0; i < n; i++) {
      const ctl = typeof c === 'function' ? c(i * STEP, this.v) : c;
      this.prev.x = this.v.x; this.prev.z = this.v.z; this.prev.h = this.v.h;
      this.v.step(STEP, ctl);
      collide(this.v, this.world, this.boxes, this.tmp);
      this.drift.update(STEP, this.v.beta, this.v.speed, this.clock + i * STEP);
    }
    this.controls = typeof c === 'function' ? c(n * STEP, this.v) : c;
  }
}
