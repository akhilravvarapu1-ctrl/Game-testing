/**
 * Driving HUD, drawn on 2D canvases over the game:
 *   speed dial (bottom right): km/h needle, rev arc with redline, gear, digital speed
 *   minimap (bottom left): turns with the car, roads, river, traffic, north marker
 *   drift score (top centre): current run with multiplier and angle, total and best, banked / lost popups
 *   camera name, key help (H), letterbox bars for the movie camera
 */
import { Layout, RIVER, BRIDGES_Z, MAIN_HW, District, HALF } from '../city/layout';
import { GRID_LIMIT } from './collision';
import type { Vehicle } from './physics';
import type { DriftScore } from './drift';

const MAP_SCALE = 0.5;       // px per metre in the pre-drawn map
const DIST_COL: Record<District, string> = { market: '#2a1830', spire: '#14233a', harbor: '#2a2216', river: '#12301f' };

export const KEY_HELP: [string, string][] = [
  ['W / ↑', 'throttle'],
  ['S / ↓', 'brake, hold to reverse'],
  ['A D / ← →', 'steer'],
  ['Space', 'handbrake'],
  ['C', 'next camera'],
  ['1 2 3 4', 'chase · hood · cockpit · movie'],
  ['R', 'reset car to the road'],
  ['T', 'drift assist on / off'],
  ['M', 'sound on / off'],
  ['Y', 'rain: changing · light · heavy'],
  ['Q', 'picture quality (Auto keeps 50+ FPS)'],
  ['H', 'show / hide keys'],
  ['V', 'city tour (for recording clips)'],
  ['Esc', 'menu: change car or weather'],
  ['F', 'free camera (city viewer)'],
];

export class DriveHud {
  root = document.createElement('div');
  private dial = document.createElement('canvas');
  private mini = document.createElement('canvas');
  private map = document.createElement('canvas');
  private drift = document.createElement('div');
  private camLabel = document.createElement('div');
  /** Frame rate, picture quality and weather, under the camera label. */
  perf = document.createElement('div');
  private help = document.createElement('div');
  private toast = document.createElement('div');
  private bars = [document.createElement('div'), document.createElement('div')];
  private dpr = Math.min(2, window.devicePixelRatio || 1);
  private helpUntil = 0;
  private toastUntil = 0;

