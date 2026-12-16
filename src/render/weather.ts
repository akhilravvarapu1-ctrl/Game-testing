/**
 * Weather and sky time, shared by every effect that reacts to them.
 *
 *   rain      0..1  drifts between drizzle and downpour over a few minutes (or fixed by key / URL)
 *   wet       0..1  how wet the streets are: follows the rain, slowly (puddles take time to fill and drain)
 *   flash     0..1  lightning, only in heavy rain: a double flicker every 10-25 s
 *   phase     0..1  the night sky's slow cycle: late dusk -> midnight -> deep blue before dawn -> dusk
 *   cloudMove       how far the wind has carried the clouds
 *
 * URL: ?weather=0..1 fixes the rain, ?sky=0..1 fixes the sky phase.
 */
import * as THREE from 'three';

export type RainMode = 'auto' | 'light' | 'heavy';

const params = new URLSearchParams(location.search);

export const weatherU = {
  uRain: { value: 0.5 },
  uWet: { value: 0.6 },
  uFlash: { value: 0 },
  uPhase: { value: 0.3 },
  uCloud: { value: new THREE.Vector2() },
  uSkyZenith: { value: new THREE.Color() },
  uSkyHorizon: { value: new THREE.Color() },
  uGlow: { value: new THREE.Color() },        // the city's light on the cloud bellies
};

// sky palette over the cycle: [zenith, horizon, city glow]
const PAL: [number, number, number][] = [
  [0x0a0716, 0x3a1a2a, 0xff6a3a],   // late dusk: a last warm band, magenta-orange glow
  [0x03040b, 0x1d1430, 0xff4fa8],   // midnight: violet, neon-pink glow
  [0x040a18, 0x14243a, 0x4fd8ff],   // before dawn: deep blue, cyan glow
];

export class Weather {
  mode: RainMode = 'auto';
  rain = 0.5;
  wet = 0.6;
  flash = 0;
  phase = 0.3;
  private fixedRain: number | null = params.has('weather') ? Number(params.get('weather')) : null;
  private fixedSky: number | null = params.has('sky') ? Number(params.get('sky')) : null;
  private nextStrike = 12;
  private strikeT = -1;
  /** Called when lightning strikes (for thunder), with its loudness. */
  onThunder: ((delay: number, strength: number) => void) | null = null;

  constructor() {
    if (this.fixedRain !== null) this.rain = this.wet = this.fixedRain;
  }

  setMode(m: RainMode) {
    this.mode = m;
    this.fixedRain = null;
  }

  cycleMode() {
    this.mode = this.mode === 'auto' ? 'light' : this.mode === 'light' ? 'heavy' : 'auto';
    this.fixedRain = null;
    return this.mode;
  }

  /** The rain the sky is heading for, at time t (s). Slow overlapping waves: a minute or two of each. */
  private target(t: number) {
    if (this.fixedRain !== null) return this.fixedRain;
    if (this.mode === 'light') return 0.12;
    if (this.mode === 'heavy') return 1;
    const w = 0.5 + 0.32 * Math.sin(t * 0.021 + 1.3) + 0.22 * Math.sin(t * 0.047 + 0.4) + 0.1 * Math.sin(t * 0.113);
    return THREE.MathUtils.clamp(THREE.MathUtils.smoothstep(w, 0.15, 0.95), 0.08, 1);
  }

  update(dt: number, t: number) {
    const goal = this.target(t);
    // the rain eases toward its goal over ~10 s; the streets get wet faster than they dry
    this.rain += (goal - this.rain) * Math.min(1, dt / (this.fixedRain !== null ? 0.001 : 10));
    const wetRate = this.rain > this.wet ? 1 / 25 : 1 / 90;
    this.wet += (Math.max(0.25, this.rain) - this.wet) * Math.min(1, dt * wetRate);
    if (this.fixedRain !== null) this.wet = Math.max(0.25, this.rain);

    // lightning in heavy rain: a bright flicker, a pause, a second flicker
    if (this.rain > 0.72 && this.fixedRain === null) {
      this.nextStrike -= dt;
      if (this.nextStrike <= 0) {
        this.strikeT = 0;
        this.nextStrike = 10 + Math.random() * 15;
        this.onThunder?.(0.6 + Math.random() * 2.5, 0.6 + Math.random() * 0.4);
      }
    }
    if (this.strikeT >= 0) {
      this.strikeT += dt;
      const s = this.strikeT;
      this.flash = Math.max(0, 1 - s / 0.08) + 0.7 * Math.max(0, 1 - Math.abs(s - 0.22) / 0.07) + 0.35 * Math.max(0, 1 - Math.abs(s - 0.4) / 0.12);
      if (s > 0.7) { this.strikeT = -1; this.flash = 0; }
    }

    // the sky's slow cycle (10 minutes)
    this.phase = this.fixedSky ?? ((t / 600 + 0.3) % 1);
    const u = weatherU;
    u.uRain.value = this.rain;
    u.uWet.value = this.wet;
    u.uFlash.value = this.flash;
    u.uPhase.value = this.phase;
    u.uCloud.value.set(t * 0.010, t * 0.004);
    const p = this.phase * PAL.length;
    const i = Math.floor(p) % PAL.length, j = (i + 1) % PAL.length;
    const f = THREE.MathUtils.smoothstep(p - Math.floor(p), 0, 1);
    const mix = (k: number, out: THREE.Color) => out.set(PAL[i][k]).lerp(new THREE.Color(PAL[j][k]), f);
    mix(0, u.uSkyZenith.value);
    mix(1, u.uSkyHorizon.value);
    mix(2, u.uGlow.value);
    // heavy rain: a lower, greyer sky
    u.uSkyHorizon.value.lerp(new THREE.Color(0x1c1a24), this.rain * 0.35);
  }
}
