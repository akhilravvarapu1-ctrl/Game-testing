import * as THREE from 'three';
import { BEVEL_DECL, BEVEL_VERT, INTERIOR_GLSL } from './interior';

/** Uniforms shared by every procedural material (time, global window brightness). */
export const shared = {
  uTime: { value: 0 },
  uWinGain: { value: 1 },
};

/**
 * The city's environment map. Materials that need a weaker reflection than the scene-wide level take it
 * directly as their own envMap: three.js ignores a material's envMapIntensity when it only inherits
 * scene.environment.
 */
export const envRef: { tex: THREE.Texture | null } = { tex: null };
const ownEnvMats: THREE.MeshStandardMaterial[] = [];

/** Give a material its own (weaker or stronger) copy of the environment map, now or once it exists. */
export function useOwnEnv<T extends THREE.MeshStandardMaterial>(m: T, intensity: number): T {
  m.envMapIntensity = intensity;
  m.envMap = envRef.tex;
  if (!envRef.tex) ownEnvMats.push(m);
  return m;
}

/** Set the city's environment map; materials made before it existed pick it up here. */
export function setEnvironment(tex: THREE.Texture | null) {
  envRef.tex = tex;
  for (const m of ownEnvMats) { m.envMap = tex; m.needsUpdate = true; }
  ownEnvMats.length = 0;
}

