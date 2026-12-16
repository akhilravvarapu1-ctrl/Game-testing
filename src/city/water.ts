import * as THREE from 'three';
import { GeoBuilder } from '../util/geo';
import { BRIDGES_Z, HALF, Layout, MAIN_HW, QUAY, RIVER, SIGNATURE_BRIDGE_Z, WALL, WATERFALL } from './layout';
import { envRef, glow, radialTexture, shared, std } from './materials';

/** Rippling water: glossy dark surface with animated normals from world-space noise. */
function waterMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0x050c14, roughness: 0.06, metalness: 0.1, envMap: envRef.tex, envMapIntensity: 0.04 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = shared.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWWPos; uniform float uTime;
        float wN(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          float a=fract(sin(dot(i,vec2(127.1,311.7)))*43758.5), b=fract(sin(dot(i+vec2(1,0),vec2(127.1,311.7)))*43758.5),
                c=fract(sin(dot(i+vec2(0,1),vec2(127.1,311.7)))*43758.5), d=fract(sin(dot(i+vec2(1,1),vec2(127.1,311.7)))*43758.5);
          return mix(mix(a,b,f.x),mix(c,d,f.x),f.y); }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        // the river flows south (+z); the sea just swells
        float inRiver = step(abs(vWWPos.x - ${RIVER.x.toFixed(1)}), ${(RIVER.half + 1).toFixed(1)}) * step(vWWPos.z, ${QUAY.toFixed(1)});
        vec2 flow = vec2(0.0, uTime * mix(0.4, 3.0, inRiver));
        vec2 q = vWWPos.xz * 0.22 - flow;
        float e = 0.15;
        float h0 = wN(q) + 0.5 * wN(q * 2.7 + 3.1);
        float hx = wN(q + vec2(e, 0.0)) + 0.5 * wN((q + vec2(e, 0.0)) * 2.7 + 3.1);
        float hz = wN(q + vec2(0.0, e)) + 0.5 * wN((q + vec2(0.0, e)) * 2.7 + 3.1);
        float wDist = length(vWWPos - cameraPosition);
        vec3 wp = vec3(h0 - hx, 0.0, h0 - hz) * 0.25 / (1.0 + wDist / 60.0);
        normal = normalize(normal + (viewMatrix * vec4(wp, 0.0)).xyz);`);
  };
  m.customProgramCacheKey = () => 'water';
  return m;
}

/** Rough rock / concrete with world-space noise so huge walls don't look flat. */
function rockMaterial(color: number) {
  const m = std(color, 0.92);
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvRWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRWPos;
        float rN(vec3 p){ return fract(sin(dot(floor(p), vec3(12.9898, 78.233, 37.719))) * 43758.5453); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float rv = rN(vRWPos * 0.25) * 0.5 + rN(vRWPos * 0.9) * 0.3 + rN(vRWPos * 3.1) * 0.2;
        float strata = 0.85 + 0.15 * sin(vRWPos.y * 1.3 + rN(vec3(vRWPos.xz * 0.05, 0.0)) * 6.0);
        diffuseColor.rgb *= (0.55 + 0.6 * rv) * strata;`);
  };
  m.customProgramCacheKey = () => 'rock';
  return m;
}

function waterfallMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform float uTime;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
      void main() {
        // a parcel of water falls d ~ t^2, so the pattern scrolls in sqrt(fall depth): streaks stretch as they speed up
        float yy = 1.0 - vUv.y;
        float tau = sqrt(yy + 0.02) * 6.0 - uTime * 0.9;
        vec2 p = vec2(vUv.x * 70.0, tau * 1.6);
        float ribbons = n(p) * 0.6 + n(vec2(p.x * 2.1 + 7.0, tau * 2.6)) * 0.4;
        float threads = n(vec2(vUv.x * 260.0, tau * 7.0));
        float streak = smoothstep(0.3, 0.85, ribbons) * (0.65 + 0.35 * threads);
        float foamBottom = smoothstep(0.3, 0.0, vUv.y) * (0.6 + 0.4 * n(vec2(vUv.x * 30.0, uTime * 1.5)));
        float lip = smoothstep(0.93, 1.0, vUv.y);
        vec3 deep = vec3(0.02, 0.09, 0.13);
        vec3 white = mix(vec3(0.55, 0.95, 1.0), vec3(0.85, 0.95, 1.0), vUv.y);   // cyan floodlit at the base
        vec3 col = mix(deep, white, clamp(streak * 0.8 + foamBottom * 0.9 + lip * 0.6, 0.0, 1.0));
        col *= 1.1 + 0.6 * smoothstep(0.5, 0.0, vUv.y);
        // ragged sides: the curtain thins out irregularly towards the rock
        float rag = 0.08 + 0.07 * n(vec2(vUv.y * 9.0 + uTime * 0.2, 3.0));
        float edge = smoothstep(0.0, rag, vUv.x) * smoothstep(1.0, 1.0 - rag, vUv.x);
        edge *= 0.55 + 0.45 * smoothstep(0.2, 0.6, ribbons + 0.3 * (1.0 - vUv.y));
        // two rock ribs split the curtain into three strands of different widths
        float gx1 = 0.37 + 0.012 * sin(vUv.y * 11.0), gx2 = 0.71 + 0.015 * sin(vUv.y * 7.0 + 1.0);
        float gap = smoothstep(0.035, 0.012, abs(vUv.x - gx1)) + smoothstep(0.03, 0.01, abs(vUv.x - gx2));
        gap *= smoothstep(0.08, 0.3, vUv.y);                // the strands merge in the spray at the base
        float a = (0.55 + 0.45 * streak) * edge * (1.0 - gap);
        gl_FragColor = vec4(col, a);
      }`,
  });
}

export function buildTerrain(layout: Layout, parent: THREE.Object3D) {
  const root = new THREE.Group();
  root.name = 'terrain & water';
  parent.add(root);
  const waterY = RIVER.waterY;
  const chW = RIVER.x - RIVER.half, chE = RIVER.x + RIVER.half;

  // ground under the city (roads and sidewalks sit on top), leaving the river channel open
  const ground = new GeoBuilder();
  ground.box([-HALF - 300, -0.6, -HALF - 300], [chW, -0.03, QUAY], 0, 'py');
  ground.box([chE, -0.6, -HALF - 300], [QUAY, -0.03, QUAY], 0, 'py');
  const groundMesh = new THREE.Mesh(ground.build(), std(0x0e0f13, 0.8));
  groundMesh.name = 'ground';
  root.add(groundMesh);

  // one sheet of water for the river and the sea
  const water = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2), waterMaterial());
  water.position.set(QUAY, waterY, QUAY);
  water.name = 'water';
  root.add(water);

  // channel walls, quay walls and the channel floor
  const walls = new GeoBuilder();
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const yb = waterY - 2, yt = 0.15;
  walls.quad(V(chW, yb, QUAY), V(chW, yb, -WALL), V(chW, yt, -WALL), V(chW, yt, QUAY), 0); // faces +x
  walls.quad(V(chE, yb, -WALL), V(chE, yb, QUAY), V(chE, yt, QUAY), V(chE, yt, -WALL), 0); // faces -x
  walls.quad(V(QUAY, yb, QUAY), V(QUAY, yb, -HALF - 300), V(QUAY, yt, -HALF - 300), V(QUAY, yt, QUAY), 0);
  walls.quad(V(-HALF - 300, yb, QUAY), V(chW, yb, QUAY), V(chW, yt, QUAY), V(-HALF - 300, yt, QUAY), 0);
  walls.quad(V(chE, yb, QUAY), V(QUAY, yb, QUAY), V(QUAY, yt, QUAY), V(chE, yt, QUAY), 0);
  // embankment railings
  walls.box([chW - 0.25, yt, -WALL], [chW, yt + 1.0, QUAY], 1);
  walls.box([chE, yt, -WALL], [chE + 0.25, yt + 1.0, QUAY], 1);
  const wallMesh = new THREE.Mesh(walls.build(), [rockMaterial(0x4a4c52), std(0x30333a, 0.5, 0.5)]);
  wallMesh.name = 'embankments';
  root.add(wallMesh);

  // north cliff with a notch for the river, and the west floodwall
  const top = WATERFALL.top;
  const cliff = new GeoBuilder();
  cliff.box([-HALF - 300, -1, -HALF - 400], [chW, top, -WALL], 0);
  cliff.box([chE, -1, -HALF - 400], [HALF + 300, top, -WALL], 0);
  cliff.box([chW, -6, -HALF - 400], [chE, top - 2.5, -WALL - 2], 0);
  cliff.box([-HALF - 400, -1, -WALL], [-WALL, 30, QUAY + 300], 0);
  const cliffMesh = new THREE.Mesh(cliff.build(), rockMaterial(0x40444c));
  cliffMesh.name = 'cliff and floodwall';
  root.add(cliffMesh);
  // maintenance lights along the floodwall and cliff
  const wl = new GeoBuilder();
  for (let z = -WALL + 20; z < QUAY; z += 40) wl.boxAt([-WALL + 0.3, 26, z], [0.4, 0.4, 2.5], 0);
  for (let x = -WALL + 20; x < HALF; x += 40) if (Math.abs(x - RIVER.x) > RIVER.half + 30) wl.boxAt([x, top - 4, -WALL + 0.3], [2.5, 0.4, 0.4], 0);
  const wlMesh = new THREE.Mesh(wl.build(), glow(0xffc070, 2.5));
  root.add(wlMesh);

  // upstream river on the plateau
  const up = new THREE.Mesh(new THREE.PlaneGeometry(RIVER.half * 2, 400).rotateX(-Math.PI / 2), waterMaterial());
  up.position.set(RIVER.x, top - 1.5, -WALL - 200);
  root.add(up);

  // the waterfall: a curved curtain that bows outward as it falls
  const h = top - 1.5 - waterY;
  const wf = new THREE.PlaneGeometry(RIVER.half * 2, h, 24, 30);
  const pos = wf.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = 1 - (y + h / 2) / h; // 0 at top, 1 at bottom
    pos.setZ(i, 2.5 + 9 * Math.pow(t, 1.6));
  }
  wf.computeVertexNormals();
  const fall = new THREE.Mesh(wf, waterfallMaterial());
  fall.position.set(RIVER.x, waterY + h / 2, -WALL);
  fall.name = 'waterfall';
  fall.renderOrder = 2;
  root.add(fall);
  // foam at the base
  const foamMat = new THREE.MeshBasicMaterial({ map: radialTexture(), transparent: true, depthWrite: false, toneMapped: false,
                                                blending: THREE.AdditiveBlending });
  foamMat.color.setRGB(0.55, 0.75, 0.8);
  const foam = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), foamMat, 40);
  const fm = new THREE.Matrix4();
  for (let i = 0; i < 40; i++) {
    const s = 12 + (i % 7) * 4;
    fm.makeScale(s, 1, s * 0.7).setPosition(RIVER.x - RIVER.half + 6 + ((i * 37) % 58), waterY + 0.1, -WALL + 12 + ((i * 53) % 40));
    foam.setMatrixAt(i, fm);
  }
  root.add(foam);
  // mist rising from the plunge pool
  const mistN = 160;
  const mistPos = new Float32Array(mistN * 3);
  const mistSeed = new Float32Array(mistN);
  for (let i = 0; i < mistN; i++) mistSeed[i] = Math.random();
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPos, 3));
  const mist = new THREE.Points(mistGeo, new THREE.PointsMaterial({
    size: 26, map: radialTexture(), transparent: true, depthWrite: false, opacity: 0.07, color: 0x9fe8ff,
    blending: THREE.AdditiveBlending, sizeAttenuation: true,
  }));
  mist.frustumCulled = false;
  root.add(mist);
  // floodlights washing the falls in colour
  const fl = new GeoBuilder();
  for (const x of [-30, -10, 10, 30]) fl.boxAt([x, 0, 0], [3, 1, 1], 0);
  const floods = new THREE.Mesh(fl.build(), glow(0x6ff3ff, 3));
  floods.position.set(RIVER.x, 1, -WALL + 70);
  root.add(floods);
  // cyan wash on the cliff either side of the falls, so the gorge reads against the sky
  const washMat = new THREE.MeshBasicMaterial({ map: radialTexture(), transparent: true, depthWrite: false, toneMapped: false,
                                                blending: THREE.AdditiveBlending });
  washMat.color.setRGB(0.16, 0.5, 0.6);
  const wash = new THREE.Mesh(new THREE.PlaneGeometry(260, 120), washMat);
  wash.position.set(RIVER.x, 8, -WALL + 0.6);
  root.add(wash);
  // a lit walkway along the cliff top, crossing the river above the falls
  const top2 = new GeoBuilder();
  top2.boxAt([RIVER.x, top + 1.2, -WALL - 6], [RIVER.half * 2 + 30, 1.0, 4], 0);
  const topMesh = new THREE.Mesh(top2.build(), std(0x2a2d33, 0.6, 0.5));
  root.add(topMesh);
  const topLed = new GeoBuilder();
  topLed.boxAt([RIVER.x, top + 0.6, -WALL - 3.9], [RIVER.half * 2 + 30, 0.25, 0.2], 0);
  for (let x = -260; x <= 260; x += 26) if (Math.abs(x) > RIVER.half + 20) topLed.boxAt([RIVER.x + x, top + 2.5, -WALL - 1], [0.5, 0.5, 0.5], 0);
  root.add(new THREE.Mesh(topLed.build(), glow(0x6ff3ff, 2.6)));

  buildBridges(root);

  const update = (t: number) => {
    for (let i = 0; i < mistN; i++) {
      const s = mistSeed[i];
      const life = (t * 0.07 + s) % 1;
      mistPos[i * 3] = RIVER.x + (s - 0.5) * RIVER.half * 2.2 + Math.sin(t * 0.3 + s * 20) * 4;
      mistPos[i * 3 + 1] = waterY + life * 40;
      mistPos[i * 3 + 2] = -WALL + 6 + ((s * 97) % 1) * 40 + life * 25;
    }
    mistGeo.attributes.position.needsUpdate = true;
  };
  return { update };
}

/** Bridge decks over the river channel; the one in front of the falls is a lit tied-arch bridge. */
function buildBridges(root: THREE.Object3D) {
  const deck = new GeoBuilder();
  const chW = RIVER.x - RIVER.half, chE = RIVER.x + RIVER.half;
  const walkW = 3.5;
  const hw = MAIN_HW;
  for (const z of BRIDGES_Z) {
    const x0 = chW - 6, x1 = chE + 6;
    deck.box([x0, -1.8, z - hw - walkW], [x1, -0.02, z + hw + walkW], 0, 'px nx ny pz nz');
    // walkways and parapets
    for (const s of [-1, 1]) {
      const za = z + s * hw, zb = z + s * (hw + walkW);
      deck.box([chW - 0.5, -0.02, Math.min(za, zb)], [chE + 0.5, 0.15, Math.max(za, zb)], 1);
      const zp = z + s * (hw + walkW);
      deck.box([chW - 0.5, 0.15, zp - (s > 0 ? 0.3 : 0)], [chE + 0.5, 1.25, zp + (s > 0 ? 0 : 0.3)], 2);
    }
    // piers at each bank
    for (const px of [chW + 1.5, chE - 1.5]) deck.box([px - 1.2, RIVER.waterY - 2, z - hw], [px + 1.2, -1.8, z + hw], 0);
  }
  const deckMesh = new THREE.Mesh(deck.build(), [std(0x3b3e44, 0.8), std(0x2b2c31, 0.55), std(0x5a5d63, 0.4, 0.6)]);
  deckMesh.name = 'bridges';
  root.add(deckMesh);

  // signature tied-arch bridge
  const z = SIGNATURE_BRIDGE_Z;
  const span = 120, rise = 32;
  const xa = RIVER.x - span / 2;
  const arch = new GeoBuilder();
  const led = new GeoBuilder();
  for (const s of [-1, 1]) {
    const zz = z + s * (hw + 1.0);
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 32; k++) {
      const u = k / 32;
      pts.push(new THREE.Vector3(xa + span * u, 0.2 + rise * 4 * u * (1 - u), zz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    arch.add(new THREE.TubeGeometry(curve, 64, 0.9, 10, false), 0);
    const ledPts = pts.map((p) => p.clone().add(new THREE.Vector3(0, 0.95, 0)));
    led.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ledPts), 64, 0.18, 6, false), 0);
    // hangers
    for (let x = xa + 6; x < xa + span - 5; x += 5.5) {
      const u = (x - xa) / span;
      const y = 0.2 + rise * 4 * u * (1 - u);
      arch.boxAt([x, y / 2, zz], [0.18, y, 0.18], 1);
      led.boxAt([x, 1.6, zz], [0.25, 0.25, 0.25], 1);
    }
    // tie beam along the deck edge
    arch.boxAt([RIVER.x, 0.3, zz], [span, 0.8, 1.2], 0);
  }
  // cross bracing near the crown, well above traffic
  for (const x of [-20, -10, 0, 10, 20]) {
    const u = (RIVER.x + x - xa) / span;
    const y = 0.2 + rise * 4 * u * (1 - u);
    arch.boxAt([RIVER.x + x, y - 0.4, z], [0.6, 0.6, 2 * (hw + 1.0)], 0);
  }
  const archMesh = new THREE.Mesh(arch.build(), [std(0xd9dde2, 0.35, 0.6), std(0x9aa0a8, 0.4, 0.7)]);
  archMesh.name = 'signature arch bridge';
  root.add(archMesh);
  const ledMesh = new THREE.Mesh(led.build(), [glow(0x45e9ff, 3.2), glow(0xffffff, 3.5)]);
  root.add(ledMesh);
}
