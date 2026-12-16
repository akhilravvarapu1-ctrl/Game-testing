import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildCity } from './city';
import { buildRain } from './city/rain';
import { createPost } from './render/post';
import { shadowTexture } from './sim/traffic';
import { updateDrawDistance } from './util/instancing';
import { setEnvironment, shared } from './city/materials';
import { HALF, QUAY, RIVER, WALL } from './city/layout';
import { DriveGame } from './drive/game';
import { CityTour } from './drive/tour';
import { carById } from './drive/cars';
import { StartMenu } from './ui/menu';
import { Weather, weatherU } from './render/weather';
import { buildSky } from './render/sky';
import { Quality, type Tier } from './render/quality';

const params = new URLSearchParams(location.search);
/** Driving is the default; ?view=, ?cam= or ?mode=view open the free-camera city viewer instead. */
const DRIVE = !(params.has('view') || params.has('cam') || params.get('mode') === 'view');
const W = Number(params.get('w')) || window.innerWidth;
const H = Number(params.get('h')) || window.innerHeight;

// ---------------------------------------------------------------- renderer + scene
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: params.has('w') });
renderer.info.autoReset = false;
/** The screen's own pixel ratio (capped); quality tiers draw the 3D scene at a fraction of it. */
const BASE_PR = params.has('dpr') ? Number(params.get('dpr')) : params.has('w') ? 1 : Math.min(window.devicePixelRatio, 1.5);
/** Automated runs (?w=) fix the quality so pictures and timings compare; players get Auto. */
const quality = new Quality(params.get('q') ?? (params.has('w') ? 'ultra' : 'auto'));
renderer.setPixelRatio(BASE_PR * quality.current.scale);
renderer.setSize(W, H);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const FOG = new THREE.Color(0x1a1526);
scene.background = new THREE.Color(0x05060c);
scene.fog = new THREE.FogExp2(FOG, 0.0024);

/** Weather and the sky's slow cycle: rain from drizzle to downpour, wet streets, lightning. */
const weather = new Weather();
weather.update(0, Number(params.get('t')) || 30);
const fog = new THREE.FogExp2(FOG, 0.0018);
scene.fog = fog;
/** Night sky: moving rain clouds lit from below by the city, stars and moon in the gaps, lightning. */
const skyDome = buildSky(shared.uTime);
const sky = skyDome.object;
scene.add(sky);

/** A tiny neon "room" rendered once into an environment map: gives wet roads and glass colourful reflections. */
function neonEnvironment() {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x06070f);
  const box = new THREE.Mesh(new THREE.BoxGeometry(100, 40, 100), new THREE.MeshBasicMaterial({ color: 0x030308, side: THREE.BackSide }));
  box.position.y = 15;
  env.add(box);
  const strips: [number, number, number, number, number][] = [
    [0xff2f9a, -40, 6, -30, 3], [0x2ff3ff, 40, 7, 20, 3], [0xffa53a, -10, 4, 45, 2], [0x8c6bff, 30, 9, -45, 2.5],
    [0xff2f9a, 45, 4, -10, 2], [0x2ff3ff, -45, 8, 25, 2], [0xffb050, 0, 3, -45, 1.5], [0xffb050, 0, 3, 45, 1.5],
  ];
  for (const [c, x, y, z, s] of strips) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(12 * s, 2 * s, 12 * s), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(1.6) }));
    m.position.set(x, y, z);
    env.add(m);
  }
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(env, 0.03).texture;
  pm.dispose();
  return tex;
}
if (params.get('env') !== '0') scene.environment = neonEnvironment();
setEnvironment(scene.environment);
scene.environmentIntensity = 0.55;

const hemi = new THREE.HemisphereLight(0x40507f, 0x0c0812, 0.65);
scene.add(hemi);
const moon = new THREE.DirectionalLight(0x8a9ad0, 0.35);
moon.position.set(-400, 600, -300);
scene.add(moon);

// ---------------------------------------------------------------- city
const city = buildCity(scene, { cars: Number(params.get('cars')) || 1400 });
(window as any).__cityStats = city.stats;
const rain = buildRain();
if (params.get('rain') !== '0') scene.add(rain.object);

