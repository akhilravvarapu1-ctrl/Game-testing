/**
 * Vehicle dynamics for the player's car: a rigid body on a flat road with four tyres.
 *
 * Pure math (no three.js), stepped at a fixed rate (PHYS_HZ). Each step:
 *   1. tyre loads from the car's weight, aero downforce and load transfer
 *      (the car squats under power, dives under braking and leans in corners)
 *   2. per-tyre forces: slip-angle curve for side grip, engine / brakes for drive,
 *      both capped by a friction circle (a tyre that is spinning or locked has little side grip left)
 *   3. sum forces and the yaw moment, integrate (semi-implicit Euler)
 *
 * Rear-wheel drive with a mid-mounted engine (43:57 weight split): too much throttle in a low gear,
 * a lift or a stab of brakes mid-corner, or the handbrake, lets the rear slide out.
 *
 * World frame: x east, z south (three.js). Heading h: forward = (sin h, cos h). A positive yaw rate
 * turns the nose to the left. Car frame: a = metres forward, b = metres to the left.
 */

export const PHYS_HZ = 240;
const G = 9.81;

export interface Spec {
  mass: number;
  izz: number;            // yaw inertia, kg m^2
  cgHeight: number;
  /** Distances from the centre of gravity to the axles. */
  aFront: number;
  aRear: number;
  trackF: number;         // half track widths
  trackR: number;
  wheelR: number;
  mu: number;             // tyre peak friction on this (wet) road
  frontRollShare: number; // share of lateral load transfer taken by the front axle
  dragK: number;          // 0.5 rho Cd A
  liftK: number;          // downforce = liftK v^2
  torque: [number, number][]; // engine torque curve: rpm -> N m
  idle: number;
  redline: number;
  gears: number[];
  reverse: number;
  finalDrive: number;
  eff: number;
  brakeForce: number;     // total at the tyres, N
  brakeBias: number;      // front share
  handbrakeForce: number;
  steerMax: number;       // rad, at walking pace
  steerSpeed: number;     // rad / s
  rearGrip: number;       // rear tyre grip relative to the front
  tyreB: [number, number];  // tyre stiffness (front, rear): the wider rear tyres are stiffer
  tyreC: [number, number];  // tyre curve shape (front, rear): lower = gentler fall-off past the peak
  steerOver: number;      // how far past the front tyres' peak the steering may go at speed
}

export const HALO_GT: Spec = {
  mass: 1480,
  izz: 2350,
  cgHeight: 0.47,
  aFront: 1.57,
  aRear: 1.18,
  trackF: 0.855,
  trackR: 0.865,
  wheelR: 0.34,
  mu: 1.0,
  frontRollShare: 0.47,
  dragK: 0.37,
  liftK: 0.28,
  torque: [[800, 250], [1500, 330], [2500, 420], [3500, 480], [4500, 520], [5500, 530], [6500, 505], [7200, 470], [7800, 420]],
  idle: 900,
  redline: 7600,
  gears: [3.25, 2.2, 1.66, 1.32, 1.08, 0.88],
  reverse: 3.0,
  finalDrive: 3.6,
  eff: 0.86,
  brakeForce: 17500,
  brakeBias: 0.64,
  handbrakeForce: 9000,
  steerMax: 0.6,
  steerSpeed: 2.4,
  rearGrip: 1.12,
  tyreB: [10.5, 14],
  tyreC: [1.35, 1.32],
  steerOver: 1.4,
};

export interface Controls {
  throttle: number;   // 0..1
  brake: number;      // 0..1
  steer: number;      // -1 (right) .. 1 (left)
  handbrake: boolean;
}

export interface Wheel {
  a: number; b: number;     // position relative to CG, car frame
  front: boolean;
  load: number;             // N
  slipAngle: number;        // rad
  slide: number;            // 0 = gripping, 1 = fully sliding (for skid marks, smoke and sound)
  spin: number;             // wheel angle, rad (for drawing)
  omega: number;            // rad / s
  fx: number; fy: number;   // last forces in the wheel frame
}

/** Normalised tyre curve: side force / peak for a slip angle (rad). Peak near 7-8 degrees. */
function tyreCurve(alpha: number, B: number, C: number, E: number) {
  const x = B * Math.abs(alpha);
  const f = Math.sin(C * Math.atan(x - E * (x - Math.atan(x))));
  return Math.sign(alpha) * f;
}

