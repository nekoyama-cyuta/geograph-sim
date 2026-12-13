import { describe, it, expect } from 'vitest';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { createTectonicForcingSampler } from '../src/sim-core/geology/tectonicForcing';
import { regionPointToSphereNormal } from '../src/sim-core/region/regionProjection';

describe('Shared Continuous Tectonic & 3D Lithology Forcing (Phase 3 Task 1)', () => {
  it('is 100% deterministic and produces identical uplift/strata values at identical sphere normals', () => {
    const s1 = createTectonicForcingSampler('terra-42', 6371, standardFantasyProfile);
    const s2 = createTectonicForcingSampler('terra-42', 6371, standardFantasyProfile);

    for (let k = 0; k < 25; k++) {
      const [nx, ny, nz] = regionPointToSphereNormal(0.42, 0.78, (k - 12) * 3.5, (k % 5 - 2) * 4.2, 6371);
      expect(s1.sampleUpliftMPerMyr(nx, ny, nz, 180, 420)).toBe(
        s2.sampleUpliftMPerMyr(nx, ny, nz, 180, 420),
      );
      expect(s1.sampleStrataHardness(nx, ny, nz, 420, RockTypeId.Sedimentary, 0.5)).toEqual(
        s2.sampleStrataHardness(nx, ny, nz, 420, RockTypeId.Sedimentary, 0.5),
      );
      expect(s1.sampleVolcanicGrowthMPerMyr(nx, ny, nz, 0.75, 500)).toBe(
        s2.sampleVolcanicGrowthMPerMyr(nx, ny, nz, 0.75, 500),
      );
      expect(s1.sampleInitialMicroSeedM(nx, ny, nz, 420)).toBe(
        s2.sampleInitialMicroSeedM(nx, ny, nz, 420),
      );
    }
  });

  it('produces distinct horst (mountain uplift) and graben/basin (low/subsiding) blocks across 64 km without blowing up micro-seed', () => {
    const sampler = createTectonicForcingSampler('terra-42', 6371, standardFantasyProfile);
    let minU = Infinity;
    let maxU = -Infinity;
    let maxSeedAbs = 0;

    for (let iy = -16; iy <= 16; iy++) {
      for (let ix = -16; ix <= 16; ix++) {
        const [nx, ny, nz] = regionPointToSphereNormal(0.5, 0.3, ix * 2.5, iy * 2.5, 6371);
        const u = sampler.sampleUpliftMPerMyr(nx, ny, nz, 160, 350);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        const seed = Math.abs(sampler.sampleInitialMicroSeedM(nx, ny, nz, 350));
        if (seed > maxSeedAbs) maxSeedAbs = seed;
      }
    }

    // Real fault-bounded contrast: mountain blocks uplift strongly while adjacent basins subside or stay calm
    expect(maxU - minU).toBeGreaterThan(280);
    expect(maxU).toBeGreaterThan(260);
    expect(minU).toBeLessThan(80);
    // Initial t=0 micro-seed stays subtle (<= 30 m) so geological time does the real sculpting
    expect(maxSeedAbs).toBeLessThan(30);
  });

  it('varies 3D rock hardness aperiodically with depth and attenuates continental uplift in deep ocean', () => {
    const sampler = createTectonicForcingSampler('strata-check', 6371, standardFantasyProfile);
    const [nx, ny, nz] = regionPointToSphereNormal(0.3, 0.6, 5, -3, 6371);

    const hVals: number[] = [];
    for (let z = 0; z <= 1200; z += 40) {
      const res = sampler.sampleStrataHardness(nx, ny, nz, z, RockTypeId.Sedimentary, 0.5);
      expect(res.hardness).toBeGreaterThanOrEqual(0.1);
      expect(res.hardness).toBeLessThanOrEqual(1.0);
      expect(res.strataLayer).toBeGreaterThanOrEqual(0);
      expect(res.strataLayer).toBeLessThanOrEqual(1);
      hVals.push(res.hardness);
    }
    const minH = Math.min(...hVals);
    const maxH = Math.max(...hVals);
    expect(maxH - minH).toBeGreaterThan(0.15);

    // Deep ocean (-1200 m) strongly damps subaerial mountain-building uplift
    const uLand = sampler.sampleUpliftMPerMyr(nx, ny, nz, 220, 400);
    const uOcean = sampler.sampleUpliftMPerMyr(nx, ny, nz, 220, -1200);
    expect(Math.abs(uOcean)).toBeLessThan(Math.abs(uLand) * 0.25 + 35);
  });
});
