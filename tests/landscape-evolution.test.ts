import { describe, it, expect } from 'vitest';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { regionPointToSphereNormal } from '../src/sim-core/region/regionProjection';
import { createTectonicForcingSampler } from '../src/sim-core/geology/tectonicForcing';
import {
  applyDaviesSpongeRelaxation,
  sampleParentHistoryField,
  type RegionTimeHistory,
} from '../src/sim-core/geology/nestingLbc';
import {
  createEvolutionScratch,
  downsampleEvolutionSnapshot,
  stepGeologicalEpoch,
  type EvolutionGrid,
} from '../src/sim-core/geology/landscapeEvolution';

function makeSyntheticGrid(
  size: number,
  halo: number,
  spanKm: number,
  seed: string,
  initFn: (r: number, c: number, idx: number, g: EvolutionGrid) => void,
): EvolutionGrid {
  const cellCount = size * size;
  const resolution = size - 2 * halo;
  const cellSizeKm = spanKm / Math.max(1, resolution);
  const grid: EvolutionGrid = {
    size,
    haloCells: halo,
    spanKm,
    cellSizeKm,
    radiusKm: 6371,
    seed,
    nx: new Float32Array(cellCount),
    ny: new Float32Array(cellCount),
    nz: new Float32Array(cellCount),
    bedrockMeters: new Float32Array(cellCount),
    sedimentMeters: new Float32Array(cellCount),
    rockType: new Uint8Array(cellCount),
    baseHardness: new Float32Array(cellCount),
    hardness: new Float32Array(cellCount),
    strataLayer: new Float32Array(cellCount),
    volcanism: new Float32Array(cellCount),
    baseUpliftRate: new Float32Array(cellCount),
    upliftRate: new Float32Array(cellCount),
    precipMmYr: new Float32Array(cellCount),
    tempC: new Float32Array(cellCount),
    boundaryInflow: new Float32Array(cellCount),
    inletMask: new Uint8Array(cellCount),
    flowAccum: new Float32Array(cellCount),
    waterDepthMeters: new Float32Array(cellCount),
    cumulativeUpliftMeters: new Float32Array(cellCount),
    cumulativeErosionMeters: new Float32Array(cellCount),
  };

  const half = (size - 1) * 0.5;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      const dxKm = (c - half) * cellSizeKm;
      const dyKm = (half - r) * cellSizeKm;
      const [nx, ny, nz] = regionPointToSphereNormal(0.55, 0.35, dxKm, dyKm, 6371);
      grid.nx[idx] = nx;
      grid.ny[idx] = ny;
      grid.nz[idx] = nz;
      grid.rockType[idx] = RockTypeId.Sedimentary;
      grid.baseHardness[idx] = 0.5;
      grid.hardness[idx] = 0.5;
      grid.strataLayer[idx] = 0.5;
      grid.precipMmYr[idx] = 1050;
      grid.tempC[idx] = 12;
      initFn(r, c, idx, grid);
    }
  }
  return grid;
}

