import * as THREE from 'three';
import { Rng } from '../util/rng';
import { Piece } from '../util/instancing';
import { shared } from './materials';
import { Frontage } from './buildings';

/** Made-up business names (no real brands). */
export const SHOP_NAMES = [
  'MOONFISH NOODLES', 'VOLT ARCADE', 'LUCKY COMET', 'PIXEL DUMPLING', 'NIGHT ORCHID', 'KIRO TEA HOUSE',
  'STATIC RAMEN', 'VELVET CIRCUIT', 'HOTEL NEBULA', 'CYAN KOI SUSHI', 'BAO BAO 24H', 'GLIMMER OPTICS',
  'RAIN HALL KARAOKE', 'PAPER LANTERN INN', 'NEON TIGER GYM', 'OZUMI ELECTRONICS', 'LITTLE MARS DINER',
  'DRIFT GARAGE', 'JADE LADDER PHARMACY', 'ECHO VINYL', 'SATURN LAUNDRY', 'CLOUD 8 HOSTEL', 'MIDNIGHT MANGO',
  'STARLING REPAIR', 'TAKO TAKO', 'GHOST SIGNAL CAFE', 'KESTREL MOTORS', 'ORBIT NOODLE BAR', 'ROSEWIRE TATTOO',
  'MOCHI MOON', 'HALFWAY PHO', 'BYTE BAZAAR', 'POLAR SCOOP', 'COPPER FOX PUB', 'TIDEWAVE HOTEL', 'LOTUS & LIME',
  'SUNDOWN SNACKS', 'HEXA BOOKS', 'RED KITE BBQ', 'BLUE HOUR BAR', 'NOVA PAWN', 'QUICKSILVER CELL',
  'SPARROW CINEMA', 'GOLDEN CARP', 'AFTERGLOW CLUB', 'HALO MOTORS', 'PULSE FITNESS', 'OYSTER LANE',
  'MOMO CURRY HUT', 'FIZZ & FLARE', 'KUMODEN AUDIO', 'SHIRO WASH', 'BLOOM FLOWERS', 'IRON ROOSTER',
  'DOCK 9 SEAFOOD', 'CARGO COFFEE', 'HARBOR LIGHT INN', 'WET MATCH BAR', 'TOFU TEMPLE', 'GRID RUNNER VR',
  'LANTERN LANE', 'ZEPHYR SPA', 'CHROME CHERRY', 'SLOW TIDE TEA',
];
const BLADE_WORDS = [
  'RAMEN', 'HOTEL', 'BAR', 'NOODLE', 'KARAOKE', 'PHO', 'SUSHI', 'TEA', 'CAFE', 'GAMES', 'OPEN', '24H',
  'CLUB', 'BAO', 'DRINKS', 'MOMO', 'LIVE', 'DINER', 'BOOKS', 'TATTOO', 'PAWN', 'DANCE', 'ARCADE', 'RADIO',
  'REPAIR', 'FISH', 'BEER', 'SNACK', 'JAZZ', 'NOODLE', 'INN', 'LUCKY',
];
const BILLBOARD_TEXT = [
  'ZENITH TOWERS', 'RIDE THE RAIN', 'PRISM BANK', 'STAY LIT', 'KUMODEN AUDIO', 'NOVA AIRWAYS', 'HALO GT', 'NIGHT SHIFT FM',
];
const NEON = ['#ff3fa4', '#3ff2ff', '#ffb43f', '#9d7bff', '#6dff8a', '#ff5a3f', '#fff27a', '#ffffff'];

const ATLAS = 2048;

function fitFont(g: CanvasRenderingContext2D, text: string, family: string, maxW: number, start: number) {
  let size = start;
  do {
    g.font = `bold ${size}px ${family}`;
    if (g.measureText(text).width <= maxW) break;
    size -= 2;
  } while (size > 10);
  return size;
}

function neonText(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  g.fillStyle = color;
  g.shadowColor = color;
  for (const blur of [26, 12, 4]) {
    g.shadowBlur = blur;
    g.fillText(text, x, y);
  }
  g.shadowBlur = 0;
  g.fillStyle = '#ffffff';
  g.globalAlpha = 0.55;
  g.fillText(text, x, y);
  g.globalAlpha = 1;
}

