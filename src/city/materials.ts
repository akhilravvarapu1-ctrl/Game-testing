import * as THREE from 'three';

/** Uniforms shared by every procedural material (time, global window brightness). */
export const shared = {
  uTime: { value: 0 },
  uWinGain: { value: 1 },
};

export interface FacadeOpts {
  color: number;
  rough?: number;
  metal?: number;
  /** window cell size in metres (along wall, vertical) */
  cell: [number, number];
  /** frame fraction of the cell (horizontal, vertical) */
  frame: [number, number];
  lit: number;            // fraction of lit windows
  colA: number;           // two window light colours to mix between
  colB: number;
  strength: number;
  glass?: number;         // colour of unlit window glass
  y0?: number;            // windows start at this world height
  vertexColors?: boolean;
}

const HASH = /* glsl */ `
float fHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
`;

/**
 * Building facade: lit windows are computed in the shader from world position, so the
 * same piece can be stretched to any size and the windows stay a real-world size.
 */
export function facadeMaterial(o: FacadeOpts): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color: o.color,
    roughness: o.rough ?? 0.7,
    metalness: o.metal ?? 0.0,
    vertexColors: o.vertexColors ?? false,
  });
  const u = {
    uCell: { value: new THREE.Vector2(...o.cell) },
    uFrame: { value: new THREE.Vector2(...o.frame) },
    uLit: { value: o.lit },
    uColA: { value: new THREE.Color(o.colA) },
    uColB: { value: new THREE.Color(o.colB) },
    uStrength: { value: o.strength },
    uGlass: { value: new THREE.Color(o.glass ?? 0x05070c) },
    uY0: { value: o.y0 ?? 0 },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, shared);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFWPos; varying vec3 vFWNrm; flat out float vSeed;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 fwp = vec4(transformed, 1.0);
        vec3 fwn = objectNormal;
        #ifdef USE_INSTANCING
          fwp = instanceMatrix * fwp;
          fwn = mat3(instanceMatrix) * fwn;
          vSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #else
          vSeed = 0.37;
        #endif
        vFWPos = (modelMatrix * fwp).xyz;
        vFWNrm = fwn;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vFWPos; varying vec3 vFWNrm; flat in float vSeed;
        uniform vec2 uCell; uniform vec2 uFrame; uniform float uLit; uniform vec3 uColA; uniform vec3 uColB;
        uniform float uStrength; uniform vec3 uGlass; uniform float uY0; uniform float uWinGain;
        ${HASH}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 fn = normalize(vFWNrm);
        float fWall = step(abs(fn.y), 0.35);
        float fH = abs(fn.x) > abs(fn.z) ? vFWPos.z : vFWPos.x;
        vec2 fCell = vec2(fH / uCell.x, (vFWPos.y - uY0) / uCell.y);
        vec2 fId = floor(fCell);
        vec2 ff = fract(fCell);
        float fWin = step(uFrame.x, ff.x) * step(ff.x, 1.0 - uFrame.x) * step(uFrame.y, ff.y) * step(ff.y, 1.0 - uFrame.y);
        fWin *= fWall * step(0.0, fCell.y);
        vec3 fAx = abs(fn);
        float fSide = fAx.x > fAx.z ? (fn.x > 0.0 ? 1.0 : 2.0) : (fn.z > 0.0 ? 3.0 : 4.0);
        float fR = fHash(fId + vec2(vSeed * 97.0 + fSide * 13.0, vSeed * 31.0));
        float fFloor = fHash(vec2(fId.y, vSeed * 53.0 + fSide));
        float fLit = step(1.0 - uLit * (0.55 + 0.9 * fFloor), fR);
        float fV = fHash(fId * 1.7 + vSeed);
        vec3 fCol = mix(uColA, uColB, fHash(fId.yx + vSeed * 7.0)) * (0.25 + 0.75 * fV * fV);
        fCol = mix(fCol, vec3(0.25, 0.45, 1.0) * 0.6, step(0.93, fHash(fId.yx * 3.1 + vSeed)));
        float fMull = step(2.5, uCell.x) * (1.0 - step(0.018, abs(ff.x - 0.5)));
        float fBlind = step(0.8, fHash(fId * 2.3 + vSeed * 5.0)) * step(0.5, fract(ff.y * 16.0));
        fCol *= (0.6 + 0.7 * smoothstep(uFrame.y, 1.0 - uFrame.y, ff.y)) * (1.0 - fMull) * (1.0 - 0.35 * fBlind);
        vec3 fBase = diffuseColor.rgb;
        diffuseColor.rgb = mix(diffuseColor.rgb, uGlass, fWin);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.08, fWin);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += fWin * fLit * fCol * uStrength * uWinGain;
        // street lamps and shop light washing the lower floors (cheap fake bounce light)
        totalEmissiveRadiance += fWall * (1.0 - fWin) * fBase * vec3(1.0, 0.7, 0.45) * 0.42 * exp(-max(vFWPos.y, 0.0) / 6.5);`);
  };
  m.customProgramCacheKey = () => `facade-${o.cell.join()}-${o.frame.join()}-${o.vertexColors ? 1 : 0}`;
  return m;
}

/** Wet asphalt: dark, glossy, with puddle-like roughness variation from world-space noise. */
export function asphaltMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x15161b, roughness: 0.3, metalness: 0.0, vertexColors: true });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvAWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vAWPos;
        float aN(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          float a=fract(sin(dot(i,vec2(127.1,311.7)))*43758.5), b=fract(sin(dot(i+vec2(1,0),vec2(127.1,311.7)))*43758.5),
                c=fract(sin(dot(i+vec2(0,1),vec2(127.1,311.7)))*43758.5), d=fract(sin(dot(i+vec2(1,1),vec2(127.1,311.7)))*43758.5);
          return mix(mix(a,b,f.x),mix(c,d,f.x),f.y); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float puddle = aN(vAWPos.xz * 0.09) * 0.65 + aN(vAWPos.xz * 0.37) * 0.35;
        roughnessFactor = mix(0.05, 0.55, smoothstep(0.38, 0.68, puddle));
        diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.38, 0.68, puddle));`);
  };
  m.customProgramCacheKey = () => 'asphalt';
  return m;
}

