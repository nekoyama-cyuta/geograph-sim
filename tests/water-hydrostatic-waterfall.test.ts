import { describe, expect, it } from 'vitest';
import { computeBasinHydrology } from '../src/sim-core/basin/basinHydrology';
import { createEmptyBasinState, type BasinWorkGrid } from '../src/sim-core/basin/types';
import { runCloseupPipeline } from '../src/sim-core/closeup/closeupPipeline';
import { computeFieldHydrologyAndRapids } from '../src/sim-core/field/fieldHydrologyErosion';
import { runFieldPipeline } from '../src/sim-core/field/fieldPipeline';
import { projectBasinToFieldWorkGrid } from '../src/sim-core/field/fieldProjection';
import type { FieldWorkGrid } from '../src/sim-core/field/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { RockTypeId } from '../src/sim-core/worldview/types';

function makeSyntheticFieldWorkGrid(size: number, spanKm: number): FieldWorkGrid {
  const cellCount = size * size;
  const nx = new Float32Array(cellCount);
  const ny = new Float32Array(cellCount);
  const nz = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    nx[i] = 1;
    ny[i] = 0;
    nz[i] = 0;
  }
  return {
    resolution: size - 8,
    haloCells: 4,
    paddedSize: size,
    cellCount,
    spanKm,
    cellSizeKm: spanKm / (size - 8),
    radiusKm: 6371,
    seed: 'waterfall-test',
    centerCol: 32,
    centerRow: 32,
    centerLat: 0.2,
    centerLon: 0.2,
    nx,
    ny,
    nz,
    baselineL2Elev: new Float32Array(cellCount),
    bedrockMeters: new Float32Array(cellCount),
    sedimentMeters: new Float32Array(cellCount),
    rockType: new Uint8Array(cellCount).fill(RockTypeId.Sedimentary),
    hardness: new Float32Array(cellCount).fill(0.5),
    strataLayer: new Float32Array(cellCount).fill(0.5),
    volcanism: new Float32Array(cellCount),
    tempC: new Float32Array(cellCount).fill(14),
    baselineL2TempC: new Float32Array(cellCount).fill(14),
    precipMmYr: new Float32Array(cellCount).fill(1200),
    baselineL2Precip: new Float32Array(cellCount).fill(1200),
    boundaryInflow: new Float32Array(cellCount),
    inletMask: new Uint8Array(cellCount),
    riverCorridorMask: new Float32Array(cellCount),
    inheritedWaterDepth: new Float32Array(cellCount),
    inheritedWaterSurf: new Float32Array(cellCount),
    inheritedIsLake: new Uint8Array(cellCount),
    flowAccum: new Float32Array(cellCount),
    waterSurfaceMeters: new Float32Array(cellCount),
    waterDepthMeters: new Float32Array(cellCount),
    isLake: new Uint8Array(cellCount),
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    solarAspect: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    surfaceCover: new Uint8Array(cellCount),
    splatWeights: new Uint8Array(cellCount * 8),
    flowVelocityMs: new Float32Array(cellCount),
    flowDirX: new Float32Array(cellCount),
    flowDirZ: new Float32Array(cellCount),
    waterfallDropMeters: new Float32Array(cellCount),
    rapidFoam: new Float32Array(cellCount),
    wetnessMask: new Float32Array(cellCount),
    walkability: new Uint8Array(cellCount),
    moveCost: new Float32Array(cellCount),
  };
}