function lerpCurve(c: [number, number][], x: number) {
  if (x <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) {
    if (x <= c[i][0]) {
      const [x0, y0] = c[i - 1], [x1, y1] = c[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return c[c.length - 1][1];
}

export class Vehicle {
  spec: Spec;
  // state (world frame)
  x = 0; z = 0; h = 0;
  vx = 0; vz = 0;    // velocity, m/s
  yawRate = 0;       // rad/s, + = turning left
  // drivetrain
  gear = 1;          // -1 reverse, 1..6
  rpm = 900;
  shiftTimer = 0;
  /** After an upshift off the limiter, no downshift for a moment (else it would hunt). */
  holdGear = 0;
  reverseHold = 0;
  steer = 0;         // road-wheel angle, rad (+ = left)
  // filtered body accelerations (car frame) for load transfer and body lean
  axF = 0; ayF = 0;
  /** Body slip angle at the CG (rad): angle between where the car points and where it goes. */
  beta = 0;
  speed = 0;         // m/s
  fwdSpeed = 0;      // m/s along the car's nose
  wheels: Wheel[];
  driveSlip = 0;     // >0 when the rear tyres are spinning under power
  /** Drift assist: how much the front wheels follow the slide on their own (0 = none). */
  assist = 0.85;

  constructor(spec: Spec = HALO_GT) {
    this.spec = spec;
    const s = spec;
    const mk = (a: number, b: number, front: boolean): Wheel =>
      ({ a, b, front, load: 0, slipAngle: 0, slide: 0, spin: 0, omega: 0, fx: 0, fy: 0 });
    // order: FL, FR, RL, RR (left = +b)
    this.wheels = [mk(s.aFront, s.trackF, true), mk(s.aFront, -s.trackF, true),
                   mk(-s.aRear, s.trackR, false), mk(-s.aRear, -s.trackR, false)];
  }

  place(x: number, z: number, h: number) {
    this.x = x; this.z = z; this.h = h;
    this.vx = this.vz = this.yawRate = 0;
    this.axF = this.ayF = 0;
    this.gear = 1; this.steer = 0; this.rpm = this.spec.idle;
  }

  /** Engine rpm the wheels would turn it at, in the given gear. */
  private rpmAt(gear: number, v: number) {
    const s = this.spec;
    const ratio = gear < 0 ? s.reverse : s.gears[gear - 1];
    return (Math.abs(v) / s.wheelR) * ratio * s.finalDrive * 60 / (2 * Math.PI);
  }

  step(dt: number, c: Controls) {
    const s = this.spec;
    const m = s.mass;
    const sinh = Math.sin(this.h), cosh = Math.cos(this.h);
    // velocity in the car frame: u forward, w left
    const u = this.vx * sinh + this.vz * cosh;
    const w = this.vx * cosh - this.vz * sinh;
    const speed = Math.hypot(u, w);
    this.speed = speed;
    this.fwdSpeed = u;
    this.beta = speed > 1.5 ? Math.atan2(w, Math.abs(u)) : 0;

    // ---------------------------------------------------------------- gearbox (automatic)
    let throttle = c.throttle, brake = c.brake;
    if (this.gear > 0) {
      if (brake > 0.1 && throttle < 0.1 && u < 0.6) {
        this.reverseHold += dt;
        if (this.reverseHold > 0.35) { this.gear = -1; this.reverseHold = 0; }
      } else this.reverseHold = 0;
    } else {
      // in reverse the pedals swap: "brake" drives backwards, "throttle" stops the car
      [throttle, brake] = [c.brake, c.throttle];
      if (c.throttle > 0.1 && u > -0.6) { this.gear = 1; [throttle, brake] = [c.throttle, c.brake]; }
    }
    // traction aid (part of the assist, off with T): below ~50 km/h, when the rear tyres spin or the
    // tail starts to swing, the throttle is eased, so a keyboard's all-or-nothing throttle pulls away
    // and round slow corners instead of spinning the car. Faster than that, the slides are all yours.
    if (this.assist > 0.5 && this.gear > 0 && !c.handbrake) {
      const low = 1 - Math.min(1, Math.max(0, (speed - 10) / 5));
      const cut = (this.driveSlip - 0.1) * 3 + (Math.abs(this.beta) - 0.1) * 5;
      throttle *= 1 - Math.min(0.85, Math.max(0, cut)) * low;
    }
    if (this.holdGear > 0) this.holdGear -= dt;
    if (this.shiftTimer > 0) this.shiftTimer -= dt;
    else if (this.gear > 0) {
      const r = this.rpmAt(this.gear, u);
      // shift up at the shift point, or when spinning wheels hold the engine on the limiter (the taller
      // gear cuts the torque at the wheels and they find grip; then hold it a moment)
      const onLimiter = this.rpm > s.redline - 120 && this.driveSlip > 0.3 && u > 3;
      if ((r > s.redline - 350 && this.driveSlip < 0.3 || onLimiter) && this.gear < s.gears.length) {
        this.gear++; this.shiftTimer = 0.14;
        if (onLimiter) this.holdGear = 1.5;
      } else if (this.gear > 1 && this.holdGear <= 0 && r < (throttle > 0.5 ? 3600 : 2400) && this.rpmAt(this.gear - 1, u) < s.redline - 900) {
        this.gear--; this.shiftTimer = 0.18;
      }
    }

    // ---------------------------------------------------------------- engine
    const ratio = (this.gear < 0 ? s.reverse : s.gears[this.gear - 1]) * s.finalDrive;
    const wheelRpm = this.rpmAt(this.gear, u);
    // a slipping clutch keeps the engine in its torque band when pulling away
    const clutchRpm = this.gear === 1 || this.gear === -1 ? s.idle + 2600 * throttle : 0;
    const targetRpm = Math.max(s.idle, wheelRpm, clutchRpm) * (1 + 0.55 * Math.min(1, this.driveSlip));
    this.rpm += (Math.min(s.redline + 150, targetRpm) - this.rpm) * Math.min(1, dt * 14);
    let engineT = lerpCurve(s.torque, Math.max(wheelRpm, clutchRpm, s.idle)) * throttle;
    if (wheelRpm > s.redline) engineT = 0;                          // limiter
    if (this.shiftTimer > 0) engineT = 0;                           // torque cut while shifting
    if (this.gear < 0 && u < -9) engineT = 0;                       // reverse is slow
    const engineBrake = throttle < 0.05 ? -Math.min(1, wheelRpm / 2000) * 60 : 0;
    const dir = this.gear < 0 ? -1 : 1;
    const driveTotal = dir * ((engineT + engineBrake) * ratio * s.eff) / s.wheelR;

    // ---------------------------------------------------------------- steering
    // at speed the steering only goes as far as the front tyres can use (plus a little more, so a
    // hard turn still overloads them and shifts the weight enough for the rear to let go)
    const vref = Math.max(4, u);
    const steerLimit = Math.min(s.steerMax, s.steerOver * ((s.aFront + s.aRear) * s.mu * G / (vref * vref) + 0.12));
    // the front wheels lean into the slide a little on their own (counter-steer help), bounded
    const counter = this.assist * Math.max(-0.5, Math.min(0.5, this.beta)) * Math.min(1, speed / 6);
    const target = Math.max(-s.steerMax, Math.min(s.steerMax, c.steer * steerLimit + counter));
    const ds = target - this.steer;
    const rate = s.steerSpeed * (Math.abs(target) < Math.abs(this.steer) ? 1.5 : 1);
    this.steer += Math.max(-rate * dt, Math.min(rate * dt, ds));

    // ---------------------------------------------------------------- tyre loads
    const L = s.aFront + s.aRear;
    const down = s.liftK * u * u;
    const staticF = (m * G * s.aRear) / L / 2 + down * 0.45 / 2;
    const staticR = (m * G * s.aFront) / L / 2 + down * 0.55 / 2;
    const dLong = (m * this.axF * s.cgHeight) / L / 2;                     // per wheel, rear gains under acceleration
    const latTotal = m * this.ayF * s.cgHeight;                            // roll moment
    const dLatF = (latTotal * s.frontRollShare) / (2 * s.trackF);      // per wheel; left accel -> right wheels gain
    const dLatR = (latTotal * (1 - s.frontRollShare)) / (2 * s.trackR);
    const W = this.wheels;
    W[0].load = staticF - dLong - dLatF;
    W[1].load = staticF - dLong + dLatF;
    W[2].load = staticR + dLong - dLatR;
    W[3].load = staticR + dLong + dLatR;

    // ---------------------------------------------------------------- tyre forces
    let Fu = 0, Fw = 0, Mz = 0;
    const cs = Math.cos(this.steer), sn = Math.sin(this.steer);
    const fz0 = (m * G) / 4;
    let slipSum = 0;
    for (const wh of W) {
      const Fz = Math.max(0, wh.load);
      // load sensitivity: a heavily loaded tyre grips a little less per newton
      const mu = s.mu * (1 - 0.1 * (Fz / fz0 - 1)) * (wh.front ? 1.0 : s.rearGrip);
      const lim = mu * Fz;
      // wheel velocity in the car frame, then in the wheel frame
      const pu = u - this.yawRate * wh.b;
      const pw = w + this.yawRate * wh.a;
      let wu = pu, ww = pw;
      if (wh.front) { wu = pu * cs + pw * sn; ww = -pu * sn + pw * cs; }
      const alpha = Math.atan2(ww, Math.max(Math.abs(wu), 3.5));
      wh.slipAngle = alpha;
      // side force from the slip angle
      let fy = -lim * (wh.front ? tyreCurve(alpha, s.tyreB[0], s.tyreC[0], -0.2) : tyreCurve(alpha, s.tyreB[1], s.tyreC[1], -0.3));
      // drive and brakes
      let fx = 0;
      // limited-slip rear axle: drive torque goes to the tyre with more load
      if (!wh.front) fx += (driveTotal * Math.max(0, wh.load)) / Math.max(1, Math.max(0, W[2].load) + Math.max(0, W[3].load));
      const bf = brake * s.brakeForce * (wh.front ? s.brakeBias : 1 - s.brakeBias) / 2;
      let locked = false;
      if (c.handbrake && !wh.front) {
        if (Math.abs(wu) > 1.2) locked = true;
        else fx -= Math.max(-1, Math.min(1, wu * 2)) * s.handbrakeForce / 2;
      }
      fx -= Math.max(-bf, Math.min(bf, wu * 9000));
      // rolling resistance
      fx -= Math.max(-60, Math.min(60, wu * 40));

      let slide = 0;
      if (locked) {
        // a locked tyre slides along its own velocity with sliding friction
        const vmag = Math.hypot(wu, ww);
        const k = (0.85 * lim) / Math.max(vmag, 0.01);
        fx = -wu * k;
        fy = -ww * k;
        slide = 1;
      } else {
        const tot = Math.hypot(fx, fy);
        if (tot > lim) {
          // friction circle; a tyre past it is sliding and loses some more grip
          const over = tot / lim - 1;
          const k = (lim / tot) * (1 - 0.08 * Math.min(1, over * 2));
          fx *= k; fy *= k;
          slide = Math.min(1, over * 1.5);
          if (!wh.front && driveTotal * dir > 0 && throttle > 0.3) slipSum += over;
        }
      }
      slide = Math.max(slide, Math.min(1, Math.max(0, Math.abs(alpha) - 0.12) * 4));
      wh.slide = slide;
      wh.fx = fx; wh.fy = fy;
      // back to the car frame
      let cu = fx, cw = fy;
      if (wh.front) { cu = fx * cs - fy * sn; cw = fx * sn + fy * cs; }
      Fu += cu; Fw += cw;
      Mz += wh.a * cw - wh.b * cu;
      // wheel spin for drawing: rolling, plus wheelspin under power, zero when locked
      let om = wu / s.wheelR;
      if (locked) om = 0;
      wh.omega = om;
    }
    this.driveSlip += (Math.min(2, slipSum / 2) - this.driveSlip) * Math.min(1, dt * 10);
    for (const wh of W) {
      if (!wh.front && this.driveSlip > 0.02 && !c.handbrake) wh.omega *= 1 + this.driveSlip * 0.8;
      if (!wh.front && this.driveSlip > 0.02 && !c.handbrake) wh.omega += this.driveSlip * 12;
      wh.spin -= wh.omega * dt;
    }

    // aero drag
    Fu -= s.dragK * u * Math.abs(u);
    Fw -= s.dragK * 2.5 * w * Math.abs(w);

    // ---------------------------------------------------------------- integrate
    const au = Fu / m, aw = Fw / m;
    // body accelerations felt by the suspension (lagged, so weight shifts take a moment)
    this.axF += (au - this.axF) * Math.min(1, dt / 0.09);
    this.ayF += (aw - this.ayF) * Math.min(1, dt / 0.09);
    // world-frame acceleration (forces are in the car frame)
    const ax = au * sinh + aw * cosh;
    const az = au * cosh - aw * sinh;
    this.vx += ax * dt;
    this.vz += az * dt;
    this.yawRate += (Mz / s.izz) * dt;
    // stop dead instead of creeping when nearly still with no input
    if (Math.hypot(this.vx, this.vz) < 0.15 && throttle < 0.02) {
      this.vx *= 0.5; this.vz *= 0.5; this.yawRate *= 0.5;
    }
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.h += this.yawRate * dt;
  }

  /** Total skid intensity 0..1 (for sound). */
  skid() {
    let s = 0;
    for (const wh of this.wheels) s += wh.slide * Math.min(1, this.speed / 5);
    return Math.min(1, s / 2.2);
  }
}
