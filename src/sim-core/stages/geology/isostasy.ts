import type { GeodesicGrid, PlanetGridState, SimulationStage } from '../../worldview/types';

export function applyIsostasyStep(
  grid: GeodesicGrid,
  state: PlanetGridState,
  strength = 0.22,
): void {
  const { cellCount, neighborOffsets, neighborIndices } = grid;
  const clampedStrength = Math.max(0, Math.min(0.6, strength));
  const nextBedrock = new Float32Array(cellCount);

  // Airy-style flexural relaxation: smooths unphysical sharp spikes while preserving broad ranges
  for (let i = 0; i < cellCount; i++) {
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    const deg = end - start;
    if (deg === 0) {
      nextBedrock[i] = state.bedrockMeters[i];
      continue;
    }

    let neighborSum = 0;
    for (let e = start; e < end; e++) {
      neighborSum += state.bedrockMeters[neighborIndices[e]];
    }
    const meanNeighbor = neighborSum / deg;
    const diff = meanNeighbor - state.bedrockMeters[i];

    // Stronger relaxation on extreme localized spikes; gentler on normal relief
    const spikeBoost = Math.abs(diff) > 2200 ? 1.55 : 1.0;
    const alpha = Math.min(0.65, clampedStrength * spikeBoost);

    // Subtle sediment load isostatic subsidence (rho_sed / rho_mantle ~ 0.72 over long timescales)
    const sedSubsidence = state.sedimentMeters[i] * 0.015 * clampedStrength;

    let updated = state.bedrockMeters[i] + diff * alpha - sedSubsidence;
    if (!Number.isFinite(updated)) updated = 0;
    nextBedrock[i] = Math.max(-10500, Math.min(9500, updated));
  }

  state.bedrockMeters.set(nextBedrock);
}

export const isostasyStage: SimulationStage<PlanetGridState> = {
  id: 'geology.isostasy',
  layer: 'geology',
  reads: ['bedrockMeters', 'sedimentMeters'],
  writes: ['bedrockMeters'],
  run(state, ctx) {
    applyIsostasyStep(ctx.grid, state, 0.25);
    applyIsostasyStep(ctx.grid, state, 0.15);
  },
};