// ---------------------------------------------------------------- cameras + views
const camera = new THREE.PerspectiveCamera(62, W / H, 0.3, 1500); // fog hides everything beyond ~1 km
const controls = new MapControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.6;

interface View { pos: [number, number, number]; target: [number, number, number]; fov?: number; label: string }
const VIEWS: Record<string, View> = {
  market: { label: 'Lantern Market', pos: [-950.6, 1.75, -12], target: [-949.5, 4.6, -140], fov: 62 },
  spire: { label: 'Spire Row', pos: [-151.2, 1.8, -228], target: [-150, 26, -520], fov: 64 },
  bridge: { label: 'Arch bridge + waterfall', pos: [563.8, 2.0, -1302], target: [607, 19.5, -1440], fov: 68 },
  harbor: { label: 'Harbor Works', pos: [1290, 30, 420], target: [1420, 10, 260], fov: 60 },
  overview: { label: 'Overview', pos: [-700, 420, 900], target: [100, 0, -300], fov: 55 },
};

const mapCam = new THREE.OrthographicCamera(-1620, 1620, 1620, -1620, 10, 4000);
mapCam.up.set(0, 0, -1);
mapCam.position.set(0, 2000, -60);
mapCam.lookAt(0, 0, -60);
mapCam.updateMatrixWorld();
let mapMode = false;

function setView(name: string) {
  const v = VIEWS[name];
  mapMode = name === 'map';
  document.querySelectorAll('.map-label, #map-svg').forEach((e) => e.remove());
  if (mapMode) {
    setMapLook(true);
    drawMapOverlay();
    return;
  }
  setMapLook(false);
  camera.position.set(...v.pos);
  camera.fov = v.fov ?? 62;
  camera.updateProjectionMatrix();
  controls.target.set(...v.target);
  camera.lookAt(...v.target);
  controls.update();
}

const mapAmbient = new THREE.AmbientLight(0x9aa6c8, 0);
scene.add(mapAmbient);
function setMapLook(on: boolean) {
  scene.fog = on ? null : fog;
  hemi.intensity = on ? 3.2 : 0.65;
  moon.intensity = on ? 2.2 : 0.35;
  mapAmbient.intensity = on ? 2.4 : 0;
  renderer.toneMappingExposure = on ? 1.5 : 1.05;
  rain.object.visible = !on;
  sky.visible = !on;
  city.traffic.visibleRadius = on ? 5000 : 450;
  city.people.visibleRadius = on ? 0 : 220;
  bloom.strength = on ? 0.35 : 0.75;
}
function applyPostToggles() {
  bloom.enabled = useBloom;
  wet.enabled = useFx && !mapMode && quality.current.ssr > 0;
  atmos.enabled = useFx && !mapMode;
  lens.enabled = useFx && !mapMode;
  lens.bloomOn = useBloom;
  finish.enabled = useFx && !mapMode;
}
/** Apply a quality tier: resolution, edge smoothing and which effects run. */
function applyQuality(t: Tier) {
  const pr = BASE_PR * t.scale;
  renderer.setPixelRatio(pr);
  renderer.setSize(W, H);
  renderPass.samples = t.samples;
  composer.setPixelRatio(pr);
  composer.setSize(W, H);
  atmos.ao = t.ao;
  wet.setSteps(Math.max(1, t.ssr));
  lens.streaks = t.streaks;
}
/** Everything that follows the weather each frame: fog, light, sky, sound. */
function updateWeather(dt: number) {
  weather.update(dt, simTime);
  const r = weather.rain;
  fog.color.copy(weatherU.uSkyHorizon.value).multiplyScalar(0.9);
  fog.density = 0.0014 + 0.0016 * r;
  (scene.background as THREE.Color).copy(weatherU.uSkyZenith.value);
  hemi.intensity = mapMode ? 3.2 : 0.62 + weather.flash * 2.2;
  moon.intensity = mapMode ? 2.2 : 0.35 * (1 - 0.6 * r) + weather.flash * 1.5;
  bloom.radius = 0.55 + 0.25 * r;            // light spreads further through heavy rain
  if (!mapMode) bloom.strength = 0.7 + 0.2 * r;
  atmos.update(dt);
  game?.audio.setRain(r);
}

