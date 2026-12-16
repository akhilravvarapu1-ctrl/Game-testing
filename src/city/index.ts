import * as THREE from 'three';
import { Rng } from '../util/rng';
import { buildLayout } from './layout';
import { makePieces } from './pieces';
import { buildBuildings } from './buildings';
import { buildRoads } from './roads';
import { buildSigns } from './signs';
import { buildProps } from './props';
import { buildTerrain } from './water';
import { Traffic } from '../sim/traffic';
import { People } from '../sim/people';

export const CITY_SEED = 20261216;

export function buildCity(scene: THREE.Scene, opts: { cars?: number } = {}) {
  const t0 = performance.now();
  const rng = new Rng(CITY_SEED);
  const root = new THREE.Group();
  root.name = 'city';
  scene.add(root);

  const layout = buildLayout();
  const pieces = makePieces();
  const { fronts, plazas } = buildBuildings(layout, pieces, rng.fork(1));
  const pieceCounts: Record<string, number> = {};
  for (const [name, p] of Object.entries(pieces)) {
    p.build(root);
    pieceCounts[name] = p.count;
  }
  buildRoads(layout, root);
  const signs = buildSigns(fronts, rng.fork(2), root);
  const props = buildProps(layout, plazas, rng.fork(3), root);
  const terrain = buildTerrain(layout, root);
  const traffic = new Traffic(layout, rng.fork(4), opts.cars ?? 1400, root);
  const people = new People(layout, rng.fork(5), root);
  const buildMs = performance.now() - t0;

  return {
    layout, traffic, people, root,
    stats: {
      buildMs,
      pieces: pieceCounts,
      buildings: Object.values(pieceCounts).reduce((a, b) => a + b, 0),
      signs: signs.count,
      ...props.counts,
      cars: traffic.cars.length,
      people: people.walkers.length,
      roadNodes: layout.nodes.length,
      roadSegments: layout.segs.length,
      lanes: traffic.lanes.length,
    },
    update(dt: number, time: number, cam: THREE.Vector3) {
      traffic.update(dt, time, cam);
      people.update(dt, cam);
      props.update(time);
      terrain.update(time);
    },
  };
}
