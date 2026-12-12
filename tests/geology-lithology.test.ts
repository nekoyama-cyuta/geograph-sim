import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState, RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { createRng } from '../src/sim-core/math/prng';
import { platePartitionStage } from '../src/sim-core/stages/geology/plates';
import { tectonicsStressStage } from '../src/sim-core/stages/geology/tectonics';
import { lithologyStage } from '../src/sim-core/stages/geology/lithology';
import { isostasyStage, applyIsostasyStep } from '../src/sim-core/stages/geology/isostasy';

describe('Lithology and Isostasy', () => {
  it('assigns valid rock types and hardness [0.1, 1.0] reflecting tectonic zones', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    const ctx = {
      grid,
      profile: standardFantasyProfile,
      params: { seed: 'litho-1', subdivisionLevel: 4 },
      rng: createRng('litho-1'),
    };
    platePartitionStage.run(state, ctx);
    tectonicsStressStage.run(state, ctx);
    lithologyStage.run(state, ctx);

    let orogenHardSum = 0;
    let orogenCount = 0;
    let lowlandHardSum = 0;
    let lowlandCount = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      expect(state.hardness[i]).toBeGreaterThanOrEqual(0.1);
      expect(state.hardness[i]).toBeLessThanOrEqual(1.0);
      if (state.bedrockMeters[i] > 2000 && state.volcanism[i] < 0.3) {
        expect([RockTypeId.Granite, RockTypeId.Metamorphic]).toContain(state.rockType[i]);
        orogenHardSum += state.hardness[i];
        orogenCount++;
      } else if (state.bedrockMeters[i] > 0 && state.bedrockMeters[i] < 400 && state.volcanism[i] < 0.2) {
        lowlandHardSum += state.hardness[i];
        lowlandCount++;
      }
    }
    if (orogenCount > 0 && lowlandCount > 0) {
      expect(orogenHardSum / orogenCount).toBeGreaterThan(lowlandHardSum / lowlandCount);
    }
  });

  it('smooths unphysical single-cell spikes via isostasy without collapsing mountain ranges', () => {
    const grid = getGeodesicGrid(3, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    state.bedrockMeters.fill(500);
    state.bedrockMeters[0] = 9500;
    applyIsostasyStep(grid, state, 0.35);
    expect(state.bedrockMeters[0]).toBeLessThan(8500);
    expect(state.bedrockMeters[0]).toBeGreaterThan(3000);

    const ctx = {
      grid,
      profile: standardFantasyProfile,
      params: { seed: 'iso-1', subdivisionLevel: 3 },
      rng: createRng('iso-1'),
    };
    isostasyStage.run(state, ctx);
    expect(state.bedrockMeters.every(Number.isFinite)).toBe(true);
  });

  it('honors custom WorldviewProfile lithology baseHardness for basalt and sedimentary rocks', () => {
    const grid = getGeodesicGrid(3, 6371);
    const customProfile = {
      ...standardFantasyProfile,
      lithology: standardFantasyProfile.lithology.map((r) => {
        if (r.id === RockTypeId.Basalt) return { ...r, baseHardness: 0.22 };
        if (r.id === RockTypeId.Sedimentary) return { ...r, baseHardness: 0.88 };
        return r;
      }),
    };
    const state = createEmptyPlanetState(grid.cellCount);
    const ctx = {
      grid,
      profile: customProfile,
      params: { seed: 'litho-custom', subdivisionLevel: 3 },
      rng: createRng('litho-custom'),
    };
    platePartitionStage.run(state, ctx);
    tectonicsStressStage.run(state, ctx);
    lithologyStage.run(state, ctx);

    let basaltSum = 0, basaltN = 0, sedSum = 0, sedN = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      if (state.rockType[i] === RockTypeId.Basalt) { basaltSum += state.hardness[i]; basaltN++; }
      if (state.rockType[i] === RockTypeId.Sedimentary) { sedSum += state.hardness[i]; sedN++; }
    }
    expect(basaltN).toBeGreaterThan(20);
    expect(sedN).toBeGreaterThan(20);
    expect(basaltSum / basaltN).toBeLessThan(0.35);
    expect(sedSum / sedN).toBeGreaterThan(0.75);
  });
});
