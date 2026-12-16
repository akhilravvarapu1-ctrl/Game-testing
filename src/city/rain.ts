import * as THREE from 'three';
import { weatherU } from '../render/weather';

/**
 * Rain: a fixed set of short line streaks in a box that wraps around the camera.
 * All motion happens in the vertex shader, so the CPU cost is one uniform per frame.
 * The weather sets how many streaks are drawn, how bright and long they are and how hard the wind
 * slants them: from a thin drizzle to a downpour.
 */
export function buildRain(count = 32000, box = new THREE.Vector3(90, 46, 90)) {
  const pos = new Float32Array(count * 2 * 3);
  const end = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = Math.random() * box.x, y = Math.random() * box.y, z = Math.random() * box.z;
    for (let k = 0; k < 2; k++) {
      pos.set([x, y, z], (i * 2 + k) * 3);
      end[i * 2 + k] = k;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uCam: { value: new THREE.Vector3() }, uBox: { value: box }, uRain: weatherU.uRain, uFall: { value: 0 }, uWind: { value: 0 } },
    vertexShader: /* glsl */ `
      attribute float aEnd;
      uniform vec3 uCam; uniform vec3 uBox; uniform float uRain;
      uniform float uFall;   // integrated fall time (faster in heavy rain)
      uniform float uWind;   // integrated wind drift, m
      varying float vA;
      void main() {
        vec3 p = position;
        float speed = 16.0 + fract(p.x * 1.37 + p.z * 0.71) * 6.0;
        float wind = 1.0 + uRain * 3.5;
        p.y -= uFall * speed;
        p.x += uWind;
        // wrap into a box centred on the camera
        vec3 o = uCam - uBox * 0.5;
        p = o + mod(p - o, uBox);
        p.y -= aEnd * (0.45 + fract(position.z * 3.1) * 0.35) * (0.8 + uRain * 0.6);     // streak length
        p.x -= aEnd * 0.07 * wind;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float d = length(mv.xyz);
        vA = (1.0 - aEnd * 0.6) * smoothstep(1.0, 5.0, d) * (1.0 - smoothstep(25.0, 45.0, d));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vA; uniform float uRain;
      void main() { gl_FragColor = vec4(vec3(0.55, 0.65, 0.8) * vA * (0.13 + 0.12 * uRain), 1.0); }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  lines.name = 'rain';
  return {
    object: lines,
    update(cam: THREE.Vector3, density = 1, dt = 1 / 60) {
      const r = weatherU.uRain.value;
      mat.uniforms.uCam.value.copy(cam);
      mat.uniforms.uFall.value += dt * (1 + 0.25 * r);
      mat.uniforms.uWind.value += dt * (1 + 3.5 * r);
      // drizzle: a fifth of the streaks; downpour: all of them
      const n = Math.round(count * (0.2 + 0.8 * weatherU.uRain.value) * density);
      geo.setDrawRange(0, n * 2);
    },
  };
}
