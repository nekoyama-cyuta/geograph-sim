import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { computeHydrology } from '../src/sim-core/stages/hydrology/rivers';
import { applyErosionDepositionStep } from '../src/sim-core/stages/hydrology/erosion';

describe('Stream-Power Differential Erosion and Deposition', () => {
  it('erodes soft rock strictly more than hard rock under identical slope and flow (Spec §7.2 Differential Erosion)', () => {
    const grid = getGeodesicGrid(3, 6371);

    const runWithHardness = (hardness: number) => {
      const state = createEmptyPlanetState(grid.cellCount);
      for (let i = 0; i < grid.cellCount; i++) {
        state.bedrockMeters[i] = grid.ny[i] > 0 ? 500 + grid.ny[i] * 2500 : -2000;
        state.hardness[i] = hardness;
        state.precipMmYr[i] = 1200;
        state.tempC[i] = 15;
      }
      const before = new Float32Array(state.bedrockMeters);
      const hydro = computeHydrology(grid, state, standardFantasyProfile);
      applyErosionDepositionStep(grid, state, hydro, standardFantasyProfile, 1.0);
      let totalIncision = 0;
      for (let i = 0; i < grid.cellCount; i++) {
        if (before[i] > 1000) totalIncision += Math.max(0, before[i] - state.bedrockMeters[i]);
        expect(state.sedimentMeters[i]).toBeGreaterThanOrEqual(0);
      }
      return totalIncision;
    };

    const softIncision = runWithHardness(0.25);
    const hardIncision = runWithHardness(0.9);
    expect(softIncision).toBeGreaterThan(hardIncision * 1.5);
  });
});
