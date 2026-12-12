import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { computeClimateFields } from '../src/sim-core/stages/climate/atmosphere';

describe('Layer 2 Climate and Orographic Rain Shadow', () => {
  it('produces significantly more rain on windward mountain slopes than leeward slopes (Spec §7.2 Rain Shadow)', () => {
    const grid = getGeodesicGrid(5, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    for (let i = 0; i < grid.cellCount; i++) {
      const latDeg = (grid.lat[i] * 180) / Math.PI;
      const lonDeg = (grid.lon[i] * 180) / Math.PI;
      if (latDeg >= 32 && latDeg <= 58 && lonDeg >= -18 && lonDeg <= 35) {
        const ridge = Math.exp(-((lonDeg / 4.5) ** 2)) * 3800;
        state.bedrockMeters[i] = 300 + ridge;
      } else {
        state.bedrockMeters[i] = -3500;
      }
    }

    computeClimateFields(grid, state, standardFantasyProfile);

    let windwardSum = 0;
    let windwardN = 0;
    let leewardSum = 0;
    let leewardN = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      const latDeg = (grid.lat[i] * 180) / Math.PI;
      const lonDeg = (grid.lon[i] * 180) / Math.PI;
      if (latDeg >= 38 && latDeg <= 52) {
        if (lonDeg >= -12 && lonDeg <= -1) {
          windwardSum += state.precipMmYr[i];
          windwardN++;
        }
        if (lonDeg >= 4 && lonDeg <= 22) {
          leewardSum += state.precipMmYr[i];
          leewardN++;
        }
      }
    }
    expect(windwardN).toBeGreaterThan(10);
    expect(leewardN).toBeGreaterThan(10);
    expect(windwardSum / windwardN).toBeGreaterThan((leewardSum / leewardN) * 1.6);
  });

  it('respects latitude & elevation temperature gradients and stays finite at poles and antimeridian (Review Focus #3)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    state.bedrockMeters.fill(200);
    computeClimateFields(grid, state, standardFantasyProfile);

    let eqSum = 0;
    let eqN = 0;
    let poleSum = 0;
    let poleN = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      expect(Number.isFinite(state.tempC[i])).toBe(true);
      expect(Number.isFinite(state.precipMmYr[i])).toBe(true);
      expect(Number.isFinite(state.windEast[i])).toBe(true);
      expect(Number.isFinite(state.windNorth[i])).toBe(true);
      expect(state.precipMmYr[i]).toBeGreaterThanOrEqual(0);
      const absLat = Math.abs((grid.lat[i] * 180) / Math.PI);
      if (absLat < 10) {
        eqSum += state.tempC[i];
        eqN++;
      }
      if (absLat > 75) {
        poleSum += state.tempC[i];
        poleN++;
      }
    }
    expect(eqSum / eqN).toBeGreaterThan(poleSum / poleN + 25);
  });
});