// ---------------------------------------------------------------- post-processing
const post = createPost(renderer, scene, camera, shared, { width: W, height: H, pixelRatio: renderer.getPixelRatio(), samples: quality.current.samples });
const { composer, renderPass, bloom, wet, atmos, lens, finish } = post;
applyQuality(quality.current);
quality.onChange = (t) => applyQuality(t);
weather.onThunder = (delay, strength) => {
  skyDome.strike();
  setTimeout(() => game?.audio.thunder(strength), delay * 1000);
};
let useBloom = params.get('bloom') !== '0';
let useFx = params.get('fx') !== '0';

// ---------------------------------------------------------------- the Halo GT, parked/driving in each street view
const loader = new GLTFLoader();
let game: DriveGame | null = null;
/**
 * What the player is doing: the start menu, driving, watching the city tour, or flying the free
 * camera (F). Automated runs (?w=) skip the menu unless ?menu=1.
 */
type Mode = 'menu' | 'drive' | 'tour' | 'free';
const SHOW_MENU = DRIVE && (params.get('menu') === '1' || (!params.has('w') && params.get('menu') !== '0'));
let mode: Mode = !DRIVE ? 'free' : SHOW_MENU ? 'menu' : 'drive';
let tourFrom: Mode = 'menu';
let droveOnce = false;
const menu = new StartMenu();
let tour: CityTour | null = null;
const carReady = new Promise<void>((resolve) => {
  const onCar = (g: { scene: THREE.Group }) => {
    if (DRIVE) {
      game = new DriveGame(scene, camera, city.layout, city.traffic, g.scene, shadowTexture());
      game.setCar(params.has('car') ? carById(params.get('car')) : menu.car);
      tour = new CityTour(camera, city.traffic);
      (window as any).__drive = game;
      (window as any).__tour = tour;
      resolve();
      return;
    }
    const spots: [number, number, number][] = [
      [-946.8, -27, 0],             // market: kerbside, facing north (-z)
      [-147.6, -246, 0],            // spire: right-hand lane, facing north
      [588, -1348.2, -Math.PI / 2], // bridge: eastbound on the arch bridge
    ];
    const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, map: shadowTexture(), transparent: true, opacity: 0.9,
                                                    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6 });
    for (const [x, z, rot] of spots) {
      const sh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 5.4).rotateX(-Math.PI / 2), shadowMat);
      sh.position.set(x, 0.02, z);
      sh.rotation.y = rot;
      scene.add(sh);
      const c = g.scene.clone(true);
      c.position.set(x, 0, z);
      c.rotation.y = rot;
      scene.add(c);
    }
    resolve();
  };
  const fail = (e: unknown) => { console.error('car load failed', e); resolve(); };
  if (import.meta.env.VITE_INLINE_CAR === '1') {
    // single-host builds (where .glb files cannot be served): the model ships inside a script chunk
    import('../assets/cars/halo_gt.glb?inline').then((m) => {
      const b64 = (m.default as string).split(',')[1];
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      loader.parse(bin.buffer, './', onCar, fail);
    }, fail);
  } else loader.load('./cars/halo_gt.glb', onCar, undefined, fail);
});

