import type { PlanetGridState, SimulationStage } from '../../worldview/types';
import { computeClimateFields } from '../climate/atmosphere';
import { applyErosionDepositionStep } from '../hydrology/erosion';
import { computeHydrology } from '../hydrology/rivers';
import { applyIsostasyStep } from './isostasy';

function calibrateSeaLevelToTarget(
  state: PlanetGridState,
  cellAreasKm2: Float32Array,
  targetLandRatio: number,
): void {
  const n = state.cellCount;
  if (n === 0) return;

  let totalArea = 0;
  let landArea = 0;
  const elevs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const e = state.bedrockMeters[i] + state.sedimentMeters[i];
    elevs[i] = e;
    totalArea += cellAreasKm2[i];
    if (e > 0) landArea += cellAreasKm2[i];
  }

  const currentRatio = totalArea > 0 ? landArea / totalArea : 0;
  const clampedTarget = Math.max(0.02, Math.min(0.98, targetLandRatio));
  const tolerance = Math.min(0.055, clampedTarget * 0.4, (1 - clampedTarget) * 0.4);
  if (currentRatio > 0 && currentRatio < 1 && Math.abs(currentRatio - clampedTarget) <= tolerance) {
    return;
  }

  // Uniform elevation datum adjustment preserves all physical gradients, valleys, and mountain relief
  const sorted = Float32Array.from(elevs).sort();
  const seaLevelIdx = Math.max(
    0,
    Math.min(n - 1, Math.floor((1 - clampedTarget) * (n - 1))),
  );
  const shift = -sorted[seaLevelIdx];
  const appliedShift = Math.max(-4500, Math.min(4500, shift));
  for (let i = 0; i < n; i++) {
    state.bedrockMeters[i] += appliedShift;
  }
}

export const geologicalEpochStage: SimulationStage<PlanetGridState> = {
  id: 'geology.epochs',
  layer: 'climate_hydrology',
  reads: ['bedrockMeters', 'sedimentMeters', 'upliftRate', 'hardness'],
  writes: [
    'bedrockMeters',
    'sedimentMeters',
    'tempC',
    'precipMmYr',
    'windEast',
    'windNorth',
    'flowAccum',
    'waterSurfaceMeters',
    'isLake',
    'soilMoisture',
    'slopeRad',
  ],
  run(state, ctx) {
    const { grid, profile } = ctx;
    const epochs = Math.max(0, Math.min(40, Math.floor(profile.erosion.epochs)));
    const dtUplift = epochs > 0 ? 1.8 / epochs : 0;
    const midEpoch = Math.floor(epochs / 2);

    // Initial climate pass before erosion epochs begin
    computeClimateFields(grid, state, profile);

    for (let e = 0; e < epochs; e++) {
      // 1. Incremental tectonic uplift/subsidence
      for (let i = 0; i < grid.cellCount; i++) {
        state.bedrockMeters[i] += state.upliftRate[i] * dtUplift;
      }

      // 2. Refresh climate at midpoint as mountains rise & shift rain shadows
      if (e > 0 && e === midEpoch) {
        computeClimateFields(grid, state, profile);
      }

      // 3. Hydrology (skip polyline extraction during intermediate epochs for speed)
      const hydro = computeHydrology(grid, state, profile, false);

      // 4. Stream-Power incision, deposition, and hillslope diffusion
      applyErosionDepositionStep(grid, state, hydro, profile, 1.0);

      // 5. Gentle flexural isostatic compensation
      if (e % 3 === 2) {
        applyIsostasyStep(grid, state, 0.08);
      }
    }

    // Balance sea-level datum if tectonic/erosional drift moved land ratio far from target
    calibrateSeaLevelToTarget(state, grid.cellAreasKm2, profile.planetPhysics.targetLandRatio);

    // Final consistent climate + hydrology + major river network extraction
    computeClimateFields(grid, state, profile);
    computeHydrology(grid, state, profile, true);
  },
};
