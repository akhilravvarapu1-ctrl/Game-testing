/**
 * The four cars on the start menu. They share one body (the Halo GT model) and differ in paint,
 * accent lights, handling and engine: a light, eager four-cylinder; the balanced six; a loose,
 * tail-happy eight; and a heavy grand tourer with a deep twelve.
 */
import * as THREE from 'three';
import { HALO_GT, type Spec } from './physics';

export interface EngineVoice {
  /** Firing pulses per crankshaft turn (cylinders / 2): sets the engine note's pitch. */
  pulses: number;
  /** 0..1: uneven firing (a burble), strongest at low revs. */
  rough: number;
  /** Brightness of the note (low-pass opening). */
  bright: number;
}

export interface CarDef {
  id: string;
  name: string;
  blurb: string;
  paint: number;
  /** Clear coat: metalness and roughness of the paint. */
  metal: number;
  rough: number;
  /** Calipers, trim accents, underglow and daytime lights. */
  accent: number;
  spec: Spec;
  engine: EngineVoice;
  /** For the menu bars, 0..1. */
  stats: { power: number; grip: number; weight: number; drift: number };
}

const scaleTorque = (k: number, shift = 0): [number, number][] =>
  HALO_GT.torque.map(([r, t]) => [r + shift, Math.round(t * k)] as [number, number]);

export const CARS: CarDef[] = [
  {
    id: 'kite', name: 'Kite', blurb: 'Light, sharp and quick to turn. Revs to 8,600.',
    paint: 0x10a7b8, metal: 0.55, rough: 0.28, accent: 0xfff27a,
    spec: { ...HALO_GT, mass: 1260, izz: 1980, torque: scaleTorque(0.7, 700), redline: 8600, finalDrive: 3.95,
            steerSpeed: 2.9, rearGrip: 1.16, mu: 1.04, brakeForce: 16200, dragK: 0.44 },
    engine: { pulses: 2, rough: 0.05, bright: 1.25 },
    stats: { power: 0.55, grip: 0.9, weight: 0.3, drift: 0.45 },
  },
  {
    id: 'halo', name: 'Halo GT', blurb: 'The all-rounder. Mid-engined six, rear-wheel drive.',
    paint: 0xccd1db, metal: 0.65, rough: 0.22, accent: 0x2ff3ff,
    spec: HALO_GT,
    engine: { pulses: 3, rough: 0.1, bright: 1 },
    stats: { power: 0.75, grip: 0.8, weight: 0.55, drift: 0.65 },
  },
  {
    id: 'vanta', name: 'Vanta', blurb: 'Black, loud and loose. The tail comes round easily.',
    paint: 0x0b0b10, metal: 0.4, rough: 0.18, accent: 0xff2f9a,
    spec: { ...HALO_GT, mass: 1430, izz: 2250, torque: scaleTorque(1.17, -500), redline: 7000, rearGrip: 1.05,
            tyreB: [10.5, 13], tyreC: [1.35, 1.38], steerOver: 1.6 },
    engine: { pulses: 4, rough: 0.45, bright: 0.85 },
    stats: { power: 0.88, grip: 0.62, weight: 0.5, drift: 0.95 },
  },
  {
    id: 'mule', name: 'Mule', blurb: 'Heavy grand tourer. Huge pull, long gears, big brakes.',
    paint: 0x7a1424, metal: 0.6, rough: 0.3, accent: 0xffa53a,
    spec: { ...HALO_GT, mass: 1820, izz: 2950, cgHeight: 0.5, torque: scaleTorque(1.38, -800), redline: 6800,
            finalDrive: 3.3, brakeForce: 21000, steerSpeed: 2.0, mu: 0.98, rearGrip: 1.18, dragK: 0.4 },
    engine: { pulses: 6, rough: 0.08, bright: 0.7 },
    stats: { power: 0.95, grip: 0.7, weight: 0.95, drift: 0.4 },
  },
];

export function carById(id: string | null) {
  return CARS.find((c) => c.id === id) ?? CARS[1];
}

const ACCENT_MATS = new Set(['Caliper', 'AccentCyan', 'Underglow', 'DRL', 'AmbientLight', 'ScreenAccent']);

/** Repaint a car model: body colour and the accent colour on calipers, trim, underglow and lights. */
export function paintCar(root: THREE.Object3D, def: CarDef) {
  const accent = new THREE.Color(def.accent);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      const sm = mat as THREE.MeshStandardMaterial;
      if (sm.name === 'Paint') {
        sm.color.setHex(def.paint);
        sm.metalness = def.metal;
        sm.roughness = def.rough;
      } else if (ACCENT_MATS.has(sm.name)) {
        // keep each material's own brightness, change only its hue
        const keep = (c: THREE.Color) => {
          const l = Math.max(c.r, c.g, c.b);
          if (l > 0) c.copy(accent).multiplyScalar(l / Math.max(accent.r, accent.g, accent.b));
        };
        if (sm.userData.baseColor === undefined) {
          sm.userData.baseColor = sm.color.clone();
          sm.userData.baseEmissive = sm.emissive.clone();
        }
        sm.color.copy(sm.userData.baseColor); keep(sm.color);
        sm.emissive.copy(sm.userData.baseEmissive); keep(sm.emissive);
      }
    }
  });
}
