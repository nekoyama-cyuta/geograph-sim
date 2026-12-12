import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { runPriorityFlood } from '../src/sim-core/stages/hydrology/priorityFlood';
import { computeHydrology } from '../src/sim-core/stages/hydrology/rivers';

describe('Hydrology Priority-Flood and Flow Accumulation', () => {
  it('eliminates all non-lake isolated micro-depressions on land (Spec §7.2 Continuity)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    for (let i = 0; i < grid.cellCount; i++) {
      if (grid.ny[i] > 0) {
        const pit = i % 17 === 0 ? -120 : 0;
        state.bedrockMeters[i] = 200 + grid.ny[i] * 2000 + pit;
      } else {
        state.bedrockMeters[i] = -2000;
      }
      state.precipMmYr[i] = 800;
    }

    const res = computeHydrology(grid, state, standardFantasyProfile);

    let isolatedPits = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
      if (elev > 0 && state.isLake[i] === 0) {
        if (res.receiver[i] < 0) isolatedPits++;
        else expect(res.drainageElev[res.receiver[i]]).toBeLessThan(res.drainageElev[i]);
      }
    }
    expect(isolatedPits).toBe(0);
  });

  it('retains a large deep inland basin as an inland lake and handles all-ocean/all-land grids (Review Focus #1 & #4)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    for (let i = 0; i < grid.cellCount; i++) {
      if (grid.ny[i] > 0.1) {
        const dist = Math.acos(Math.min(1, Math.max(-1, grid.ny[i])));
        state.bedrockMeters[i] = dist < 0.35 ? 300 : 1200;
      } else {
        state.bedrockMeters[i] = -2000;
      }
      state.precipMmYr[i] = 600;
    }
    computeHydrology(grid, state, standardFantasyProfile);
    let lakeCells = 0;
    for (let i = 0; i < grid.cellCount; i++) if (state.isLake[i] === 1) lakeCells++;
    expect(lakeCells).toBeGreaterThan(5);

    for (const fillElev of [-3000, 500]) {
      const ext = createEmptyPlanetState(grid.cellCount);
      ext.bedrockMeters.fill(fillElev);
      ext.precipMmYr.fill(500);
      const r = runPriorityFlood(grid, ext);
      expect(r.drainageElev.every(Number.isFinite)).toBe(true);
    }
  });
});
