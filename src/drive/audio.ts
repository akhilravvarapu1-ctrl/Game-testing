/**
 * Every sound in the game, made from oscillators and noise (no audio files).
 *
 *   engine    two detuned saws at the firing frequency (rpm / 60 x pulses per turn) and a half-order
 *             rumble, through a soft clipper and a low-pass that opens with throttle; an uneven-firing
 *             burble for the V8; a gearbox whine whose pitch follows road speed
 *   tyres     a tonal squeal plus two bands of noise that rise with sliding; the hiss of wet tyres
 *             and the road's roar, both with speed
 *   wind      low noise that grows with the square of speed
 *   rain      a high hiss and a low roar that follow the weather; heavier on the roof in the cockpit
 *   traffic   five voices given to the nearest moving traffic cars: engine and tyre hiss, panned to
 *             where the car is, louder as it nears, and pitched up then down as it passes (Doppler)
 *   city      a low mains-and-traffic hum that swells slowly, and the odd distant horn
 *   thunder, impacts
 *
 * Browsers only allow sound after a click or key press, so start() is called from the first input.
 */
import type { EngineVoice } from './cars';

interface TrafficCar { x: number; z: number; heading: number; v: number }

interface Voice {
  car: TrafficCar | null;
  osc: OscillatorNode; osc2: OscillatorNode;
  filt: BiquadFilterNode;
  hiss: BiquadFilterNode;
  gain: GainNode; hissGain: GainNode;
  pan: StereoPannerNode;
  lastD: number;
}

const SOUND_C = 343;

