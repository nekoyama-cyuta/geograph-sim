import { describe, it, expect } from 'vitest';
import { createEmptyRegionState } from '../src/sim-core/region/types';
import { projectRegionToBasinWorkGrid } from '../src/sim-core/basin/basinProjection';
import type { BasinRequest } from '../src/sim-core/basin/types';

describe('L1 -> L2 Catmull-Rom Bicubic Projection & River Inheritance', () => {
  it('interpolates smooth L1 elevation with Catmull-Rom accuracy and unit sphere normals', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0,
      centerLat: 0.4,
      centerLon: 0.3,
      spanKm: 512,
      resolution: 128,
      haloCells: 8,
      seed: 'b-proj-1',
    });
    const W = region.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        region.bedrockMeters[idx] = 500 + 250 * Math.sin(c * 0.15) + 180 * Math.cos(r * 0.12);
        region.hardness[idx] = 0.6;
        region.tempC[idx] = 14;
        region.precipMmYr[idx] = 950;
      }
    }

    const req: BasinRequest = {
      centerCol: 64,
      centerRow: 64,
      spanKm: 32,
      resolution: 64,
      haloCells: 8,
      seed: 'b-proj-1',
    };
    const work = projectRegionToBasinWorkGrid(region, req, 6371);
    expect(work.paddedSize).toBe(80);
    expect(work.bedrockMeters.length).toBe(80 * 80);

    for (let i = 0; i < work.cellCount; i++) {
      expect(Number.isFinite(work.bedrockMeters[i])).toBe(true);
      expect(Math.hypot(work.nx[i], work.ny[i], work.nz[i])).toBeCloseTo(1, 5);
    }
    const centerIdx = 40 * 80 + 40;
    const expectedCenter = region.bedrockMeters[64 * W + 64];
    expect(Math.abs(work.bedrockMeters[centerIdx] - expectedCenter)).toBeLessThan(15);
  });

  it('safely clamps L1 sample coordinates at centerCol=0 and centerCol=width-1 without NaN (Review Focus #1)', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0, centerLat: 0.2, centerLon: -0.5, spanKm: 512, resolution: 64, haloCells: 8, seed: 'edge-1',
    });
    region.bedrockMeters.fill(420);
    region.hardness.fill(0.5);
    region.precipMmYr.fill(800);

    for (const [col, row] of [[0, 0], [63, 63], [0, 32], [63, 10]]) {
      const work = projectRegionToBasinWorkGrid(
        region,
        { centerCol: col, centerRow: row, spanKm: 32, resolution: 32, haloCells: 4, seed: 'edge-1' },
        6371,
      );
      expect(work.bedrockMeters.every(Number.isFinite)).toBe(true);
      expect(work.bedrockMeters[0]).toBeCloseTo(420, 1);
    }
  });

  it('extracts halo perimeter boundaryInflow and riverCorridorMask from an L1 river crossing the basin', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0, centerLat: 0.3, centerLon: 0.1, spanKm: 512, resolution: 128, haloCells: 8, seed: 'riv-l1',
    });
    const W = region.width;
    // Slope west -> east with a large L1 river along row 64
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        region.bedrockMeters[idx] = 800 - c * 4 + Math.abs(r - 64) * 10;
        region.hardness[idx] = 0.5;
        region.precipMmYr[idx] = 900;
        if (r === 64) {
          region.flowAccum[idx] = 45000 + c * 500;
        }
      }
    }

    const work = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 64, centerRow: 64, spanKm: 32, resolution: 64, haloCells: 8, seed: 'riv-l1' },
      6371,
    );

    let maxCorridor = 0;
    let totalInflow = 0;
    const P = work.paddedSize;
    for (let r = 0; r < P; r++) {
      for (let c = 0; c < P; c++) {
        const idx = r * P + c;
        if (work.riverCorridorMask[idx] > maxCorridor) maxCorridor = work.riverCorridorMask[idx];
        if (work.boundaryInflow[idx] > 0) {
          const isRim = r === 0 || r === P - 1 || c === 0 || c === P - 1;
          expect(isRim).toBe(true);
          totalInflow += work.boundaryInflow[idx];
        }
      }
    }
    expect(maxCorridor).toBeGreaterThan(0.5);
    expect(totalInflow).toBeGreaterThan(30000);
  });

  it('inherits flat-floodplain L1 rivers where raw slope <= 0 via flowAccum fallback (Important #9)', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0,
      centerLat: 0.3,
      centerLon: 0.3,
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'flat-riv',
    });
    const W = region.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        region.bedrockMeters[idx] = 120;
        region.sedimentMeters[idx] = 10;
        if (c === 32) {
          region.flowAccum[idx] = 8000 + r * 400;
        }
      }
    }

    const work = projectRegionToBasinWorkGrid(
      region,
      {
        centerCol: 32,
        centerRow: 32,
        spanKm: 32,
        resolution: 64,
        haloCells: 8,
        seed: 'flat-riv',
      },
      6371,
    );

    let maxInflow = 0;
    let corridorCount = 0;
    for (let i = 0; i < work.cellCount; i++) {
      if (work.boundaryInflow[i] > maxInflow) maxInflow = work.boundaryInflow[i];
      if (work.riverCorridorMask[i] > 0.1) corridorCount++;
    }
    expect(maxInflow).toBeGreaterThan(5000);
    expect(corridorCount).toBeGreaterThan(10);
  });
});
