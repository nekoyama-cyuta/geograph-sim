import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { runPlanetPipeline } from '../src/sim-core/pipeline/planetPipeline';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { BoundaryTypeId, type PlanetGridState, type WorldviewProfile } from '../src/sim-core/worldview/types';

function assertTypedArraysBitEqual(a: ArrayBufferView, b: ArrayBufferView, label: string): void {
  const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  expect(ua.length, `${label} byteLength`).toBe(ub.length);
  for (let i = 0; i < ua.length; i++) {
    if (ua[i] !== ub[i]) {
      throw new Error(`Determinism mismatch in ${label} at byte ${i}: ${ua[i]} !== ${ub[i]}`);
    }
  }
}

function assertNumericalSanity(state: PlanetGridState): void {
  const floatChannels: Array<[string, Float32Array]> = [
    ['bedrockMeters', state.bedrockMeters],
    ['sedimentMeters', state.sedimentMeters],
    ['upliftRate', state.upliftRate],
    ['hardness', state.hardness],
    ['volcanism', state.volcanism],
    ['tempC', state.tempC],
    ['precipMmYr', state.precipMmYr],
    ['windEast', state.windEast],
    ['windNorth', state.windNorth],
    ['flowAccum', state.flowAccum],
    ['waterSurfaceMeters', state.waterSurfaceMeters],
    ['soilMoisture', state.soilMoisture],
    ['slopeRad', state.slopeRad],
  ];
  for (const [name, arr] of floatChannels) {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) {
        throw new Error(`Non-finite value in ${name}[${i}]: ${arr[i]}`);
      }
    }
  }
  for (let i = 0; i < state.cellCount; i++) {
    expect(state.sedimentMeters[i]).toBeGreaterThanOrEqual(0);
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    expect(elev).toBeGreaterThanOrEqual(-12000);
    expect(elev).toBeLessThanOrEqual(12000);
  }
}

function pearsonCorrelation(a: Uint8Array, b: Uint8Array): number {
  const n = a.length;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den > 0 ? num / den : 0;
}

