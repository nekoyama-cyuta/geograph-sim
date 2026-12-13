import { describe, it, expect } from 'vitest';
import { createEmptyRegionState } from '../src/sim-core/region/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { projectRegionToBasinWorkGrid } from '../src/sim-core/basin/basinProjection';
import {
  computeBasinHydrology,
  applyRealWidthRiverChannels,
} from '../src/sim-core/basin/basinHydrology';

describe('L2 Hydrology, Kahn Flow Conservation & Real-Width River Channels', () => {
  it('conserves runoff + boundaryInflow strictly via Kahn topological sort and carves multi-cell real-width river channels', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0, centerLat: 0.3, centerLon: 0.2, spanKm: 512, resolution: 64, haloCells: 8, seed: 'hyd-1',
    });
    const RW = region.width;
    for (let r = 0; r < RW; r++) {
      for (let c = 0; c < RW; c++) {
        // Gentle north-to-south sloping valley reaching the sea on the south side
        region.bedrockMeters[r * RW + c] = 480 - r * 9;
        region.precipMmYr[r * RW + c] = 950;
      }
    }

    const work = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'hyd-1' },
      6371,
    );
    const N = work.paddedSize;
    // Inject a large inherited river at the north rim center (Q ~ 1900 m^3/s -> width ~ 240m -> ~4-5 cells wide at 500m? wait: 32km/64 = 500m/px!)
    // Use resolution 128 -> 250m/px, or inject Q ~ 8000 m^3/s (flowAccum = 250,000) -> width ~ 455m; even better, test at 62.5m/px scale!
    // Let's use spanKm=4, resolution=64 (62.5m/px exact L2 standard cell size!) for fast unit test with exact 62.5m/px physics!
    const work62m = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 32, centerRow: 32, spanKm: 4, resolution: 64, haloCells: 8, seed: 'hyd-1' },
      6371,
    );
    const M = work62m.paddedSize;
    // Ensure clean southward slope in the 4km test tile with gentle central valley trough
    for (let r = 0; r < M; r++) {
      for (let c = 0; c < M; c++) {
        const idx = r * M + c;
        const dx = Math.abs(c - M / 2);
        work62m.bedrockMeters[idx] = 180 - r * 1.6 + dx * 0.8;
        work62m.sedimentMeters[idx] = 2.0;
        work62m.precipMmYr[idx] = 900;
        work62m.boundaryInflow[idx] = 0;
        work62m.inletMask[idx] = 0;
      }
    }
    const inletCol = M >> 1;
    work62m.boundaryInflow[inletCol] = 40000; // ~1268 m^3/s -> W ~ 200 m -> ~3.2 cells at 62.5 m/px
    work62m.inletMask[inletCol] = 1;

    const hydro = computeBasinHydrology(work62m, standardFantasyProfile, true);

    // 1. Strict mass conservation: sum of local runoff + boundaryInflow on land === flow reaching outlets
    const cellAreaKm2 = work62m.cellSizeKm * work62m.cellSizeKm;
    let totalInput = 0;
    let totalExit = 0;
    for (let i = 0; i < work62m.cellCount; i++) {
      const e = work62m.bedrockMeters[i] + work62m.sedimentMeters[i];
      if (e > 0) {
        totalInput += (Math.max(0, work62m.precipMmYr[i]) / 1000) * cellAreaKm2 + work62m.boundaryInflow[i];
        if (hydro.receiver[i] < 0) {
          totalExit += work62m.flowAccum[i];
        }
      }
    }
    expect(totalExit).toBeGreaterThan(40000);
    expect(Math.abs(totalExit - totalInput) / totalInput).toBeLessThan(1e-4);

    // 2. Real-width river channel carving widens the river across >= 3 cells laterally at mid-basin
    applyRealWidthRiverChannels(work62m, hydro);

    const midRow = M >> 1;
    let wetWidth = 0;
    let maxDepthMid = 0;
    for (let c = 0; c < M; c++) {
      const idx = midRow * M + c;
      if (work62m.waterDepthMeters[idx] > 0.25) {
        wetWidth++;
        if (work62m.waterDepthMeters[idx] > maxDepthMid) maxDepthMid = work62m.waterDepthMeters[idx];
      }
    }
    expect(wetWidth).toBeGreaterThanOrEqual(3);
    expect(maxDepthMid).toBeGreaterThan(1.5);

    // 3. Physical invariants across entire grid
    for (let i = 0; i < work62m.cellCount; i++) {
      const elev = work62m.bedrockMeters[i] + work62m.sedimentMeters[i];
      if (!Number.isFinite(elev) || !Number.isFinite(work62m.waterDepthMeters[i]) || !Number.isFinite(work62m.waterSurfaceMeters[i])) {
        throw new Error(`Non-finite value at cell ${i}`);
      }
      if (work62m.sedimentMeters[i] < 0) throw new Error(`Negative sediment at cell ${i}`);
      if (work62m.waterDepthMeters[i] < 0) throw new Error(`Negative waterDepth at cell ${i}`);
      if (work62m.waterDepthMeters[i] > 0) {
        if (work62m.waterSurfaceMeters[i] + 1e-3 < elev) {
          throw new Error(`waterSurface < elev on wet cell ${i}`);
        }
      }
    }

    // Keep unused variable check happy
    expect(N).toBeGreaterThan(0);
    expect(work.cellCount).toBe(N * N);
  });

  it('detects endorheic inland lakes and handles all-ocean / all-land grids safely', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0, centerLat: 0.2, centerLon: 0.2, spanKm: 512, resolution: 64, haloCells: 8, seed: 'hyd-safe',
    });
    const work = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'hyd-safe' },
      6371,
    );
    const N = work.paddedSize;

    // 1. Enclosed humid bowl -> must form an inland lake
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const dist = Math.hypot(r - N / 2, c - N / 2);
        work.bedrockMeters[idx] = dist < 14 ? 220 : 320;
        work.sedimentMeters[idx] = 0;
        work.precipMmYr[idx] = 850;
      }
    }
    const hydroBowl = computeBasinHydrology(work, standardFantasyProfile, true);
    applyRealWidthRiverChannels(work, hydroBowl);
    let lakeCells = 0;
    for (let i = 0; i < work.cellCount; i++) {
      if (work.isLake[i] === 1) {
        lakeCells++;
        expect(work.waterDepthMeters[i]).toBeGreaterThan(0);
      }
    }
    expect(lakeCells).toBeGreaterThan(50);

    // 2. All-ocean safety
    work.bedrockMeters.fill(-800);
    work.sedimentMeters.fill(0);
    const hydroOcean = computeBasinHydrology(work, standardFantasyProfile, true);
    applyRealWidthRiverChannels(work, hydroOcean);
    for (let i = 0; i < work.cellCount; i++) {
      if (work.waterDepthMeters[i] < 799 || work.waterSurfaceMeters[i] !== 0) {
        throw new Error(`Invalid ocean water depth/surface at ${i}`);
      }
    }

    // 3. All-land flat plateau safety
    work.bedrockMeters.fill(500);
    work.sedimentMeters.fill(0);
    work.inletMask.fill(1); // even with all perimeter masked, lowest-cell fallback must prevent crashes
    const hydroLand = computeBasinHydrology(work, standardFantasyProfile, true);
    applyRealWidthRiverChannels(work, hydroLand);
    expect(Number.isFinite(work.flowAccum[0])).toBe(true);
  });

  it('never carves inland lowland rivers below sea level (0m) and never breaches lake spill rims (Critical #1 & #2, Important #4)', () => {
    const region = createEmptyRegionState({
      centerCellIndex: 0, centerLat: 0.25, centerLon: 0.25, spanKm: 512, resolution: 64, haloCells: 8, seed: 'hyd-crit',
    });
    const work = projectRegionToBasinWorkGrid(
      region,
      { centerCol: 32, centerRow: 32, spanKm: 4, resolution: 64, haloCells: 8, seed: 'hyd-crit' },
      6371,
    );
    const N = work.paddedSize;

    // Case A: Lowland coastal plain (elev 3..12 m) carrying a huge river (depthM ~ 8m) -> must stay > 0m so it is NOT misclassified as Ocean!
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const dx = Math.abs(c - N / 2);
        work.bedrockMeters[idx] = 10 - r * 0.08 + dx * 0.4;
        work.sedimentMeters[idx] = 1.0;
        work.precipMmYr[idx] = 900;
        work.boundaryInflow[idx] = 0;
        work.inletMask[idx] = 0;
      }
    }
    const midC = N >> 1;
    work.boundaryInflow[midC] = 90000;
    work.inletMask[midC] = 1;

    const hydroLow = computeBasinHydrology(work, standardFantasyProfile, true);
    applyRealWidthRiverChannels(work, hydroLow);

    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const elev = work.bedrockMeters[idx] + work.sedimentMeters[idx];
        // Every originally-land cell must remain strictly > 0m
        if (elev <= 0) {
          throw new Error(`Lowland inland river carved below sea level (${elev}m) at (${c}, ${r})`);
        }
      }
    }

    // Case B: Enclosed humid lake bowl at 220m with spill rim at 320m -> spill rim must NOT be breached below lake surface
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const dist = Math.hypot(r - N / 2, c - N / 2);
        work.bedrockMeters[idx] = dist < 14 ? 220 : 320 - r * 0.1;
        work.sedimentMeters[idx] = 0;
        work.precipMmYr[idx] = 1100;
        work.boundaryInflow[idx] = 0;
        work.inletMask[idx] = 0;
      }
    }
    // Inject strong river inflow into the lake so its spillway exceeds FLOW_THRESH
    work.boundaryInflow[(N >> 1) * N + (N >> 1)] = 15000;
    const hydroLake = computeBasinHydrology(work, standardFantasyProfile, true);
    let lakeSurface = 0;
    for (let i = 0; i < work.cellCount; i++) {
      if (work.isLake[i] === 1 && work.waterSurfaceMeters[i] > lakeSurface) {
        lakeSurface = work.waterSurfaceMeters[i];
      }
    }
    expect(lakeSurface).toBeGreaterThan(300);
    applyRealWidthRiverChannels(work, hydroLake);

    // Check every immediate non-lake neighbor of a lake cell (the spill rim) did NOT drop > 15m below lakeSurface
    const DR = [-1, -1, -1, 0, 0, 1, 1, 1];
    const DC = [-1, 0, 1, -1, 1, -1, 0, 1];
    for (let r = 1; r < N - 1; r++) {
      for (let c = 1; c < N - 1; c++) {
        const idx = r * N + c;
        if (work.isLake[idx] !== 1) continue;
        for (let d = 0; d < 8; d++) {
          const nb = (r + DR[d]) * N + (c + DC[d]);
          if (work.isLake[nb] === 0) {
            const nbSurf = work.waterSurfaceMeters[nb];
            // Water surface at the spillway must stay close to lakeSurface (not dragged down to lakebed 220m!)
            if (nbSurf < lakeSurface - 20) {
              throw new Error(`Lake spill rim breached: nbSurf=${nbSurf}m vs lakeSurface=${lakeSurface}m`);
            }
          }
        }
      }
    }
  });
});
