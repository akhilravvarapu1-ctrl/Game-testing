import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { weatherU } from './weather';

const FS_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** The scene's depth, written once per frame by ScenePass and read by the passes after it. */
interface DepthRef { tex: THREE.DepthTexture }

/**
 * The scene itself, drawn into its own multisampled HDR target with a depth texture, then handed to
 * the chain as plain colour. The later full-screen passes then run on cheap single-sample targets,
 * and never draw into the depth they read.
 */
class ScenePass extends Pass {
  rt: THREE.WebGLRenderTarget;
  private quad = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { tIn: { value: null } }, vertexShader: FS_VERT, depthTest: false, depthWrite: false,
    fragmentShader: `uniform sampler2D tIn; varying vec2 vUv; void main() { gl_FragColor = texture2D(tIn, vUv); }`,
  }));
  constructor(public scene: THREE.Scene, public camera: THREE.Camera, samples: number, public depth: DepthRef) {
    super();
    const tex = new THREE.DepthTexture(1, 1, THREE.FloatType);
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples, depthTexture: tex });
    depth.tex = tex;
  }
  set samples(n: number) { if (this.rt.samples !== n) { this.rt.samples = n; this.rt.dispose(); } }
  get samples() { return this.rt.samples; }
  setSize(w: number, h: number) { this.rt.setSize(w, h); }
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget) {
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    (this.quad.material as THREE.ShaderMaterial).uniforms.tIn.value = this.rt.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  dispose() { this.rt.dispose(); this.quad.dispose(); }
}

/**
 * Wet ground and water reflections, screen-space. Every pixel of a flat surface near street level
 * (roads, sidewalks, the river) marches the mirrored view ray through the depth buffer; where it
 * meets something on screen, that colour is reflected with Fresnel, stretched vertically the way
 * light streaks on wet asphalt, rippled by the rain, and strongest in puddles.
 */
