/**
 * The start menu, over a slow turn around the chosen car in the rain.
 * Pick one of four cars (each in its own colours), pick the weather, then drive or start the city
 * tour. Esc while driving brings it back (to change car or weather), and Resume returns to the drive.
 * Keys: ← → car · ↑ ↓ weather · Enter drive · V city tour. The last choices are remembered.
 */
import { CARS, type CarDef } from '../drive/cars';
import type { RainMode } from '../render/weather';

const WEATHERS: { mode: RainMode; name: string; sub: string }[] = [
  { mode: 'light', name: 'Light rain', sub: 'drizzle, glistening streets' },
  { mode: 'auto', name: 'Changing', sub: 'drifts from drizzle to downpour' },
  { mode: 'heavy', name: 'Heavy rain', sub: 'downpour, fog and lightning' },
];

const hex = (n: number) => '#' + n.toString(16).padStart(6, '0');

export class StartMenu {
  root = document.createElement('div');
  car: CarDef;
  weather: RainMode;
  visible = false;
  private resume = false;
  private cards: HTMLElement[] = [];
  private wbtns: HTMLElement[] = [];
  private driveBtn!: HTMLButtonElement;
  onCar: (c: CarDef) => void = () => {};
  onWeather: (m: RainMode) => void = () => {};
  onDrive: () => void = () => {};
  onTour: () => void = () => {};