// ---------------------------------------------------------------- map overlay (district outlines + labels)
function project(x: number, z: number) {
  const v = new THREE.Vector3(x, 0, z).project(mapCam);
  return [(v.x * 0.5 + 0.5) * W, (-v.y * 0.5 + 0.5) * H];
}
function drawMapOverlay() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.id = 'map-svg';
  svg.setAttribute('width', String(W));
  svg.setAttribute('height', String(H));
  svg.style.cssText = 'position:fixed;inset:0;pointer-events:none';
  const poly = (pts: [number, number][], color: string) => {
    const p = document.createElementNS(svgNS, 'polygon');
    p.setAttribute('points', pts.map(([x, z]) => project(x, z).join(',')).join(' '));
    p.setAttribute('fill', color + '1f');
    p.setAttribute('stroke', color);
    p.setAttribute('stroke-width', '3');
    p.setAttribute('stroke-dasharray', '10 6');
    svg.appendChild(p);
  };
  poly([[-WALL, -WALL], [-450, -WALL], [-450, 1350], [-450, QUAY], [-WALL, QUAY]], '#ff4fb8');
  poly([[-450, -WALL], [450, -WALL], [450, 1050], [-450, 1050]], '#4ff0ff');
  poly([[750, -WALL], [QUAY, -WALL], [QUAY, QUAY], [750, QUAY]], '#ffae3a');
  poly([[-450, 1050], [450, 1050], [450, QUAY], [-450, QUAY]], '#ffae3a');
  // where the three street-level pictures are taken from
  ['market', 'spire', 'bridge'].forEach((name, i) => {
    const v = VIEWS[name];
    const [px, py] = project(v.pos[0], v.pos[2]);
    const [tx, ty] = project(v.target[0], v.target[2]);
    const len = Math.hypot(tx - px, ty - py);
    const ux = (tx - px) / len, uy = (ty - py) / len;
    const g = document.createElementNS(svgNS, 'g');
    const L = 46, wdt = 22;
    g.innerHTML = `<polygon points="${px},${py} ${px + ux * L - uy * wdt},${py + uy * L + ux * wdt} ${px + ux * L + uy * wdt},${py + uy * L - ux * wdt}" fill="#ffffff40" stroke="#fff" stroke-width="1.5"/>
      <circle cx="${px}" cy="${py}" r="11" fill="#fff"/><text x="${px}" y="${py + 5}" font-size="14" font-weight="700" text-anchor="middle" font-family="system-ui" fill="#111">${i + 1}</text>`;
    svg.appendChild(g);
  });
  // scale bar: 500 m
  const [ax, ay] = project(-1450, 1540), [bx] = project(-950, 1540);
  const bar = document.createElementNS(svgNS, 'g');
  bar.innerHTML = `<rect x="${ax}" y="${ay - 4}" width="${bx - ax}" height="8" fill="#fff"/>
    <text x="${(ax + bx) / 2}" y="${ay - 12}" fill="#fff" font-size="15" text-anchor="middle" font-family="system-ui">500 m</text>
    <text x="${project(1500, -1560)[0]}" y="${project(1500, -1560)[1]}" fill="#fff" font-size="20" text-anchor="middle" font-family="system-ui">N ↑</text>`;
  svg.appendChild(bar);
  document.body.appendChild(svg);
  const label = (x: number, z: number, text: string, sub: string, color: string) => {
    const d = document.createElement('div');
    d.className = 'map-label';
    const [px, py] = project(x, z);
    d.style.left = `${px}px`;
    d.style.top = `${py}px`;
    d.style.color = color;
    d.innerHTML = `${text}<small>${sub}</small>`;
    document.body.appendChild(d);
  };
  label(-930, 260, 'LANTERN MARKET', 'old quarter · 100 m blocks · signs & lanterns', '#ff8fd4');
  label(0, -360, 'SPIRE ROW', 'towers · 150 m grid · boulevards', '#8ff6ff');
  label(1100, 700, 'HARBOR WORKS', 'docks · cranes · containers', '#ffc77a');
  label(RIVER.x, -1530, 'WATERFALL', '', '#bfefff');
  label(RIVER.x - 175, -1348, 'ARCH BRIDGE →', '', '#bfefff');
  label(RIVER.x, 200, 'RIVER', '', '#bfefff');
  label(-1140, -1545, 'CLIFF', 'and floodwall around the basin', '#aab');
  label(1560, -200, 'SEA', '', '#9cf');
  void HALF;
}