class WetReflectionPass extends Pass {
  depth!: DepthRef;
  private quad: FullScreenQuad;
  private mat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  // reflections are traced at half resolution and blurred, then blended in at full resolution
  private rtA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private rtB = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  constructor(private camera: THREE.PerspectiveCamera, uniforms: { uTime: { value: number } }) {
    super();
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tIn: { value: null }, uDir: { value: new THREE.Vector2() } },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tIn; uniform vec2 uDir; varying vec2 vUv;
        void main() {
          vec4 c = vec4(0.0); float ws = 0.0;
          for (int i = -4; i <= 4; i++) { float w = exp(-float(i * i) / 9.0); c += texture2D(tIn, vUv + uDir * float(i)) * w; ws += w; }
          gl_FragColor = c / ws;
        }`,
    });
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null }, tDepth: { value: null }, tRefl: { value: null }, uMode: { value: 0 },
        uProj: { value: new THREE.Matrix4() }, uInvProj: { value: new THREE.Matrix4() },
        uView: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() }, uTime: uniforms.uTime, uRes: { value: new THREE.Vector2() },
        uStrength: { value: 1.0 }, uDebug: { value: 0 }, uSteps: { value: 56 },
        uWet: weatherU.uWet, uRain: weatherU.uRain, uSkyHorizon: weatherU.uSkyHorizon, uSkyZenith: weatherU.uSkyZenith,
      },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tRefl; uniform int uMode;
        uniform mat4 uProj; uniform mat4 uInvProj; uniform mat4 uView; uniform mat4 uCamWorld;
        uniform vec3 uCamPos; uniform float uTime; uniform vec2 uRes; uniform float uStrength; uniform int uDebug;
        uniform int uSteps; uniform float uWet; uniform float uRain; uniform vec3 uSkyHorizon; uniform vec3 uSkyZenith;
        varying vec2 vUv;
        float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
        // raindrop rings: each 30 cm cell holds a drop that lands at its own moment and spreads a ring.
        // xy: how the ring tilts the surface; z: how bright the fresh splash is
        vec3 rings(vec2 p, float t) {
          vec3 acc = vec3(0.0);
          vec2 c0 = floor(p / 0.3 - 0.5);
          for (int j = 0; j < 4; j++) {
            vec2 c = c0 + vec2(float(j & 1), float(j >> 1));
            float r1 = h21(c), r2 = h21(c + 17.3);
            vec2 ctr = (c + 0.2 + 0.6 * vec2(r1, r2)) * 0.3;
            float ph = fract(t * (0.9 + r1 * 0.6) + r2);
            vec2 dv = p - ctr;
            float dist = length(dv);
            float rad = ph * 0.15;
            float ring = exp(-pow((dist - rad) * 90.0, 2.0)) * (1.0 - ph) * step(r1, uRain * 1.1);
            acc.xy += dv / max(dist, 1e-3) * ring * sin((dist - rad) * 200.0);
            acc.z += ring * (1.0 - ph) * (1.0 - ph);
          }
          return acc;
        }
        vec3 viewPos(vec2 uv, float d) {
          vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
          return v.xyz / v.w;
        }
        void main() {
          vec4 base = texture2D(tColor, vUv);
          float d = texture2D(tDepth, vUv).x;
          vec3 vp = viewPos(vUv, d);
          vec3 wp = (uCamWorld * vec4(vp, 1.0)).xyz;
          vec3 nrm = normalize(cross(dFdx(wp), dFdy(wp)));
          bool ground = d < 1.0 && abs(nrm.y) > 0.94 && wp.y < 0.3 && wp.y > -6.5;
          if (!ground) { gl_FragColor = uMode == 0 ? vec4(0.0) : base; return; }
          bool water = wp.y < -2.0;

          // how wet: puddles mirror, open asphalt is glossy, water is water
          float pud = vn(wp.xz * 0.09) * 0.65 + vn(wp.xz * 0.37) * 0.35;
          // puddles spread as the street gets wetter and shrink as it dries
          float puddle = 1.0 - smoothstep(mix(0.22, 0.5, uWet), mix(0.42, 0.72, uWet), pud);
          float wet = water ? 1.0 : mix(mix(0.3, 0.75, uWet), 1.0, puddle);
          if (!water && wp.y > 0.08) wet *= 0.55;                 // sidewalks: wet concrete, duller
          float dist = length(wp - uCamPos);
          if (uMode == 1) {
            // blend: wet asphalt and paving are darker than dry (water fills the pores), plus the blurred mirror
            vec4 r = texture2D(tRefl, vUv);
            float darken = water ? 0.0 : 0.38 * wet * (1.0 - smoothstep(60.0, 200.0, dist));
            vec3 col = base.rgb * (1.0 - darken) * (1.0 - 0.45 * r.a) + r.rgb;
            // splashes: fresh rings catch whatever light is there (invisible in the dark, sparkling under neon)
            if (!water && dist < 16.0) {
              float sp = rings(wp.xz, uTime * 1.6).z * (1.0 - smoothstep(5.0, 16.0, dist));
              float lit = dot(r.rgb, vec3(0.3, 0.5, 0.2)) + dot(base.rgb, vec3(0.3, 0.5, 0.2)) * 0.3;
              col += vec3(0.85, 0.9, 1.0) * sp * lit * 0.9 * uRain;
            }
            if (uDebug == 2) col = vec3(r.a * 4.0);
            if (uDebug == 3) col = r.rgb / max(r.a, 1e-3);
            gl_FragColor = vec4(col, base.a);
            return;
          }

          // rain ripples bend the mirror a little
          float t0 = uTime * 1.7;
          vec2 rp = wp.xz * 7.0;
          vec2 ripple = vec2(vn(rp + t0) - 0.5, vn(rp.yx * 1.3 - t0) - 0.5);
          vec3 V = normalize(wp - uCamPos);
          vec3 rg = dist < 18.0 ? rings(wp.xz, uTime * 1.6) * (1.0 - smoothstep(6.0, 18.0, dist)) : vec3(0.0);
          vec2 tilt = ripple * (water ? 0.012 : 0.005) + rg.xy * 0.02 * uRain * (0.4 + 0.6 * puddle);
          vec3 R = normalize(reflect(V, vec3(0.0, 1.0, 0.0)) + vec3(tilt.x, 0.0, tilt.y));

          // march the reflected ray in even steps across the screen (perspective-correct), then refine
          vec3 q0 = (uView * vec4(wp, 1.0)).xyz;
          vec3 rv = normalize(mat3(uView) * R);
          float L = water ? 400.0 : 160.0;                          // shorter march on streets: finer steps
          if (q0.z + rv.z * L > -0.5) L = (-0.5 - q0.z) / rv.z;      // stay in front of the camera
          vec3 q1 = q0 + rv * L;
          vec4 h0 = uProj * vec4(q0, 1.0), h1 = uProj * vec4(q1, 1.0);
          float k0 = 1.0 / h0.w, k1 = 1.0 / h1.w;
          vec2 p0 = h0.xy * k0, p1 = h1.xy * k1;
          // clip the screen segment to the viewport so all steps are useful
          vec2 dp = p1 - p0;
          float sMax = 1.0;
          if (dp.x > 1e-5) sMax = min(sMax, (1.0 - p0.x) / dp.x); else if (dp.x < -1e-5) sMax = min(sMax, (-1.0 - p0.x) / dp.x);
          if (dp.y > 1e-5) sMax = min(sMax, (1.0 - p0.y) / dp.y); else if (dp.y < -1e-5) sMax = min(sMax, (-1.0 - p0.y) / dp.y);
          float jitter = h21(gl_FragCoord.xy);                    // white noise: the blur afterwards smooths it
          vec2 hitUv = vec2(-1.0);
          float t = 0.0;
          float prevS = 0.0;
          for (int i = 1; i <= 56; i++) {
            if (i > uSteps) break;
            float sN = (float(i) - 1.0 + jitter) / float(uSteps);
            float s = sMax * sN * sN;                              // denser steps near the surface
            vec2 ndc = mix(p0, p1, s);
            float k = mix(k0, k1, s);
            float rz = mix(q0.z * k0, q1.z * k1, s) / k;
            vec2 uv = ndc * 0.5 + 0.5;
            float sd = texture2D(tDepth, uv).x;
            float sz = viewPos(uv, sd).z;
            float behind = sz - rz;                                // > 0: the ray is behind the visible surface
            float px = length((ndc - p0) * 0.5 * uRes);            // ignore the first pixels: the surface itself
            if (px > 3.0 && sd < 1.0 && behind > 0.01 + 0.002 * (-rz) && behind < 0.4 + 0.04 * (-rz)) {
              float a = prevS, b = s;
              for (int j = 0; j < 5; j++) {
                float m = 0.5 * (a + b);
                float km = mix(k0, k1, m);
                float zm = mix(q0.z * k0, q1.z * k1, m) / km;
                vec2 um = mix(p0, p1, m) * 0.5 + 0.5;
                if (viewPos(um, texture2D(tDepth, um).x).z - zm > 0.0) b = m; else a = m;
              }
              hitUv = mix(p0, p1, b) * 0.5 + 0.5;
              float kb = mix(k0, k1, b);
              t = length(mix(q0 * k0, q1 * k1, b) / kb - q0);
              break;
            }
            prevS = s;
          }
          vec3 refl = vec3(0.0);
          float found = 0.0;
          if (hitUv.x >= 0.0) {
            // vertical streaking: wet asphalt smears reflections towards the viewer
            float rough = water ? 0.012 : mix(0.045, 0.006, puddle);
            float s = rough * clamp(t / max(dist, 1.0), 0.3, 2.5);
            float wsum = 0.0;
            for (int k = -4; k <= 4; k++) {
              float o = (float(k) + jitter - 0.5);
              float w = exp(-o * o / 8.0);
              refl += texture2D(tColor, hitUv + vec2(o * s * (water ? 0.45 : 0.12), o * s)).rgb * w;
              wsum += w;
            }
            refl /= wsum;
            vec2 e = smoothstep(vec2(0.0), vec2(0.08), hitUv) * smoothstep(vec2(0.0), vec2(0.08), 1.0 - hitUv);
            found = e.x * e.y;
          }
          // a ray that leaves the screen sees the night sky: dark blue-violet, a little lighter at the horizon
          vec3 skyR = mix(uSkyHorizon * 0.8, uSkyZenith, smoothstep(0.0, 0.45, R.y));
          refl = mix(skyR, refl, found);
          found = water ? 1.0 : max(found, 0.6);
          float cosv = max(dot(-V, vec3(0.0, 1.0, 0.0)), 0.0);
          float F = 0.03 + 0.97 * pow(1.0 - cosv, 5.0);
          float k = F * wet * found * uStrength * (water ? 1.0 - smoothstep(300.0, 700.0, dist) : 1.0 - smoothstep(90.0, 260.0, dist));
          gl_FragColor = vec4(refl * k, k);
        }`,
    });
    this.quad = new FullScreenQuad(this.mat);
  }
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const hw = Math.max(1, readBuffer.width >> 1), hh = Math.max(1, readBuffer.height >> 1);
    if (this.rtA.width !== hw || this.rtA.height !== hh) { this.rtA.setSize(hw, hh); this.rtB.setSize(hw, hh); }
    const u = this.mat.uniforms;
    u.tColor.value = readBuffer.texture;
    u.tDepth.value = this.depth.tex;
    this.camera.updateMatrixWorld();
    u.uProj.value.copy(this.camera.projectionMatrix);
    u.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    u.uView.value.copy(this.camera.matrixWorldInverse);
    u.uCamWorld.value.copy(this.camera.matrixWorld);
    u.uCamPos.value.copy(this.camera.position);
    u.uRes.value.set(hw, hh);
    // 1. trace at half resolution
    u.uMode.value = 0;
    u.tRefl.value = null;                               // never sample the target being drawn into (a feedback loop)
    this.quad.material = this.mat;
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
    // 2. blur across, then down (more along the view: wet streets streak reflections vertically)
    this.quad.material = this.blurMat;
    this.blurMat.uniforms.tIn.value = this.rtA.texture;
    this.blurMat.uniforms.uDir.value.set(1 / hw, 0);
    renderer.setRenderTarget(this.rtB);
    this.quad.render(renderer);
    this.blurMat.uniforms.tIn.value = this.rtB.texture;
    this.blurMat.uniforms.uDir.value.set(0, 1.6 / hh);
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
    // 3. blend at full resolution
    u.uMode.value = 1;
    u.tRefl.value = this.rtA.texture;
    this.quad.material = this.mat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  setDebug(m: number) { this.mat.uniforms.uDebug.value = m; }
  setSteps(n: number) { this.mat.uniforms.uSteps.value = n; }
  dispose() { this.mat.dispose(); this.blurMat.dispose(); this.quad.dispose(); this.rtA.dispose(); this.rtB.dispose(); }
}