  constructor() {
    const saved = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
    this.car = CARS.find((c) => c.id === saved('nrc.car')) ?? CARS[1];
    const w = saved('nrc.weather');
    this.weather = w === 'light' || w === 'heavy' || w === 'auto' ? w : 'auto';
    this.root.id = 'menu';
    const css = document.createElement('style');
    css.textContent = `
      #menu { position: fixed; inset: 0; z-index: 8; display: flex; flex-direction: column; justify-content: space-between;
              font-family: system-ui, sans-serif; color: #e9f0ff; pointer-events: none;
              background: linear-gradient(180deg, rgba(4,5,12,.72) 0%, rgba(4,5,12,0) 30%, rgba(4,5,12,0) 52%, rgba(4,5,12,.9) 100%); }
      #menu * { pointer-events: auto; }
      #menu .top { padding: 4vh 4vw 0; }
      #menu h1 { margin: 0; font: 800 clamp(28px, 4.4vw, 64px)/1 system-ui; letter-spacing: .16em;
                 background: linear-gradient(90deg, #ff4fb8, #ffb35c 45%, #4ff0ff); -webkit-background-clip: text; background-clip: text; color: transparent;
                 filter: drop-shadow(0 0 18px rgba(255,79,184,.35)); }
      #menu .tag { margin-top: 8px; font: 500 14px system-ui; letter-spacing: .3em; color: #b9c2e0; }
      #menu .bottom { padding: 0 4vw 4vh; }
      #menu .lbl { font: 700 11px system-ui; letter-spacing: .32em; color: #8ff6ff; margin: 0 0 8px 2px; }
      #menu .cars { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
      #menu .card { background: rgba(10,12,24,.78); border: 1px solid #ffffff1f; border-radius: 10px; padding: 12px 14px 12px; cursor: pointer;
                    transition: border-color .2s, transform .2s, background .2s; position: relative; overflow: hidden; }
      #menu .card:hover { border-color: #ffffff55; }
      #menu .card.on { border-color: var(--acc); background: rgba(16,18,34,.9); transform: translateY(-4px); box-shadow: 0 0 22px -6px var(--acc); }
      #menu .card .sw { position: absolute; right: 12px; top: 12px; width: 30px; height: 30px; border-radius: 50%;
                        background: radial-gradient(circle at 35% 30%, #fff8, transparent 45%), var(--paint); border: 2px solid var(--acc); }
      #menu .card .n { font: 800 20px system-ui; letter-spacing: .06em; }
      #menu .card .b { font: 13px/1.35 system-ui; color: #b9c2e0; margin: 4px 44px 10px 0; min-height: 36px; }
      #menu .bar { display: grid; grid-template-columns: 52px 1fr; align-items: center; gap: 8px; font: 600 10px system-ui; letter-spacing: .14em; color: #8d96b8; margin-top: 4px; }
      #menu .bar i { display: block; height: 4px; border-radius: 2px; background: #ffffff1a; overflow: hidden; }
      #menu .bar i b { display: block; height: 100%; background: var(--acc); }
      #menu .row2 { display: flex; gap: 22px; align-items: flex-end; margin-top: 18px; flex-wrap: wrap; }
      #menu .wx { display: flex; gap: 8px; }
      #menu .wb { background: rgba(10,12,24,.78); border: 1px solid #ffffff1f; border-radius: 8px; padding: 9px 14px; cursor: pointer; min-width: 150px; }
      #menu .wb.on { border-color: #8ff6ff; box-shadow: 0 0 16px -6px #8ff6ff; }
      #menu .wb .n { font: 700 14px system-ui; }
      #menu .wb .s { font: 12px system-ui; color: #9aa4c0; margin-top: 2px; }
      #menu .go { margin-left: auto; display: flex; gap: 10px; }
      #menu button { font: 800 15px system-ui; letter-spacing: .28em; padding: 14px 26px; border-radius: 8px; cursor: pointer; color: #fff; }
      #menu .drive { background: linear-gradient(90deg, #ff2f9a, #ff7a3a); border: 0; box-shadow: 0 0 26px -6px #ff2f9a; }
      #menu .tour { background: rgba(10,12,24,.78); border: 1px solid #8ff6ff88; }
      #menu .keys { margin-top: 12px; font: 12px system-ui; color: #7f88a8; letter-spacing: .06em; }
      #menu .keys b { color: #cfd6ff; font-weight: 700; }
      @media (max-width: 900px) { #menu .cars { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    `;
    document.head.appendChild(css);

    const top = document.createElement('div');
    top.className = 'top';
    top.innerHTML = `<h1>NEON RAIN CITY</h1><div class="tag">OPEN-WORLD NIGHT DRIVING</div>`;
    const bottom = document.createElement('div');
    bottom.className = 'bottom';
    const carsLbl = document.createElement('div');
    carsLbl.className = 'lbl';
    carsLbl.textContent = 'CHOOSE YOUR CAR';
    const cars = document.createElement('div');
    cars.className = 'cars';
    for (const c of CARS) {
      const el = document.createElement('div');
      el.className = 'card';
      el.dataset.car = c.id;
      el.style.setProperty('--paint', hex(c.paint));
      el.style.setProperty('--acc', hex(c.accent));
      const bar = (name: string, v: number) => `<div class="bar">${name}<i><b style="width:${Math.round(v * 100)}%"></b></i></div>`;
      el.innerHTML = `<div class="sw"></div><div class="n">${c.name}</div><div class="b">${c.blurb}</div>` +
        bar('POWER', c.stats.power) + bar('GRIP', c.stats.grip) + bar('WEIGHT', c.stats.weight) + bar('DRIFT', c.stats.drift);
      el.onclick = () => this.pickCar(c);
      cars.appendChild(el);
      this.cards.push(el);
    }
    const row2 = document.createElement('div');
    row2.className = 'row2';
    const wxWrap = document.createElement('div');
    wxWrap.innerHTML = '<div class="lbl">WEATHER</div>';
    const wx = document.createElement('div');
    wx.className = 'wx';
    for (const w of WEATHERS) {
      const b = document.createElement('div');
      b.className = 'wb';
      b.dataset.weather = w.mode;
      b.innerHTML = `<div class="n">${w.name}</div><div class="s">${w.sub}</div>`;
      b.onclick = () => this.pickWeather(w.mode);
      wx.appendChild(b);
      this.wbtns.push(b);
    }
    wxWrap.appendChild(wx);
    const go = document.createElement('div');
    go.className = 'go';
    const tour = document.createElement('button');
    tour.className = 'tour';
    tour.textContent = 'CITY TOUR';
    tour.onclick = () => this.onTour();
    this.driveBtn = document.createElement('button');
    this.driveBtn.className = 'drive';
    this.driveBtn.textContent = 'DRIVE';
    this.driveBtn.onclick = () => this.onDrive();
    go.append(tour, this.driveBtn);
    row2.append(wxWrap, go);
    const keys = document.createElement('div');
    keys.className = 'keys';
    keys.innerHTML = '<b>← →</b> car · <b>↑ ↓</b> weather · <b>Enter</b> drive · <b>V</b> city tour · <b>Esc</b> while driving: back here';
    bottom.append(carsLbl, cars, row2, keys);
    this.root.append(top, bottom);
    document.body.appendChild(this.root);
    this.refresh();
    this.setVisible(false);

    window.addEventListener('keydown', (e) => {
      if (!this.visible || e.repeat) return;
      const ci = CARS.indexOf(this.car), wi = WEATHERS.findIndex((w) => w.mode === this.weather);
      if (e.code === 'ArrowRight' || e.code === 'KeyD') this.pickCar(CARS[(ci + 1) % CARS.length]);
      else if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.pickCar(CARS[(ci + CARS.length - 1) % CARS.length]);
      else if (e.code === 'ArrowDown' || e.code === 'KeyS') this.pickWeather(WEATHERS[(wi + 1) % WEATHERS.length].mode);
      else if (e.code === 'ArrowUp' || e.code === 'KeyW') this.pickWeather(WEATHERS[(wi + WEATHERS.length - 1) % WEATHERS.length].mode);
      else if (e.code === 'Enter' || e.code === 'Space') this.onDrive();
      else return;
      e.preventDefault();
    });
  }

  setVisible(on: boolean, resume = this.resume) {
    this.visible = on;
    this.resume = resume;
    this.driveBtn.textContent = resume ? 'RESUME' : 'DRIVE';
    this.root.style.display = on ? '' : 'none';
  }

  pickCar(c: CarDef) {
    this.car = c;
    try { localStorage.setItem('nrc.car', c.id); } catch { /* private mode */ }
    this.refresh();
    this.onCar(c);
  }

  pickWeather(m: RainMode) {
    this.weather = m;
    try { localStorage.setItem('nrc.weather', m); } catch { /* private mode */ }
    this.refresh();
    this.onWeather(m);
  }

  private refresh() {
    for (const el of this.cards) el.classList.toggle('on', el.dataset.car === this.car.id);
    for (const el of this.wbtns) el.classList.toggle('on', el.dataset.weather === this.weather);
  }
}
