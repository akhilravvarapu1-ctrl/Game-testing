/**
 * The city tour: a slow, letterboxed film of the city for recording clips (V starts and stops it).
 * A loop of shots: dollies down streets, crane moves up towers, a pass along the bridge and the
 * waterfall, the harbour cranes, a high flyover and a shot that follows a car through traffic.
 * Each shot eases in and out, and shots are joined by short fades through black. The HUD hides;
 * the city, the traffic and the weather go on as normal.
 */
import * as THREE from 'three';
import type { Traffic } from '../sim/traffic';

type V3 = [number, number, number];
interface Shot {
  /** Camera from -> to, looking at from -> to. */
  pos: [V3, V3];
  look: [V3, V3];
  fov: [number, number];
  dur: number;
  /** Follow the traffic car nearest this point instead (pos/look are offsets from it). */
  follow?: [number, number];
}

export const SHOTS: Shot[] = [
  // Lantern Market: a low dolly up the high street under the lanterns
  { pos: [[-948.6, 1.4, 10], [-948.6, 2.2, -70]], look: [[-949, 3.2, -120], [-949, 4.2, -200]], fov: [52, 50], dur: 16 },
  // and a crane up over the lantern strings, looking down the street
  { pos: [[-944, 3, -150], [-944, 34, -175]], look: [[-949, 6, -250], [-949, 0, -380]], fov: [55, 55], dur: 15 },
  // Spire Row: along the boulevard between the towers, tilting up
  { pos: [[-151.5, 2.2, -228], [-151.5, 5, -320]], look: [[-150, 20, -520], [-150, 70, -620]], fov: [60, 58], dur: 16 },
  // following a car through Spire Row traffic, low and close
  { pos: [[-3.2, 1.1, -7.5], [3.2, 1.6, -6]], look: [[0, 0.9, 6], [0, 1.1, 8]], fov: [50, 48], dur: 14, follow: [-150, -700] },
  // the arch bridge and the waterfall
  { pos: [[563.8, 2, -1302], [575, 6, -1322]], look: [[607, 19.5, -1440], [607, 25, -1460]], fov: [62, 58], dur: 15 },
  { pos: [[515, 55, -1250], [690, 62, -1262]], look: [[600, 25, -1480], [612, 25, -1480]], fov: [55, 55], dur: 17 },
  // Harbor Works: the cranes and the container yard
  { pos: [[1290, 30, 420], [1255, 40, 330]], look: [[1420, 10, 260], [1420, 12, 230]], fov: [58, 56], dur: 15 },
  // a flyover of the Spire Row towers, low enough to stay under the rain clouds
  { pos: [[-520, 95, 160], [-330, 120, -60]], look: [[-150, 45, -420], [-120, 40, -560]], fov: [55, 52], dur: 18 },
];

const FADE = 0.7;
const ease = (t: number) => t * t * (3 - 2 * t);

export class CityTour {
  active = false;
  private i = 0;
  private t = 0;
  private followCar: { x: number; z: number; heading: number } | null = null;
  private smoothH = 0;
  private fade = document.createElement('div');
  private bars = [document.createElement('div'), document.createElement('div')];
  private hint = document.createElement('div');
  private hintT = 0;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();

  constructor(private camera: THREE.PerspectiveCamera, private traffic: Traffic) {
    this.fade.style.cssText = 'position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;z-index:6';
    for (const [k, b] of this.bars.entries()) {
      b.style.cssText = `position:fixed;left:0;right:0;${k ? 'bottom' : 'top'}:0;height:0;background:#000;z-index:5;transition:height .8s`;
    }
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:13vh;transform:translateX(-50%);font:600 13px system-ui;letter-spacing:.3em;' +
      'color:#e9f8ffcc;text-shadow:0 1px 4px #000;z-index:7;transition:opacity 1s;pointer-events:none';
    this.hint.textContent = 'CITY TOUR · V OR ESC TO STOP';
    document.body.append(this.fade, ...this.bars, this.hint);
    this.show(false);
  }

  private show(on: boolean) {
    for (const b of this.bars) b.style.height = on ? '10vh' : '0';
    this.fade.style.display = on ? '' : 'none';
    this.hint.style.display = on ? '' : 'none';
  }

  start(from = 0) {
    this.active = true;
    this.i = from % SHOTS.length;
    this.t = 0;
    this.hintT = 4;
    this.hint.style.opacity = '1';
    this.followCar = null;
    this.show(true);
  }

  stop() {
    this.active = false;
    this.show(false);
  }

  get shot() { return this.i; }

  /** Jump to a shot and a point in it (0..1), for tests and pictures. */
  seek(i: number, f: number) {
    this.i = i % SHOTS.length;
    this.followCar = null;
    this.t = f * SHOTS[this.i].dur;
    this.update(0);
  }

  update(dt: number) {
    if (!this.active) return;
    this.t += dt;
    let s = SHOTS[this.i];
    if (this.t > s.dur) {
      this.t -= s.dur;
      this.i = (this.i + 1) % SHOTS.length;
      this.followCar = null;
      s = SHOTS[this.i];
    }
    this.hintT -= dt;
    if (this.hintT < 0) this.hint.style.opacity = '0';
    // fades through black at each cut
    const edge = Math.min(this.t, s.dur - this.t);
    this.fade.style.opacity = String(Math.max(0, 1 - edge / FADE));
    const f = ease(Math.min(1, this.t / s.dur));
    const cam = this.camera;
    cam.fov = THREE.MathUtils.lerp(s.fov[0], s.fov[1], f);
    cam.near = 0.3;
    if (s.follow) {
      if (!this.followCar) {
        // the moving car nearest the shot's point
        let best = null as null | { x: number; z: number; heading: number; v: number }, bd = Infinity;
        for (const c of this.traffic.cars) {
          if (c.v < 4) continue;
          const d = Math.hypot(c.x - s.follow[0], c.z - s.follow[1]);
          if (d < bd) { bd = d; best = c; }
        }
        this.followCar = best;
        if (best) this.smoothH = best.heading;
      }
      const c = this.followCar;
      if (c) {
        // turn with the car smoothly, so its turns read as a slow swing
        let dh = c.heading - this.smoothH;
        while (dh > Math.PI) dh -= Math.PI * 2;
        while (dh < -Math.PI) dh += Math.PI * 2;
        this.smoothH += dh * Math.min(1, dt * 2);
        const sh = Math.sin(this.smoothH), ch = Math.cos(this.smoothH);
        const place = (o: V3, out: THREE.Vector3) =>
          out.set(c.x + o[0] * ch + o[2] * sh, o[1], c.z - o[0] * sh + o[2] * ch);
        const p = place(s.pos[0], this.a).lerp(place(s.pos[1], new THREE.Vector3()), f);
        const l = place(s.look[0], this.b).lerp(place(s.look[1], new THREE.Vector3()), f);
        cam.position.copy(p);
        cam.lookAt(l);
        cam.updateProjectionMatrix();
        return;
      }
    }
    cam.position.set(...s.pos[0]).lerp(this.a.set(...s.pos[1]), f);
    this.b.set(...s.look[0]).lerp(new THREE.Vector3(...s.look[1]), f);
    cam.lookAt(this.b);
    cam.updateProjectionMatrix();
  }
}
