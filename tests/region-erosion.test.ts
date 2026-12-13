import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { projectPlanetToRegionWorkGrid } from '../src/sim-core/region/regionProjection';
import {
  applyDropletErosion,
  applyRegionFluvialAndThermalErosion,
} from '../src/sim-core/region/regionErosion';

describe('L1 Particle Droplet, Stream-Power, and Thermal Erosion', () => {
  it('erodes soft rock significantly more than hard rock under identical slope and rainfall (Spec §6 Differential Erosion)', () => {
    const grid = getGeodesicGrid(3, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(500);
    planet.precipMmYr.fill(1200);

    const runScenario = (hardness: number) => {
      const work = projectPlanetToRegionWorkGrid(grid, planet, {
        centerCellIndex: 0, centerLat: 0, centerLon: 0, spanKm: 256, resolution: 48, haloCells: 8, seed: 'ero-1',
      });
      const N = work.paddedSize;
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          const idx = r * N + c;
          // Mountain slope descending from north (2200m) to sea on south (-100m)
          work.bedrockMeters[idx] = 2200 - (r / (N - 1)) * 2300;
          work.sedimentMeters[idx] = 0;
          work.hardness[idx] = hardness;
          work.precipMmYr[idx] = 1200;
          work.tempC[idx] = 12;
        }
      }
      const before = new Float32Array(work.bedrockMeters);
      applyDropletErosion(work, standardFantasyProfile, 'ero-1', 8000);
      applyRegionFluvialAndThermalErosion(work, standardFantasyProfile, 'ero-1');

      let incision = 0;
      for (let i = 0; i < work.cellCount; i++) {
        expect(Number.isFinite(work.bedrockMeters[i])).toBe(true);
        expect(work.sedimentMeters[i]).toBeGreaterThanOrEqual(0);
        if (before[i] > 500) {
          incision += Math.max(0, before[i] - work.bedrockMeters[i]);
        }
      }
      return incision;
    };

    const soft = runScenario(0.25);
    const hard = runScenario(0.90);
    expect(soft).toBeGreaterThan(hard * 1.5);
  });

  it('is bit-deterministic for identical seeds', () => {
    const grid = getGeodesicGrid(3, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(800);
    planet.precipMmYr.fill(1000);

    const makeRun = () => {
      const w = projectPlanetToRegionWorkGrid(grid, planet, {
        centerCellIndex: 0, centerLat: 0, centerLon: 0, spanKm: 256, resolution: 32, haloCells: 4, seed: 'det-ero',
      });
      const N = w.paddedSize;
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          w.bedrockMeters[r * N + c] = 1500 - r * 35 + Math.sin(c * 0.4) * 80;
          w.hardness[r * N + c] = 0.5;
          w.precipMmYr[r * N + c] = 1000;
        }
      }
      applyDropletErosion(w, standardFantasyProfile, 'det-ero', 3000);
      return w.bedrockMeters;
    };

    const a = makeRun();
    const b = makeRun();
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});
