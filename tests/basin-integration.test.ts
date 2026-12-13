import { describe, it, expect } from 'vitest';
import { createEmptyRegionState } from '../src/sim-core/region/types';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { SurfaceCoverId } from '../src/sim-core/basin/types';
import { computeBasinClimateAndSurface } from '../src/sim-core/basin/basinClimateSurface';
import { projectRegionToBasinWorkGrid } from '../src/sim-core/basin/basinProjection';
import { runBasinPipeline } from '../src/sim-core/basin/basinPipeline';

function makeRealisticRegion(centerLat = 0.55, resolution = 64) {
  const region = createEmptyRegionState({
    centerCellIndex: 0,
    centerLat,
    centerLon: 0.4,
    spanKm: 512,
    resolution,
    haloCells: 8,
    seed: 'basin-int-test',
  });
  const W = region.width;
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      const idx = r * W + c;
      // Mountain ridge in north sloping to coastal plain in south + major river valley down center
      const valley = Math.exp(-(((c - W * 0.5) / 4.5) ** 2)) * 280;
      const elev = 1450 - r * (1550 / W) - valley + Math.sin(c * 0.25) * 140;
      region.bedrockMeters[idx] = elev;
      region.sedimentMeters[idx] = elev > 0 ? 6 : 0;
      region.rockType[idx] = elev > 900 ? RockTypeId.Granite : RockTypeId.Sedimentary;
      region.hardness[idx] = elev > 900 ? 0.78 : 0.45;
      region.upliftRate[idx] = elev > 800 ? 140 : 15;
      region.tempC[idx] = 16 - Math.max(0, elev) * 0.0065;
      region.precipMmYr[idx] = 1100;
      region.windEast[idx] = 6.5;
      region.windNorth[idx] = 1.8;
      // Major river flowing southward through center
      if (Math.abs(c - (W >> 1)) <= 1 && elev > 0) {
        region.flowAccum[idx] = 18000 + r * 350;
      }
    }
  }
  return region;
}

function assertBasinSanity(state: ReturnType<typeof runBasinPipeline>): void {
  const n = state.cellCount;
  for (let i = 0; i < n; i++) {
    const bed = state.bedrockMeters[i];
    const sed = state.sedimentMeters[i];
    const wd = state.waterDepthMeters[i];
    const ws = state.waterSurfaceMeters[i];
    const st = state.strataLayer[i];
    const asp = state.solarAspect[i];
    const t = state.tempC[i];
    const p = state.precipMmYr[i];
    if (
      !Number.isFinite(bed) ||
      !Number.isFinite(sed) ||
      !Number.isFinite(wd) ||
      !Number.isFinite(ws) ||
      !Number.isFinite(st) ||
      !Number.isFinite(asp) ||
      !Number.isFinite(t) ||
      !Number.isFinite(p)
    ) {
      throw new Error(`Non-finite channel value at cell ${i}`);
    }
    if (sed < 0) throw new Error(`Negative sedimentMeters at ${i}: ${sed}`);
    if (wd < 0) throw new Error(`Negative waterDepthMeters at ${i}: ${wd}`);
    if (st < -1e-4 || st > 1.0001) throw new Error(`strataLayer out of range at ${i}: ${st}`);
    if (asp < -1.0001 || asp > 1.0001) throw new Error(`solarAspect out of range at ${i}: ${asp}`);

    const base = i * 8;
    let sum = 0;
    let maxW = -1;
    let maxCh = 0;
    for (let ch = 0; ch < 8; ch++) {
      const w = state.splatWeights[base + ch];
      sum += w;
      if (w > maxW) {
        maxW = w;
        maxCh = ch;
      }
    }
    if (sum !== 255) {
      throw new Error(`splatWeights sum !== 255 at cell ${i}: got ${sum}`);
    }
    const cover = state.surfaceCover[i];
    if (cover > SurfaceCoverId.Water) {
      throw new Error(`Invalid surfaceCover ${cover} at cell ${i}`);
    }
    if (state.splatWeights[base + cover] !== maxW) {
      throw new Error(
        `surfaceCover (${cover}, w=${state.splatWeights[base + cover]}) is not dominant (maxCh=${maxCh}, maxW=${maxW}) at cell ${i}`,
      );
    }
  }
}