  constructor(layout: Layout) {
    const css = document.createElement('style');
    css.textContent = `
      #drive-hud { position: fixed; inset: 0; pointer-events: none; font-family: system-ui, sans-serif; color: #e9f8ff; }
      #drive-hud .bar { position: fixed; left: 0; right: 0; height: 0; background: #000; transition: height .5s ease; }
      #drive-hud .dial { position: fixed; right: 18px; bottom: 14px; width: 250px; height: 250px; }
      #drive-hud .mini { position: fixed; left: 18px; bottom: 18px; width: 210px; height: 210px; }
      #drive-hud .drift { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); text-align: center;
                          text-shadow: 0 0 8px #000, 0 0 2px #000; }
      #drive-hud .drift .run { font: 800 40px/1 system-ui, sans-serif; letter-spacing: .02em; color: #fff; opacity: 0; transition: opacity .25s; }
      #drive-hud .drift .run.on { opacity: 1; }
      #drive-hud .drift .run small { font-size: 22px; color: #ff4fb8; margin-left: 8px; }
      #drive-hud .drift .lbl { font: 700 12px system-ui; letter-spacing: .3em; color: #8ff6ff; }
      #drive-hud .drift .angle { width: 220px; height: 5px; margin: 6px auto 0; background: #ffffff22; border-radius: 3px; overflow: hidden; }
      #drive-hud .drift .angle i { display: block; height: 100%; width: 0; background: linear-gradient(90deg, #4ff0ff, #ff4fb8); }
      #drive-hud .drift .tot { margin-top: 8px; font: 600 13px system-ui; color: #cfe7ff; letter-spacing: .05em; }
      #drive-hud .drift .pop { font: 800 26px system-ui; height: 30px; margin-top: 4px; transition: opacity .4s; }
      #drive-hud .cam { position: fixed; top: 16px; left: 18px; font: 700 12px system-ui; letter-spacing: .25em; color: #8ff6ff;
                        text-shadow: 0 0 6px #000; }
      #drive-hud .perf { position: fixed; top: 36px; left: 18px; font: 600 11px ui-monospace, monospace; letter-spacing: .08em;
        color: #cfd6ffb0; text-shadow: 0 1px 3px #000; white-space: pre; }
      #drive-hud .help { position: fixed; top: 58px; left: 18px; background: rgba(6,8,16,.72); border: 1px solid #2c8fa855;
                         border-radius: 8px; padding: 10px 14px; font: 13px/1.65 system-ui; transition: opacity .4s; }
      #drive-hud .help b { display: inline-block; min-width: 92px; color: #ffd58a; font-weight: 700; }
      #drive-hud .help .t { font: 700 11px system-ui; letter-spacing: .25em; color: #8ff6ff; margin-bottom: 4px; }
      #drive-hud .toast { position: fixed; top: 44%; left: 50%; transform: translate(-50%, -50%); font: 700 15px system-ui;
                          letter-spacing: .12em; color: #fff; text-shadow: 0 0 8px #000; transition: opacity .3s; }
    `;
    document.head.appendChild(css);
    this.root.id = 'drive-hud';
    this.bars[0].className = this.bars[1].className = 'bar';
    this.bars[0].style.top = '0';
    this.bars[1].style.bottom = '0';
    this.dial.className = 'dial';
    this.mini.className = 'mini';
    this.drift.className = 'drift';
    this.drift.innerHTML = `<div class="lbl">DRIFT</div><div class="run">0</div><div class="angle"><i></i></div>
      <div class="tot"></div><div class="pop"></div>`;
    this.camLabel.className = 'cam';
    this.perf.className = 'perf';
    this.help.className = 'help';
    this.help.innerHTML = `<div class="t">KEYS</div>` + KEY_HELP.map(([k, d]) => `<div><b>${k}</b>${d}</div>`).join('');
    this.toast.className = 'toast';
    for (const c of [this.dial, this.mini]) { c.width = 250 * this.dpr; c.height = 250 * this.dpr; }
    this.mini.width = this.mini.height = 210 * this.dpr;
    this.root.append(...this.bars, this.dial, this.mini, this.drift, this.camLabel, this.perf, this.help, this.toast);
    document.body.appendChild(this.root);
    this.drawMap(layout);
  }

  showHelp(seconds: number, now: number) { this.helpUntil = now + seconds; }
  toggleHelp(now: number) { this.helpUntil = this.helpUntil > now ? 0 : now + 1e9; }
  say(text: string, now: number, seconds = 1.6) { this.toast.textContent = text; this.toastUntil = now + seconds; }

  setCamera(label: string, movie: boolean) {
    this.camLabel.textContent = `CAMERA · ${label.toUpperCase()}`;
    const hgt = movie ? '11vh' : '0';
    this.bars.forEach((b) => (b.style.height = hgt));
  }

  /** Pre-draw the whole city map once: road surface, blocks tinted by district, river and bridges. */
  private drawMap(layout: Layout) {
    const S = MAP_SCALE, N = HALF * 2 * S;
    this.map.width = this.map.height = N;
    const g = this.map.getContext('2d')!;
    const X = (x: number) => (x + HALF) * S;
    g.fillStyle = '#0a1622';                            // sea / outside
    g.fillRect(0, 0, N, N);
    g.fillStyle = '#5b6178';                            // roads
    g.fillRect(X(-GRID_LIMIT), X(-GRID_LIMIT), GRID_LIMIT * 2 * S, GRID_LIMIT * 2 * S);
    for (const b of layout.blocks) {
      g.fillStyle = DIST_COL[b.district];
      g.fillRect(X(b.x0), X(b.z0), (b.x1 - b.x0) * S, (b.z1 - b.z0) * S);
    }
    // river (bridges stay as road)
    g.fillStyle = '#1d6f9a';
    g.fillRect(X(RIVER.x - RIVER.half), 0, RIVER.half * 2 * S, N);
    g.fillStyle = '#5b6178';
    for (const z of BRIDGES_Z) g.fillRect(X(RIVER.x - RIVER.half - 2), X(z - MAIN_HW), (RIVER.half * 2 + 4) * S, MAIN_HW * 2 * S);
  }