export class CarAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private carBus!: GainNode;
  private noise!: AudioBuffer;
  private brown!: AudioBuffer;
  // engine
  private oscA!: OscillatorNode; private oscB!: OscillatorNode; private sub!: OscillatorNode;
  private engFilter!: BiquadFilterNode; private engGain!: GainNode;
  private breathF!: BiquadFilterNode;
  private burble!: GainNode; private burbleLfo!: OscillatorNode; private burbleDepth!: GainNode;
  private whine!: OscillatorNode; private whineGain!: GainNode;
  // tyres, road, wind
  private squeal!: GainNode; private squealF!: BiquadFilterNode; private squealF2!: BiquadFilterNode;
  private squealTone!: OscillatorNode; private squealToneGain!: GainNode;
  private spray!: GainNode; private roar!: GainNode;
  private wind!: GainNode;
  // weather and city
  private rainG!: GainNode; private rainLow!: GainNode; private roof!: GainNode;
  private hum!: GainNode; private humSwell!: GainNode;
  private voices: Voice[] = [];
  private rainLevel = 0.5;
  private voice: EngineVoice = { pulses: 3, rough: 0.1, bright: 1 };
  private nextHorn = 8;
  muted = false;

  get running() { return this.ctx?.state === 'running'; }

  start() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.55;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);
    this.carBus = ctx.createGain();
    this.carBus.gain.value = 0;
    this.carBus.connect(this.master);

    // white noise, and brown noise (integrated: deep rumble) shared by the noise voices
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    this.brown = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0), br = this.brown.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) {
      d[i] = Math.random() * 2 - 1;
      b = (b + 0.02 * d[i]) / 1.02;
      br[i] = b * 3.5;
    }
    const src = (buf: AudioBuffer) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.loopStart = 0; s.start(0, Math.random() * 2); return s; };
    const filter = (type: BiquadFilterType, f: number, q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return n; };
    const gain = (g: number) => { const n = ctx.createGain(); n.gain.value = g; return n; };

    // ---------------------------------------------------------------- engine
    this.oscA = ctx.createOscillator(); this.oscA.type = 'sawtooth';
    this.oscB = ctx.createOscillator(); this.oscB.type = 'sawtooth'; this.oscB.detune.value = 9;
    this.sub = ctx.createOscillator(); this.sub.type = 'triangle';
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    this.engFilter = filter('lowpass', 800, 2.5);
    this.engGain = gain(0);
    const mix = gain(0.35);
    // the burble: the mix's level wobbles at the crank frequency (uneven firing)
    this.burble = gain(1);
    this.burbleLfo = ctx.createOscillator(); this.burbleLfo.type = 'square';
    this.burbleDepth = gain(0);
    this.burbleLfo.connect(this.burbleDepth).connect(this.burble.gain);
    this.oscA.connect(mix); this.oscB.connect(mix); this.sub.connect(gain(0.6)).connect(mix);
    mix.connect(this.burble).connect(shaper).connect(this.engFilter).connect(this.engGain).connect(this.carBus);
    // intake and exhaust breath: noise through a band-pass that follows the revs
    this.breathF = filter('bandpass', 400, 1.2);
    src(this.noise).connect(this.breathF).connect(gain(0.05)).connect(this.engGain);
    // gearbox whine: rises steadily with road speed, through every gear
    this.whine = ctx.createOscillator(); this.whine.type = 'sine';
    this.whineGain = gain(0);
    this.whine.connect(this.whineGain).connect(this.carBus);
    for (const o of [this.oscA, this.oscB, this.sub, this.burbleLfo, this.whine]) o.start();

    // ---------------------------------------------------------------- tyres and road
    this.squealF = filter('bandpass', 1100, 9);
    this.squealF2 = filter('bandpass', 1900, 12);
    this.squeal = gain(0);
    const sq = src(this.noise);
    sq.connect(this.squealF).connect(this.squeal);
    sq.connect(this.squealF2).connect(gain(0.6)).connect(this.squeal);
    this.squeal.connect(this.carBus);
    this.squealTone = ctx.createOscillator(); this.squealTone.type = 'triangle'; this.squealTone.frequency.value = 760;
    this.squealToneGain = gain(0);
    this.squealTone.connect(filter('bandpass', 900, 2)).connect(this.squealToneGain).connect(this.carBus);
    this.squealTone.start();
    this.spray = gain(0);
    src(this.noise).connect(filter('bandpass', 3200, 0.8)).connect(this.spray).connect(this.carBus);
    this.roar = gain(0);
    src(this.brown).connect(filter('lowpass', 320)).connect(this.roar).connect(this.carBus);
    this.wind = gain(0);
    src(this.noise).connect(filter('lowpass', 700)).connect(this.wind).connect(this.carBus);

    // ---------------------------------------------------------------- rain
    this.rainG = gain(0.035);
    src(this.noise).connect(filter('highpass', 2500)).connect(this.rainG).connect(this.master);
    this.rainLow = gain(0);
    src(this.noise).connect(filter('bandpass', 900, 0.6)).connect(this.rainLow).connect(this.master);
    // drops drumming on the roof (cockpit only): noise pulsed by a fast random-ish wobble
    this.roof = gain(0);
    const roofMod = gain(0.5);
    const lfo1 = ctx.createOscillator(); lfo1.frequency.value = 23; const lfo2 = ctx.createOscillator(); lfo2.frequency.value = 37.3;
    lfo1.connect(gain(0.25)).connect(roofMod.gain); lfo2.connect(gain(0.25)).connect(roofMod.gain);
    lfo1.start(); lfo2.start();
    src(this.noise).connect(filter('bandpass', 1400, 1.5)).connect(roofMod).connect(this.roof).connect(this.master);

    // ---------------------------------------------------------------- city hum
    this.hum = gain(0);
    this.hum.connect(this.master);
    for (const [f, g] of [[50, 0.05], [100, 0.025], [150, 0.008]] as const) {
      const o = ctx.createOscillator(); o.frequency.value = f; o.connect(gain(g)).connect(this.hum); o.start();
    }
    this.humSwell = gain(0.6);
    src(this.brown).connect(filter('lowpass', 200)).connect(this.humSwell).connect(gain(0.35)).connect(this.hum);
    const swell = ctx.createOscillator(); swell.frequency.value = 0.045;
    swell.connect(gain(0.35)).connect(this.humSwell.gain); swell.start();
    this.hum.gain.setTargetAtTime(1, ctx.currentTime, 1.5);

    // ---------------------------------------------------------------- passing traffic
    for (let i = 0; i < 5; i++) {
      const osc = ctx.createOscillator(); osc.type = 'sawtooth';
      const osc2 = ctx.createOscillator(); osc2.type = 'square';
      const filt = filter('lowpass', 380, 1.5);
      const g = gain(0), hg = gain(0);
      const pan = ctx.createStereoPanner();
      osc.connect(filt); osc2.connect(gain(0.4)).connect(filt);
      filt.connect(g).connect(pan);
      const hiss = filter('bandpass', 1200, 0.9);
      src(this.noise).connect(hiss).connect(hg).connect(pan);
      pan.connect(this.master);
      osc.start(); osc2.start();
      this.voices.push({ car: null, osc, osc2, filt, hiss, gain: g, hissGain: hg, pan, lastD: 1e9 });
    }
    this.setEngine(this.voice);
    this.setRain(this.rainLevel);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }

  /** The chosen car's engine character. */
  setEngine(v: EngineVoice) {
    this.voice = v;
    if (!this.ctx) return;
    this.oscB.detune.value = 6 + v.rough * 20;
  }

  /**
   * The player's car, each frame. `on` = 0 in the menu and the city tour (the car's sounds fade
   * out), 1 while driving.
   */
  update(rpm: number, throttle: number, speed: number, skid: number, on = 1, cockpit = false) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime, k = 0.03;
    const v = this.voice;
    this.carBus.gain.setTargetAtTime(on, t, 0.4);
    const f = (rpm / 60) * v.pulses;
    this.oscA.frequency.setTargetAtTime(f, t, k);
    this.oscB.frequency.setTargetAtTime(f * 1.003, t, k);
    this.sub.frequency.setTargetAtTime(f / 2, t, k);
    this.burbleLfo.frequency.setTargetAtTime(rpm / 60 / 2, t, k);
    const lowRevs = Math.max(0, 1 - (rpm - 900) / 4000);
    this.burbleDepth.gain.setTargetAtTime(v.rough * (0.25 + 0.5 * lowRevs) * (1 - throttle * 0.5), t, 0.05);
    this.engFilter.frequency.setTargetAtTime((300 + rpm * 0.18 + throttle * 1800) * v.bright, t, 0.05);
    this.breathF.frequency.setTargetAtTime(200 + rpm * 0.12, t, 0.05);
    this.engGain.gain.setTargetAtTime((0.16 + throttle * 0.22 + (rpm / 8000) * 0.12) * (cockpit ? 0.8 : 1), t, 0.05);
    this.whine.frequency.setTargetAtTime(140 + Math.abs(speed) * 9.5, t, 0.05);
    this.whineGain.gain.setTargetAtTime(Math.min(0.022, Math.abs(speed) * 0.0005) * (0.5 + throttle), t, 0.1);
    // tyres
    const s = Math.min(1, skid);
    this.squeal.gain.setTargetAtTime(Math.min(0.45, s * 0.5), t, 0.04);
    this.squealF.frequency.setTargetAtTime(900 + s * 500 + Math.sin(t * 13) * 60, t, 0.05);
    this.squealF2.frequency.setTargetAtTime(1700 + s * 600 + Math.sin(t * 7.1) * 90, t, 0.05);
    this.squealTone.frequency.setTargetAtTime(700 + s * 180 + Math.sin(t * 17) * 25, t, 0.03);
    this.squealToneGain.gain.setTargetAtTime(s > 0.25 ? (s - 0.25) * 0.12 : 0, t, 0.05);
    const sp = Math.min(1, Math.abs(speed) / 60);
    this.spray.gain.setTargetAtTime(sp * (0.02 + 0.05 * this.rainLevel), t, 0.1);
    this.roar.gain.setTargetAtTime(sp * 0.22, t, 0.1);
    this.wind.gain.setTargetAtTime(Math.min(0.35, (speed / 70) ** 2 * 0.35) * (cockpit ? 0.5 : 1), t, 0.1);
    this.roof.gain.setTargetAtTime(cockpit && on > 0.5 ? 0.05 * this.rainLevel : 0, t, 0.2);
  }

  /** Rain from 0 (drizzle) to 1 (downpour). */
  setRain(level: number) {
    this.rainLevel = level;
    const ctx = this.ctx;
    if (!ctx) return;
    this.rainG.gain.setTargetAtTime(0.012 + 0.06 * level, ctx.currentTime, 0.5);
    this.rainLow.gain.setTargetAtTime(0.09 * level * level, ctx.currentTime, 0.5);
  }

  /**
   * The world around the listener (the camera): passing traffic and the city.
   * fx, fz: the way the listener faces (for left / right).
   */
  updateWorld(x: number, z: number, fx: number, fz: number, cars: TrafficCar[], dt: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    // the nearest moving cars within 70 m
    const near: { c: TrafficCar; d: number }[] = [];
    for (const c of cars) {
      if (c.v < 1) continue;
      const dx = c.x - x, dz = c.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 70 * 70) continue;
      near.push({ c, d: Math.sqrt(d2) });
    }
    near.sort((a, b) => a.d - b.d);
    const wanted = near.slice(0, this.voices.length).map((n) => n.c);
    // keep a voice on its car while it stays among the nearest, so a sound never jumps between cars
    for (const vo of this.voices) if (vo.car && !wanted.includes(vo.car)) vo.car = null;
    for (const c of wanted) {
      if (this.voices.some((vo) => vo.car === c)) continue;
      const free = this.voices.find((vo) => !vo.car);
      if (free) { free.car = c; free.lastD = 1e9; }
    }
    const rx = -fz, rz = fx;      // the listener's right
    for (const vo of this.voices) {
      const c = vo.car;
      if (!c) { vo.gain.gain.setTargetAtTime(0, t, 0.3); vo.hissGain.gain.setTargetAtTime(0, t, 0.3); continue; }
      const dx = c.x - x, dz = c.z - z;
      const d = Math.max(1, Math.hypot(dx, dz));
      // closing speed along the line between them, from the change in distance
      const closing = vo.lastD < 1e8 && dt > 0 ? (vo.lastD - d) / dt : 0;
      vo.lastD = d;
      const doppler = SOUND_C / (SOUND_C - Math.max(-60, Math.min(60, closing)));
      const att = 1 / (1 + (d / 9) ** 2);
      const base = (35 + c.v * 2.4) * doppler;      // a lazy engine note, higher at speed
      vo.osc.frequency.setTargetAtTime(base, t, 0.06);
      vo.osc2.frequency.setTargetAtTime(base * 0.5, t, 0.06);
      vo.filt.frequency.setTargetAtTime(260 + c.v * 12, t, 0.1);
      vo.hiss.frequency.setTargetAtTime((900 + c.v * 30) * doppler, t, 0.06);
      vo.gain.gain.setTargetAtTime(0.32 * att * Math.min(1, c.v / 6), t, 0.08);
      vo.hissGain.gain.setTargetAtTime(0.5 * att * Math.min(1, c.v / 14) * (0.5 + this.rainLevel), t, 0.08);
      vo.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, (dx * rx + dz * rz) / d)) * 0.85, t, 0.06);
    }
    // a distant horn now and then
    this.nextHorn -= dt;
    if (this.nextHorn <= 0) {
      this.nextHorn = 14 + Math.random() * 30;
      if (!this.muted) this.horn();
    }
  }

  private horn() {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const f0 = 330 + Math.random() * 120;
    const g = ctx.createGain();
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    const pan = ctx.createStereoPanner(); pan.pan.value = Math.random() * 1.6 - 0.8;
    const len = 0.25 + Math.random() * 0.5;
    const level = 0.012 + Math.random() * 0.02;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.03);
    if (Math.random() < 0.4) {        // a double toot
      g.gain.setValueAtTime(level, t + len * 0.4);
      g.gain.linearRampToValueAtTime(0, t + len * 0.45);
      g.gain.linearRampToValueAtTime(level, t + len * 0.55);
    }
    g.gain.setValueAtTime(level, t + len);
    g.gain.linearRampToValueAtTime(0, t + len + 0.08);
    for (const f of [f0, f0 * 1.26]) {
      const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f;
      o.connect(g); o.start(t); o.stop(t + len + 0.1);
    }
    g.connect(lp).connect(pan).connect(this.master);
  }

  /** Distant thunder: a long, low, rolling rumble. */
  thunder(strength: number) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime, len = 3.5 + strength * 2;
    const s = ctx.createBufferSource(); s.buffer = this.brown; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(260, t);
    f.frequency.exponentialRampToValueAtTime(70, t + len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.9 * strength, t + 0.12);
    // rolls: a few swells as the sound comes back from different distances
    for (let i = 1; i <= 3; i++) g.gain.exponentialRampToValueAtTime(0.9 * strength * (0.75 - i * 0.12) * (0.6 + Math.random() * 0.6), t + i * len * 0.22);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random()); s.stop(t + len + 0.1);
  }

  thud(strength: number) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 220;
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.min(1.2, 0.2 + strength * 0.08), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random()); s.stop(t + 0.5);
  }

  /** For tests: what each part is doing now. */
  debug() {
    if (!this.ctx) return null;
    return {
      state: this.ctx.state,
      engineHz: Math.round(this.oscA.frequency.value),
      engineGain: +this.engGain.gain.value.toFixed(3),
      carBus: +this.carBus.gain.value.toFixed(2),
      whineHz: Math.round(this.whine.frequency.value),
      squeal: +this.squeal.gain.value.toFixed(3),
      rain: +this.rainG.gain.value.toFixed(3),
      hum: +this.hum.gain.value.toFixed(2),
      traffic: this.voices.map((v) => (v.car ? `${Math.round(v.osc.frequency.value)}Hz/${v.gain.gain.value.toFixed(3)}` : '-')),
    };
  }
}
