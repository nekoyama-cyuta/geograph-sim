import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { runPlanetPipeline } from '../src/sim-core/pipeline/planetPipeline';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { runRegionPipeline } from '../src/sim-core/region/regionPipeline';
import type { RegionGridState, RegionRequest } from '../src/sim-core/region/types';

function assertRegionBitEqual(a: RegionGridState, b: RegionGridState): void {
  const pairs: Array<[string, ArrayBufferView, ArrayBufferView]> = [
    ['bedrockMeters', a.bedrockMeters, b.bedrockMeters],
    ['sedimentMeters', a.sedimentMeters, b.sedimentMeters],
    ['rockType', a.rockType, b.rockType],
    ['hardness', a.hardness, b.hardness],
    ['tempC', a.tempC, b.tempC],
    ['precipMmYr', a.precipMmYr, b.precipMmYr],
    ['flowAccum', a.flowAccum, b.flowAccum],
    ['isLake', a.isLake, b.isLake],
    ['soilMoisture', a.soilMoisture, b.soilMoisture],
    ['slopeRad', a.slopeRad, b.slopeRad],
    ['biomeId', a.biomeId, b.biomeId],
  ];
  for (const [name, va, vb] of pairs) {
    const ua = new Uint8Array(va.buffer, va.byteOffset, va.byteLength);
    const ub = new Uint8Array(vb.buffer, vb.byteOffset, vb.byteLength);
    expect(ua.length, name).toBe(ub.length);
    for (let i = 0; i < ua.length; i++) {
      if (ua[i] !== ub[i]) throw new Error(`Mismatch in ${name} byte ${i}`);
    }
  }
}

function assertRegionSanity(state: RegionGridState): void {
  const floats = [
    state.bedrockMeters, state.sedimentMeters, state.hardness, state.volcanism,
    state.tempC, state.precipMmYr, state.windEast, state.windNorth,
    state.flowAccum, state.waterSurfaceMeters, state.soilMoisture, state.slopeRad,
  ];
  for (const arr of floats) {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) throw new Error(`Non-finite value at ${i}`);
    }
  }
  for (let i = 0; i < state.cellCount; i++) {
    if (state.sedimentMeters[i] < 0) {
      throw new Error(`Negative sedimentMeters at ${i}: ${state.sedimentMeters[i]}`);
    }
    const e = state.bedrockMeters[i] + state.sedimentMeters[i];
    if (e < -12000 || e > 12000) {
      throw new Error(`Out-of-bounds elevation at ${i}: ${e}`);
    }
  }
}

describe('Phase 2A End-to-End L1 Region Pipeline (Spec §6)', () => {
  const grid = getGeodesicGrid(5, 6371);
  const planet = runPlanetPipeline(grid, standardFantasyProfile, { seed: 'l1-world-1', subdivisionLevel: 5 });

  // Pick representative mountain, lowland, coastal, and deep-ocean L0 cells
  let mountainCell = 0;
  let lowlandCell = 0;
  let coastCell = 0;
  let oceanCell = 0;
  let maxElev = -Infinity;
  let minElev = Infinity;
  let bestLowScore = Infinity;
  let bestCoastScore = Infinity;

  for (let i = 0; i < grid.cellCount; i++) {
    const e = planet.bedrockMeters[i] + planet.sedimentMeters[i];
    if (e > maxElev) { maxElev = e; mountainCell = i; }
    if (e < minElev) { minElev = e; oceanCell = i; }
    if (e > 80 && e < 400 && Math.abs(e - 220) < bestLowScore) {
      bestLowScore = Math.abs(e - 220);
      lowlandCell = i;
    }
    if (e > 10 && e < 120) {
      let hasSea = false;
      for (let edge = grid.neighborOffsets[i]; edge < grid.neighborOffsets[i + 1]; edge++) {
        const j = grid.neighborIndices[edge];
        if (planet.bedrockMeters[j] + planet.sedimentMeters[j] <= 0) { hasSea = true; break; }
      }
      if (hasSea && Math.abs(e - 60) < bestCoastScore) {
        bestCoastScore = Math.abs(e - 60);
        coastCell = i;
      }
    }
  }

  const makeReq = (cell: number, resolution: number, haloCells: number): RegionRequest => ({
    centerCellIndex: cell,
    centerLat: grid.lat[cell],
    centerLon: grid.lon[cell],
    spanKm: 512,
    resolution,
    haloCells,
    seed: 'l1-world-1',
  });

  it('is 100% bit-deterministic and maintains strong L0-L1 spatial correlation (r > 0.75)', () => {
    const req = makeReq(coastCell, 128, 16);
    const r1 = runRegionPipeline(grid, planet, standardFantasyProfile, req);
    const r2 = runRegionPipeline(grid, planet, standardFantasyProfile, req);
    assertRegionBitEqual(r1, r2);
    assertRegionSanity(r1);
    expect(r1.width).toBe(128);
    expect(r1.height).toBe(128);
    expect(r1.diagnostics!.l0Correlation).toBeGreaterThan(0.75);
  });

  it('produces distinct regional profiles across mountain, lowland, and coastal regions and handles all-ocean safely (Review Focus #2)', () => {
    const mtn = runRegionPipeline(grid, planet, standardFantasyProfile, makeReq(mountainCell, 128, 16));
    const low = runRegionPipeline(grid, planet, standardFantasyProfile, makeReq(lowlandCell, 128, 16));
    const sea = runRegionPipeline(grid, planet, standardFantasyProfile, makeReq(oceanCell, 64, 8));

    assertRegionSanity(mtn);
    assertRegionSanity(low);
    assertRegionSanity(sea);

    expect(mtn.diagnostics!.meanElevationM).toBeGreaterThan(low.diagnostics!.meanElevationM + 500);
    expect(mtn.diagnostics!.meanSlopeDeg).toBeGreaterThan(low.diagnostics!.meanSlopeDeg);
    expect(sea.diagnostics!.landRatio).toBeLessThan(0.1);
    expect(Number.isFinite(sea.diagnostics!.biomeEntropy)).toBe(true);
  });

  it('completes Standard 512x512 (64-cell halo = 640x640) full L1 pipeline within 4 seconds with clean halo edges (Spec §3 & §6)', { timeout: 10000 }, () => {
    const req = makeReq(coastCell, 512, 64);
    const t0 = performance.now();
    const state = runRegionPipeline(grid, planet, standardFantasyProfile, req);
    const elapsedMs = performance.now() - t0;

    assertRegionSanity(state);
    expect(state.width).toBe(512);
    expect(state.diagnostics!.l0Correlation).toBeGreaterThan(0.75);
    expect(elapsedMs).toBeLessThan(4000);

    // Halo edge sanity: outer cropped row/col elevation jump vs 1-cell interior neighbor stays bounded (no cliff wall artifact)
    let maxBorderJump = 0;
    for (let i = 0; i < 512; i++) {
      const topJump = Math.abs(
        (state.bedrockMeters[i] + state.sedimentMeters[i]) -
        (state.bedrockMeters[512 + i] + state.sedimentMeters[512 + i]),
      );
      const botJump = Math.abs(
        (state.bedrockMeters[511 * 512 + i] + state.sedimentMeters[511 * 512 + i]) -
        (state.bedrockMeters[510 * 512 + i] + state.sedimentMeters[510 * 512 + i]),
      );
      if (topJump > maxBorderJump) maxBorderJump = topJump;
      if (botJump > maxBorderJump) maxBorderJump = botJump;
    }
    expect(maxBorderJump).toBeLessThan(900);
  });
});
