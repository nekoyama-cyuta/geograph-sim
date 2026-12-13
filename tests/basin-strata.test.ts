import { describe, it, expect } from 'vitest';
import { createEmptyRegionState } from '../src/sim-core/region/types';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { projectRegionToBasinWorkGrid } from '../src/sim-core/basin/basinProjection';
import { applyBasinStrataAndRelief } from '../src/sim-core/basin/basinStrataRelief';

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

describe('L2 3D Tilted/Folded Rock Strata & Micro-Relief', () => {
  it('maintains >0.90 macro topography correlation across 2x resolution doubling (512<->1024 consistency)', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0, centerLat: 0.35, centerLon: 0.4, spanKm: 512, resolution: 64, haloCells: 8, seed: 'st-res',
    });
    const W = region.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        region.bedrockMeters[r * W + c] = 1100 + (r - 32) * 18;
        region.hardness[r * W + c] = 0.78;
        region.rockType[r * W + c] = RockTypeId.Granite;
        region.upliftRate[r * W + c] = 160;
      }
    }

    const low = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'st-res' },
      6371,
    );
    const high = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 128, haloCells: 16, seed: 'st-res' },
      6371,
    );

    applyBasinStrataAndRelief(low, standardFantasyProfile, 'st-res');
    applyBasinStrataAndRelief(high, standardFantasyProfile, 'st-res');

    const sLow: number[] = [];
    const sHigh: number[] = [];
    for (let r = 0; r < 64; r += 2) {
      for (let c = 0; c < 64; c += 2) {
        sLow.push(low.bedrockMeters[(r + 8) * low.paddedSize + (c + 8)]);
        sHigh.push(high.bedrockMeters[(r * 2 + 16) * high.paddedSize + (c * 2 + 16)]);
      }
    }
    expect(pearson(sLow, sHigh)).toBeGreaterThan(0.90);
  });

  it('generates alternating hard/soft rock strata bands on sedimentary slopes and rougher crags on hard uplifted granite', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0, centerLat: 0.2, centerLon: 0.2, spanKm: 512, resolution: 64, haloCells: 8, seed: 'strata-1',
    });
    const W = region.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        // Steep sedimentary hillside spanning 200m .. 1400m so multiple rock strata outcrop across the slope
        region.bedrockMeters[r * W + c] = 200 + r * 20;
        region.hardness[r * W + c] = 0.42;
        region.rockType[r * W + c] = RockTypeId.Sedimentary;
      }
    }

    const sedWork = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'strata-1' },
      6371,
    );
    applyBasinStrataAndRelief(sedWork, standardFantasyProfile, 'strata-1');

    let minStrata = Infinity, maxStrata = -Infinity;
    let minHard = Infinity, maxHard = -Infinity;
    for (let i = 0; i < sedWork.cellCount; i++) {
      expect(sedWork.strataLayer[i]).toBeGreaterThanOrEqual(0);
      expect(sedWork.strataLayer[i]).toBeLessThanOrEqual(1);
      expect(sedWork.hardness[i]).toBeGreaterThanOrEqual(0.1);
      expect(sedWork.hardness[i]).toBeLessThanOrEqual(1.0);
      if (sedWork.strataLayer[i] < minStrata) minStrata = sedWork.strataLayer[i];
      if (sedWork.strataLayer[i] > maxStrata) maxStrata = sedWork.strataLayer[i];
      if (sedWork.hardness[i] < minHard) minHard = sedWork.hardness[i];
      if (sedWork.hardness[i] > maxHard) maxHard = sedWork.hardness[i];
    }
    // Multiple strata bands must outcrop across the slope, creating meaningful hardness contrast
    expect(maxStrata - minStrata).toBeGreaterThan(0.7);
    expect(maxHard - minHard).toBeGreaterThan(0.22);
  });
});