// ---------------------------------------------------------------- HUD + views UI
const hud = document.getElementById('hud')!;
const views = document.getElementById('views')!;
function applyUi() {
  const free = mode === 'free';
  hud.style.display = params.get('hud') === '0' || (params.has('w') && params.get('hud') !== '1') || !free ? 'none' : '';
  views.style.display = params.get('ui') === '0' || !free ? 'none' : '';
  game?.setVisible(mode === 'drive' && params.get('ui') !== '0');
}
/** Switch between the menu, driving, the city tour and the free camera. */
function setMode(m: Mode, resume = droveOnce) {
  if (!game && m !== 'free') return;
  const prev = mode;
  mode = m;
  menu.setVisible(m === 'menu', resume);
  controls.enabled = m === 'free';
  if (prev === 'tour' && m !== 'tour') tour?.stop();
  if (m === 'free' && game) {
    const p = game.pose;
    camera.near = 0.3; camera.fov = 62; camera.updateProjectionMatrix();
    camera.position.set(p.x - Math.sin(p.h) * 14, 7, p.z - Math.cos(p.h) * 14);
    controls.target.set(p.x, 1, p.z);
    controls.update();
  }
  if (m === 'drive') { game!.begin(!droveOnce); droveOnce = true; }
  // traffic queues patiently behind the parked car in the menu and the tour, not while driving
  city.traffic.patience = m === 'drive' ? 3 : Infinity;
  if (m === 'tour') tour?.start();
  if (m === 'menu') { camera.near = 0.3; showroomT = 0; }
  applyUi();
}
/** Behind the menu: a slow turn around the chosen car where it stands. */
let showroomT = 0;
function showroom(dt: number) {
  if (!game) return;
  showroomT += dt;
  const p = game.pose;
  const a = p.h + Math.PI + 0.75 + showroomT * 0.1;
  camera.fov = 42;
  // an oval: long along the car, narrower across it, and kept on the road (off the pavement)
  const fx = Math.sin(p.h), fz = Math.cos(p.h);
  const along = Math.cos(a - p.h) * 7.4, across = Math.sin(a - p.h) * 4.2;
  const q = { x: p.x + fx * along + fz * across, z: p.z + fz * along - fx * across };
  game.world.clampPoint(q, 0.6);
  camera.position.set(q.x, 1.25, q.z);
  camera.lookAt(p.x, -0.15, p.z);
  camera.updateProjectionMatrix();
}
menu.onCar = (c) => { game?.setCar(c); };
menu.onWeather = (w) => weather.setMode(w);
menu.onDrive = () => setMode('drive');
menu.onTour = () => { tourFrom = 'menu'; setMode('tour'); };
if (!params.has('weather')) weather.setMode(menu.weather);
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  const now = performance.now() / 1000;
  if (e.code === 'KeyF' && game) {
    if (mode === 'free') setMode('drive');
    else if (mode === 'drive') setMode('free');
  }
  if (e.code === 'KeyV' && game) {
    if (mode === 'tour') setMode(tourFrom);
    else { tourFrom = mode === 'free' ? 'drive' : mode; setMode('tour'); }
  }
  if (e.code === 'Escape' && game) {
    if (mode === 'drive') setMode('menu', true);
    else if (mode === 'tour') setMode(tourFrom);
    else if (mode === 'menu' && droveOnce) setMode('drive');
  }
  if (mode !== 'drive') return;
  if (e.code === 'KeyY') {
    const m = weather.cycleMode();
    game?.hud.say(m === 'auto' ? 'RAIN · CHANGING' : m === 'light' ? 'RAIN · LIGHT' : 'RAIN · HEAVY', now);
  }
  if (e.code === 'KeyQ') game?.hud.say(`QUALITY · ${quality.cycle()}`, now);
});
applyUi();
for (const name of ['market', 'spire', 'bridge', 'harbor', 'overview', 'map']) {
  const b = document.createElement('button');
  b.textContent = name === 'map' ? 'Map' : VIEWS[name].label;
  b.onclick = () => setView(name);
  views.appendChild(b);
}
const bt = document.createElement('button');
bt.textContent = 'Bloom on/off';
bt.onclick = () => (useBloom = !useBloom);
views.appendChild(bt);

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
let simTime = Number(params.get('t')) || 30;
let fpsAvg = 60, frameMs = 16, simMs = 0;