describe('L2 Basin Climate, Solar Aspect, 8ch Splat & Full Pipeline Integration', () => {
  it('models hemisphere-aware solarAspect & temperature asymmetry (North vs South hemisphere)', () => {
    const checkHemisphere = (lat: number) => {
      const region = createEmptyRegionState({
        centerCellIndex: 0, centerLat: lat, centerLon: 0.2, spanKm: 512, resolution: 64, haloCells: 8, seed: 'asp',
      });
      const work = projectRegionToBasinWorkGrid(
        region,
        { centerCol: 32, centerRow: 32, spanKm: 8, resolution: 64, haloCells: 8, seed: 'asp' },
        6371,
      );
      const N = work.paddedSize;
      const midR = N >> 1;
      // Symmetric East-West ridge peaking at row = midR:
      // rows < midR face NORTH (elev drops going north / decreasing r)
      // rows > midR face SOUTH (elev drops going south / increasing r)
      for (let r = 0; r < N; r++) {
        const distFromRidge = Math.abs(r - midR);
        const h = Math.max(100, 1200 - distFromRidge * 28);
        for (let c = 0; c < N; c++) {
          const idx = r * N + c;
          work.bedrockMeters[idx] = h;
          work.sedimentMeters[idx] = 0;
          work.baselineL1Elev[idx] = h;
          work.baselineL1TempC[idx] = 10;
          work.baselineL1Precip[idx] = 900;
          work.precipMmYr[idx] = 900;
          work.tempC[idx] = 10;
          work.soilMoisture[idx] = 0.5;
          work.slopeRad[idx] = 0.22;
        }
      }
      computeBasinClimateAndSurface(work, standardFantasyProfile);

      let northFaceAspect = 0;
      let southFaceAspect = 0;
      let northFaceTemp = 0;
      let southFaceTemp = 0;
      let count = 0;
      for (let c = 12; c < N - 12; c++) {
        const nIdx = (midR - 6) * N + c;
        const sIdx = (midR + 6) * N + c;
        northFaceAspect += work.solarAspect[nIdx];
        southFaceAspect += work.solarAspect[sIdx];
        northFaceTemp += work.tempC[nIdx];
        southFaceTemp += work.tempC[sIdx];
        count++;
      }
      return {
        northAspect: northFaceAspect / count,
        southAspect: southFaceAspect / count,
        northTemp: northFaceTemp / count,
        southTemp: southFaceTemp / count,
      };
    };

    const northHem = checkHemisphere(0.65); // ~37°N: south-facing slope is sunlit & warmer
    expect(northHem.southAspect).toBeGreaterThan(0.15);
    expect(northHem.northAspect).toBeLessThan(-0.15);
    expect(northHem.southTemp).toBeGreaterThan(northHem.northTemp + 0.8);

    const southHem = checkHemisphere(-0.65); // ~37°S: north-facing slope is sunlit & warmer
    expect(southHem.northAspect).toBeGreaterThan(0.15);
    expect(southHem.southAspect).toBeLessThan(-0.15);
    expect(southHem.northTemp).toBeGreaterThan(southHem.southTemp + 0.8);
  });

  it('is bit-deterministic, preserves L1 correlation >0.78, and safely clamps L1 corner edge requests', () => {
    const region = makeRealisticRegion(0.55, 64);
    const req = {
      centerCol: 32,
      centerRow: 28,
      spanKm: 32,
      resolution: 64,
      haloCells: 8,
      seed: 'basin-int-test',
    };
    const a = runBasinPipeline(region, standardFantasyProfile, req, 6371);
    const b = runBasinPipeline(region, standardFantasyProfile, req, 6371);

    assertBasinSanity(a);
    expect(a.diagnostics).not.toBeNull();
    expect(a.diagnostics!.l1Correlation).toBeGreaterThan(0.78);

    // Bit-identical determinism across all primary TypedArrays
    for (let i = 0; i < a.cellCount; i++) {
      if (
        a.bedrockMeters[i] !== b.bedrockMeters[i] ||
        a.sedimentMeters[i] !== b.sedimentMeters[i] ||
        a.waterDepthMeters[i] !== b.waterDepthMeters[i] ||
        a.strataLayer[i] !== b.strataLayer[i] ||
        a.solarAspect[i] !== b.solarAspect[i] ||
        a.biomeId[i] !== b.biomeId[i] ||
        a.surfaceCover[i] !== b.surfaceCover[i]
      ) {
        throw new Error(`Determinism mismatch at cell ${i}`);
      }
    }
    for (let i = 0; i < a.splatWeights.length; i++) {
      if (a.splatWeights[i] !== b.splatWeights[i]) {
        throw new Error(`splatWeights determinism mismatch at index ${i}`);
      }
    }

    // L1 edge clamping safety (top-left & bottom-right corners)
    const edgeTL = runBasinPipeline(
      region,
      standardFantasyProfile,
      { ...req, centerCol: 0, centerRow: 0 },
      6371,
    );
    const edgeBR = runBasinPipeline(
      region,
      standardFantasyProfile,
      { ...req, centerCol: region.width - 1, centerRow: region.height - 1 },
      6371,
    );
    assertBasinSanity(edgeTL);
    assertBasinSanity(edgeBR);
  });

  it('completes full standard 512x512 (640x640 padded) L2 pipeline within 6000ms budget', () => {
    const region = makeRealisticRegion(0.55, 128);
    const t0 = performance.now();
    const state = runBasinPipeline(
      region,
      standardFantasyProfile,
      {
        centerCol: 64,
        centerRow: 52,
        spanKm: 32,
        resolution: 512,
        haloCells: 64,
        seed: 'basin-perf-512',
      },
      6371,
    );
    const elapsedMs = performance.now() - t0;

    expect(state.width).toBe(512);
    expect(state.height).toBe(512);
    assertBasinSanity(state);
    expect(state.diagnostics!.l1Correlation).toBeGreaterThan(0.78);
    expect(elapsedMs).toBeLessThan(6000);
  });
});
