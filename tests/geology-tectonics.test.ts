import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState, BoundaryTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { createRng } from '../src/sim-core/math/prng';
import { platePartitionStage } from '../src/sim-core/stages/geology/plates';
import { tectonicsStressStage } from '../src/sim-core/stages/geology/tectonics';

describe('Layer 1 Plate Tectonics and Boundary Stress', () => {
  it('creates convergent mountain belts significantly higher than plate interiors (Spec §7.2 Orogeny)', () => {
    const grid = getGeodesicGrid(5, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    const ctx = {
      grid,
      profile: standardFantasyProfile,
      params: { seed: 'orogeny-1', subdivisionLevel: 5 },
      rng: createRng('orogeny-1'),
    };
    platePartitionStage.run(state, ctx);
    tectonicsStressStage.run(state, ctx);

    let convSum = 0;
    let convCount = 0;
    let intSum = 0;
    let intCount = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      if (state.plates[state.plateId[i]].isContinental) {
        if (state.boundaryType[i] === BoundaryTypeId.Convergent) {
          convSum += state.bedrockMeters[i];
          convCount++;
        } else if (state.boundaryType[i] === BoundaryTypeId.Interior) {
          intSum += state.bedrockMeters[i];
          intCount++;
        }
      }
    }
    expect(convCount).toBeGreaterThan(20);
    expect(convSum / convCount).toBeGreaterThan(intSum / intCount + 500);
  });

  it('generates oceanic trenches, hotspot volcanism, and keeps values finite when tectonicActivity=0', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    const ctx = {
      grid,
      profile: standardFantasyProfile,
      params: { seed: 'volcano-7', subdivisionLevel: 4 },
      rng: createRng('volcano-7'),
    };
    platePartitionStage.run(state, ctx);
    tectonicsStressStage.run(state, ctx);

    let minBedrock = Infinity;
    let maxVolc = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      expect(Number.isFinite(state.bedrockMeters[i])).toBe(true);
      expect(Number.isFinite(state.upliftRate[i])).toBe(true);
      if (state.bedrockMeters[i] < minBedrock) minBedrock = state.bedrockMeters[i];
      if (state.volcanism[i] > maxVolc) maxVolc = state.volcanism[i];
    }
    expect(minBedrock).toBeLessThan(-4500);
    expect(maxVolc).toBeGreaterThan(0.3);

    const calmProfile = {
      ...standardFantasyProfile,
      planetPhysics: { ...standardFantasyProfile.planetPhysics, tectonicActivity: 0 },
    };
    const calmState = createEmptyPlanetState(grid.cellCount);
    const calmCtx = {
      grid,
      profile: calmProfile,
      params: { seed: 'calm-1', subdivisionLevel: 4 },
      rng: createRng('calm-1'),
    };
    platePartitionStage.run(calmState, calmCtx);
    tectonicsStressStage.run(calmState, calmCtx);
    expect(calmState.bedrockMeters.every(Number.isFinite)).toBe(true);
  });
});
