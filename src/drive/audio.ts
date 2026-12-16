/**
 * Car sounds made from oscillators and noise (no audio files):
 *   engine - two detuned saws at the firing frequency (six cylinders: 3 pulses per turn) and a
 *            half-order rumble, shaped by a low-pass that opens with throttle
 *   tyres  - band-passed noise that rises with sliding
 *   wind and rain - filtered noise; wind grows with speed
 *   impacts - a short low thud
 * Browsers only allow sound after a key press, so start() is called from the first input.
 */
export class CarAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private oscA!: OscillatorNode; private oscB!: OscillatorNode; private sub!: OscillatorNode;
  private engFilter!: BiquadFilterNode;
  private engGain!: GainNode;
  private squeal!: GainNode; private squealFilter!: BiquadFilterNode;
  private wind!: GainNode;
  private rainG!: GainNode; private rainLow!: GainNode;
  private rainLevel = 0.5;
  private noise!: AudioBuffer;
  muted = false;

  start() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.55;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);

    // white noise buffer shared by the noise voices
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noiseSrc = () => { const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true; s.start(); return s; };

    // engine
    this.oscA = ctx.createOscillator(); this.oscA.type = 'sawtooth';
    this.oscB = ctx.createOscillator(); this.oscB.type = 'sawtooth'; this.oscB.detune.value = 9;
    this.sub = ctx.createOscillator(); this.sub.type = 'triangle';
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = (i / 1023) * 2 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.Q.value = 2.5;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    const mix = ctx.createGain(); mix.gain.value = 0.35;
    const subG = ctx.createGain(); subG.gain.value = 0.6;
    this.oscA.connect(mix); this.oscB.connect(mix); this.sub.connect(subG).connect(mix);
    mix.connect(shaper).connect(this.engFilter).connect(this.engGain).connect(this.master);
    // intake / exhaust breath: noise through a band-pass that follows the revs
    const breath = noiseSrc();
    const bf = ctx.createBiquadFilter(); bf.type = 'bandpass'; bf.Q.value = 1.2; bf.frequency.value = 400;
    const bg = ctx.createGain(); bg.gain.value = 0.05;
    breath.connect(bf).connect(bg).connect(this.engGain);
    (this as any).breathF = bf;
    this.oscA.start(); this.oscB.start(); this.sub.start();

    // tyres
    const sq = noiseSrc();
    this.squealFilter = ctx.createBiquadFilter(); this.squealFilter.type = 'bandpass'; this.squealFilter.Q.value = 9;
    this.squealFilter.frequency.value = 1100;
    this.squeal = ctx.createGain(); this.squeal.gain.value = 0;
    sq.connect(this.squealFilter).connect(this.squeal).connect(this.master);

    // wind + rain
    const wn = noiseSrc();
    const wf = ctx.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 700;
    this.wind = ctx.createGain(); this.wind.gain.value = 0;
    wn.connect(wf).connect(this.wind).connect(this.master);
    const rn = noiseSrc();
    const rf = ctx.createBiquadFilter(); rf.type = 'highpass'; rf.frequency.value = 2500;
    this.rainG = ctx.createGain(); this.rainG.gain.value = 0.035;
    rn.connect(rf).connect(this.rainG).connect(this.master);
    // the downpour's low roar on the roof and road
    const rl = noiseSrc();
    const rlf = ctx.createBiquadFilter(); rlf.type = 'bandpass'; rlf.frequency.value = 900; rlf.Q.value = 0.6;
    this.rainLow = ctx.createGain(); this.rainLow.gain.value = 0;
    rl.connect(rlf).connect(this.rainLow).connect(this.master);
    this.setRain(this.rainLevel);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }

  update(rpm: number, throttle: number, speed: number, skid: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime, k = 0.03;
    const f = (rpm / 60) * 3;
    this.oscA.frequency.setTargetAtTime(f, t, k);
    this.oscB.frequency.setTargetAtTime(f * 1.003, t, k);
    this.sub.frequency.setTargetAtTime(f / 2, t, k);
    this.engFilter.frequency.setTargetAtTime(300 + rpm * 0.18 + throttle * 1800, t, 0.05);
    (this as any).breathF.frequency.setTargetAtTime(200 + rpm * 0.12, t, 0.05);
    this.engGain.gain.setTargetAtTime(0.16 + throttle * 0.22 + (rpm / 8000) * 0.12, t, 0.05);
    this.squeal.gain.setTargetAtTime(Math.min(0.5, skid * 0.55), t, 0.04);
    this.squealFilter.frequency.setTargetAtTime(900 + skid * 500 + Math.sin(t * 13) * 60, t, 0.05);
    this.wind.gain.setTargetAtTime(Math.min(0.35, (speed / 70) ** 2 * 0.35), t, 0.1);
  }

  /** Rain from 0 (drizzle) to 1 (downpour). */
  setRain(level: number) {
    this.rainLevel = level;
    const ctx = this.ctx;
    if (!ctx) return;
    this.rainG.gain.setTargetAtTime(0.012 + 0.06 * level, ctx.currentTime, 0.5);
    this.rainLow.gain.setTargetAtTime(0.09 * level * level, ctx.currentTime, 0.5);
  }

  /** Distant thunder: a long, low, rolling rumble. */
  thunder(strength: number) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime, len = 3.5 + strength * 2;
    const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true;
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
}
