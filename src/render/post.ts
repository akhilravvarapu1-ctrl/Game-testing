import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

const FS_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/**
 * Wet ground and water reflections, screen-space. Every pixel of a flat surface near street level
 * (roads, sidewalks, the river) marches the mirrored view ray through the depth buffer; where it
 * meets something on screen, that colour is reflected with Fresnel, stretched vertically the way
 * light streaks on wet asphalt, rippled by the rain, and strongest in puddles.
 */
class WetReflectionPass extends Pass {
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
        uStrength: { value: 1.0 }, uDebug: { value: 0 },
      },
      vertexShader: FS_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tRefl; uniform int uMode;
        uniform mat4 uProj; uniform mat4 uInvProj; uniform mat4 uView; uniform mat4 uCamWorld;
        uniform vec3 uCamPos; uniform float uTime; uniform vec2 uRes; uniform float uStrength; uniform int uDebug;
        varying vec2 vUv;
        float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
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
          float puddle = 1.0 - smoothstep(0.38, 0.6, pud);
          float wet = water ? 1.0 : mix(0.42, 1.0, puddle);
          if (!water && wp.y > 0.08) wet *= 0.45;                 // sidewalks: wet concrete, duller
          float dist = length(wp - uCamPos);
          if (uMode == 1) {
            // blend: wet asphalt and paving are darker than dry (water fills the pores), plus the blurred mirror
            vec4 r = texture2D(tRefl, vUv);
            float darken = water ? 0.0 : 0.38 * wet * (1.0 - smoothstep(60.0, 200.0, dist));
            vec3 col = base.rgb * (1.0 - darken) * (1.0 - 0.45 * r.a) + r.rgb;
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
          vec3 R = normalize(reflect(V, vec3(0.0, 1.0, 0.0)) + vec3(ripple.x, 0.0, ripple.y) * (water ? 0.012 : 0.005));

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
          const int N = 56;
          for (int i = 1; i <= N; i++) {
            float sN = (float(i) - 1.0 + jitter) / float(N);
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
          vec3 skyR = mix(vec3(0.045, 0.036, 0.06), vec3(0.012, 0.013, 0.028), smoothstep(0.0, 0.45, R.y));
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
    u.tDepth.value = readBuffer.depthTexture;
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
  dispose() { this.mat.dispose(); this.blurMat.dispose(); this.quad.dispose(); this.rtA.dispose(); this.rtB.dispose(); }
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

export interface PostOptions { width: number; height: number; pixelRatio: number }

/**
 * The frame: scene into a 4× multisampled HDR target (anti-aliased edges, with depth), wet
 * reflections, bloom, tone mapping, camera finish.
 */
export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
                           uniforms: { uTime: { value: number } }, o: PostOptions) {
  const pw = Math.round(o.width * o.pixelRatio), ph = Math.round(o.height * o.pixelRatio);
  const depth = new THREE.DepthTexture(pw, ph, THREE.FloatType);
  const rt = new THREE.WebGLRenderTarget(pw, ph, { type: THREE.HalfFloatType, samples: 4, depthTexture: depth });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(o.pixelRatio);
  composer.setSize(o.width, o.height);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);
  const wet = new WetReflectionPass(camera, uniforms);
  composer.addPass(wet);
  const bloom = new UnrealBloomPass(new THREE.Vector2(o.width, o.height), 0.6, 0.55, 0.9);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const finish = new FinishPass(uniforms);
  composer.addPass(finish);
  return { composer, renderPass, wet, bloom, finish };
}