  update(v: Vehicle, drift: DriftScore, x: number, z: number, h: number, traffic: { x: number; z: number }[], now: number, simTime: number) {
    this.drawDial(v);
    this.drawMini(v, x, z, h, traffic);
    // drift
    const run = this.drift.querySelector('.run') as HTMLElement;
    const on = drift.drifting && drift.run > 1;
    run.classList.toggle('on', on);
    run.innerHTML = `${Math.round(drift.run).toLocaleString()}<small>×${drift.mult}</small>`;
    (this.drift.querySelector('.angle i') as HTMLElement).style.width = `${Math.min(100, (drift.angle / 60) * 100)}%`;
    (this.drift.querySelector('.angle') as HTMLElement).style.opacity = on ? '1' : '0';
    (this.drift.querySelector('.lbl') as HTMLElement).style.opacity = on ? '1' : '0.6';
    (this.drift.querySelector('.tot') as HTMLElement).textContent =
      `SCORE ${drift.total.toLocaleString()}   ·   BEST DRIFT ${drift.best.toLocaleString()}`;
    const pop = this.drift.querySelector('.pop') as HTMLElement;
    if (drift.event && simTime - drift.event.t < 2.2) {
      pop.textContent = drift.event.text;
      pop.style.color = drift.event.kind === 'bank' ? '#7dffb0' : '#ff5a6e';
      pop.style.opacity = '1';
    } else pop.style.opacity = '0';
    this.help.style.opacity = now < this.helpUntil ? '1' : '0';
    this.toast.style.opacity = now < this.toastUntil ? '1' : '0';
  }