describe('End-to-End L0 Planet Worldgen Verification (Spec §7.2)', () => {
  it('is 100% bit-deterministic across all 18 channels for identical seed', () => {
    const grid = getGeodesicGrid(5, 6371);
    const run1 = runPlanetPipeline(grid, standardFantasyProfile, { seed: 'det-42', subdivisionLevel: 5 });
    const run2 = runPlanetPipeline(grid, standardFantasyProfile, { seed: 'det-42', subdivisionLevel: 5 });

    assertTypedArraysBitEqual(run1.bedrockMeters, run2.bedrockMeters, 'bedrockMeters');
    assertTypedArraysBitEqual(run1.sedimentMeters, run2.sedimentMeters, 'sedimentMeters');
    assertTypedArraysBitEqual(run1.plateId, run2.plateId, 'plateId');
    assertTypedArraysBitEqual(run1.boundaryType, run2.boundaryType, 'boundaryType');
    assertTypedArraysBitEqual(run1.upliftRate, run2.upliftRate, 'upliftRate');
    assertTypedArraysBitEqual(run1.rockType, run2.rockType, 'rockType');
    assertTypedArraysBitEqual(run1.hardness, run2.hardness, 'hardness');
    assertTypedArraysBitEqual(run1.volcanism, run2.volcanism, 'volcanism');
    assertTypedArraysBitEqual(run1.tempC, run2.tempC, 'tempC');
    assertTypedArraysBitEqual(run1.precipMmYr, run2.precipMmYr, 'precipMmYr');
    assertTypedArraysBitEqual(run1.windEast, run2.windEast, 'windEast');
    assertTypedArraysBitEqual(run1.windNorth, run2.windNorth, 'windNorth');
    assertTypedArraysBitEqual(run1.flowAccum, run2.flowAccum, 'flowAccum');
    assertTypedArraysBitEqual(run1.waterSurfaceMeters, run2.waterSurfaceMeters, 'waterSurfaceMeters');
    assertTypedArraysBitEqual(run1.isLake, run2.isLake, 'isLake');
    assertTypedArraysBitEqual(run1.soilMoisture, run2.soilMoisture, 'soilMoisture');
    assertTypedArraysBitEqual(run1.slopeRad, run2.slopeRad, 'slopeRad');
    assertTypedArraysBitEqual(run1.biomeId, run2.biomeId, 'biomeId');
  });

  it('produces physically healthy, non-flat, diverse worlds across 5 distinct seeds (Anti-Goal & Diversity check)', () => {
    const grid = getGeodesicGrid(5, 6371);
    const seeds = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
    const landMasks: Uint8Array[] = [];

    for (const seed of seeds) {
      const state = runPlanetPipeline(grid, standardFantasyProfile, { seed, subdivisionLevel: 5 });
      assertNumericalSanity(state);

      const diag = state.diagnostics!;
      expect(diag).not.toBeNull();
      expect(diag.landRatio, `${seed} landRatio`).toBeGreaterThanOrEqual(0.22);
      expect(diag.landRatio, `${seed} landRatio`).toBeLessThanOrEqual(0.55);
      expect(diag.lowlandPct, `${seed} lowlandPct (not flat)`).toBeLessThan(0.85);
      expect(diag.highMountainsPct, `${seed} highMountainsPct`).toBeGreaterThan(0.01);
      expect(diag.biomeEntropy, `${seed} biomeEntropy`).toBeGreaterThan(1.3);
      expect(diag.majorRiverCount, `${seed} majorRiverCount`).toBeGreaterThanOrEqual(5);

      // Verify convergent continental boundaries remain higher than plate interiors after full erosion epochs
      let convSum = 0, convN = 0, intSum = 0, intN = 0;
      const mask = new Uint8Array(grid.cellCount);
      for (let i = 0; i < grid.cellCount; i++) {
        const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
        mask[i] = elev > 0 ? 1 : 0;
        if (state.plates[state.plateId[i]].isContinental) {
          if (state.boundaryType[i] === BoundaryTypeId.Convergent) {
            convSum += elev;
            convN++;
          } else if (state.boundaryType[i] === BoundaryTypeId.Interior) {
            intSum += elev;
            intN++;
          }
        }
      }
      if (convN > 10 && intN > 10) {
        expect(convSum / convN, `${seed} orogeny`).toBeGreaterThan(intSum / intN + 350);
      }
      landMasks.push(mask);
    }

    // Check low pairwise land-mask correlation across all 5 seeds
    for (let i = 0; i < landMasks.length; i++) {
      for (let j = i + 1; j < landMasks.length; j++) {
        const r = pearsonCorrelation(landMasks[i], landMasks[j]);
        expect(Math.abs(r), `corr(${seeds[i]}, ${seeds[j]})`).toBeLessThan(0.45);
      }
    }
  });

  it('supports worldview profile swapping (arid-alien) and Layer 4 extensionStages without core changes (Spec §7.2)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const std = runPlanetPipeline(grid, standardFantasyProfile, { seed: 'ext-1', subdivisionLevel: 4 });

    const aridAlienProfile: WorldviewProfile = {
      ...standardFantasyProfile,
      id: 'arid-alien',
      name: '乾燥異星',
      planetPhysics: {
        ...standardFantasyProfile.planetPhysics,
        targetLandRatio: 0.82,
        atmosphereMoisture: 0.25,
      },
      extensionStages: [
        {
          id: 'ext.leyline',
          layer: 'worldview_extension',
          reads: ['volcanism', 'boundaryType'],
          writes: ['extensions.leyline'],
          run(s, ctx) {
            const ley = new Float32Array(ctx.grid.cellCount);
            for (let i = 0; i < ctx.grid.cellCount; i++) {
              ley[i] = Math.min(1, s.volcanism[i] * 0.7 + (s.boundaryType[i] > 0 ? 0.3 : 0));
            }
            s.extensions['leyline'] = ley;
          },
        },
      ],
    };

    const alien = runPlanetPipeline(grid, aridAlienProfile, { seed: 'ext-1', subdivisionLevel: 4 });
    assertNumericalSanity(alien);

    expect(alien.diagnostics!.landRatio).toBeGreaterThan(std.diagnostics!.landRatio + 0.25);

    let stdPrecip = 0;
    let alienPrecip = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      stdPrecip += std.precipMmYr[i];
      alienPrecip += alien.precipMmYr[i];
    }
    expect(alienPrecip / grid.cellCount).toBeLessThan((stdPrecip / grid.cellCount) * 0.65);

    const ley = alien.extensions['leyline'];
    expect(ley).toBeInstanceOf(Float32Array);
    expect(ley.length).toBe(grid.cellCount);
    expect(ley.some((v) => v > 0.25)).toBe(true);
  });

  it('completes Standard Resolution Level 6 (40,962 cells) full L0 pipeline within 5 seconds (Spec §6.3)', () => {
    const grid = getGeodesicGrid(6, 6371);
    expect(grid.cellCount).toBe(40962);

    const t0 = performance.now();
    const state = runPlanetPipeline(grid, standardFantasyProfile, { seed: 'perf-l6', subdivisionLevel: 6 });
    const elapsedMs = performance.now() - t0;

    assertNumericalSanity(state);
    expect(state.diagnostics!.warnings).toEqual([]);
    expect(elapsedMs).toBeLessThan(5000);
  });

  it('handles extreme slider values (targetLandRatio 0.05/0.95, tectonicActivity 0, epochs 0) cleanly (Review Focus #1)', () => {
    const grid = getGeodesicGrid(4, 6371);

    const waterWorld: WorldviewProfile = {
      ...standardFantasyProfile,
      planetPhysics: { ...standardFantasyProfile.planetPhysics, targetLandRatio: 0.05, plateCount: [6, 8] },
      erosion: { ...standardFantasyProfile.erosion, epochs: 2 },
    };
    const ww = runPlanetPipeline(grid, waterWorld, { seed: 'extreme-water', subdivisionLevel: 4 });
    assertNumericalSanity(ww);
    expect(ww.diagnostics!.landRatio).toBeGreaterThan(0.01);
    expect(ww.diagnostics!.landRatio).toBeLessThan(0.2);
    expect(ww.diagnostics!.warnings.length).toBeGreaterThan(0);

    const landWorld: WorldviewProfile = {
      ...standardFantasyProfile,
      planetPhysics: { ...standardFantasyProfile.planetPhysics, targetLandRatio: 0.95, plateCount: [6, 8], tectonicActivity: 0 },
      erosion: { ...standardFantasyProfile.erosion, epochs: 0 },
    };
    const lw = runPlanetPipeline(grid, landWorld, { seed: 'extreme-land', subdivisionLevel: 4 });
    assertNumericalSanity(lw);
    expect(lw.diagnostics!.landRatio).toBeGreaterThan(0.8);
    expect(lw.diagnostics!.landRatio).toBeLessThan(0.995);
    expect(lw.diagnostics!.warnings.length).toBeGreaterThan(0);
  });
});