export function std(color: number, rough = 0.7, metal = 0, extra: THREE.MeshStandardMaterialParameters = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
}

/** Unlit glowing colour (neon, lamps, screens). Values above 1 bloom. */
export function glow(color: number | THREE.Color, intensity = 1, extra: THREE.MeshBasicMaterialParameters = {}) {
  const c = new THREE.Color(color).multiplyScalar(intensity);
  return new THREE.MeshBasicMaterial({ color: c, toneMapped: false, ...extra });
}

/** Soft round light pool texture (drawn on a canvas, no image files). */
export function radialTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Lit shop window: mullions, a transom light band, shelves with goods and a darker counter,
 * all drawn in the shader in metres, so every shop front of any width looks different.
 */
export function shopfrontMaterial(intensity = 1.0): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(intensity), toneMapped: false });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vShop; flat out float vShopSeed;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
          vShop = vec2(transformed.x * length(instanceMatrix[0].xyz), transformed.y);
          vShopSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #else
          vShop = transformed.xy; vShopSeed = 0.5;
        #endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vShop; flat in float vShopSeed;
        float sH(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float bay = 1.6 + 0.6 * vShopSeed;
        float u = vShop.x / bay;
        float mull = step(0.94, abs(fract(u) - 0.5) * 2.0);
        float v = vShop.y;
        float transom = step(2.55, v) * step(v, 2.68);
        float band = step(2.68, v);
        float shelfRow = floor((v - 0.95) / 0.45);
        float shelf = step(0.95, v) * step(v, 2.4) * step(fract((v - 0.95) / 0.45), 0.09);
        float goods = step(0.95, v) * step(v, 2.4) * sH(vec2(floor(vShop.x / 0.22), shelfRow) + vShopSeed * 31.0);
        vec3 c = vec3(0.62) + 0.38 * smoothstep(0.3, 2.6, v);
        c *= mix(1.0, 0.55 + 0.6 * goods, 0.75);
        c = mix(c, c * vec3(0.9, 0.6, 0.8) * goods * 1.3, step(0.82, goods) * 0.6);   // some bright packaging
        c *= 1.0 - 0.65 * step(v, 0.9);                                                 // counter / low wall
        c = mix(c, vec3(1.15), band * 0.6);
        c *= (1.0 - 0.85 * max(mull, max(transom, shelf)));
        diffuseColor.rgb *= c;`);
  };
  m.customProgramCacheKey = () => 'shopfront';
  return m;
}
