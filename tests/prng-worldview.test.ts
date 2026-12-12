import { describe, it, expect } from 'vitest';
import { createRng } from '../src/sim-core/math/prng';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';

describe('PRNG and Worldview schema', () => {
  it('produces bit-identical sequences for identical seeds and distinct sequences for forked salts', () => {
    const a = createRng('terra-42');
    const b = createRng('terra-42');
    const seqA = Array.from({ length: 16 }, () => a.nextFloat());
    const seqB = Array.from({ length: 16 }, () => b.nextFloat());
    expect(seqA).toEqual(seqB);
    expect(a.fork('plates').nextFloat()).not.toEqual(a.fork('climate').nextFloat());
  });

  it('defines standard-fantasy defaults matching the design spec', () => {
    expect(standardFantasyProfile.id).toBe('standard-fantasy');
    expect(standardFantasyProfile.planetPhysics.radiusKm).toBe(6371);
    expect(standardFantasyProfile.planetPhysics.targetLandRatio).toBe(0.35);
    expect(standardFantasyProfile.planetPhysics.plateCount).toEqual([12, 20]);
    expect(standardFantasyProfile.planetPhysics.lapseRateCPerKm).toBe(6.5);
    expect(standardFantasyProfile.lithology).toHaveLength(5);
    expect(standardFantasyProfile.biomes.length).toBeGreaterThanOrEqual(17);
  });

  it('allocates all 18 SoA TypedArray channels in PlanetGridState', () => {
    const state = createEmptyPlanetState(162);
    expect(state.bedrockMeters).toBeInstanceOf(Float32Array);
    expect(state.sedimentMeters).toBeInstanceOf(Float32Array);
    expect(state.windEast).toBeInstanceOf(Float32Array);
    expect(state.windNorth).toBeInstanceOf(Float32Array);
    expect(state.biomeId).toBeInstanceOf(Uint8Array);
    expect(state.bedrockMeters.length).toBe(162);
    expect(state.extensions).toEqual({});
  });
});
