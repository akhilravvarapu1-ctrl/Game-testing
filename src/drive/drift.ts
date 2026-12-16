/**
 * Drift score. While the car slides (body slip over 10 degrees at over 30 km/h) points build up
 * with the angle and the speed. Linking drifts within 1.5 s keeps the run going and the
 * multiplier climbs (x1 .. x5) the longer the run lasts. When the run ends cleanly the points are
 * banked; hitting something during a run loses them.
 */
export class DriftScore {
  total = 0;
  best = 0;
  run = 0;          // points in the current run (not banked yet)
  mult = 1;
  angle = 0;        // current drift angle, degrees
  drifting = false;
  private runTime = 0;
  private grace = 0;
  /** Last event for the HUD: banked or lost points. */
  event: { text: string; kind: 'bank' | 'lost'; t: number } | null = null;

  update(dt: number, betaRad: number, speed: number, time: number) {
    const deg = Math.abs(betaRad) * 57.3;
    const kmh = speed * 3.6;
    this.angle = deg;
    const sliding = deg > 10 && deg < 120 && kmh > 30;
    if (sliding) {
      this.drifting = true;
      this.grace = 1.5;
      this.runTime += dt;
      this.mult = Math.min(5, 1 + Math.floor(this.runTime / 2.5));
      // points per second: angle (capped) x speed
      this.run += Math.min(deg, 60) * kmh * 0.012 * dt * this.mult;
    } else if (this.drifting) {
      this.grace -= dt;
      if (this.grace <= 0) this.bank(time);
    }
  }

  private bank(time: number) {
    const pts = Math.round(this.run);
    if (pts > 0) {
      this.total += pts;
      this.best = Math.max(this.best, pts);
      this.event = { text: `+${pts.toLocaleString()}`, kind: 'bank', t: time };
    }
    this.reset();
  }

  crash(time: number) {
    if (this.drifting && this.run > 20) this.event = { text: `CRASH  −${Math.round(this.run).toLocaleString()}`, kind: 'lost', t: time };
    this.reset();
  }

  private reset() {
    this.run = 0; this.mult = 1; this.runTime = 0; this.drifting = false; this.grace = 0;
  }
}
