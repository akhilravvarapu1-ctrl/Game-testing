import * as THREE from 'three';
import { shared } from './materials';

/**
 * Rain: a fixed set of short line streaks in a box that wraps around the camera.
 * All motion happens in the vertex shader, so the CPU cost is one uniform per frame.
 */
export function buildRain(count = 14000, box = new THREE.Vector3(90, 46, 90)) {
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
    uniforms: { uTime: shared.uTime, uCam: { value: new THREE.Vector3() }, uBox: { value: box }, uFogDensity: { value: 0.0024 } },
    vertexShader: /* glsl */ `
      attribute float aEnd;
      uniform float uTime; uniform vec3 uCam; uniform vec3 uBox;
      varying float vA;
      void main() {
        vec3 p = position;
        float speed = 16.0 + fract(p.x * 1.37 + p.z * 0.71) * 6.0;
        p.y -= uTime * speed;
        p.x += uTime * 1.2;                               // a light wind
        // wrap into a box centred on the camera
        vec3 o = uCam - uBox * 0.5;
        p = o + mod(p - o, uBox);
        p.y -= aEnd * (0.55 + fract(position.z * 3.1) * 0.35);     // streak length
        p.x -= aEnd * 0.07;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float d = length(mv.xyz);
        vA = (1.0 - aEnd * 0.6) * smoothstep(1.0, 5.0, d) * (1.0 - smoothstep(25.0, 45.0, d));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main() { gl_FragColor = vec4(vec3(0.55, 0.65, 0.8) * vA * 0.2, 1.0); }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  lines.name = 'rain';
  return {
    object: lines,
    update(cam: THREE.Vector3) {
      mat.uniforms.uCam.value.copy(cam);
    },
  };
}