  private drawDial(v: Vehicle) {
    const c = this.dial, g = c.getContext('2d')!, d = this.dpr;
    const W = 250;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, W, W);
    const cx = W / 2, cy = W / 2, R = 108;
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;          // 270 degree sweep
    const MAXK = 340;
    const kmh = Math.abs(v.fwdSpeed) * 3.6;
    // face
    const grd = g.createRadialGradient(cx, cy, 10, cx, cy, R + 12);
    grd.addColorStop(0, 'rgba(10,12,24,0.85)');
    grd.addColorStop(1, 'rgba(4,5,12,0.75)');
    g.fillStyle = grd;
    g.beginPath(); g.arc(cx, cy, R + 12, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(79,240,255,0.35)'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(cx, cy, R + 11, 0, Math.PI * 2); g.stroke();
    // rpm arc (inner)
    const rpmMax = Math.ceil((v.spec.redline + 400) / 1000) * 1000;
    const rpmA = (r: number) => a0 + (a1 - a0) * Math.min(1, r / rpmMax);
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.beginPath(); g.arc(cx, cy, R - 42, a0, a1); g.stroke();
    g.strokeStyle = 'rgba(255,60,90,0.45)';
    g.beginPath(); g.arc(cx, cy, R - 42, rpmA(v.spec.redline - 400), a1); g.stroke();
    const rg = g.createLinearGradient(0, W, W, 0);
    rg.addColorStop(0, '#4ff0ff'); rg.addColorStop(0.7, '#ff4fb8'); rg.addColorStop(1, '#ff3050');
    g.strokeStyle = v.rpm > v.spec.redline - 400 ? '#ff3050' : rg;
    g.beginPath(); g.arc(cx, cy, R - 42, a0, rpmA(v.rpm)); g.stroke();
    // speed ticks + numbers
    g.font = '600 12px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let k = 0; k <= MAXK; k += 10) {
      const a = a0 + (a1 - a0) * (k / MAXK);
      const major = k % 40 === 0;
      const r0 = major ? R - 14 : R - 8;
      g.strokeStyle = major ? 'rgba(233,248,255,0.9)' : 'rgba(233,248,255,0.4)';
      g.lineWidth = major ? 2.2 : 1.2;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
      g.stroke();
      if (major) {
        g.fillStyle = 'rgba(233,248,255,0.85)';
        g.fillText(String(k), cx + Math.cos(a) * (R - 25), cy + Math.sin(a) * (R - 25));
      }
    }
    // needle
    const na = a0 + (a1 - a0) * Math.min(1, kmh / MAXK);
    g.strokeStyle = '#ff4fb8'; g.lineWidth = 3.2; g.lineCap = 'round';
    g.shadowColor = '#ff4fb8'; g.shadowBlur = 10;
    g.beginPath();
    g.moveTo(cx - Math.cos(na) * 12, cy - Math.sin(na) * 12);
    g.lineTo(cx + Math.cos(na) * (R - 4), cy + Math.sin(na) * (R - 4));
    g.stroke();
    g.shadowBlur = 0;
    g.fillStyle = '#0c0f1c'; g.strokeStyle = '#ff4fb8'; g.lineWidth = 2;
    g.beginPath(); g.arc(cx, cy, 7, 0, Math.PI * 2); g.fill(); g.stroke();
    // digital speed + gear
    g.fillStyle = '#fff';
    g.font = '800 36px system-ui, sans-serif';
    g.fillText(String(Math.round(kmh)), cx, cy + 46);
    g.font = '600 10px system-ui, sans-serif';
    g.fillStyle = 'rgba(143,246,255,0.9)';
    g.fillText('KM/H', cx, cy + 68);
    const gear = v.gear < 0 ? 'R' : String(v.gear);
    g.font = '800 22px system-ui, sans-serif';
    g.fillStyle = v.gear < 0 ? '#ffd58a' : '#8ff6ff';
    g.fillText(gear, cx + 48, cy + 10);
    g.font = '600 9px system-ui, sans-serif';
    g.fillStyle = 'rgba(233,248,255,0.6)';
    g.fillText('×1000 RPM', cx - 44, cy + 10);
  }

  private drawMini(v: Vehicle, x: number, z: number, h: number, traffic: { x: number; z: number }[]) {
    const c = this.mini, g = c.getContext('2d')!, d = this.dpr;
    const W = 210, cx = W / 2, cy = W / 2, R = W / 2 - 4;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, W, W);
    g.save();
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.clip();
    g.fillStyle = '#0a1622'; g.fillRect(0, 0, W, W);
    // zoom out with speed: ~180 m radius standing, ~380 m flat out
    const radiusM = 180 + Math.min(200, Math.abs(v.fwdSpeed) * 3.2);
    const k = R / radiusM;                        // px per metre on screen
    g.translate(cx, cy + R * 0.28);               // the car sits below the centre: more road ahead
    g.rotate(Math.PI + h);
    g.globalAlpha = 0.95;
    g.scale(k / MAP_SCALE, k / MAP_SCALE);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.map, -(x + HALF) * MAP_SCALE, -(z + HALF) * MAP_SCALE);
    g.scale(MAP_SCALE / k, MAP_SCALE / k);
    g.globalAlpha = 1;
    // traffic
    g.fillStyle = '#ffb347';
    for (const t of traffic) {
      const dx = (t.x - x) * k, dz = (t.z - z) * k;
      if (dx * dx + dz * dz > (R * 1.4) ** 2) continue;
      g.fillRect(dx - 1.6, dz - 1.6, 3.2, 3.2);
    }
    g.restore();
    // the player (always pointing up)
    g.save();
    g.translate(cx, cy + R * 0.28);
    g.fillStyle = '#ff4fb8'; g.strokeStyle = '#fff'; g.lineWidth = 1.5;
    g.shadowColor = '#ff4fb8'; g.shadowBlur = 8;
    g.beginPath(); g.moveTo(0, -9); g.lineTo(6.5, 7); g.lineTo(0, 3.5); g.lineTo(-6.5, 7); g.closePath();
    g.fill(); g.stroke();
    g.restore();
    // ring + north marker
    g.strokeStyle = 'rgba(79,240,255,0.55)'; g.lineWidth = 2;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
    const na = h + Math.PI / 2;  // direction of world north (-z) on screen
    const nx = cx + Math.cos(na) * (R - 11), ny = cy + Math.sin(na) * (R - 11);
    g.fillStyle = '#0a0c16'; g.beginPath(); g.arc(nx, ny, 9, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffd58a'; g.font = '800 11px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', nx, ny + 0.5);
  }
}
