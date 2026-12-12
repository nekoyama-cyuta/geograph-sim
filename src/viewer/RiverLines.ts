import * as THREE from 'three';
import type { GeodesicGrid, PlanetGridState } from '../sim-core/worldview/types';

export function buildRiverLinesGroup(
  grid: GeodesicGrid,
  state: PlanetGridState,
  exaggeration: number,
): THREE.Group {
  const group = new THREE.Group();
  if (state.rivers.length === 0) return group;

  const scale = exaggeration / (grid.radiusKm * 1000);
  const maxRiverFlow = state.rivers[0]?.maxFlow || 1;

  // Bucket rivers into 3 visual tiers by discharge so major continental rivers read clearly
  const buckets: number[][] = [[], [], []];

  for (const river of state.rivers) {
    const cells = river.cells;
    if (cells.length < 2) continue;
    const rel = river.maxFlow / maxRiverFlow;
    const tier = rel > 0.35 ? 2 : rel > 0.12 ? 1 : 0;
    const out = buckets[tier];

    for (let k = 0; k < cells.length - 1; k++) {
      const a = cells[k];
      const b = cells[k + 1];
      const ea = Math.max(0, state.bedrockMeters[a] + state.sedimentMeters[a]);
      const eb = Math.max(0, state.bedrockMeters[b] + state.sedimentMeters[b]);
      const ra = 1.0 + ea * scale + 0.0022;
      const rb = 1.0 + eb * scale + 0.0022;
      out.push(
        grid.nx[a] * ra,
        grid.ny[a] * ra,
        grid.nz[a] * ra,
        grid.nx[b] * rb,
        grid.ny[b] * rb,
        grid.nz[b] * rb,
      );
    }
  }

  const tierStyles = [
    { color: '#4db8e8', opacity: 0.55 },
    { color: '#38bdf8', opacity: 0.78 },
    { color: '#7dd3fc', opacity: 0.96 },
  ];

  for (let t = 0; t < 3; t++) {
    if (buckets[t].length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(buckets[t], 3));
    const mat = new THREE.LineBasicMaterial({
      color: tierStyles[t].color,
      transparent: true,
      opacity: tierStyles[t].opacity,
    });
    const segs = new THREE.LineSegments(geo, mat);
    segs.renderOrder = 4;
    group.add(segs);
  }

  return group;
}
