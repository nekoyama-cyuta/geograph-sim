import { describe, it, expect } from 'vitest';
import { createEmptyBasinState } from '../src/sim-core/basin/types';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { projectBasinToFieldWorkGrid } from '../src/sim-core/field/fieldProjection';
import { applyFieldMicroStrataAndRelief } from '../src/sim-core/field/fieldMicroRelief';
import {
  applyFieldMicroErosion,
  computeFieldHydrologyAndRapids,
} from '../src/sim-core/field/fieldHydrologyErosion';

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

describe('L3 Micro-Strata Relief, Erosion, Manning Rapids & Wetness Mask', () => {
  it('maintains >0.90 macro consistency across 2x resolution doubling in micro-strata relief', () => {
    const basin = createEmptyBasinState(
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'f-rel' },
      0.4,
      0.3,
    );
    const W = basin.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        basin.bedrockMeters[r * W + c] = 400 + (r - 32) * 14;
        basin.hardness[r * W + c] = 0.65;
        basin.rockType[r * W + c] = RockTypeId.Limestone;
      }
    }

    const lo = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 64, haloCells: 8, seed: 'f-rel' },
      6371,
    );
    const hi = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 128, haloCells: 16, seed: 'f-rel' },
      6371,
    );

    applyFieldMicroStrataAndRelief(lo, standardFantasyProfile, 'f-rel');
    applyFieldMicroStrataAndRelief(hi, standardFantasyProfile, 'f-rel');

    const a: number[] = [];
    const b: number[] = [];
    for (let r = 0; r < 64; r += 2) {
      for (let c = 0; c < 64; c += 2) {
        a.push(lo.bedrockMeters[(r + 8) * lo.paddedSize + (c + 8)]);
        b.push(hi.bedrockMeters[(r * 2 + 16) * hi.paddedSize + (c * 2 + 16)]);
      }
    }
    expect(pearson(a, b)).toBeGreaterThan(0.90);
  });

  it('produces faster Manning flowVelocityMs & rapidFoam on steep rapids than flat reaches, plus shoreline wetnessMask and >0m inland river floor', () => {
    const basin = createEmptyBasinState(
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'f-hyd' },
      0.4,
      0.3,
    );
    const work = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 32, centerRow: 32, spanKm: 0.25, resolution: 64, haloCells: 8, seed: 'f-hyd' },
      6371,
    );
    const N = work.paddedSize;
    const midC = N >> 1;

    // North half (r < N/2): steep cascade valley (drop 1.1m/cell); South half (r >= N/2): flat lowland plain (drop 0.04m/cell, low elev ~4m)
    for (let r = 0; r < N; r++) {
      const baseZ = r < N / 2 ? 48 - r * 1.05 : 6 - (r - N / 2) * 0.05;
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const dx = Math.abs(c - midC);
        work.bedrockMeters[idx] = baseZ + dx * 0.35;
        work.sedimentMeters[idx] = 0.5;
        work.hardness[idx] = 0.55;
        work.precipMmYr[idx] = 1100;
        work.boundaryInflow[idx] = 0;
        work.inletMask[idx] = 0;
        work.inheritedWaterDepth[idx] = 0;
      }
    }
    work.boundaryInflow[midC] = 6000;
    work.inletMask[midC] = 1;

    applyFieldMicroErosion(work, standardFantasyProfile, 'f-hyd', 5000);
    computeFieldHydrologyAndRapids(work, standardFantasyProfile);

    // Compare steep upper reach vs flat lower reach along the channel
    let steepMaxV = 0;
    let steepMaxFoam = 0;
    let flatMaxV = 0;
    let bankMaxWet = 0;
    let hillMaxWet = 0;

    for (let r = 8; r < N - 8; r++) {
      for (let c = 4; c < N - 4; c++) {
        const idx = r * N + c;
        const elev = work.bedrockMeters[idx] + work.sedimentMeters[idx];
        if (elev <= 0) throw new Error(`Inland river carved <= 0m (${elev}) at (${c},${r})`);
        if (work.sedimentMeters[idx] < 0) throw new Error(`Negative sediment at (${c},${r})`);
        if (work.waterDepthMeters[idx] < 0) throw new Error(`Negative waterDepth at (${c},${r})`);
        if (work.flowVelocityMs[idx] < 0 || !Number.isFinite(work.flowVelocityMs[idx])) {
          throw new Error(`Invalid flowVelocityMs at (${c},${r})`);
        }
        if (work.wetnessMask[idx] < 0 || work.wetnessMask[idx] > 1.0001) {
          throw new Error(`Invalid wetnessMask at (${c},${r})`);
        }

        if (work.waterDepthMeters[idx] > 0.1) {
          if (r < (N >> 1) - 4) {
            if (work.flowVelocityMs[idx] > steepMaxV) steepMaxV = work.flowVelocityMs[idx];
            if (work.rapidFoam[idx] > steepMaxFoam) steepMaxFoam = work.rapidFoam[idx];
          } else if (r > (N >> 1) + 6) {
            if (work.flowVelocityMs[idx] > flatMaxV) flatMaxV = work.flowVelocityMs[idx];
          }
        } else {
          // Dry bank immediately adjacent to river water vs far dry hillside
          const adjWater =
            work.waterDepthMeters[idx - 1] > 0.1 ||
            work.waterDepthMeters[idx + 1] > 0.1 ||
            work.waterDepthMeters[idx - N] > 0.1 ||
            work.waterDepthMeters[idx + N] > 0.1;
          if (adjWater && r > (N >> 1) + 4) {
            if (work.wetnessMask[idx] > bankMaxWet) bankMaxWet = work.wetnessMask[idx];
          } else if (Math.abs(c - midC) > 20) {
            if (work.wetnessMask[idx] > hillMaxWet) hillMaxWet = work.wetnessMask[idx];
          }
        }
      }
    }

    expect(steepMaxV).toBeGreaterThan(flatMaxV * 1.4);
    expect(steepMaxV).toBeGreaterThan(1.5);
    expect(steepMaxFoam).toBeGreaterThan(0.2);
    expect(bankMaxWet).toBeGreaterThan(0.3);
    expect(hillMaxWet).toBeLessThan(0.05);
  });

  it('inherits L2 inland lakes without draining/carving them into rivers and avoids water-surface step curtains (C2 & I4)', () => {
    const basin = createEmptyBasinState(
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'f-lake' },
      0.4,
      0.3,
    );
    const W = basin.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        // Large L2 lake occupying the whole central 1 km field (spill rim outside L3 box)
        basin.bedrockMeters[idx] = 210;
        basin.sedimentMeters[idx] = 1;
        basin.isLake[idx] = 1;
        basin.waterSurfaceMeters[idx] = 225;
        basin.waterDepthMeters[idx] = 14;
        basin.precipMmYr[idx] = 900;
      }
    }

    const work = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 48, haloCells: 6, seed: 'f-lake' },
      6371,
    );
    applyFieldMicroStrataAndRelief(work, standardFantasyProfile, 'f-lake');
    applyFieldMicroErosion(work, standardFantasyProfile, 'f-lake', 2000);
    computeFieldHydrologyAndRapids(work, standardFantasyProfile);

    // Center of the inherited L2 lake must remain a calm still lake (isLake=1, velocity=0, depth > 5m)
    const mid = (work.paddedSize >> 1) * work.paddedSize + (work.paddedSize >> 1);
    expect(work.isLake[mid]).toBe(1);
    expect(work.waterDepthMeters[mid]).toBeGreaterThan(5);
    expect(work.flowVelocityMs[mid]).toBe(0);
    expect(work.rapidFoam[mid]).toBe(0);
  });

  it('produces natural non-corrugated slopes without periodic sin(z) washboard reversals on sedimentary hillsides', () => {
    const basin = createEmptyBasinState(
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'no-wash' },
      0.45,
      0.3,
    );
    const W = basin.width;
    // Uniform 24-degree sedimentary mountain slope descending southward (500m -> 2500m)
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        basin.bedrockMeters[idx] = 3600 - (r - 32) * 220; // ~23.7 deg slope centered at +3600m
        basin.sedimentMeters[idx] = 1.5;
        basin.rockType[idx] = RockTypeId.Sedimentary;
        basin.hardness[idx] = 0.45;
        basin.precipMmYr[idx] = 1100;
        basin.tempC[idx] = 5;
      }
    }

    const work = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 32, centerRow: 32, spanKm: 0.25, resolution: 128, haloCells: 8, seed: 'no-wash' },
      6371,
    );
    applyFieldMicroStrataAndRelief(work, standardFantasyProfile, 'no-wash');

    // Measure step-to-step slope oscillation along steepest-descent (southward) columns at exact ~1.95 m/px L3 scale:
    // A periodic sin(z) washboard creates extreme alternating flat/inverted treads and double-steep risers every ~9m!
    const N = work.paddedSize;
    let sumDrop = 0;
    let sumDropSq = 0;
    let totalSteps = 0;
    let flatOrReversedSteps = 0;
    for (let c = 16; c < N - 16; c += 2) {
      for (let r = 16; r < N - 16; r++) {
        const e0 = work.bedrockMeters[r * N + c] + work.sedimentMeters[r * N + c];
        const e1 = work.bedrockMeters[(r + 1) * N + c] + work.sedimentMeters[(r + 1) * N + c];
        const drop = e0 - e1;
        sumDrop += drop;
        sumDropSq += drop * drop;
        totalSteps++;
        if (drop < 0.25) flatOrReversedSteps++;
      }
    }
    const meanDrop = sumDrop / Math.max(1, totalSteps);
    const stdDrop = Math.sqrt(Math.max(0, sumDropSq / Math.max(1, totalSteps) - meanDrop * meanDrop));
    const coeffVar = stdDrop / Math.max(0.01, meanDrop);
    const flatFrac = flatOrReversedSteps / Math.max(1, totalSteps);
    // Natural hillside (~23.7 deg = ~0.86 m/cell drop) must NOT oscillate into corrugated flat/cliff bands!
    expect(flatFrac).toBeLessThan(0.06);
    expect(coeffVar).toBeLessThan(0.42);
  });
});
