/**
 * Keyboard and gamepad. Digital keys are smoothed into analogue values so steering builds up
 * and returns like a real wheel instead of snapping.
 */
import type { Controls } from './physics';

const KEYS = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
};

export class Input {
  private down = new Set<string>();
  private pressed: string[] = [];
  private steerKey = 0;
  private thr = 0;
  private brk = 0;
  /** Set when the last input came from a gamepad. */
  pad = false;
  constructor(target: Window) {
    target.addEventListener('keydown', (e) => {
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
      if (!this.down.has(e.code)) this.pressed.push(e.code);
      this.down.add(e.code);
      this.pad = false;
    });
    target.addEventListener('keyup', (e) => this.down.delete(e.code));
    target.addEventListener('blur', () => this.down.clear());
  }
  private any(codes: string[]) { return codes.some((c) => this.down.has(c)); }

  /** Keys pressed since the last call (for one-shot actions like changing the camera). */
  takePressed() { const p = this.pressed; this.pressed = []; return p; }

  read(dt: number, speed: number): Controls {
    // ------------------------------------------------ gamepad (standard mapping)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      const sx = gp.axes[0] ?? 0;
      const rt = gp.buttons[7]?.value ?? 0, lt = gp.buttons[6]?.value ?? 0;
      const hb = !!(gp.buttons[0]?.pressed || gp.buttons[5]?.pressed);
      if (Math.abs(sx) > 0.12 || rt > 0.05 || lt > 0.05 || hb) this.pad = true;
      // one-shot buttons
      const edge = (i: number, code: string) => {
        const p = !!gp.buttons[i]?.pressed;
        const k = `pad${i}`;
        if (p && !this.down.has(k)) this.pressed.push(code);
        if (p) this.down.add(k); else this.down.delete(k);
      };
      edge(3, 'KeyC'); edge(1, 'KeyR'); edge(9, 'KeyH'); edge(8, 'KeyM');
      if (this.pad) {
        const dz = Math.max(0, Math.abs(sx) - 0.1) / 0.9;
        return { steer: -Math.sign(sx) * Math.pow(dz, 1.4), throttle: rt, brake: lt, handbrake: hb };
      }
    }
    // ------------------------------------------------ keyboard
    const target = (this.any(KEYS.left) ? 1 : 0) - (this.any(KEYS.right) ? 1 : 0);
    // steer builds up over ~0.25 s (a little slower at speed) and returns faster
    const rate = target === 0 || Math.sign(target) !== Math.sign(this.steerKey) ? 7 : 4.5 / (1 + speed / 60);
    const d = target - this.steerKey;
    this.steerKey += Math.max(-rate * dt, Math.min(rate * dt, d));
    const tT = this.any(KEYS.throttle) ? 1 : 0, tB = this.any(KEYS.brake) ? 1 : 0;
    this.thr += Math.max(-8 * dt, Math.min(5 * dt, tT - this.thr));
    this.brk += Math.max(-10 * dt, Math.min(7 * dt, tB - this.brk));
    return { steer: this.steerKey, throttle: this.thr, brake: this.brk, handbrake: this.any(KEYS.handbrake) };
  }
}
