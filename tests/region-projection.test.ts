import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import {
  projectPlanetToRegionWorkGrid,
  regionPointToSphereNormal,
} from '../src/sim-core/region/regionProjection';
import type { RegionRequest } from '../src/sim-core/region/types';

describe('L0 -> L1 Spherical Projection and Barycentric Interpolation', () => {
  it('interpolates L0 elevation field smoothly with >0.98 correlation and unit normals', () => {
    const grid = getGeodesicGrid(5, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    // Smooth analytic elevation field on the sphere: f(p) = 1500*nx + 1200*ny - 800*nz
    for (let i = 0; i < grid.cellCount; i++) {
      planet.bedrockMeters[i] = 1500 * grid.nx[i] + 1200 * grid.ny[i] - 800 * grid.nz[i];
      planet.tempC[i] = 20 - 30 * Math.abs(grid.ny[i]);
      planet.precipMmYr[i] = 900;
      planet.hardness[i] = 0.65;
    }

    const req: RegionRequest = {
      centerCellIndex: 0,
      centerLat: 0.35,
      centerLon: 0.5,
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'proj-1',
    };

    const work = projectPlanetToRegionWorkGrid(grid, planet, req);
    expect(work.paddedSize).toBe(80);
    expect(work.bedrockMeters.length).toBe(80 * 80);

    let maxErr = 0;
    for (let i = 0; i < work.cellCount; i++) {
      const nx = work.nx[i], ny = work.ny[i], nz = work.nz[i];
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
      const expected = 1500 * nx + 1200 * ny - 800 * nz;
      const err = Math.abs(work.bedrockMeters[i] - expected);
      if (err > maxErr) maxErr = err;
    }
    // Linear field on sphere triangles should interpolate within ~15m across 60km triangles
    expect(maxErr).toBeLessThan(20);
  });

  it('handles polar and antimeridian region centers with zero NaNs (Review Focus #1)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(400);
    planet.hardness.fill(0.5);

    const poleVec = regionPointToSphereNormal(Math.PI / 2 - 0.01, Math.PI - 0.005, 100, -120, 6371);
    expect(poleVec.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...poleVec)).toBeCloseTo(1, 5);

    const work = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0,
      centerLat: (89 * Math.PI) / 180,
      centerLon: Math.PI,
      spanKm: 512,
      resolution: 32,
      haloCells: 4,
      seed: 'pole-1',
    });
    expect(work.bedrockMeters.every(Number.isFinite)).toBe(true);
    expect(work.bedrockMeters[0]).toBeCloseTo(400, 1);
  });

  it('extracts halo boundaryInflow and riverCorridorMask from an L0 major river crossing the region', () => {
    const grid = getGeodesicGrid(5, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    planet.bedrockMeters.fill(500);
    planet.hardness.fill(0.5);

    // Find a chain of L0 vertices crossing near equator lon=0 from west (-6 deg) to east (+6 deg)
    const chain: number[] = [];
    for (let step = -6; step <= 6; step += 2) {
      const targetLon = (step * Math.PI) / 180;
      const tx = Math.cos(targetLon), ty = 0, tz = Math.sin(targetLon);
      let best = 0, bestDot = -2;
      for (let i = 0; i < grid.cellCount; i++) {
        const d = grid.nx[i] * tx + grid.ny[i] * ty + grid.nz[i] * tz;
        if (d > bestDot) { bestDot = d; best = i; }
      }
      planet.flowAccum[best] = 250000;
      chain.push(best);
    }
    planet.rivers = [{ cells: Uint32Array.from(chain), maxFlow: 250000 }];

    const work = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: chain[3],
      centerLat: 0,
      centerLon: 0,
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'river-proj',
    });

    let maxCorridor = 0;
    let totalBoundaryInflow = 0;
    for (let i = 0; i < work.cellCount; i++) {
      if (work.riverCorridorMask[i] > maxCorridor) maxCorridor = work.riverCorridorMask[i];
      totalBoundaryInflow += work.boundaryInflow[i];
    }
    expect(maxCorridor).toBeGreaterThan(0.5);
    expect(totalBoundaryInflow).toBeGreaterThan(50000);
    // Must not duplicate inflow multiple times for a single river entry (Important #1)
    expect(totalBoundaryInflow).toBeLessThanOrEqual(260000);

    // Every cell with boundaryInflow must lie on the true outer halo perimeter ring (Critical #2)
    const P = work.paddedSize;
    for (let r = 0; r < P; r++) {
      for (let c = 0; c < P; c++) {
        if (work.boundaryInflow[r * P + c] > 0) {
          const isRim = r === 0 || r === P - 1 || c === 0 || c === P - 1;
          expect(isRim).toBe(true);
        }
      }
    }
  });

  it('interpolates L7 (163,842 cells) near pole & antimeridian smoothly without falling back to slow nearest-vertex scan (Important #4)', () => {
    const grid7 = getGeodesicGrid(7, 6371);
    const planet7 = createEmptyPlanetState(grid7.cellCount);
    for (let i = 0; i < grid7.cellCount; i++) {
      planet7.bedrockMeters[i] = 1000 * grid7.nx[i] + 1500 * grid7.ny[i] - 900 * grid7.nz[i];
      planet7.hardness[i] = 0.6;
    }

    const t0 = performance.now();
    const work = projectPlanetToRegionWorkGrid(grid7, planet7, {
      centerCellIndex: 0,
      centerLat: (85 * Math.PI) / 180,
      centerLon: Math.PI,
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'l7-test',
    });
    const elapsedMs = performance.now() - t0;

    let maxErr = 0;
    for (let i = 0; i < work.cellCount; i++) {
      const expected = 1000 * work.nx[i] + 1500 * work.ny[i] - 900 * work.nz[i];
      const err = Math.abs(work.bedrockMeters[i] - expected);
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(8);
    expect(elapsedMs).toBeLessThan(800);
  });

  it('breaks up straight 60km L0 triangle precipitation iso-contours via spherical domain warp', () => {
    const grid = getGeodesicGrid(5, 6371);
    const planet = createEmptyPlanetState(grid.cellCount);
    for (let i = 0; i < grid.cellCount; i++) {
      planet.bedrockMeters[i] = 400;
      planet.hardness[i] = 0.5;
      // Purely linear E-W precipitation gradient (lon = 0 is the 350mm iso-contour)
      planet.precipMmYr[i] = Math.max(0, 350 + grid.lon[i] * 3500);
    }

    const work = projectPlanetToRegionWorkGrid(grid, planet, {
      centerCellIndex: 0,
      centerLat: 0,
      centerLon: 0,
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'warp-contour-1',
    });

    // Find the column where precip crosses 350mm on each interior row
    const P = work.paddedSize;
    const crossCols: number[] = [];
    for (let r = 8; r < P - 8; r++) {
      let bestC = -1;
      let bestDiff = Infinity;
      for (let c = 8; c < P - 8; c++) {
        const diff = Math.abs(work.precipMmYr[r * P + c] - 350);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestC = c;
        }
      }
      if (bestC >= 0) crossCols.push(bestC);
    }
    const minC = Math.min(...crossCols);
    const maxC = Math.max(...crossCols);
    // An unwarped triangle plane gives maxC - minC <= 1; organic warp should bend by >= 3 cells (~24km)
    expect(maxC - minC).toBeGreaterThanOrEqual(3);
  });
});
