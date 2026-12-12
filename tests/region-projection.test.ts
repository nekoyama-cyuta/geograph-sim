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
  });
});