/** Horizontal sign atlas: 4 x 16 cells of 512 x 128; row-major cell index. */
function horizontalAtlas(rng: Rng) {
  const c = document.createElement('canvas');
  c.width = c.height = ATLAS;
  const g = c.getContext('2d')!;
  const fams = ['sans-serif', 'serif', 'monospace'];
  const texts = [...SHOP_NAMES];
  for (let i = 0; i < 64; i++) {
    const cx = (i % 4) * 512, cy = Math.floor(i / 4) * 128;
    const col = rng.pick(NEON);
    const style = rng.int(0, 2);
    g.save();
    g.translate(cx, cy);
    g.fillStyle = style === 0 ? '#0b0710' : style === 1 ? '#140a1c' : col + '33';
    g.fillRect(0, 0, 512, 128);
    if (style === 2) { g.fillStyle = '#0a0a10cc'; g.fillRect(6, 6, 500, 116); }
    // neon frame
    g.strokeStyle = rng.pick(NEON);
    g.lineWidth = 5;
    g.shadowColor = g.strokeStyle as string;
    g.shadowBlur = 14;
    g.strokeRect(10, 10, 492, 108);
    g.shadowBlur = 0;
    const text = texts[i % texts.length];
    const fam = rng.pick(fams);
    fitFont(g, text, fam, 450, 74);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    neonText(g, text, 256, 68, col);
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Vertical blade atlas: 16 x 4 cells of 128 x 512, letters stacked top to bottom. */
function verticalAtlas(rng: Rng) {
  const c = document.createElement('canvas');
  c.width = c.height = ATLAS;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 64; i++) {
    const cx = (i % 16) * 128, cy = Math.floor(i / 16) * 512;
    const word = BLADE_WORDS[i % BLADE_WORDS.length];
    const col = rng.pick(NEON);
    g.save();
    g.translate(cx, cy);
    g.fillStyle = rng.chance(0.5) ? '#0c0710' : '#1a0612';
    g.fillRect(0, 0, 128, 512);
    g.strokeStyle = rng.pick(NEON);
    g.lineWidth = 5;
    g.shadowColor = g.strokeStyle as string;
    g.shadowBlur = 12;
    g.strokeRect(8, 8, 112, 496);
    const n = word.length;
    const step = Math.min(84, 470 / n);
    g.font = `bold ${Math.floor(step * 0.92)}px sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let k = 0; k < n; k++) neonText(g, word[k], 64, 256 + (k - (n - 1) / 2) * step, col);
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Big screen atlas for Spire Row billboards: 2 x 8 cells of 1024 x 256, gradient backgrounds. */
function billboardAtlas(rng: Rng) {
  const c = document.createElement('canvas');
  c.width = c.height = ATLAS;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 16; i++) {
    const cx = (i % 2) * 1024, cy = Math.floor(i / 2) * 256;
    const a = rng.pick(NEON), b = rng.pick(NEON);
    g.save();
    g.translate(cx, cy);
    const grd = g.createLinearGradient(0, 0, 1024, 256);
    grd.addColorStop(0, a + '66');
    grd.addColorStop(1, b + '22');
    g.fillStyle = '#05050a';
    g.fillRect(0, 0, 1024, 256);
    g.fillStyle = grd;
    g.fillRect(0, 0, 1024, 256);
    // scanline stripes like an LED screen
    g.fillStyle = 'rgba(0,0,0,0.25)';
    for (let y = 0; y < 256; y += 6) g.fillRect(0, y, 1024, 2);
    const text = BILLBOARD_TEXT[i % BILLBOARD_TEXT.length];
    fitFont(g, text, 'sans-serif', 900, 150);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    neonText(g, text, 512, 132, '#ffffff');
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Sign material: picks its atlas cell per instance; back faces mirror so text reads correctly. */
function signMaterial(map: THREE.Texture, gain: number, doubleSided: boolean) {
  const m = new THREE.MeshBasicMaterial({ map, toneMapped: false, side: doubleSided ? THREE.DoubleSide : THREE.FrontSide });
  m.color.setScalar(gain);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aCell; flat out vec4 vCell; varying vec2 vUv0;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvCell = aCell; vUv0 = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nflat in vec4 vCell; varying vec2 vUv0; uniform float uTime;')
      .replace('#include <map_fragment>', `
        vec2 suv = vec2(gl_FrontFacing ? vUv0.x : 1.0 - vUv0.x, vUv0.y) * vCell.zw + vCell.xy;
        vec4 sampledDiffuseColor = texture2D(map, suv);
        diffuseColor *= sampledDiffuseColor;
        // a few signs flicker like failing neon tubes
        float fh = fract(sin(dot(vCell.xy * 91.7 + floor(vCell.xy * 7.0), vec2(12.9898, 78.233))) * 43758.5453);
        float fl = step(0.93, fh) * step(0.6, fract(sin(floor(uTime * 9.0) * 13.1 + fh * 40.0) * 4375.5));
        diffuseColor.rgb *= 1.0 - 0.8 * fl;`);
  };
  m.customProgramCacheKey = () => `sign-${doubleSided}`;
  return m;
}

export function buildSigns(fronts: Frontage[], rng: Rng, parent: THREE.Object3D) {
  const plane = new THREE.PlaneGeometry(1, 1);
  const hAtlas = horizontalAtlas(rng.fork(1));
  const vAtlas = verticalAtlas(rng.fork(2));
  const bAtlas = billboardAtlas(rng.fork(3));
  const attr = { name: 'aCell', size: 4 };
  const shop = new Piece('signs', [{ geometry: plane, material: signMaterial(hAtlas, 1.7, false) }], attr);
  const blade = new Piece('blade signs', [{ geometry: plane, material: signMaterial(vAtlas, 1.8, true) }], attr);
  const bill = new Piece('billboards', [{ geometry: plane, material: signMaterial(bAtlas, 1.5, false) }], attr);
  // sign boxes (the dark housing behind each sign)
  for (const p of [shop, blade]) { p.chunk = 250; p.drawDistance = 700; }
  const housing = new Piece('sign housings', [{ geometry: new THREE.BoxGeometry(1, 1, 1), material: new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.6 }) }]);

  for (const f of fronts) {
    const rot = Math.atan2(f.nx, f.nz);
    if (f.kind === 'shop') {
      const i = rng.int(0, 63);
      const w = Math.min(f.width * 0.82, 9);
      const h = w / 4;
      const x = f.x + f.nx * 0.28, z = f.z + f.nz * 0.28;
      shop.place(x, f.y, z, rot, w, h, 1, [], [(i % 4) / 4, 1 - (Math.floor(i / 4) + 1) / 16, 1 / 4, 1 / 16]);
      housing.place(f.x + f.nx * 0.12, f.y, f.z + f.nz * 0.12, rot, w + 0.2, h + 0.2, 0.25);
    } else if (f.kind === 'blade') {
      const i = rng.int(0, 63);
      const h = 5.2, w = 1.3;
      const x = f.x + f.nx * (w / 2 + 0.25), z = f.z + f.nz * (w / 2 + 0.25);
      // one glowing panel on each face of the housing, each reading the right way round
      const cell = [(i % 16) / 16, 1 - (Math.floor(i / 16) + 1) / 4, 1 / 16, 1 / 4];
      for (const sd of [1, -1]) {
        const a = rot + sd * Math.PI / 2;
        blade.place(x + Math.sin(a) * 0.075, f.y, z + Math.cos(a) * 0.075, a, w, h, 1, [], cell);
      }
      housing.place(x, f.y, z, rot + Math.PI / 2, w + 0.15, h + 0.15, 0.12);
      housing.place(f.x + f.nx * 0.12, f.y + h / 2 - 0.4, f.z + f.nz * 0.12, rot, 0.12, 0.12, 0.5);
    } else {
      const i = rng.int(0, 15);
      const w = f.width, h = w / 4;
      bill.place(f.x + f.nx * 0.45, f.y, f.z + f.nz * 0.45, rot, w, h, 1, [], [(i % 2) / 2, 1 - (Math.floor(i / 2) + 1) / 8, 1 / 2, 1 / 8]);
      housing.place(f.x + f.nx * 0.2, f.y, f.z + f.nz * 0.2, rot, w + 0.6, h + 0.6, 0.4);
    }
  }
  for (const p of [shop, blade, bill, housing]) p.build(parent);
  return { count: shop.count + blade.count / 2 + bill.count, atlases: [hAtlas, vAtlas, bAtlas] };
}
