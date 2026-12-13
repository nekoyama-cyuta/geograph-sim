import { describe, it, expect } from 'vitest';
import { createEmptyBasinState } from '../src/sim-core/basin/types';
import {
  collectFieldTransferableBuffers,
  createEmptyFieldState,
} from '../src/sim-core/field/types';
import { projectBasinToFieldWorkGrid } from '../src/sim-core/field/fieldProjection';

describe('L2 -> L3 Catmull-Rom Bicubic Projection & River Inheritance', () => {
  it('interpolates L2 elevation & strata smoothly with unit-sphere normals and collects transferables', () => {
    const basin = createEmptyBasinState(
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'fld-1' },
      0.55,
      0.4,
    );
    const W = basin.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        basin.bedrockMeters[idx] = 600 + r * 6 - c * 4 + Math.sin(c * 0.2) * 35;
        basin.sedimentMeters[idx] = 3.5;
        basin.hardness[idx] = 0.6;
        basin.strataLayer[idx] = 0.5 + 0.4 * Math.sin(r * 0.3);
        basin.tempC[idx] = 11.5;
        basin.precipMmYr[idx] = 1200;
      }
    }

    const work = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 64, haloCells: 8, seed: 'fld-1' },
      6371,
    );

    expect(work.paddedSize).toBe(80);
    expect(work.cellSizeKm).toBeCloseTo(1 / 64, 6);
    for (let i = 0; i < work.cellCount; i++) {
      const len = Math.hypot(work.nx[i], work.ny[i], work.nz[i]);
      if (Math.abs(len - 1) > 1e-4) throw new Error(`Non-unit normal at ${i}: ${len}`);
      if (!Number.isFinite(work.bedrockMeters[i])) throw new Error(`NaN bedrock at ${i}`);
    }

    const empty = createEmptyFieldState(
      { centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 16, haloCells: 4, seed: 'fld-1' },
      0.55,
      0.4,
    );
    const bufs = collectFieldTransferableBuffers(empty);
    expect(bufs.length).toBeGreaterThanOrEqual(28);
  });

  it('safely clamps L2 edge requests (0 and width-1) and inherits L2 rivers across flat and sloped beds', () => {
    const basin = createEmptyBasinState(
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'fld-2' },
      0.35,
      0.2,
    );
    const W = basin.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        basin.bedrockMeters[idx] = 300;
        basin.sedimentMeters[idx] = 2.0;
        basin.precipMmYr[idx] = 1000;
        if (Math.abs(c - 32) <= 1) {
          basin.flowAccum[idx] = 12000 + r * 300;
          basin.waterDepthMeters[idx] = 3.5;
          basin.waterSurfaceMeters[idx] = 305.5;
        }
      }
    }

    const edgeTL = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 0, centerRow: 0, spanKm: 1.0, resolution: 32, haloCells: 4, seed: 'fld-2' },
      6371,
    );
    const edgeBR = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: W - 1, centerRow: W - 1, spanKm: 1.0, resolution: 32, haloCells: 4, seed: 'fld-2' },
      6371,
    );
    for (let i = 0; i < edgeTL.cellCount; i++) {
      if (!Number.isFinite(edgeTL.bedrockMeters[i]) || !Number.isFinite(edgeBR.bedrockMeters[i])) {
        throw new Error(`NaN at edge projection cell ${i}`);
      }
    }

    const riverWork = projectBasinToFieldWorkGrid(
      basin,
      { centerCol: 32, centerRow: 32, spanKm: 2.0, resolution: 64, haloCells: 8, seed: 'fld-2' },
      6371,
    );
    let maxInflow = 0;
    let maxCorr = 0;
    for (let i = 0; i < riverWork.cellCount; i++) {
      if (riverWork.boundaryInflow[i] > maxInflow) maxInflow = riverWork.boundaryInflow[i];
      if (riverWork.riverCorridorMask[i] > maxCorr) maxCorr = riverWork.riverCorridorMask[i];
    }
    expect(maxInflow).toBeGreaterThan(5000);
    expect(maxCorr).toBeGreaterThan(0.3);
  });
});