describe('Hydrostatic Sea/Lakes, Downstream Flow & Physical Waterfalls', () => {
  it('never bleeds deep ocean water up onto coastal hillsides during L2->L3 and L3->L4 projection', () => {
    const W = 64;
    const basin = createEmptyBasinState(
      { centerCol: 32, centerRow: 32, spanKm: 32, resolution: W, haloCells: 8, seed: 'coast-test' },
      0.1,
      0.1,
    );

    // West half (c < 32): deep Ocean (-200m, waterSurface=0, waterDepth=200m)
    // East half (c >= 32): dry steep coastal hillside (+10m .. +280m, waterSurface=elev, waterDepth=0)
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const i = r * W + c;
        basin.rockType[i] = RockTypeId.Granite;
        basin.hardness[i] = 0.7;
        basin.tempC[i] = 16;
        basin.precipMmYr[i] = 900;
        if (c < 32) {
          const depth = 25 + (31 - c) * 18;
          basin.bedrockMeters[i] = -depth;
          basin.waterSurfaceMeters[i] = 0;
          basin.waterDepthMeters[i] = depth;
        } else {
          const h = 12 + (c - 32) * 28;
          basin.bedrockMeters[i] = h;
          basin.waterSurfaceMeters[i] = h;
          basin.waterDepthMeters[i] = 0;
        }
      }
    }

    // Project coastline directly into L3 work grid
    const reqL3 = {
      centerCol: 32,
      centerRow: 32,
      spanKm: 1.0,
      resolution: 64,
      haloCells: 8,
      seed: 'coast-test',
    };
    const workL3 = projectBasinToFieldWorkGrid(basin, reqL3, 6371);
    for (let i = 0; i < workL3.cellCount; i++) {
      expect(workL3.inheritedWaterDepth[i]).toBe(0);
      expect(workL3.inheritedIsLake[i]).toBe(0);
    }

    // Run full L3 pipeline right across the steep coastline
    const l3 = runFieldPipeline(basin, standardFantasyProfile, reqL3, 6371);
    let oceanCells = 0;
    let coastalBogusWater = 0;
    for (let i = 0; i < l3.cellCount; i++) {
      const elev = l3.bedrockMeters[i] + l3.sedimentMeters[i];
      if (elev <= 0) {
        oceanCells++;
        expect(l3.waterSurfaceMeters[i]).toBe(0);
      } else if (l3.waterDepthMeters[i] > 0.08 && l3.flowAccum[i] < 25 && l3.isLake[i] === 0) {
        coastalBogusWater++;
      }
    }
    expect(oceanCells).toBeGreaterThan(200);
    expect(coastalBogusWater).toBe(0);

    // Find exact shoreline column in L3 so L4 straddles ocean + steep coastal hillside
    let shoreCol = 32;
    for (let c = 1; c < l3.width - 1; c++) {
      const eL = l3.bedrockMeters[32 * l3.width + (c - 1)] + l3.sedimentMeters[32 * l3.width + (c - 1)];
      const eR = l3.bedrockMeters[32 * l3.width + c] + l3.sedimentMeters[32 * l3.width + c];
      if (eL <= 0 && eR > 0) {
        shoreCol = c;
        break;
      }
    }

    // Run L4 close-up right across the L3 coastline too
    const l4 = runCloseupPipeline(
      l3,
      standardFantasyProfile,
      { centerCol: shoreCol, centerRow: 32, spanKm: 0.128, resolution: 48, haloCells: 6, seed: 'coast-test' },
      6371,
    );
    let l4Ocean = 0;
    let l4Bogus = 0;
    for (let i = 0; i < l4.cellCount; i++) {
      const elev = l4.bedrockMeters[i] + l4.sedimentMeters[i];
      if (elev <= 0) {
        l4Ocean++;
        expect(l4.waterSurfaceMeters[i]).toBe(0);
      } else if (l4.waterDepthMeters[i] > 0.08 && l4.flowAccum[i] < 25 && l4.isLake[i] === 0) {
        l4Bogus++;
      }
    }
    expect(l4Ocean).toBeGreaterThan(100);
    expect(l4Bogus).toBe(0);
  });

  it('keeps connected L2 inland lakes strictly flat at minSpill (never overflowing above lower rim)', () => {
    const N = 40;
    const cellCount = N * N;
    const work: BasinWorkGrid = {
      resolution: 32,
      haloCells: 4,
      paddedSize: N,
      cellCount,
      spanKm: 32,
      cellSizeKm: 1.0,
      radiusKm: 6371,
      seed: 'lake-minspill',
      centerCol: 16,
      centerRow: 16,
      centerLat: 0,
      centerLon: 0,
      nx: new Float32Array(cellCount).fill(1),
      ny: new Float32Array(cellCount),
      nz: new Float32Array(cellCount),
      baselineL1Elev: new Float32Array(cellCount),
      bedrockMeters: new Float32Array(cellCount).fill(100),
      sedimentMeters: new Float32Array(cellCount),
      rockType: new Uint8Array(cellCount).fill(RockTypeId.Sedimentary),
      hardness: new Float32Array(cellCount).fill(0.5),
      strataLayer: new Float32Array(cellCount).fill(0.5),
      volcanism: new Float32Array(cellCount),
      upliftRate: new Float32Array(cellCount),
      tempC: new Float32Array(cellCount).fill(12),
      baselineL1TempC: new Float32Array(cellCount).fill(12),
      precipMmYr: new Float32Array(cellCount).fill(900),
      baselineL1Precip: new Float32Array(cellCount).fill(900),
      windEast: new Float32Array(cellCount),
      windNorth: new Float32Array(cellCount),
      boundaryInflow: new Float32Array(cellCount),
      inletMask: new Uint8Array(cellCount),
      riverCorridorMask: new Float32Array(cellCount),
      flowAccum: new Float32Array(cellCount),
      waterSurfaceMeters: new Float32Array(cellCount),
      waterDepthMeters: new Float32Array(cellCount),
      isLake: new Uint8Array(cellCount),
      flowDirX: new Float32Array(cellCount),
      flowDirZ: new Float32Array(cellCount),
      waterfallDropMeters: new Float32Array(cellCount),
      soilMoisture: new Float32Array(cellCount),
      slopeRad: new Float32Array(cellCount),
      solarAspect: new Float32Array(cellCount),
      biomeId: new Uint8Array(cellCount),
      surfaceCover: new Uint8Array(cellCount),
      splatWeights: new Uint8Array(cellCount * 8),
    };

    // Carve an upper basin (rim 100m, floor 70m) touching a lower basin (rim 80m, floor 50m)
    for (let r = 8; r <= 18; r++) {
      for (let c = 8; c <= 18; c++) {
        work.bedrockMeters[r * N + c] = 70;
      }
    }
    for (let r = 18; r <= 28; r++) {
      for (let c = 18; c <= 28; c++) {
        work.bedrockMeters[r * N + c] = 50;
      }
    }
    // Lower exit notch at rim 80m for the lower basin
    for (let c = 29; c < N; c++) {
      work.bedrockMeters[23 * N + c] = 80;
    }

    computeBasinHydrology(work, standardFantasyProfile, true);
    let lakeCells = 0;
    let maxLakeSurf = -Infinity;
    for (let i = 0; i < cellCount; i++) {
      if (work.isLake[i] === 1) {
        lakeCells++;
        if (work.waterSurfaceMeters[i] > maxLakeSurf) maxLakeSurf = work.waterSurfaceMeters[i];
      }
    }
    expect(lakeCells).toBeGreaterThan(20);
    // Must never exceed the 80m lower rim (previously maxSpill flooded the whole basin to 100m!)
    expect(maxLakeSurf).toBeLessThanOrEqual(80.5);
  });

  it('forms physical waterfalls with downstream flow vectors, whitewater foam, and scoured plunge pools over hard-rock cliffs', () => {
    const N = 64;
    const work = makeSyntheticFieldWorkGrid(N, 0.25); // ~4.4m/cell

    // North half (r < 30): hard granite plateau (+55m) with central valley trough at c = 32
    // South half (r >= 32): softer sedimentary valley floor (+25m -> +18m)
    // Sharp 28m cliff escarpment between r=29 and r=32!
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const dc = Math.abs(c - 32);
        const trough = Math.min(8, dc * 0.45);
        if (r <= 29) {
          work.bedrockMeters[idx] = 55 - r * 0.1 + trough;
          work.hardness[idx] = 0.85;
          work.rockType[idx] = RockTypeId.Granite;
        } else if (r === 30) {
          work.bedrockMeters[idx] = 43 + trough;
          work.hardness[idx] = 0.65;
          work.rockType[idx] = RockTypeId.Granite;
        } else if (r === 31) {
          work.bedrockMeters[idx] = 31 + trough;
          work.hardness[idx] = 0.45;
          work.rockType[idx] = RockTypeId.Sedimentary;
        } else {
          work.bedrockMeters[idx] = 24 - (r - 32) * 0.15 + trough;
          work.hardness[idx] = 0.32;
          work.rockType[idx] = RockTypeId.Sedimentary;
        }
      }
    }

    // Inject river discharge at north rim inlet (c = 32, r = 0)
    work.inletMask[32] = 1;
    work.boundaryInflow[32] = 240;

    const baseElevBefore = work.bedrockMeters[32 * N + 32];
    computeFieldHydrologyAndRapids(work, standardFantasyProfile);

    let waterfallCells = 0;
    let maxDrop = 0;
    let maxVel = 0;
    let maxFoam = 0;
    let southFlowCells = 0;

    for (let r = 4; r < N - 4; r++) {
      for (let c = 26; c <= 38; c++) {
        const idx = r * N + c;
        if (work.waterfallDropMeters[idx] > 0) {
          waterfallCells++;
          if (work.waterfallDropMeters[idx] > maxDrop) maxDrop = work.waterfallDropMeters[idx];
          if (work.flowVelocityMs[idx] > maxVel) maxVel = work.flowVelocityMs[idx];
          if (work.rapidFoam[idx] > maxFoam) maxFoam = work.rapidFoam[idx];
        }
        if (work.flowDirZ[idx] > 0.5) southFlowCells++;
      }
    }

    expect(waterfallCells).toBeGreaterThan(2);
    expect(maxDrop).toBeGreaterThan(10);
    expect(maxVel).toBeGreaterThan(4.0);
    expect(maxFoam).toBeGreaterThan(0.7);
    expect(southFlowCells).toBeGreaterThan(20);
    // Plunge pool at cliff base (r=32, c=32) was scoured deeper than initial bed!
    const baseElevAfter = work.bedrockMeters[32 * N + 32] + work.sedimentMeters[32 * N + 32];
    expect(baseElevAfter).toBeLessThan(baseElevBefore - 0.5);
  });

  it('produces zero staircase water blocks or false waterfalls on a smoothly sloping wide L4 mountain river', () => {
    const N = 80;
    const work = makeSyntheticFieldWorkGrid(N, 0.02); // ~0.28 m/cell (L4 close-up scale!)
    const cellM = work.cellSizeKm * 1000;

    // Wide smooth valley river sloping steadily at 8% (no rock cliff!), with inherited broad river surface
    for (let r = 0; r < N; r++) {
      const riverSurfAtR = 440 - r * cellM * 0.08;
      for (let c = 0; c < N; c++) {
        const idx = r * N + c;
        const dc = Math.abs(c - 40) * cellM;
        if (dc <= 6.5) {
          // Smooth U-shaped channel bed (~1.8m deep at center) + small bankside bump on one side
          const u = dc / 6.5;
          const bed = riverSurfAtR - 1.8 * (1 - u * u) + (c === 35 ? 0.45 : 0);
          work.bedrockMeters[idx] = bed;
          work.inheritedWaterSurf[idx] = riverSurfAtR;
          work.inheritedWaterDepth[idx] = Math.max(0, riverSurfAtR - bed);
        } else {
          work.bedrockMeters[idx] = riverSurfAtR + 0.4 + (dc - 6.5) * 0.35;
        }
      }
    }

    // Large inherited river discharge entering from north rim (would previously stamp giant circular staircase slabs!)
    work.inletMask[40] = 1;
    work.boundaryInflow[40] = 420;
    work.inletMask[35] = 1;
    work.boundaryInflow[35] = 180;

    computeFieldHydrologyAndRapids(work, standardFantasyProfile);

    let falseWaterfallCells = 0;
    let maxAdjWaterJumpM = 0;
    let wetCount = 0;

    for (let r = 6; r < N - 6; r++) {
      for (let c = 6; c < N - 6; c++) {
        const idx = r * N + c;
        if (work.waterDepthMeters[idx] <= 0.05) continue;
        wetCount++;
        if (work.waterfallDropMeters[idx] > 0) falseWaterfallCells++;
        const s = work.waterSurfaceMeters[idx];
        const nbR = idx + 1;
        const nbD = idx + N;
        if (work.waterDepthMeters[nbR] > 0.05) {
          maxAdjWaterJumpM = Math.max(maxAdjWaterJumpM, Math.abs(s - work.waterSurfaceMeters[nbR]));
        }
        if (work.waterDepthMeters[nbD] > 0.05) {
          maxAdjWaterJumpM = Math.max(maxAdjWaterJumpM, Math.abs(s - work.waterSurfaceMeters[nbD]));
        }
      }
    }

    expect(wetCount).toBeGreaterThan(200);
    expect(falseWaterfallCells).toBe(0);
    // Smooth continuous slope (~0.02m/cell) — ZERO meter-scale staircase walls!
    expect(maxAdjWaterJumpM).toBeLessThan(0.28);
  });
});