function frame(dt: number) {
  simTime += dt;
  shared.uTime.value = simTime;
  const t0 = performance.now();
  const camPos = mapMode ? new THREE.Vector3(0, 0, 0) : camera.position;
  city.update(dt, simTime, camPos);
  updateDrawDistance(camera.position, !mapMode);
  updateWeather(dt);
  rain.update(camera.position, quality.current.rain, dt);
  sky.position.copy(mapMode ? mapCam.position : camera.position);
  updateLens(dt);
  simMs = simMs * 0.9 + (performance.now() - t0) * 0.1;
  const cam = mapMode ? mapCam : camera;
  renderPass.camera = cam;
  renderer.info.reset();
  applyPostToggles();
  composer.render();
}

/** Speed blur: none below 70 km/h, full by 220 km/h; only while driving. */
function updateLens(dt: number) {
  lens.frameDt = dt;
  const kmh = game && mode === 'drive' ? Math.abs(game.v.speed) * 3.6 : 0;
  lens.motion = THREE.MathUtils.smoothstep(kmh, 70, 220);
  lens.car = game && mode === 'drive' ? game.car.root : null;
}

let perfT = 0;
function updatePerf(realDt: number) {
  quality.update(realDt);
  perfT -= realDt;
  if (!game || perfT > 0) return;
  perfT = 0.25;
  const m = weather.mode === 'auto' ? '' : ` ${weather.mode}`;
  game.hud.perf.textContent = `${Math.round(quality.fps)} FPS · ${quality.label}\nRAIN ${Math.round(weather.rain * 100)}%${m}`;
  game.hud.perf.style.display = params.has('w') && params.get('perf') !== '1' ? 'none' : '';
}

function updateHud() {
  const info = renderer.info.render;
  const s = city.stats;
  hud.textContent =
    `FPS ${fpsAvg.toFixed(0)}  (${frameMs.toFixed(1)} ms)\n` +
    `draw calls ${info.calls}   triangles ${(info.triangles / 1000).toFixed(0)}k\n` +
    `sim ${simMs.toFixed(2)} ms   cars ${city.traffic.visible}/${s.cars}   people ${city.people.visible}/${s.people}\n` +
    `buildings ${s.buildings}   signs ${s.signs}   lamps ${s.lamps}   trees ${s.trees}`;
}

/** Everything that moves before the city updates and draws: the car, menu camera, tour, sound. */
const fwd = new THREE.Vector3();
function step(dt: number) {
  if (game) {
    if (mode === 'drive') game.update(dt, simTime + dt);
    else {
      game.idle(dt);
      if (mode === 'menu') showroom(dt);
      else if (mode === 'tour') tour?.update(dt);
    }
    camera.getWorldDirection(fwd);
    const h = Math.hypot(fwd.x, fwd.z) || 1;
    game.audio.updateWorld(camera.position.x, camera.position.z, fwd.x / h, fwd.z / h, city.traffic.cars, dt);
  }
  if (mode === 'free' && !mapMode) controls.update();
}

let last = performance.now();
function loop() {
  const now = performance.now();
  const realDt = (now - last) / 1000;
  const dt = Math.min(0.1, realDt);
  frameMs = frameMs * 0.92 + (now - last) * 0.08;
  fpsAvg = 1000 / frameMs;
  last = now;
  step(dt);
  frame(dt);
  updatePerf(realDt);
  updateHud();
  requestAnimationFrame(loop);
}

