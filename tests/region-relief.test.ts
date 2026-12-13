import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState, RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { projectPlanetToRegionWorkGrid } from '../src/sim-core/region/regionProjection';
import { applyRegionStructuralRelief } from '../src/sim-core/region/regionRelief';

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return Math.sqrt(da * db) > 0 ? num / Math.sqrt(da * db) : 0;
}

describe('L1 Lithology & Tectonics Structural Relief', () => {
  it('preserves macro topography across 2x resolution doubling via global 3D sphere sampling (Review Focus #4)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(1200);
    planet.hardness.fill(0.85);
    planet.rockType.fill(RockTypeId.Granite);
    planet.upliftRate.fill(180);

    const wLow = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0, centerLat: 0.3, centerLon: 0.4, spanKm: 512, resolution: 64, haloCells: 8, seed: 'res-test',
    });
    const wHigh = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0, centerLat: 0.3, centerLon: 0.4, spanKm: 512, resolution: 128, haloCells: 16, seed: 'res-test',
    });

    applyRegionStructuralRelief(wLow, standardFantasyProfile, 'res-test');
    applyRegionStructuralRelief(wHigh, standardFantasyProfile, 'res-test');

    // Compare interior cropped samples at matching physical positions
    const samplesLow: number[] = [];
    const samplesHigh: number[] = [];
    for (let r = 0; r < 64; r += 2) {
      for (let c = 0; c < 64; c += 2) {
        const iLow = (r + 8) * wLow.paddedSize + (c + 8);
        const iHigh = (r * 2 + 16) * wHigh.paddedSize + (c * 2 + 16);
        samplesLow.push(wLow.bedrockMeters[iLow]);
        samplesHigh.push(wHigh.bedrockMeters[iHigh]);
      }
    }
    expect(pearson(samplesLow, samplesHigh)).toBeGreaterThan(0.90);
  });

  it('produces distinctly rougher alpine relief on hard high-uplift orogens than soft sedimentary plains and suppresses ridges along river corridors', () => {
    const grid = getGeodesicGrid(4, 6371);

    const makeStats = (rock: RockTypeId, hardness: number, uplift: number, baseElev: number, corridor: number) => {
      const planet = createEmptyPlanetState(grid.cellCount);
      planet.bedrockMeters.fill(baseElev);
      planet.hardness.fill(hardness);
      planet.rockType.fill(rock);
      planet.upliftRate.fill(uplift);
      const work = projectPlanetToRegionWorkGrid(grid, planet, {
        centerCellIndex: 0, centerLat: 0.2, centerLon: 0.2, spanKm: 512, resolution: 64, haloCells: 8, seed: 'grammar-1',
      });
      work.riverCorridorMask.fill(corridor);
      applyRegionStructuralRelief(work, standardFantasyProfile, 'grammar-1');
      let mean = 0;
      for (let i = 0; i < work.cellCount; i++) mean += work.bedrockMeters[i];
      mean /= work.cellCount;
      let vSum = 0;
      for (let i = 0; i < work.cellCount; i++) vSum += (work.bedrockMeters[i] - mean) ** 2;
      return { mean, std: Math.sqrt(vSum / work.cellCount) };
    };

    const orogen = makeStats(RockTypeId.Metamorphic, 0.9, 220, 1800, 0);
    const plain = makeStats(RockTypeId.Sedimentary, 0.35, 5, 220, 0);
    const corridorValley = makeStats(RockTypeId.Metamorphic, 0.9, 220, 1800, 0.9);

    expect(orogen.std).toBeGreaterThan(plain.std * 2.2);
    expect(corridorValley.mean).toBeLessThan(orogen.mean - 80);
  });
});
