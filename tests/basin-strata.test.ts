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

  it('avoids contour-parallel sin(z) washboard inversions on sedimentary slopes and differentiates karst, arid plateau, and granite alpine landforms', () => {
    const makeTestWork = (rock: number, hard: number, precip: number, temp: number, elevSlope: number) => {
      const region = createEmptyRegionState({
        centerCellIndex: 0, centerLat: 0.45, centerLon: 0.3, spanKm: 512, resolution: 64, haloCells: 8, seed: 'arch-1',
      });
      const W = region.width;
      for (let r = 0; r < W; r++) {
        for (let c = 0; c < W; c++) {
          const idx = r * W + c;
          region.bedrockMeters[idx] = 1600 - (r - 32) * elevSlope;
          region.hardness[idx] = hard;
          region.rockType[idx] = rock;
          region.precipMmYr[idx] = precip;
          region.tempC[idx] = temp;
          region.upliftRate[idx] = rock === RockTypeId.Granite ? 220 : 60;
        }
      }
      const work = projectRegionToBasinWorkGrid(
        region,
        { centerCol: 32, centerRow: 32, spanKm: 16, resolution: 64, haloCells: 8, seed: 'arch-1' },
        6371,
      );
      applyBasinStrataAndRelief(work, standardFantasyProfile, 'arch-1');
      return work;
    };

    // 1. Humid sedimentary hillside (no periodic contour-line inversions!)
    const sed = makeTestWork(RockTypeId.Sedimentary, 0.42, 1200, 10, 600); // ~36 deg regional slope -> ~18.75 m/cell drop
    const N = sed.paddedSize;
    let total = 0;
    let reversed = 0;
    for (let c = 12; c < N - 12; c += 2) {
      for (let r = 12; r < N - 12; r++) {
        const e0 = sed.bedrockMeters[r * N + c];
        const e1 = sed.bedrockMeters[(r + 1) * N + c];
        total++;
        if (e1 >= e0) reversed++;
      }
    }
    expect(reversed / Math.max(1, total)).toBeLessThan(0.04);

    // 2. Landform diversity: Humid Limestone Karst vs Granite Alpine vs Arid Sedimentary Plateau
    // must produce genuinely distinct elevation residuals (low mutual correlation of added micro-relief!)
    const karst = makeTestWork(RockTypeId.Limestone, 0.50, 1400, 14, 40);
    const arid = makeTestWork(RockTypeId.Sedimentary, 0.45, 160, 18, 40);
    const alpine = makeTestWork(RockTypeId.Granite, 0.85, 900, -4, 40);

    const residuals = (w: typeof karst) => {
      const out: number[] = [];
      for (let r = 10; r < N - 10; r += 2) {
        for (let c = 10; c < N - 10; c += 2) {
          const i = r * N + c;
          out.push(w.bedrockMeters[i] + w.sedimentMeters[i] - w.baselineL1Elev[i]);
        }
      }
      return out;
    };
    const rKarst = residuals(karst);
    const rArid = residuals(arid);
    const rAlpine = residuals(alpine);

    // Karst vs Alpine and Arid vs Karst must not be carbon-copy scaled noise (correlation < 0.72)
    expect(pearson(rKarst, rAlpine)).toBeLessThan(0.72);
    expect(pearson(rKarst, rArid)).toBeLessThan(0.72);
  });
});
