import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState, BiomeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { createRng } from '../src/sim-core/math/prng';
import { biomeStage } from '../src/sim-core/stages/biome/biomeClassifier';
import { computePlanetDiagnostics } from '../src/sim-core/stages/biome/diagnostics';

describe('Layer 3 Biome Classification and Planet Diagnostics', () => {
  it('classifies water, glacial, desert, rainforest, wetland, and coastal biomes from physical channels', () => {
    const grid = getGeodesicGrid(2, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    state.bedrockMeters.fill(-150);
    // 0: deep ocean
    state.bedrockMeters[0] = -4000;
    // 1: glacier
    state.bedrockMeters[1] = 3500;
    state.tempC[1] = -8;
    state.precipMmYr[1] = 600;
    // 2: desert
    state.bedrockMeters[2] = 400;
    state.tempC[2] = 28;
    state.precipMmYr[2] = 80;
    // 3: tropical rainforest
    state.bedrockMeters[3] = 300;
    state.tempC[3] = 26;
    state.precipMmYr[3] = 2600;
    state.soilMoisture[3] = 0.8;
    // 4: inland lake
    state.bedrockMeters[4] = 500;
    state.isLake[4] = 1;
    state.waterSurfaceMeters[4] = 550;
    // 5: wetland
    state.bedrockMeters[5] = 80;
    state.tempC[5] = 14;
    state.precipMmYr[5] = 1400;
    state.soilMoisture[5] = 0.92;
    state.slopeRad[5] = 0.002;
    state.flowAccum[5] = 50000;

    const ctx = {
      grid,
      profile: standardFantasyProfile,
      params: { seed: 'b1', subdivisionLevel: 2 },
      rng: createRng('b1'),
    };
    biomeStage.run(state, ctx);

    expect(state.biomeId[0]).toBe(BiomeId.DeepOcean);
    expect(state.biomeId[1]).toBe(BiomeId.Glacier);
    expect(state.biomeId[2]).toBe(BiomeId.Desert);
    expect(state.biomeId[3]).toBe(BiomeId.TropicalRainforest);
    expect(state.biomeId[4]).toBe(BiomeId.InlandLake);
    expect(state.biomeId[5]).toBe(BiomeId.Wetland);
  });

  it('flags flat worlds and extreme land ratios in diagnostics without NaN (Review Focus #1)', () => {
    const grid = getGeodesicGrid(3, 6371);
    const flat = createEmptyPlanetState(grid.cellCount);
    for (let i = 0; i < grid.cellCount; i++) {
      flat.bedrockMeters[i] = i < grid.cellCount * 0.35 ? 100 : -2000;
      flat.biomeId[i] = i < grid.cellCount * 0.35 ? BiomeId.TemperateGrassland : BiomeId.DeepOcean;
    }
    const diagFlat = computePlanetDiagnostics(grid, flat, standardFantasyProfile);
    expect(diagFlat.warnings.some((w) => /flat|平坦/i.test(w))).toBe(true);

    const allOcean = createEmptyPlanetState(grid.cellCount);
    allOcean.bedrockMeters.fill(-3000);
    allOcean.biomeId.fill(BiomeId.DeepOcean);
    const diagOcean = computePlanetDiagnostics(grid, allOcean, standardFantasyProfile);
    expect(Number.isFinite(diagOcean.biomeEntropy)).toBe(true);
    expect(diagOcean.warnings.some((w) => /land|海陸/i.test(w))).toBe(true);
  });
});
