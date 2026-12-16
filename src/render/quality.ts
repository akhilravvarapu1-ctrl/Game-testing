/**
 * Picture quality, and the governor that keeps the frame rate up.
 *
 * Each tier sets how sharp the frame is (render scale and edge smoothing) and which of the costly
 * effects run. In Auto, the governor watches the frame time: when the game runs below 52 FPS for a
 * second and a half it steps down a tier, and when it has held a full 58+ FPS for six seconds it tries
 * one tier up again (never back to a tier it had to leave in the last minute: screens that cap at
 * 60 Hz give no other hint of spare power, so it has to try). A laptop with a modest
 * graphics chip settles on High or Medium; a desktop card stays on Ultra.
 *
 * URL: ?q=ultra|high|medium|low|auto. Key: Q cycles Auto -> Ultra -> High -> Medium -> Low.
 */
export interface Tier {
  name: string;
  /** Fraction of the screen's resolution the 3D scene is drawn at (the HUD always stays sharp). */
  scale: number;
  /** Multisampling for smooth edges. */
  samples: number;
  /** Soft contact shadows (ambient occlusion). */
  ao: boolean;
  /** Steps per reflection ray on the wet road (0 = no reflections). */
  ssr: number;
  /** Light streaks through bright lights. */
  streaks: boolean;
  /** Share of the rain particles drawn. */
  rain: number;
}

export const TIERS: Tier[] = [
  { name: 'Ultra', scale: 1, samples: 4, ao: true, ssr: 56, streaks: true, rain: 1 },
  { name: 'High', scale: 0.85, samples: 4, ao: true, ssr: 40, streaks: true, rain: 0.85 },
  { name: 'Medium', scale: 0.72, samples: 2, ao: false, ssr: 28, streaks: false, rain: 0.65 },
  { name: 'Low', scale: 0.6, samples: 0, ao: false, ssr: 16, streaks: false, rain: 0.45 },
];

const LOW_FPS = 52, HIGH_FPS = 58;

export class Quality {
  auto = true;
  tier = 0;
  /** Smoothed frame time (ms). */
  frameMs = 16.7;
  private slowFor = 0;
  private fastFor = 0;
  private settle = 2;
  private leftAt: number[] = TIERS.map(() => -1e9);
  private clock = 0;
  onChange: ((t: Tier) => void) | null = null;

  constructor(setting: string | null) {
    const i = TIERS.findIndex((t) => t.name.toLowerCase() === (setting ?? '').toLowerCase());
    if (i >= 0) { this.auto = false; this.tier = i; }
    // Auto starts on High: one step from either end
    else this.tier = 1;
  }

  get current() { return TIERS[this.tier]; }
  get fps() { return 1000 / this.frameMs; }
  get label() { return (this.auto ? 'AUTO · ' : '') + this.current.name.toUpperCase(); }

  /** Q: Auto -> Ultra -> High -> Medium -> Low -> Auto. */
  cycle() {
    if (this.auto) { this.auto = false; this.set(0); }
    else if (this.tier === TIERS.length - 1) { this.auto = true; this.set(1); }
    else this.set(this.tier + 1);
    this.settle = 2;
    return this.label;
  }

  private set(i: number) {
    if (i === this.tier) return;
    this.leftAt[this.tier] = this.clock;
    this.tier = i;
    this.slowFor = this.fastFor = 0;
    this.settle = 1.5;        // let the frame time settle before judging the new tier
    this.onChange?.(this.current);
  }

  /** Call once per presented frame with the real time since the last one (s). */
  update(realDt: number) {
    this.clock += realDt;
    if (realDt <= 0 || realDt > 0.5) return;             // tab switches, stalls while loading
    this.frameMs += (realDt * 1000 - this.frameMs) * 0.06;
    if (!this.auto) return;
    if (this.settle > 0) { this.settle -= realDt; return; }
    const fps = this.fps;
    this.slowFor = fps < LOW_FPS ? this.slowFor + realDt : 0;
    this.fastFor = fps > HIGH_FPS ? this.fastFor + realDt : 0;
    if (this.slowFor > 1.5 && this.tier < TIERS.length - 1) this.set(this.tier + 1);
    else if (this.fastFor > 6 && this.tier > 0 && this.clock - this.leftAt[this.tier - 1] > 60) this.set(this.tier - 1);
  }
}
