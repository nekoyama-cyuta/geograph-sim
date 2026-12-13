import { describe, it, expect } from 'vitest';
import { createEmptyRegionState } from '../src/sim-core/region/types';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { projectRegionToBasinWorkGrid } from '../src/sim-core/basin/basinProjection';
import {
  applyBasinDropletErosion,
  applyBasinFluvialAndTalusErosion,
} from '../src/sim-core/basin/basinErosion';

function makeSlopeBasin(hardVal: number, seed: string) {
  const region = createEmptyRegionState({
    centerCellIndex: 0, centerLat: 0.3, centerLon: 0.2, spanKm: 512, resolution: 64, haloCells: 8, seed,
  });
  const work = projectRegionToBasinWorkGrid(
    region,
    { centerCol: 32, centerRow: 32, spanKm: 4, resolution: 64, haloCells: 8, seed },
    6371,
  );
  const N = work.paddedSize;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const idx = r * N + c;
      // Uniform sloped hillside (62.5 m/px): ~600m at north -> ~20m at south
      work.bedrockMeters[idx] = 600 - r * 7.2 + Math.sin(c * 0.35) * 4;
      work.sedimentMeters[idx] = 0;
      work.hardness[idx] = hardVal;
      work.rockType[idx] = RockTypeId.Sedimentary;
      work.precipMmYr[idx] = 1400;
      work.tempC[idx] = 12;
      work.boundaryInflow[idx] = 0;
      work.inletMask[idx] = 0;
    }
  }
  return work;
}

describe('L2 Strata-Coupled Droplet, Stream-Power & Talus Erosion', () => {
  it('erodes hard rock strata strictly less than soft rock strata under identical slope and rainfall', () => {
    const hardWork = makeSlopeBasin(0.88, 'ero-diff');
    const softWork = makeSlopeBasin(0.22, 'ero-diff');

    const initHard = new Float32Array(hardWork.bedrockMeters);
    const initSoft = new Float32Array(softWork.bedrockMeters);

    applyBasinDropletErosion(hardWork, standardFantasyProfile, 'ero-diff', 18000);
    applyBasinFluvialAndTalusErosion(hardWork, standardFantasyProfile, 'ero-diff');

    applyBasinDropletErosion(softWork, standardFantasyProfile, 'ero-diff', 18000);
    applyBasinFluvialAndTalusErosion(softWork, standardFantasyProfile, 'ero-diff');

    let hardLoss = 0;
    let softLoss = 0;
    const N = hardWork.paddedSize;
    for (let r = 10; r < N - 14; r++) {
      for (let c = 10; c < N - 10; c++) {
        const idx = r * N + c;
        hardLoss += Math.max(0, initHard[idx] - (hardWork.bedrockMeters[idx] + hardWork.sedimentMeters[idx]));
        softLoss += Math.max(0, initSoft[idx] - (softWork.bedrockMeters[idx] + softWork.sedimentMeters[idx]));
      }
    }

    expect(softLoss).toBeGreaterThan(hardLoss * 1.4);
    expect(hardLoss).toBeGreaterThan(0);

    for (let i = 0; i < softWork.cellCount; i++) {
      if (!Number.isFinite(softWork.bedrockMeters[i]) || softWork.sedimentMeters[i] < 0) {
        throw new Error(`Invalid post-erosion value at ${i}`);
      }
    }
  });

  it('is strictly bit-deterministic across repeated runs and deposits talus below steep cliffs', () => {
    const a = makeSlopeBasin(0.45, 'ero-det');
    const b = makeSlopeBasin(0.45, 'ero-det');
    const N = a.paddedSize;
    // Create a sheer vertical cliff step across the middle row to trigger repose-angle talus creep
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const h = r < N / 2 ? 720 : 420;
        a.bedrockMeters[idx] = h;
        b.bedrockMeters[idx] = h;
      }
    }

    applyBasinDropletErosion(a, standardFantasyProfile, 'ero-det', 8000);
    applyBasinFluvialAndTalusErosion(a, standardFantasyProfile, 'ero-det');

    applyBasinDropletErosion(b, standardFantasyProfile, 'ero-det', 8000);
    applyBasinFluvialAndTalusErosion(b, standardFantasyProfile, 'ero-det');

    // Bit-exact match
    for (let i = 0; i < a.cellCount; i++) {
      if (a.bedrockMeters[i] !== b.bedrockMeters[i] || a.sedimentMeters[i] !== b.sedimentMeters[i]) {
        throw new Error(`Non-deterministic erosion at cell ${i}`);
      }
    }

    // Talus sediment deposited right at the foot of the cliff
    const footRow = (N >> 1) + 1;
    let footSed = 0;
    for (let c = 10; c < N - 10; c++) {
      footSed += a.sedimentMeters[footRow * N + c];
    }
    expect(footSed).toBeGreaterThan(10);
  });
});