const BLUR_FRAG = /* glsl */ `
  uniform sampler2D tIn; uniform vec2 uDir; varying vec2 vUv;
  void main() {
    vec4 c = vec4(0.0); float ws = 0.0;
    for (int i = -6; i <= 6; i++) { float w = exp(-float(i * i) / 16.0); c += texture2D(tIn, vUv + uDir * float(i)) * w; ws += w; }
    gl_FragColor = c / ws;
  }`;

/**
 * Atmosphere, before the glow:
 *   soft shadows: ambient occlusion from the depth buffer (half resolution, blurred): contact shadows
 *     under cars and people, along curbs and in the corners of walls and doorways
 *   fog between the buildings: thick near the ground, thin higher up, drifting in banks with the wind,
 *     denser in heavy rain, and lit by the neon around it (a blurred copy of the frame)
 */
class AtmospherePass extends Pass {
  depth!: DepthRef;
  private quad = new FullScreenQuad();
  private aoMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private downMat: THREE.ShaderMaterial;
  private mat: THREE.ShaderMaterial;
  private aoA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private aoB = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private gA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private gB = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  ao = true;
  fog = true;
  /** Fog wind drift (m), advanced by update(). */
  private drift = new THREE.Vector2();
  constructor(private camera: THREE.PerspectiveCamera, uniforms: { uTime: { value: number } }) {
    super();
    const common = /* glsl */ `
      uniform sampler2D tDepth; uniform mat4 uInvProj; uniform mat4 uProj; varying vec2 vUv;
      float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      vec3 viewPos(vec2 uv, float d) { vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return v.xyz / v.w; }`;
    this.aoMat = new THREE.ShaderMaterial({
      uniforms: { tDepth: { value: null }, uInvProj: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() } },
      vertexShader: FS_VERT,
      fragmentShader: common + /* glsl */ `
        void main() {
          float d = texture2D(tDepth, vUv).x;
          if (d >= 1.0) { gl_FragColor = vec4(1.0); return; }
          vec3 p = viewPos(vUv, d);
          vec3 n = normalize(cross(dFdx(p), dFdy(p)));
          float radius = clamp(-p.z * 0.04, 0.35, 1.6);     // wider further away, so distant corners still darken
          vec3 t = normalize(abs(n.y) < 0.9 ? cross(n, vec3(0.0, 1.0, 0.0)) : cross(n, vec3(1.0, 0.0, 0.0)));
          vec3 b = cross(n, t);
          float jit = h21(gl_FragCoord.xy) * 6.2832;
          float occ = 0.0;
          for (int i = 0; i < 10; i++) {
            float fi = float(i);
            float a = jit + fi * 2.39996;
            float r = radius * sqrt((fi + 0.5) / 10.0);
            vec3 sp = p + (t * cos(a) + b * sin(a)) * r + n * radius * (0.15 + 0.5 * fract(fi * 0.618));
            vec4 c = uProj * vec4(sp, 1.0);
            vec2 suv = c.xy / c.w * 0.5 + 0.5;
            float sz = viewPos(suv, texture2D(tDepth, suv).x).z;
            float range = smoothstep(0.0, 1.0, radius / max(abs(p.z - sz), 1e-3));
            occ += step(sp.z + 0.03, sz) * range;
          }
          float ao = 1.0 - occ / 10.0;
          gl_FragColor = vec4(vec3(ao), 1.0);
        }`,
    });
    this.blurMat = new THREE.ShaderMaterial({ uniforms: { tIn: { value: null }, uDir: { value: new THREE.Vector2() } }, vertexShader: FS_VERT, fragmentShader: BLUR_FRAG });
    this.downMat = new THREE.ShaderMaterial({
      uniforms: { tIn: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */ `uniform sampler2D tIn; uniform vec2 uTexel; varying vec2 vUv;
        void main() {
          vec3 c = vec3(0.0);
          for (int i = 0; i < 4; i++) { vec2 o = vec2(float(i & 1), float(i >> 1)) * 2.0 - 1.0; c += min(texture2D(tIn, vUv + o * uTexel * 1.5).rgb, vec3(6.0)); }
          gl_FragColor = vec4(c * 0.25, 1.0);
        }`,
    });
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null }, tDepth: { value: null }, tAO: { value: null }, tGlow: { value: null },
        uInvProj: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() }, uTime: uniforms.uTime, uDrift: { value: this.drift },
        uAO: { value: 1 }, uFog: { value: 1 },
        uRain: weatherU.uRain, uFlash: weatherU.uFlash, uSkyHorizon: weatherU.uSkyHorizon, uGlowCol: weatherU.uGlow,
      },
      vertexShader: FS_VERT,
      fragmentShader: common + /* glsl */ `
        uniform sampler2D tColor; uniform sampler2D tAO; uniform sampler2D tGlow;
        uniform mat4 uCamWorld; uniform vec3 uCamPos; uniform float uTime; uniform vec2 uDrift;
        uniform float uAO; uniform float uFog; uniform float uRain; uniform float uFlash;
        uniform vec3 uSkyHorizon; uniform vec3 uGlowCol;
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec4 base = texture2D(tColor, vUv);
          vec3 col = base.rgb;
          float d = texture2D(tDepth, vUv).x;
          // soft shadows: darken what is not itself a light
          if (uAO > 0.5 && d < 1.0) {
            float ao = texture2D(tAO, vUv).r;
            float lum = dot(col, vec3(0.3, 0.5, 0.2));
            col *= mix(mix(1.0, ao, 0.9), 1.0, smoothstep(0.5, 2.5, lum));
          }
          if (uFog > 0.5) {
            vec3 vp = viewPos(vUv, min(d, 0.99999));
            vec3 wp = (uCamWorld * vec4(vp, 1.0)).xyz;
            vec3 rd = wp - uCamPos;
            float dist = d >= 1.0 ? 900.0 : length(rd);
            rd = normalize(rd);
            // height fog: density a*exp(-b*y), integrated along the view ray
            float a = 0.0022 + 0.0062 * uRain, b = 0.085;
            float cy = max(uCamPos.y, 0.0);
            float amount = abs(rd.y) < 1e-4 ? a * exp(-b * cy) * dist
                         : a * exp(-b * cy) * (1.0 - exp(-b * rd.y * dist)) / (b * rd.y);
            // drifting banks: two scales of noise sampled where the ray is a third and two thirds in
            vec3 m1 = uCamPos + rd * min(dist, 140.0) * 0.33, m2 = uCamPos + rd * min(dist, 140.0) * 0.7;
            float bank = vn(m1.xz * 0.035 + uDrift) * 0.6 + vn(m2.xz * 0.012 - uDrift * 0.5) * 0.6;
            amount *= 0.35 + 1.1 * bank;
            float f = 1.0 - exp(-amount);
            if (d >= 1.0) f *= 0.55;
            // the mist is lit by what is around it: a heavily blurred frame, plus the city's sky glow
            vec3 glow = texture2D(tGlow, vUv).rgb;
            vec3 fogCol = uSkyHorizon * 0.85 + uGlowCol * 0.02 + glow * 0.75 + vec3(0.5, 0.55, 0.8) * uFlash * 0.25;
            col = mix(col, fogCol, f);
          }
          gl_FragColor = vec4(col, base.a);
        }`,
    });
  }
  /** Advance the fog drift with the wind. */
  update(dt: number) {
    const w = 1 + 2.5 * weatherU.uRain.value;
    this.drift.x += dt * 0.012 * w;
    this.drift.y += dt * 0.005 * w;
  }
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const W = readBuffer.width, H = readBuffer.height;
    const hw = Math.max(1, W >> 1), hh = Math.max(1, H >> 1);
    const gw = Math.max(1, W >> 3), gh = Math.max(1, H >> 3);
    if (this.aoA.width !== hw || this.aoA.height !== hh) { this.aoA.setSize(hw, hh); this.aoB.setSize(hw, hh); }
    if (this.gA.width !== gw || this.gA.height !== gh) { this.gA.setSize(gw, gh); this.gB.setSize(gw, gh); }
    this.camera.updateMatrixWorld();
    const depth = this.depth.tex;
    const blur = (src: THREE.WebGLRenderTarget, tmp: THREE.WebGLRenderTarget, w: number, h: number, k: number) => {
      this.quad.material = this.blurMat;
      this.blurMat.uniforms.tIn.value = src.texture; this.blurMat.uniforms.uDir.value.set(k / w, 0);
      renderer.setRenderTarget(tmp); this.quad.render(renderer);
      this.blurMat.uniforms.tIn.value = tmp.texture; this.blurMat.uniforms.uDir.value.set(0, k / h);
      renderer.setRenderTarget(src); this.quad.render(renderer);
    };
    if (this.ao) {
      const a = this.aoMat.uniforms;
      a.tDepth.value = depth;
      a.uInvProj.value.copy(this.camera.projectionMatrixInverse);
      a.uProj.value.copy(this.camera.projectionMatrix);
      this.quad.material = this.aoMat;
      renderer.setRenderTarget(this.aoA); this.quad.render(renderer);
      blur(this.aoA, this.aoB, hw, hh, 1);
    }
    if (this.fog) {
      this.downMat.uniforms.tIn.value = readBuffer.texture;
      this.downMat.uniforms.uTexel.value.set(1 / W, 1 / H);
      this.quad.material = this.downMat;
      renderer.setRenderTarget(this.gA); this.quad.render(renderer);
      blur(this.gA, this.gB, gw, gh, 1.5);
      blur(this.gA, this.gB, gw, gh, 3);
    }
    const u = this.mat.uniforms;
    u.tColor.value = readBuffer.texture;
    u.tDepth.value = depth;
    u.tAO.value = this.aoA.texture;
    u.tGlow.value = this.gA.texture;
    u.uAO.value = this.ao ? 1 : 0;
    u.uFog.value = this.fog ? 1 : 0;
    u.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    u.uProj.value.copy(this.camera.projectionMatrix);
    u.uCamWorld.value.copy(this.camera.matrixWorld);
    u.uCamPos.value.copy(this.camera.position);
    this.quad.material = this.mat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  dispose() { [this.aoMat, this.blurMat, this.downMat, this.mat].forEach((m) => m.dispose()); this.quad.dispose();
    [this.aoA, this.aoB, this.gA, this.gB].forEach((r) => r.dispose()); }
}

