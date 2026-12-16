/**
 * Night sky dome: two layers of rain clouds drifting with the wind, lit from below by the city
 * (the glow colour follows the night's cycle), thicker and lower in heavy rain, with stars and a
 * hazy moon in the gaps when the rain is light, and lightning lighting the clouds from inside.
 */
import * as THREE from 'three';
import { weatherU } from './weather';

export function buildSky(uTime: { value: number }) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { uTime, ...weatherU, uFlashPos: { value: new THREE.Vector2(0.3, -0.6) } },
    vertexShader: /* glsl */ `varying vec3 vDir;
      void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform float uTime, uRain, uFlash, uPhase;
      uniform vec2 uCloud, uFlashPos;
      uniform vec3 uSkyZenith, uSkyHorizon, uGlow;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * n(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
      void main(){
        vec3 d = normalize(vDir);
        float y = max(d.y, 0.0);
        // base gradient: city-lit haze at the horizon, dark overhead
        vec3 col = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.5, y));
        col += uGlow * 0.05 * exp(-y * 14.0);
        // clouds: a flat deck projected onto the dome; heavy rain fills the sky in
        vec2 q = d.xz / (y + 0.09);
        float cover = mix(0.62, 0.18, uRain);                   // threshold: lower = more cloud
        float c1 = fbm(q * 0.55 + uCloud * 1.0);
        float c2 = fbm(q * 1.3 - uCloud.yx * 1.7 + 4.0);
        float dens = smoothstep(cover, cover + 0.35, c1 * 0.7 + c2 * 0.45);
        // stars and the moon only show through gaps
        float clear = (1.0 - dens) * (1.0 - uRain * 0.9) * smoothstep(0.08, 0.35, y);
        vec2 sp = d.xz / (d.y + 1.0) * 380.0;
        float star = step(0.9965, h(floor(sp))) * h(floor(sp) + 3.0);
        col += vec3(0.75, 0.8, 1.0) * star * clear * (0.5 + 0.5 * sin(uTime * 3.0 + h(floor(sp)) * 40.0));
        vec3 moonDir = normalize(vec3(-0.45, 0.42 + 0.1 * sin(uPhase * 6.283), -0.78));
        float md = dot(d, moonDir);
        col += vec3(0.85, 0.88, 1.0) * (smoothstep(0.9993, 0.9996, md) * 1.6 + pow(max(md, 0.0), 400.0) * 0.25) * (clear * 0.9 + 0.1 * (1.0 - dens));
        // cloud colour: dark tops, bellies lit by the city, thicker in rain
        float belly = exp(-y * 4.0);
        vec3 cloud = mix(vec3(0.018, 0.017, 0.028), uGlow * 0.22, belly * (0.55 + 0.45 * c2));
        cloud *= 0.7 + 0.6 * c1;
        col = mix(col, cloud, dens * smoothstep(0.0, 0.06, y + 0.02));
        // lightning lights the clouds from inside, strongest around the strike
        float lf = exp(-length(d.xz / (y + 0.2) - uFlashPos * 2.0) * 0.7);
        col += vec3(0.6, 0.65, 0.9) * uFlash * (0.15 + 0.85 * lf) * (0.3 + dens) * (0.6 + 0.4 * c2);
        // below the horizon: blend into the fog
        col = mix(col, uSkyHorizon * 0.9, smoothstep(0.0, -0.08, d.y));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1200, 48, 24), mat);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  sky.name = 'sky';
  return {
    object: sky,
    strike() { mat.uniforms.uFlashPos.value.set(Math.random() * 2 - 1, Math.random() * 2 - 1); },
  };
}