/** Let a standard material round building edges (geometry from GeoBuilder.roundedBox). */
export function bevelled<T extends THREE.Material>(m: T): T {
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${BEVEL_DECL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${BEVEL_VERT}`);
  };
  m.customProgramCacheKey = () => 'bevelled';
  return m;
}

export interface FacadeOpts {
  color: number;
  rough?: number;
  metal?: number;
  /** window cell size in metres (along wall, floor height) */
  cell: [number, number];
  /** frame fraction of the cell (horizontal, vertical) */
  frame: [number, number];
  lit: number;            // fraction of lit windows
  colA: number;           // two room light colours to mix between
  colB: number;
  strength: number;
  glass?: number;         // colour of window glass
  y0?: number;            // windows start this high above the piece's base (m)
  vertexColors?: boolean;
  /** local z range of the piece's box (pieces with their front at z=0 use [-1, 0]) */
  zr?: [number, number];
  /** wall top in metres = instance y-scale × topMul (pieces built in metres use their height here) */
  topMul?: number;
  margin?: number;        // blank wall kept at each corner (m)
  topMargin?: number;     // blank wall under the roof line (m)
  recess?: number;        // how deep the glass sits behind the wall face (m)
  doors?: boolean;        // street doors on the ground floor
  bands?: boolean;        // floor slab lines and window sills
  room?: number;          // what is behind the windows: 0 home, 1 open-plan office, 2 shop or lobby, 3 warehouse
  glassT?: number;        // how much light the glass lets through (tinted tower glass lets through less)
  reflK?: number;         // strength of the glass reflection
}

const HASH = /* glsl */ `
float fHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float fNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(fHash(i), fHash(i + vec2(1, 0)), f.x), mix(fHash(i + vec2(0, 1)), fHash(i + vec2(1, 1)), f.x), f.y); }
`;

/**
 * Building facade, all in the shader so one piece can be stretched to any size:
 *  - windows are laid out per wall in real metres, evenly spaced with blank corners, never cut by an edge;
 *  - the glass sits in a recess, and behind it is a room (interior mapping): ceiling light, walls,
 *    floor, furniture, curtains or blinds, so windows show depth that shifts with the camera;
 *  - the wall has material noise, rain grime, slab lines and sills, softly worn edges,
 *    a wet dark line at the pavement and uneven light from the street lamps.
 */
export function facadeMaterial(o: FacadeOpts): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color: o.color,
    roughness: o.rough ?? 0.7,
    metalness: o.metal ?? 0.0,
    vertexColors: o.vertexColors ?? false,
  });
  useOwnEnv(m, 0.12);
  const u = {
    uCell: { value: new THREE.Vector2(...o.cell) },
    uFrame: { value: new THREE.Vector2(...o.frame) },
    uLit: { value: o.lit },
    uColA: { value: new THREE.Color(o.colA) },
    uColB: { value: new THREE.Color(o.colB) },
    uStrength: { value: o.strength },
    uGlass: { value: new THREE.Color(o.glass ?? 0x05070c) },
    uY0: { value: o.y0 ?? 0 },
    uZR: { value: new THREE.Vector2(...(o.zr ?? [-0.5, 0.5])) },
    uTopMul: { value: o.topMul ?? 1 },
    uMargin: { value: o.margin ?? 0.6 },
    uTopMargin: { value: o.topMargin ?? 1.0 },
    uRecess: { value: o.recess ?? 0.15 },
    uDoors: { value: o.doors ? 1 : 0 },
    uBands: { value: o.bands ? 1 : 0 },
    uRoom: { value: o.room ?? 0 },
    uGlassT: { value: o.glassT ?? 0.85 },
    uReflK: { value: o.reflK ?? 1.0 },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, shared);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vFWPos; varying vec3 vFWNrm; varying vec3 vLP;
        flat out float vSeed; flat out vec3 vLN; flat out vec3 vScale; flat out vec3 vTW;
        ${BEVEL_DECL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${BEVEL_VERT}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 fwp = vec4(transformed, 1.0);
        vec3 fwn = objectNormal;
        vec3 sc = vec3(1.0);
        vec3 tl = vec3(objectNormal.z, 0.0, -objectNormal.x);
        vec3 tw = tl;
        #ifdef USE_INSTANCING
          fwp = instanceMatrix * fwp;
          fwn = mat3(instanceMatrix) * fwn;
          tw = mat3(instanceMatrix) * tl;
          sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #else
          vSeed = 0.37;
        #endif
        vFWPos = (modelMatrix * fwp).xyz;
        vFWNrm = fwn;
        vLP = transformed * sc;
        vLN = objectNormal;
        vScale = sc;
        vTW = mat3(modelMatrix) * tw / max(length(tw), 1e-5);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vFWPos; varying vec3 vFWNrm; varying vec3 vLP;
        flat in float vSeed; flat in vec3 vLN; flat in vec3 vScale; flat in vec3 vTW;
        uniform vec2 uCell; uniform vec2 uFrame; uniform float uLit; uniform vec3 uColA; uniform vec3 uColB;
        uniform float uStrength; uniform vec3 uGlass; uniform float uY0; uniform float uWinGain; uniform float uTime;
        uniform vec2 uZR; uniform float uTopMul; uniform float uMargin; uniform float uTopMargin; uniform float uRecess;
        uniform float uDoors; uniform float uBands; uniform float uRoom; uniform float uGlassT; uniform float uReflK;
        ${HASH}
        ${INTERIOR_GLSL}
        // window grid of one wall: returns 1 inside a glazed opening; id = (column, floor), f = position in the cell
        float fWinAt(vec2 q, float wallW, float top, out vec2 id, out vec2 f, out float cw, out float n) {
          float usable = wallW - 2.0 * uMargin;
          n = max(floor(usable / uCell.x + 0.25), 1.0);
          cw = usable / n;
          float floors = floor((top - uTopMargin - uY0) / uCell.y);
          vec2 c = vec2((q.x - uMargin) / cw, (q.y - uY0) / uCell.y);
          id = floor(c);
          f = c - id;
          float inside = step(0.0, c.x) * step(c.x, n) * step(0.0, c.y) * step(c.y, floors)
                       * step(uCell.x * 0.7 + 2.0 * uMargin, wallW);
          float open = step(uFrame.x, f.x) * step(f.x, 1.0 - uFrame.x) * step(uFrame.y, f.y) * step(f.y, 1.0 - uFrame.y * 0.55);
          return inside * open;
        }
`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 fNw = normalize(vFWNrm);
        float fWall = step(abs(vLN.y), 0.35);
        float fAxis = step(0.995, max(abs(vLN.x), abs(vLN.z)));       // flat wall, not a rounded corner
        // wall-local coordinates in metres: u along the wall from its left corner, h above the piece base
        vec3 ftl = vec3(vLN.z, 0.0, -vLN.x);
        float fAlong = dot(vLP.xz, ftl.xz);
        float fZ0 = uZR.x * vScale.z, fZ1 = uZR.y * vScale.z, fX1 = 0.5 * vScale.x;
        float fAMin = abs(ftl.x) > 0.5 ? -fX1 : (ftl.z > 0.0 ? fZ0 : -fZ1);
        float fAMax = abs(ftl.x) > 0.5 ? fX1 : (ftl.z > 0.0 ? fZ1 : -fZ0);
        float fWallW = fAMax - fAMin;
        float fU = fAlong - fAMin;
        float fHgt = vLP.y;
        float fTop = vScale.y * uTopMul;
        float fSide = abs(vLN.x) > abs(vLN.z) ? (vLN.x > 0.0 ? 1.0 : 2.0) : (vLN.z > 0.0 ? 3.0 : 4.0);
        float fSeed = vSeed * 91.0 + fSide * 13.7;

        // view ray in the wall's frame: (along, up, into the wall)
        vec3 fV = normalize(vFWPos - cameraPosition);
        vec3 fD = normalize(vec3(dot(fV, vTW), fV.y, max(-dot(fV, fNw), 0.04)));
        float fDist = length(vFWPos - cameraPosition);

        vec2 fId, fF, fIdI, fFI; float fCw, fN, fCwI, fNI;
        float fOuter = fWall * fAxis * fWinAt(vec2(fU, fHgt), fWallW, fTop, fId, fF, fCw, fN);
        vec2 fSh = fD.xy * (uRecess / fD.z);
        float fInner = fWall * fAxis * fWinAt(vec2(fU, fHgt) + fSh, fWallW, fTop, fIdI, fFI, fCwI, fNI);
        float fGlass = fOuter * fInner;
        float fReveal = fOuter * (1.0 - fInner);

        // street door on the ground floor of some buildings
        float fDoorCol = floor(fHash(vec2(vSeed * 33.0, fSide)) * fN);
        float fDoor = uDoors * fWall * step(abs(fId.x - fDoorCol), 0.0) * step(abs(fId.y), 0.0)
                    * step(0.3, fF.x) * step(fF.x, 0.7) * step(fF.y, 0.8) * step(0.0, fHgt) * step(fHgt, uCell.y);
        fGlass *= 1.0 - fDoor; fReveal *= 1.0 - fDoor;

        // which rooms are lit, and with what light (offices light whole zones of a floor)
        vec2 fRid = fIdI + vec2(fSeed, vSeed * 31.0);
        float fR = fHash(fRid);
        float fFloor = fHash(vec2(fIdI.y, fSeed));
        float fOffice = step(0.5, uRoom) * step(uRoom, 1.5);
        vec2 fZone = mix(fRid, vec2(floor(fIdI.x / 4.0), fIdI.y) + fSeed, fOffice);
        float fLit = step(1.0 - uLit * (0.55 + 0.9 * fFloor), fHash(fZone));
        vec3 fCol = mix(uColA, uColB, fHash(fZone.yx * 0.7)) * (0.55 + 0.6 * fHash(fRid * 1.7));
        float fTv = (1.0 - fLit) * (1.0 - fOffice) * step(0.9, fHash(fRid * 3.1));

        // the room behind the glass, traced in its own frame
        float fRs = mix(fHash(fRid * 4.7), fFloor, fOffice);
        float fRD = uRoom < 0.5 ? 3.5 + 2.5 * fRs : (uRoom < 1.5 ? 9.0 + 5.0 * fRs : (uRoom < 2.5 ? 5.0 + 3.0 * fRs : 16.0));
        float fEx = uRoom < 0.5 ? 0.5 + 0.8 * fRs : (uRoom < 1.5 ? 30.0 : (uRoom < 2.5 ? 1.0 : 40.0));
        vec3 fLc = fLit > 0.5 ? fCol : vec3(0.45, 0.55, 0.8);
        vec3 fRad = iRoom(vec2(fFI.x * fCwI, fFI.y * uCell.y), fD, fCwI, uCell.y, fRD, fEx, uRoom,
                          uMargin + fIdI.x * fCwI, fRs, fLit, fLc);
        float fFar = smoothstep(90.0, 260.0, fDist);                   // far away: the rooms' average glow
        fRad = mix(fRad, fLc * (fLit > 0.5 ? 0.42 : 0.012), fFar);

        // curtains and blinds just behind the glass, a mullion in wide windows
        float fOx = (fFI.x - uFrame.x) / (1.0 - 2.0 * uFrame.x);
        float fOy = (fFI.y - uFrame.y) / (1.0 - 1.55 * uFrame.y);
        float fCurt = step(0.45, fHash(fRid * 5.3)) * (1.0 - fOffice);
        float fCo = 0.1 + 0.3 * fHash(fRid * 6.1);
        float fCurtain = fCurt * (step(fOx, fCo) + step(1.0 - fCo, fOx)) * (0.85 + 0.15 * sin(fOx * 90.0));
        float fBlind = (1.0 - fCurt) * step(0.6, fHash(fRid * 8.9)) * step(0.45, fract(fOy * 14.0)) * step(fOy, 0.25 + 0.75 * fHash(fRid * 9.7));
        float fMull = step(2.3, fCwI * (1.0 - 2.0 * uFrame.x)) * (1.0 - step(0.025, abs(fOx - 0.5)));
        vec3 fCurtCol = mix(vec3(0.9, 0.55, 0.35), vec3(0.7, 0.75, 0.85), fHash(fRid * 2.2));
        fRad = mix(fRad, fCurtCol * (fLit * fCol * 0.55 + 0.015), clamp(fCurtain, 0.0, 1.0));
        fRad = mix(fRad, vec3(0.55) * (fLit * fCol * 0.6 + 0.015), fBlind * 0.85);
        float fFlick = 0.6 + 0.4 * sin(uTime * 7.0 + fR * 40.0) * sin(uTime * 2.3 + fR * 9.0);
        fRad += fTv * vec3(0.2, 0.35, 0.9) * 0.18 * fFlick;
        fRad *= 1.0 - fMull;

        // the glass: mostly clear, reflecting a little of the street, much more at grazing angles
        vec3 fRv = reflect(fV, fNw);
        fRv.xz += (vec2(fHash(fIdI * 3.3 + fSeed), fHash(fIdI * 5.1 + fSeed)) - 0.5) * 0.04;   // panes are never quite flat
        float fFres = 0.04 + 0.96 * pow(1.0 - fD.z, 5.0);
        vec3 fEmit = (fRad * uStrength * uGlassT * (1.0 - fFres) + iReflect(normalize(fRv), fSeed, fFar) * fFres * uReflK)
                   * fGlass * uWinGain;

        // ---- the wall itself
        vec3 fBase = diffuseColor.rgb;
        float fFade = smoothstep(15.0, 60.0, fDist);
        vec2 fQ = vec2(fU, fHgt);
        float fNc = fNoise(fQ * 0.35 + fSeed);
        float fNf = mix(fNoise(fQ * 3.1 + fSeed), 0.5, fFade);
        float fStreak = fNoise(vec2(fU * 1.9 + fSeed, fHgt * 0.07 - fSeed));
        float fTone = 0.8 + 0.25 * fNc + 0.14 * (fNf - 0.5);
        fTone *= 1.0 - 0.3 * smoothstep(0.5, 0.95, fStreak);                  // rain grime streaks
        // slab lines and window sills
        float fCv = (fHgt - uY0) / uCell.y;
        float fSlab = uBands * step(fract(fCv), 0.03) * step(0.5, fCv);
        float fSill = uBands * step(abs(fF.y - uFrame.y + 0.03), 0.03) * step(uFrame.x - 0.04, fF.x) * step(fF.x, 1.04 - uFrame.x)
                      * step(0.0, fId.x) * step(fId.x, fN - 1.0) * step(0.0, fCv);
        fTone *= 1.0 + 0.22 * max(fSlab, fSill);
        // worn, slightly rounded corners and roof edge, wet dark base
        float fEdge = min(min(fU, fWallW - fU), fTop - fHgt);
        fTone *= 1.0 - 0.12 * (1.0 - smoothstep(0.1, 0.8, fEdge)) * fAxis;                 // grime gathers at the corners
        float fGy = vFWPos.y - 0.15;
        fTone *= mix(0.42, 1.0, smoothstep(0.0, 1.4, fGy));
        fTone = mix(1.0, fTone, fWall);
        diffuseColor.rgb = fBase * fTone;
        // reveal (the sides of the window recess), door, glass
        diffuseColor.rgb = mix(diffuseColor.rgb, fBase * 0.35, fReveal);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.06, 0.04, 0.03), fDoor);
        diffuseColor.rgb = mix(diffuseColor.rgb, uGlass, fGlass);
        float fWin = fGlass;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.06, fWin);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.0, fWin);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += fEmit;
        // the door glows a little from the hallway light
        totalEmissiveRadiance += fDoor * step(0.62, fF.y) * vec3(1.0, 0.75, 0.45) * 0.6;
        // street lamps and shop light washing the lower floors, uneven along the street
        float fWash = exp(-max(fGy, 0.0) / 6.5) * (0.45 + 0.75 * fNoise(vec2(dot(vFWPos.xz, vTW.xz) / 11.0, fSide)));
        totalEmissiveRadiance += fWall * (1.0 - fWin) * (1.0 - fReveal) * diffuseColor.rgb * vec3(1.0, 0.72, 0.48) * 0.5 * fWash;`);
  };
  m.customProgramCacheKey = () => `facade3-${o.vertexColors ? 1 : 0}`;
  return m;
}

const NOISE_GLSL = /* glsl */ `
float aH(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float aN(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(aH(i), aH(i + vec2(1, 0)), f.x), mix(aH(i + vec2(0, 1)), aH(i + vec2(1, 1)), f.x), f.y); }
float aFbm(vec2 p){ return aN(p) * 0.5 + aN(p * 2.03 + 7.1) * 0.25 + aN(p * 4.1 + 3.7) * 0.125 + aN(p * 8.3 + 1.3) * 0.0625; }
`;

/** Adds a world-position varying to a standard material's shaders. */
function withWorldPos(sh: THREE.WebGLProgramParametersWithUniforms, name: string) {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>\nvarying vec3 ${name};`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${name} = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
}

