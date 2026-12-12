import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { projectPlanetToRegionWorkGrid } from '../src/sim-core/region/regionProjection';
import { computeRegionHydrology } from '../src/sim-core/region/regionHydrology';

describe('L1 2D Priority-Flood, Inland Lakes, and D8 Flow Accumulation', () => {
  it('resolves all interior non-lake micro-depressions and routes halo boundaryInflow inward into a continuous river (Review Focus #3)', () => {
    const grid = getGeodesicGrid(3, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(500);
    planet.precipMmYr.fill(900);
    const work = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0, centerLat: 0, centerLon: 0, spanKm: 256, resolution: 48, haloCells: 8, seed: 'hyd-1',
    });

    const N = work.paddedSize;
    // West-to-east downward slope (800m on west -> 100m on east) with a gentle valley down the middle row + micro-pits
    const midR = Math.floor(N / 2);
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const slopeElev = 800 - (c / (N - 1)) * 700;
        const valley = Math.abs(r - midR) * 8;
        const microPit = r > 2 && r < N - 3 && c > 2 && c < N - 3 && (r * 7 + c * 13) % 23 === 0 ? -35 : 0;
        work.bedrockMeters[idx] = slopeElev + valley + microPit;
        work.precipMmYr[idx] = 800;
      }
    }

    // Inject L0 upstream river at western perimeter middle row (inletMask blocks immediate outward leak)
    const inletIdx = midR * N + 0;
    work.boundaryInflow[inletIdx] = 180000;
    work.inletMask[inletIdx] = 1;
    work.inletMask[(midR - 1) * N] = 1;
    work.inletMask[(midR + 1) * N] = 1;

    const hydro = computeRegionHydrology(work, standardFantasyProfile);

    // 1. Zero isolated interior non-lake pits
    let isolated = 0;
    for (let r = 1; r < N - 1; r++) {
      for (let c = 1; c < N - 1; c++) {
        const idx = r * N + c;
        const elev = work.bedrockMeters[idx] + work.sedimentMeters[idx];
        if (elev > 0 && work.isLake[idx] === 0) {
          const rec = hydro.receiver[idx];
          if (rec < 0 || hydro.drainageElev[rec] >= hydro.drainageElev[idx]) isolated++;
        }
      }
    }
    expect(isolated).toBe(0);

    // 2. Boundary inflow must flow continuously across the center of the region toward east
    let maxCenterFlow = 0;
    for (let r = midR - 3; r <= midR + 3; r++) {
      const idx = r * N + Math.floor(N / 2);
      if (work.flowAccum[idx] > maxCenterFlow) maxCenterFlow = work.flowAccum[idx];
    }
    expect(maxCenterFlow).toBeGreaterThan(180000);
  });

  it('detects large deep closed crater as inland lake and handles all-ocean / all-land grids cleanly (Review Focus #2)', () => {
    const grid = getGeodesicGrid(3, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(600);
    planet.precipMmYr.fill(700);
    const work = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0, centerLat: 0, centerLon: 0, spanKm: 256, resolution: 48, haloCells: 8, seed: 'lake-1',
    });

    const N = work.paddedSize;
    const mid = N / 2;
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const dist = Math.hypot(r - mid, c - mid);
        work.bedrockMeters[idx] = dist < 8 ? 350 : 900;
        work.precipMmYr[idx] = 700;
      }
    }
    computeRegionHydrology(work, standardFantasyProfile);
    let lakes = 0;
    for (let i = 0; i < work.cellCount; i++) if (work.isLake[i] === 1) lakes++;
    expect(lakes).toBeGreaterThan(40);

    // All-ocean and flat all-land edge cases
    for (const fill of [-2500, 300]) {
      work.bedrockMeters.fill(fill);
      work.sedimentMeters.fill(0);
      work.boundaryInflow.fill(0);
      work.inletMask.fill(0);
      const res = computeRegionHydrology(work, standardFantasyProfile);
      expect(res.drainageElev.every(Number.isFinite)).toBe(true);
      expect(work.flowAccum.every(Number.isFinite)).toBe(true);
      expect(work.slopeRad.every(Number.isFinite)).toBe(true);
    }
  });
});
