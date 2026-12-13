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

  it('strictly conserves total runoff + boundaryInflow across undulating flat depressions (Critical #1 Kahn topoOrder)', () => {
    const grid = getGeodesicGrid(3, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(100);
    planet.precipMmYr.fill(1000);
    const work = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0, centerLat: 0, centerLon: 0, spanKm: 256, resolution: 48, haloCells: 8, seed: 'mass-cons',
    });

    const N = work.paddedSize;
    // Construct a flat basin at 100.00m (spilled from an outlet at 100.00m) adjacent to a slightly higher saddle at 100.05m
    // so EPS=0.02 PitQueue depth (>5 steps -> 100.10m) exceeds the adjacent saddle (100.05m)!
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        if (r === 0 || r === N - 1 || c === 0 || c === N - 1) {
          work.bedrockMeters[idx] = c === N - 1 && r === Math.floor(N / 2) ? 100.0 : c === 0 && r === Math.floor(N / 2) ? 100.05 : 200;
        } else {
          work.bedrockMeters[idx] = 99.5; // Flat interior below both outlets
        }
        work.precipMmYr[idx] = 1000;
      }
    }

    const hydro = computeRegionHydrology(work, standardFantasyProfile);

    // Every edge u -> receiver[u] must have u appearing BEFORE receiver[u] in topoOrder
    const posInTopo = new Int32Array(work.cellCount).fill(-1);
    for (let k = 0; k < hydro.topoOrder.length; k++) {
      posInTopo[hydro.topoOrder[k]] = k;
    }
    let topoViolations = 0;
    let totalInputRunoff = 0;
    let totalOutletFlow = 0;
    const cellAreaKm2 = work.cellSizeKm * work.cellSizeKm;
    for (let i = 0; i < work.cellCount; i++) {
      const rec = hydro.receiver[i];
      if (rec >= 0) {
        if (posInTopo[i] > posInTopo[rec]) topoViolations++;
      } else if (work.bedrockMeters[i] > 0) {
        totalOutletFlow += work.flowAccum[i];
      }
      if (work.bedrockMeters[i] > 0) {
        totalInputRunoff += (work.precipMmYr[i] / 1000) * cellAreaKm2 + work.boundaryInflow[i];
      }
    }
    expect(topoViolations).toBe(0);
    expect(totalOutletFlow).toBeCloseTo(totalInputRunoff, 0);
  });

  it('produces naturally meandering drainage across a flat depression rather than a 0/45/90-degree ruler line', () => {
    const grid = getGeodesicGrid(3, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(200);
    planet.precipMmYr.fill(1000);
    const work = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0, centerLat: 0.2, centerLon: 0.3, spanKm: 256, resolution: 64, haloCells: 8, seed: 'meander-flat',
    });

    const N = work.paddedSize;
    const midR = Math.floor(N / 2);
    // Flat interior basin (200m) surrounded by 500m walls, with one outlet at east middle row
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const isEdge = r === 0 || r === N - 1 || c === 0 || c === N - 1;
        work.bedrockMeters[idx] = isEdge ? (c === N - 1 && r === midR ? 195 : 500) : 200;
        work.precipMmYr[idx] = 1000;
      }
    }

    const hydro = computeRegionHydrology(work, standardFantasyProfile);

    // Trace the river path starting from western middle interior (midR, 4) to the eastern outlet
    let cur = midR * N + 4;
    const rows: number[] = [];
    let guard = 0;
    while (cur >= 0 && guard++ < N * 4) {
      const r = (cur / N) | 0;
      rows.push(r);
      cur = hydro.receiver[cur];
    }
    const rowSpan = Math.max(...rows) - Math.min(...rows);
    // A ruler-straight horizontal D8 line has rowSpan === 0; meandering flow deviates by >= 3 cells
    expect(rowSpan).toBeGreaterThanOrEqual(3);
  });
});