/**
 * Wet asphalt: aggregate grain, repaired patches, cracks and tar seams, darker where puddles
 * stand; puddles are near-mirror smooth (the post pass adds the actual reflections).
 */
export function asphaltMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x17181c, roughness: 0.3, metalness: 0.0, vertexColors: true, envMap: envRef.tex, envMapIntensity: 0.12 });
  m.onBeforeCompile = (sh) => {
    withWorldPos(sh, 'vAWPos');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vAWPos;
        ${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 ap = vAWPos.xz;
        float aDist = length(vAWPos - cameraPosition);
        float aFar = smoothstep(12.0, 45.0, aDist);
        float grain = mix(aN(ap * 9.0) * 0.6 + aN(ap * 23.0) * 0.4, 0.5, aFar);
        float large = aFbm(ap * 0.05);
        // rectangular repair patches on a 6 m grid
        vec2 pc = floor(ap / vec2(6.0, 4.0));
        float patchOn = step(0.86, aH(pc + 3.1));
        vec2 pf = fract(ap / vec2(6.0, 4.0));
        float inPatch = patchOn * step(0.12, pf.x) * step(pf.x, 0.8) * step(0.2, pf.y) * step(pf.y, 0.85);
        // cracks: thin ridges of a noise field
        float cr = abs(aFbm(ap * 0.35) - 0.5);
        float crack = (1.0 - smoothstep(0.004, 0.012, cr)) * (1.0 - aFar) * step(0.45, aN(ap * 0.2));
        float tone = 0.78 + 0.35 * large + 0.22 * (grain - 0.5);
        tone *= mix(1.0, 0.72, inPatch);
        tone *= 1.0 - 0.55 * crack;
        diffuseColor.rgb *= tone;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float puddle = aN(vAWPos.xz * 0.09) * 0.65 + aN(vAWPos.xz * 0.37) * 0.35;
        float dry = smoothstep(0.38, 0.6, puddle);
        roughnessFactor = mix(0.04, 0.5, dry) + 0.08 * (grain - 0.5) * dry;
        diffuseColor.rgb *= mix(0.5, 1.0, dry);`);
  };
  m.customProgramCacheKey = () => 'asphalt2';
  return m;
}

/** Road paint: worn by tyres, chipped, and slick when wet. */
export function markingMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, vertexColors: true, emissive: 0x1a1a1a });
  m.onBeforeCompile = (sh) => {
    withWorldPos(sh, 'vMWPos');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vMWPos;
        ${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float wear = aFbm(vMWPos.xz * 1.3) ;
        float chip = step(0.62, aN(vMWPos.xz * 11.0)) * (1.0 - smoothstep(10.0, 30.0, length(vMWPos - cameraPosition)));
        diffuseColor.rgb *= mix(0.35, 0.95, smoothstep(0.25, 0.7, wear)) * (1.0 - 0.6 * chip);`);
  };
  m.customProgramCacheKey = () => 'marking';
  return m;
}