/**
 * Lens, after the glow (still in HDR):
 *   speed blur: each pixel is smeared along how it moved on screen since the last frame (from depth and
 *     the camera's previous position), only at high speed, and never on the player's own car
 *   anamorphic streaks: thin horizontal flares through the brightest lights
 *   lit rain: falling streaks that show only where there is light to catch them (in the glow of
 *     signs, lamps and headlights), the way rain looks on film
 */
class LensPass extends Pass {
  depth!: DepthRef;
  private quad = new FullScreenQuad();
  private mat: THREE.ShaderMaterial;
  private streakMat: THREE.ShaderMaterial;
  private sA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private sB = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private prevVP = new THREE.Matrix4();
  private hasPrev = false;
  /** 0..1: how much speed blur (set from the car's speed). */
  motion = 0;
  motionOn = true;
  streaks = true;
  /** The player's car, excluded from the speed blur (world matrix), or null. */
  car: THREE.Object3D | null = null;
  frameDt = 1 / 60;
  bloomTex: THREE.Texture | null = null;
  bloomOn = true;
  private rainT = 0;
  constructor(private camera: THREE.PerspectiveCamera, uniforms: { uTime: { value: number } }) {
    super();
    this.streakMat = new THREE.ShaderMaterial({
      uniforms: { tIn: { value: null }, uStep: { value: 0 }, uFirst: { value: 1 } },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */ `uniform sampler2D tIn; uniform float uStep; uniform float uFirst; varying vec2 vUv;
        void main() {
          vec3 c = vec3(0.0); float ws = 0.0;
          for (int i = -7; i <= 7; i++) {
            float w = exp(-abs(float(i)) / 3.0);
            vec3 s = texture2D(tIn, vUv + vec2(float(i) * uStep, 0.0)).rgb;
            if (uFirst > 0.5) s = max(s - 0.35, 0.0) * 1.4;     // only the bright cores
            c += s * w; ws += w;
          }
          gl_FragColor = vec4(c / ws, 1.0);
        }`,
    });
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: null }, tDepth: { value: null }, tBloom: { value: null }, tStreak: { value: null },
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uPrevVP: { value: new THREE.Matrix4() },
        uCarInv: { value: new THREE.Matrix4() }, uCarOn: { value: 0 }, uMotion: { value: 0 }, uStreak: { value: 1 }, uBloomOn: { value: 1 },
        uRain: weatherU.uRain, uRainT: { value: 0 }, uAspect: { value: 1 }, uTime: uniforms.uTime,
      },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tBloom; uniform sampler2D tStreak;
        uniform mat4 uInvProj; uniform mat4 uCamWorld; uniform mat4 uPrevVP; uniform mat4 uCarInv;
        uniform float uCarOn; uniform float uMotion; uniform float uStreak; uniform float uBloomOn;
        uniform float uRain; uniform float uRainT; uniform float uAspect; uniform float uTime;
        varying vec2 vUv;
        float h11(float x){ return fract(sin(x * 91.345) * 47453.53); }
        // one layer of screen-space rain streaks: columns of drops falling at their own speed
        float rainLayer(vec2 uv, float cols, float len, float speed, float seed) {
          uv.x += uv.y * 0.12 * (0.4 + uRain);                     // the wind's slant
          float x = uv.x * cols;
          float ci = floor(x);
          float r = h11(ci + seed);
          if (r > 0.25 + 0.6 * uRain) return 0.0;                  // fewer columns in drizzle
          float y = fract(uv.y / len + uRainT * speed * (0.8 + 0.5 * r) + r * 7.0);
          float drop = smoothstep(0.0, 0.08, y) * (1.0 - smoothstep(0.08, 0.6, y));
          float fx = abs(fract(x) - 0.5);
          return drop * (1.0 - smoothstep(0.05, 0.16, fx));
        }
        void main() {
          vec4 base = texture2D(tColor, vUv);
          vec3 col = base.rgb;
          // ---- speed blur
          if (uMotion > 0.001) {
            float d = texture2D(tDepth, vUv).x;
            vec4 v = uInvProj * vec4(vUv * 2.0 - 1.0, min(d, 0.9999) * 2.0 - 1.0, 1.0);
            vec3 wp = (uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz;
            bool onCar = false;
            if (uCarOn > 0.5) {
              vec3 lp = (uCarInv * vec4(wp, 1.0)).xyz;
              onCar = abs(lp.x) < 1.15 && abs(lp.z) < 2.5 && lp.y < 1.6;
            }
            if (!onCar) {
              vec4 pc = uPrevVP * vec4(wp, 1.0);
              vec2 prev = pc.xy / pc.w * 0.5 + 0.5;
              vec2 vel = (vUv - prev) * uMotion;
              float L = length(vel);
              if (L > 0.04) vel *= 0.04 / L;
              if (L > 0.0008) {
                vec3 acc = col; float n = 1.0;
                for (int i = 1; i <= 7; i++) {
                  float t = float(i) / 7.0 - 0.5;
                  acc += texture2D(tColor, vUv - vel * t).rgb; n += 1.0;
                }
                col = acc / n;
              }
            }
          }
          // ---- anamorphic streaks
          if (uStreak > 0.5) col += texture2D(tStreak, vUv).rgb * vec3(0.55, 0.75, 1.0) * 0.35;
          // ---- rain caught in the light
          if (uBloomOn > 0.5 && uRain > 0.02) {
            vec3 glow = texture2D(tBloom, vUv).rgb;
            float g = dot(glow, vec3(0.3, 0.5, 0.2));
            if (g > 0.01) {
              vec2 ruv = vec2(vUv.x * uAspect, vUv.y);
              float rr = rainLayer(ruv, 260.0, 0.05, 1.0, 1.0) * 0.6
                       + rainLayer(ruv + 0.31, 150.0, 0.09, 0.75, 2.0) * 0.8
                       + rainLayer(ruv + 0.67, 80.0, 0.16, 0.55, 3.0);
              col += glow * rr * (0.3 + 0.7 * uRain) * 0.85;
            }
          }
          gl_FragColor = vec4(col, base.a);
        }`,
    });
  }
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const W = readBuffer.width, H = readBuffer.height;
    const sw = Math.max(1, W >> 2), sh = Math.max(1, H >> 2);
    if (this.sA.width !== sw || this.sA.height !== sh) { this.sA.setSize(sw, sh); this.sB.setSize(sw, sh); }
    const cam = this.camera;
    cam.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const u = this.mat.uniforms;
    const useStreak = this.streaks && this.bloomOn && !!this.bloomTex;
    if (useStreak) {
      this.quad.material = this.streakMat;
      const s = this.streakMat.uniforms;
      s.tIn.value = this.bloomTex; s.uFirst.value = 1; s.uStep.value = 2.5 / sw;
      renderer.setRenderTarget(this.sA); this.quad.render(renderer);
      s.tIn.value = this.sA.texture; s.uFirst.value = 0; s.uStep.value = 9 / sw;
      renderer.setRenderTarget(this.sB); this.quad.render(renderer);
      s.tIn.value = this.sB.texture; s.uStep.value = 30 / sw;
      renderer.setRenderTarget(this.sA); this.quad.render(renderer);
    }
    this.rainT += this.frameDt * (1 + 0.4 * weatherU.uRain.value);
    u.tColor.value = readBuffer.texture;
    u.tDepth.value = this.depth.tex;
    u.tBloom.value = this.bloomTex;
    u.tStreak.value = this.sA.texture;
    u.uStreak.value = useStreak ? 1 : 0;
    u.uBloomOn.value = this.bloomOn && this.bloomTex ? 1 : 0;
    u.uRainT.value = this.rainT;
    u.uAspect.value = W / H;
    u.uInvProj.value.copy(cam.projectionMatrixInverse);
    u.uCamWorld.value.copy(cam.matrixWorld);
    u.uPrevVP.value.copy(this.hasPrev ? this.prevVP : vp);
    // a fixed shutter: blur length does not depend on the frame rate
    u.uMotion.value = this.motionOn ? this.motion * Math.min(1.5, (1 / 60) / Math.max(this.frameDt, 1e-3)) * 1.1 : 0;
    if (this.car) {
      this.car.updateMatrixWorld();
      u.uCarInv.value.copy(this.car.matrixWorld).invert();
      u.uCarOn.value = 1;
    } else u.uCarOn.value = 0;
    this.quad.material = this.mat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
    this.prevVP.copy(vp);
    this.hasPrev = true;
  }
  dispose() { this.mat.dispose(); this.streakMat.dispose(); this.quad.dispose(); this.sA.dispose(); this.sB.dispose(); }
}

/** Camera finish in display space: slight lens fringing at the edges, vignette and film grain. */
class FinishPass extends Pass {
  private quad: FullScreenQuad;
  private mat: THREE.ShaderMaterial;
  constructor(uniforms: { uTime: { value: number } }) {
    super();
    this.mat = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: null }, uTime: uniforms.uTime, uRes: { value: new THREE.Vector2(1, 1) } },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor; uniform float uTime; uniform vec2 uRes; varying vec2 vUv;
        float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        void main() {
          vec2 d = vUv - 0.5;
          float r2 = dot(d, d);
          vec2 ca = d * 0.004 * r2 * 4.0;
          vec3 col = vec3(texture2D(tColor, vUv - ca).r, texture2D(tColor, vUv).g, texture2D(tColor, vUv + ca).b);
          col *= 1.0 - 0.42 * smoothstep(0.08, 0.55, r2);
          float g = h21(vUv * uRes + fract(uTime * 7.31) * 100.0) - 0.5;
          col += g * 0.028 * (1.0 - col * 0.6);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.quad = new FullScreenQuad(this.mat);
  }
  setSize(w: number, h: number) { this.mat.uniforms.uRes.value.set(w, h); }
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    this.mat.uniforms.tColor.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  dispose() { this.mat.dispose(); this.quad.dispose(); }
}

export interface PostOptions { width: number; height: number; pixelRatio: number; samples?: number }

/**
 * The frame: scene into a multisampled HDR target (anti-aliased edges, with depth), wet reflections,
 * atmosphere (soft shadows, fog), glow, lens (speed blur, streaks, lit rain), tone mapping, camera finish.
 */
export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
                           uniforms: { uTime: { value: number } }, o: PostOptions) {
  const pw = Math.round(o.width * o.pixelRatio), ph = Math.round(o.height * o.pixelRatio);
  const rt = new THREE.WebGLRenderTarget(pw, ph, { type: THREE.HalfFloatType, depthBuffer: false });
  const composer = new EffectComposer(renderer, rt);
  const depth = {} as DepthRef;
  const renderPass = new ScenePass(scene, camera, o.samples ?? 4, depth);
  composer.addPass(renderPass);
  const wet = new WetReflectionPass(camera, uniforms);
  wet.depth = depth;
  composer.addPass(wet);
  const atmos = new AtmospherePass(camera, uniforms);
  atmos.depth = depth;
  composer.addPass(atmos);
  const bloom = new UnrealBloomPass(new THREE.Vector2(o.width, o.height), 0.75, 0.6, 0.8);
  composer.addPass(bloom);
  const lens = new LensPass(camera, uniforms);
  lens.depth = depth;
  // the bloom pass keeps its glow-only image in its first horizontal target
  lens.bloomTex = (bloom as unknown as { renderTargetsHorizontal: THREE.WebGLRenderTarget[] }).renderTargetsHorizontal[0].texture;
  composer.addPass(lens);
  composer.addPass(new OutputPass());
  const finish = new FinishPass(uniforms);
  composer.addPass(finish);
  composer.setPixelRatio(o.pixelRatio);
  composer.setSize(o.width, o.height);
  return { composer, renderPass, wet, atmos, bloom, lens, finish };
}
