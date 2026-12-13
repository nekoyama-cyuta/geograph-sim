import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { runPlanetPipeline } from '../src/sim-core/pipeline/planetPipeline';
import { runRegionPipeline } from '../src/sim-core/region/regionPipeline';
import {
  extendBasinEvolution,
  finalizeBasinEpoch,
  runBasinPipeline,
} from '../src/sim-core/basin/basinPipeline';
import type { BasinEpochPreviewFrame } from '../src/sim-core/basin/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';

describe('Phase 3 L1 -> L2 Nested Geological Time Evolution, +1 Myr Extension & Timeline (Task 3)', () => {
  it('generates L1 RegionTimeHistory, runs nested L2 evolution with live previews, and extends +1.0 Myr without mutating L1', () => {
    const grid = getGeodesicGrid(4, standardFantasyProfile.planetPhysics.radiusKm);
    const planet = runPlanetPipeline(grid, standardFantasyProfile, {
      seed: 'p3-nest-1',
      subdivisionLevel: 4,
    });

    // Pick a continental cell with elevation > 200 m
    let targetCell = 0;
    let bestScore = -1e9;
    for (let i = 0; i < grid.cellCount; i++) {
      const e = planet.bedrockMeters[i] + planet.sedimentMeters[i];
      if (e > 200 && e < 1600) {
        const sc = e + planet.flowAccum[i] * 0.5;
        if (sc > bestScore) {
          bestScore = sc;
          targetCell = i;
        }
      }
    }

    const region = runRegionPipeline(grid, planet, standardFantasyProfile, {
      centerCellIndex: targetCell,
      centerLat: grid.lat[targetCell],
      centerLon: grid.lon[targetCell],
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'p3-nest-1',
    });

    // L1 must attach compact RegionTimeHistory covering 0.0 -> 4.0 Myr
    expect(region.timeHistory).toBeDefined();
    const l1Hist = region.timeHistory!;
    expect(l1Hist.frames.length).toBeGreaterThanOrEqual(5);
    expect(l1Hist.frames[0].timeMyr).toBeCloseTo(0, 3);
    expect(l1Hist.frames[l1Hist.frames.length - 1].timeMyr).toBeCloseTo(4.0, 2);
    const origL1FrameCount = l1Hist.frames.length;

    // Run nested L2 basin with live preview callback
    const liveFrames: BasinEpochPreviewFrame[] = [];
    const basinReq = {
      centerCol: 32,
      centerRow: 32,
      spanKm: 32,
      resolution: 64,
      haloCells: 8,
      seed: 'p3-nest-1',
    };
    const basin = runBasinPipeline(
      region,
      standardFantasyProfile,
      basinReq,
      standardFantasyProfile.planetPhysics.radiusKm,
      {
        onEpochPreview: (frame) => liveFrames.push(frame),
      },
    );

    expect(basin.timeMyr).toBeCloseTo(4.0, 2);
    expect(liveFrames.length).toBeGreaterThanOrEqual(4);
    expect(basin.timeHistory).toBeDefined();
    expect(basin.timeHistory!.frames.length).toBeGreaterThanOrEqual(5);
    expect(basin.checkpoint).toBeDefined();
    expect(basin.cumulativeErosionMeters.length).toBe(basin.cellCount);
    expect(basin.cumulativeUpliftMeters.length).toBe(basin.cellCount);

    // Must show real cumulative geological activity (erosion & uplift > 0)
    let maxEro = 0;
    for (let i = 0; i < basin.cellCount; i++) {
      if (basin.cumulativeErosionMeters[i] > maxEro) maxEro = basin.cumulativeErosionMeters[i];
    }
    expect(maxEro).toBeGreaterThan(20);

    // Extend +1.0 Myr with uplift STOPPED (peneplanation / aging) -> must advance to 5.0 Myr
    // AND must NOT mutate parent region.timeHistory!
    const extended = extendBasinEvolution(
      basin.checkpoint!,
      basin.timeHistory!,
      region,
      standardFantasyProfile,
      basinReq,
      standardFantasyProfile.planetPhysics.radiusKm,
      1.0,
      false,
    );

    expect(extended.timeMyr).toBeCloseTo(5.0, 2);
    expect(extended.timeHistory!.frames.length).toBeGreaterThan(basin.timeHistory!.frames.length);
    // Parent region.timeHistory must remain strictly untouched (private L1 clone advanced inside checkpoint)
    expect(region.timeHistory!.frames.length).toBe(origL1FrameCount);
    expect(region.timeHistory!.totalTimeMyr).toBeCloseTo(4.0, 2);

    // Finalizing an earlier scrubbed keyframe (frame 1 ~ 0.5 Myr) for L3 drilldown produces a valid full BasinGridState
    const pastFinalized = finalizeBasinEpoch(
      basin,
      region,
      standardFantasyProfile,
      basinReq,
      standardFantasyProfile.planetPhysics.radiusKm,
      1,
    );
    expect(pastFinalized.width).toBe(basin.width);
    expect(pastFinalized.timeMyr).toBeLessThan(basin.timeMyr);
    expect(pastFinalized.diagnostics).not.toBeNull();
  });
});