/** Benchmark hook for automated runs: renders n frames back to back and waits for the GPU each time. */
(window as any).__bench = (n = 60, dt = 1 / 60) => {
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  const times: number[] = [];
  let calls = 0, tris = 0, sim = 0, cpu = 0;
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    simTime += dt;
    shared.uTime.value = simTime;
    const s0 = performance.now();
    city.update(dt, simTime, mapMode ? new THREE.Vector3() : camera.position);
    updateDrawDistance(camera.position, !mapMode);
    updateWeather(dt);
    rain.update(camera.position, quality.current.rain, dt);
    sky.position.copy(camera.position);
    updateLens(dt);
    sim += performance.now() - s0;
    renderPass.camera = mapMode ? mapCam : camera;
    renderer.info.reset();
    applyPostToggles();
    composer.render();
    cpu += performance.now() - t0;          // JS + WebGL command submission, before waiting for the GPU
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);   // forces the GPU to finish the frame
    times.push(performance.now() - t0);
    calls = renderer.info.render.calls;
    tris = renderer.info.render.triangles;
  }
  times.sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / n;
  return { fps: 1000 / avg, avgMs: avg, medianMs: times[Math.floor(n / 2)], worstMs: times[n - 1], simMs: sim / n, cpuMs: cpu / n, calls, tris };
};
/** Real-time benchmark: runs the normal animation loop for `seconds` and counts presented frames. */
(window as any).__rafBench = (seconds = 6) => new Promise((resolve) => {
  let frames = 0;
  const t0 = performance.now();
  let prev = t0;
  const tick = () => {
    const now = performance.now();
    frame(Math.min(0.1, (now - prev) / 1000));
    prev = now;
    frames++;
    if (now - t0 < seconds * 1000) requestAnimationFrame(tick);
    else resolve({ fps: frames / ((now - t0) / 1000), frames, calls: renderer.info.render.calls, tris: renderer.info.render.triangles });
  };
  requestAnimationFrame(tick);
});
(window as any).__setView = setView;
(window as any).__dbg = { scene, camera, THREE };
(window as any).__pick = (sx: number, sy: number) => {
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2(sx, sy), camera);
  return rc.intersectObjects(scene.children, true).slice(0, 4).map((h) => `${h.object.name || h.object.type}#${h.instanceId ?? ''} d=${h.distance.toFixed(1)} p=${h.point.toArray().map((v) => v.toFixed(1))}`);
};
(window as any).__setBloom = (on: boolean) => (useBloom = on);
(window as any).__setFx = (on: boolean) => (useFx = on);
(window as any).__weather = weather;
(window as any).__quality = quality;
(window as any).__post = post;
(window as any).__ssrDebug = (m: number) => post.wet.setDebug(m);
(window as any).__warm = (seconds = 30) => {
  // run the simulation forward so traffic spreads out and queues at lights
  for (let i = 0; i < seconds * 10; i++) {
    simTime += 0.1;
    city.update(0.1, simTime, camera.position);
  }
};

if (params.get('cam')) {
  const c = params.get('cam')!.split(',').map(Number);
  VIEWS.custom = { label: 'custom', pos: [c[0], c[1], c[2]], target: [c[3], c[4], c[5]], fov: c[6] || 62 };
}
setView(params.get('cam') ? 'custom' : params.get('view') ?? 'market');
if (DRIVE) controls.enabled = false;
document.getElementById('loading')!.remove();
carReady.then(() => {
  if (game) {
    setMode(mode);
    if (mode !== 'menu') game.update(0, simTime);
    else showroom(0);
  }
  (window as any).__ready = true;
});
/** Automated runs: drive for some seconds without drawing, then pose the cameras for one frame. */
(window as any).__driveFrame = (dt = 1 / 60) => { if (game) { game.update(dt, simTime); simTime += dt; } };
/**
 * Automated play: n whole frames of the game (car or menu or tour, the city's traffic and people,
 * weather, sound) at a fixed dt, without drawing; then one drawn frame if draw is set. Real key
 * presses from the test reach the game as usual.
 */
(window as any).__tick = (n = 1, dt = 1 / 60, draw = false) => {
  for (let i = 0; i < n; i++) {
    step(dt);
    const last = draw && i === n - 1;
    if (last) frame(dt);
    else {
      simTime += dt;
      shared.uTime.value = simTime;
      city.update(dt, simTime, camera.position);
      updateWeather(dt);
      rain.update(camera.position, quality.current.rain, dt);
    }
  }
  return { mode, t: simTime };
};
(window as any).__mode = () => mode;
if (params.get('loop') !== '0') loop();
else frame(1 / 60);

window.addEventListener('resize', () => {
  if (params.has('w')) return;
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
});