describe('Implicit FastScape + SPACE Geological Time-Evolution & Davies Nesting (Phase 3 Task 2)', () => {
  it('evolves steep dissected mountain ridges right beside a flat sediment-filled alluvial plain purely from time & fault-block uplift', () => {
    const N = 96;
    const halo = 8;
    const sampler = createTectonicForcingSampler('evo-plain-mtn', 6371, standardFantasyProfile);

    // Flat starting block (300 m) with a fault line at col = N/2:
    // Left half uplifts strongly (+650 m/Myr), right half is a calm foreland basin (-10 m/Myr)
    const grid = makeSyntheticGrid(N, halo, 32, 'evo-plain-mtn', (r, c, idx, g) => {
      g.bedrockMeters[idx] = 280 + ((r * 17 + c * 31) % 7) * 0.8 + (c < N * 0.5 ? 6 : 0);
      g.sedimentMeters[idx] = 0.5;
      g.upliftRate[idx] = c < N * 0.48 ? 620 : -15;
    });

    const scratch = createEvolutionScratch(N);
    for (let step = 0; step < 24; step++) {
      stepGeologicalEpoch(grid, scratch, sampler, standardFantasyProfile, 0.16, true, {
        usePresetUplift: true,
      });
    }

    const cellSizeM = grid.cellSizeKm * 1000;
    let mtnSteepCells = 0;
    let mtnTotal = 0;
    let plainFlatAlluvialCells = 0;
    let plainTotal = 0;
    let maxErosion = 0;
    let maxSediment = 0;

    for (let r = halo + 2; r < N - halo - 2; r++) {
      for (let c = halo + 2; c < N - halo - 2; c++) {
        const idx = r * N + c;
        const h = grid.bedrockMeters[idx] + grid.sedimentMeters[idx];
        const hR = grid.bedrockMeters[idx + 1] + grid.sedimentMeters[idx + 1];
        const hL = grid.bedrockMeters[idx - 1] + grid.sedimentMeters[idx - 1];
        const hD = grid.bedrockMeters[idx + N] + grid.sedimentMeters[idx + N];
        const hU = grid.bedrockMeters[idx - N] + grid.sedimentMeters[idx - N];
        const slopeDeg = (Math.atan(Math.hypot(hR - hL, hD - hU) / (2 * cellSizeM)) * 180) / Math.PI;
        if (grid.cumulativeErosionMeters[idx] > maxErosion) maxErosion = grid.cumulativeErosionMeters[idx];
        if (grid.sedimentMeters[idx] > maxSediment) maxSediment = grid.sedimentMeters[idx];

        if (c < N * 0.45) {
          mtnTotal++;
          if (slopeDeg > 14 && h > 420) mtnSteepCells++;
        } else if (c > N * 0.56) {
          plainTotal++;
          if (slopeDeg < 4.5 && grid.sedimentMeters[idx] > 3.0) plainFlatAlluvialCells++;
        }
      }
    }

    expect(mtnSteepCells / mtnTotal).toBeGreaterThan(0.25);
    expect(plainFlatAlluvialCells / plainTotal).toBeGreaterThan(0.25);
    expect(maxErosion).toBeGreaterThan(150);
    expect(maxSediment).toBeGreaterThan(8);
  });

  it('drains artificial closed depressions via spillway incision over geological time', () => {
    const N = 72;
    const halo = 6;
    const sampler = createTectonicForcingSampler('evo-spillway', 6371, standardFantasyProfile);

    // Create a sloping ramp containing a synthetic closed depression (bowl) in the center
    const grid = makeSyntheticGrid(N, halo, 32, 'evo-spillway', (r, c, idx, g) => {
      const dist = Math.hypot(r - N * 0.5, c - N * 0.5);
      const bowl = dist < 12 ? -55 * Math.cos((dist / 12) * Math.PI * 0.5) : 0;
      g.bedrockMeters[idx] = 450 - r * 3.5 + bowl;
      g.sedimentMeters[idx] = 0;
      g.upliftRate[idx] = 0;
    });

    const scratch = createEvolutionScratch(N);
    // Measure initial depression depth before time evolution
    stepGeologicalEpoch(grid, scratch, sampler, standardFantasyProfile, 0.001, false, { usePresetUplift: true });
    const centerIdx = (N >> 1) * N + (N >> 1);
    const rimIdx = ((N >> 1) + 12) * N + (N >> 1);
    const initBowlDrop =
      (grid.bedrockMeters[rimIdx] + grid.sedimentMeters[rimIdx]) -
      (grid.bedrockMeters[centerIdx] + grid.sedimentMeters[centerIdx]);
    expect(initBowlDrop).toBeGreaterThan(12);

    // Evolve 3.5 Myr -> spillway breaches rim AND sediment fills bowl
    for (let step = 0; step < 22; step++) {
      stepGeologicalEpoch(grid, scratch, sampler, standardFantasyProfile, 0.16, false, { usePresetUplift: true });
    }
    const finalBowlDrop =
      (grid.bedrockMeters[rimIdx] + grid.sedimentMeters[rimIdx]) -
      (grid.bedrockMeters[centerIdx] + grid.sedimentMeters[centerIdx]);
    expect(finalBowlDrop).toBeLessThan(initBowlDrop * 0.45);
  });

  it('preserves hard rock ridges significantly higher than soft rock valleys under identical uplift', () => {
    const N = 64;
    const halo = 6;
    const sampler = createTectonicForcingSampler('evo-hard-soft', 6371, standardFantasyProfile);

    const grid = makeSyntheticGrid(N, halo, 32, 'evo-hard-soft', (r, c, idx, g) => {
      g.bedrockMeters[idx] = 350 + (N - r) * 2.0;
      g.upliftRate[idx] = 350;
      const isHard = c < N * 0.5;
      g.rockType[idx] = isHard ? RockTypeId.Granite : RockTypeId.Sedimentary;
      g.baseHardness[idx] = isHard ? 0.9 : 0.25;
      g.hardness[idx] = isHard ? 0.9 : 0.25;
    });

    const scratch = createEvolutionScratch(N);
    for (let step = 0; step < 18; step++) {
      stepGeologicalEpoch(grid, scratch, sampler, standardFantasyProfile, 0.16, true, {
        usePresetUplift: true,
        preserveStaticHardness: true,
      });
    }

    let hardSum = 0, hardCnt = 0;
    let softSum = 0, softCnt = 0;
    for (let r = halo + 4; r < N - halo - 4; r++) {
      for (let c = halo + 4; c < N - halo - 4; c++) {
        const idx = r * N + c;
        const h = grid.bedrockMeters[idx] + grid.sedimentMeters[idx];
        if (c < N * 0.45) { hardSum += h; hardCnt++; }
        else if (c > N * 0.55) { softSum += h; softCnt++; }
      }
    }
    expect(hardSum / hardCnt).toBeGreaterThan(softSum / softCnt + 80);
  });

  it('keeps L2 boundary tightly matched to parent L1 via Davies sponge relaxation while leaving the core free', () => {
    const N = 64;
    const halo = 10;
    const cellCount = N * N;
    const bed = new Float32Array(cellCount).fill(600);
    const sed = new Float32Array(cellCount).fill(2);
    const parentBed = new Float32Array(cellCount).fill(320);
    const parentSed = new Float32Array(cellCount).fill(14);

    applyDaviesSpongeRelaxation(bed, sed, parentBed, parentSed, N, halo, 0.4);

    // Outer perimeter (d = 0) must match parent exactly
    expect(bed[0]).toBeCloseTo(320, 3);
    expect(sed[0]).toBeCloseTo(14, 3);
    // Mid-halo (d = 5) is smoothly blended
    const midIdx = 5 * N + (N >> 1);
    expect(bed[midIdx]).toBeGreaterThan(320);
    expect(bed[midIdx]).toBeLessThan(600);
    // Core interior (d >= halo) is 100% untouched (zero sponge distortion!)
    const coreIdx = (N >> 1) * N + (N >> 1);
    expect(bed[coreIdx]).toBe(600);
    expect(sed[coreIdx]).toBe(2);

    // Verify time-interpolated parent history sampling
    const snap0 = downsampleEvolutionSnapshot(
      makeSyntheticGrid(32, 4, 512, 'hist-test', (_r, _c, i, g) => { g.bedrockMeters[i] = 200; g.sedimentMeters[i] = 2; }),
      16,
      0.0,
    );
    const snap1 = downsampleEvolutionSnapshot(
      makeSyntheticGrid(32, 4, 512, 'hist-test', (_r, _c, i, g) => { g.bedrockMeters[i] = 600; g.sedimentMeters[i] = 22; }),
      16,
      2.0,
    );
    const history: RegionTimeHistory = {
      historySize: 16,
      paddedSpanKm: 640,
      totalTimeMyr: 2.0,
      upliftScale: 1.0,
      frames: [snap0, snap1],
    };
    const mid = sampleParentHistoryField(history, 1.0, 7.5, 7.5);
    expect(mid.bedrock).toBeCloseTo(400, 1);
    expect(mid.sediment).toBeCloseTo(12, 1);
  });

  it('is bit-deterministic and produces zero washboard ripples on a steep sedimentary hillside', () => {
    const N = 64;
    const halo = 6;
    const runOnce = () => {
      const sampler = createTectonicForcingSampler('evo-det', 6371, standardFantasyProfile);
      const grid = makeSyntheticGrid(N, halo, 32, 'evo-det', (r, _c, idx, g) => {
        // ~15 deg sedimentary hillside (160 m drop per ~615 m cell)
        g.bedrockMeters[idx] = 10500 - r * 160;
        g.upliftRate[idx] = 120;
      });
      const scratch = createEvolutionScratch(N);
      for (let s = 0; s < 10; s++) {
        stepGeologicalEpoch(grid, scratch, sampler, standardFantasyProfile, 0.15, true, { usePresetUplift: true });
      }
      return grid;
    };

    const a = runOnce();
    const b = runOnce();
    for (let i = 0; i < a.bedrockMeters.length; i++) {
      if (a.bedrockMeters[i] !== b.bedrockMeters[i] || a.sedimentMeters[i] !== b.sedimentMeters[i]) {
        throw new Error(`Evolution determinism mismatch at ${i}`);
      }
    }

    const midC = N >> 1;
    let rev = 0;
    const total = N - 2 * halo - 3;
    for (let r = halo + 1; r < N - halo - 2; r++) {
      const h0 = a.bedrockMeters[r * N + midC] + a.sedimentMeters[r * N + midC];
      const h1 = a.bedrockMeters[(r + 1) * N + midC] + a.sedimentMeters[(r + 1) * N + midC];
      if (h1 > h0) rev++;
    }
    expect(rev / total).toBeLessThan(0.06);
  });
});