/** Sidewalk paving: 0.6 m slabs with joints, a few odd slabs, darker grime near walls. */
export function pavingMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x3a3b40, roughness: 0.45, vertexColors: true, envMap: envRef.tex, envMapIntensity: 0.12 });
  m.onBeforeCompile = (sh) => {
    withWorldPos(sh, 'vPWPos');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vPWPos;
        ${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 pp = vPWPos.xz / 0.6;
        vec2 pid = floor(pp);
        vec2 pf = fract(pp);
        float far = smoothstep(10.0, 35.0, length(vPWPos - cameraPosition));
        float joint = (1.0 - step(0.04, min(min(pf.x, 1.0 - pf.x), min(pf.y, 1.0 - pf.y)))) * (1.0 - far);
        float slab = 0.85 + 0.3 * aH(pid);
        float stain = aFbm(vPWPos.xz * 0.25);
        float t = mix(slab, 1.0, far) * (0.75 + 0.45 * stain) * (1.0 - 0.45 * joint);
        diffuseColor.rgb *= t;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(0.15, 0.6, aN(vPWPos.xz * 0.3));`);
  };
  m.customProgramCacheKey = () => 'paving';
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
 * Shop window: clear glass into a lit shop (interior mapping) with shelves of goods on the walls,
 * a clothing rail or shelf unit and the odd shopper, ceiling spots, a light box above, mullions and a
 * low wall under the glass. The glass reflects a little of the street, more at grazing angles.
 */
export function shopfrontMaterial(intensity = 1.0): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(intensity), toneMapped: false });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec2 vShop; varying vec3 vShopWP; flat out float vShopSeed; flat out float vShopW; flat out vec3 vShopAx; flat out vec3 vShopAz;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
          mat4 sIM = instanceMatrix;
          vShopSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #else
          mat4 sIM = mat4(1.0);
          vShopSeed = 0.5;
        #endif
        float sSx = length(sIM[0].xyz);
        vShop = vec2(transformed.x * sSx, transformed.y);
        vShopW = 0.92 * sSx;
        vShopWP = (modelMatrix * sIM * vec4(transformed, 1.0)).xyz;
        vShopAx = normalize(mat3(modelMatrix) * sIM[0].xyz);
        vShopAz = normalize(mat3(modelMatrix) * sIM[2].xyz);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vShop; varying vec3 vShopWP; flat in float vShopSeed; flat in float vShopW; flat in vec3 vShopAx; flat in vec3 vShopAz;
        ${INTERIOR_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 sV = normalize(vShopWP - cameraPosition);
        vec3 sD = normalize(vec3(dot(sV, vShopAx), sV.y, max(-dot(sV, vShopAz), 0.04)));
        float sX = vShop.x + vShopW * 0.5;                 // metres from the left edge of the window
        float sY = vShop.y - 0.25;                         // metres above the shop floor
        float sDist = length(vShopWP - cameraPosition);
        float sRs = vShopSeed;
        vec3 sLc = mix(vec3(1.0, 0.9, 0.76), vec3(0.88, 0.95, 1.05), fract(sRs * 7.7));
        vec3 sCol = iRoom(vec2(sX, sY), sD, vShopW, 3.0, 5.0 + 3.0 * fract(sRs * 3.3), 0.0, 2.0, 0.0, sRs, 1.0, sLc);
        sCol = mix(sCol, sLc * 0.5, smoothstep(80.0, 220.0, sDist));
        float bay = 1.6 + 0.6 * sRs;
        float mull = step(0.95, abs(fract(sX / bay) - 0.5) * 2.0) + step(sX, 0.05) + step(vShopW - 0.05, sX);
        float sill = step(sY, 0.35);
        float band = step(2.45, sY);
        // glass reflection
        vec3 sR = reflect(sV, vShopAz);
        float sF = 0.04 + 0.96 * pow(1.0 - sD.z, 5.0);
        vec3 c = sCol * 0.9 * (1.0 - sF) + iReflect(sR, sRs * 9.0, smoothstep(90.0, 260.0, sDist)) * sF;
        c = mix(c, vec3(0.03, 0.03, 0.035), clamp(mull, 0.0, 1.0));
        c = mix(c, vec3(0.05, 0.045, 0.05), sill);
        c = mix(c, sLc * (1.1 + 0.1 * step(0.5, fract(sX / bay))), band * 0.85);     // light box above the window
        diffuseColor.rgb *= c;`);
  };
  m.customProgramCacheKey = () => 'shopfront2';
  return m;
}
