import { describe, it, expect } from 'vitest';
import { runPlanetPipeline, collectTransferableBuffers } from '../src/sim-core/pipeline/planetPipeline';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import type { SimulationStage, PlanetGridState } from '../src/sim-core/worldview/types';

describe('Planet pipeline orchestration', () => {
  it('applies stageOverrides (replace) and appends worldview extensionStages', () => {
    const grid = getGeodesicGrid(2, 6371);
    const order: string[] = [];
    const baseStages: SimulationStage<PlanetGridState>[] = [
      { id: 's1', layer: 'geology', reads: [], writes: ['bedrockMeters'], run: (s) => { order.push('s1'); s.bedrockMeters.fill(100); } },
      { id: 's2', layer: 'climate_hydrology', reads: ['bedrockMeters'], writes: ['tempC'], run: (s) => { order.push('s2'); s.tempC.fill(15); } },
    ];
    const customProfile = {
      ...standardFantasyProfile,
      stageOverrides: [{
        targetStageId: 's1',
        mode: 'replace' as const,
        stage: {
          id: 's1-custom',
          layer: 'geology' as const,
          reads: [],
          writes: ['bedrockMeters'],
          run: (s: PlanetGridState) => { order.push('s1-custom'); s.bedrockMeters.fill(250); },
        },
      }],
      extensionStages: [{
        id: 'mana-ley',
        layer: 'worldview_extension' as const,
        reads: ['bedrockMeters'],
        writes: ['extensions.mana'],
        run: (s: PlanetGridState) => {
          order.push('mana-ley');
          const mana = new Float32Array(grid.cellCount).fill(0.8);
          s.extensions['mana'] = mana;
        },
      }],
    };
    const state = runPlanetPipeline(grid, customProfile, { seed: 'p1', subdivisionLevel: 2 }, { stages: baseStages });
    expect(order).toEqual(['s1-custom', 's2', 'mana-ley']);
    expect(state.bedrockMeters[0]).toBe(250);
    expect(state.extensions['mana']?.[0]).toBeCloseTo(0.8, 5);
    expect(collectTransferableBuffers(state).length).toBeGreaterThanOrEqual(19);
  });

  it('throws on unknown stageOverrides targetStageId (Review Focus #5)', () => {
    const grid = getGeodesicGrid(2, 6371);
    const badProfile = {
      ...standardFantasyProfile,
      stageOverrides: [{ targetStageId: 'nonexistent', mode: 'skip' as const }],
    };
    expect(() =>
      runPlanetPipeline(grid, badProfile, { seed: 'p1', subdivisionLevel: 2 }, { stages: [] }),
    ).toThrow(/nonexistent/);
  });

  it('aborts cleanly between stages when cancellation token triggers (Review Focus #2)', () => {
    const grid = getGeodesicGrid(2, 6371);
    let cancelled = false;
    const stages: SimulationStage<PlanetGridState>[] = [
      { id: 's1', layer: 'geology', reads: [], writes: [], run: () => { cancelled = true; } },
      { id: 's2', layer: 'geology', reads: [], writes: ['bedrockMeters'], run: (s) => { s.bedrockMeters.fill(999); } },
    ];
    expect(() =>
      runPlanetPipeline(grid, standardFantasyProfile, { seed: 'p1', subdivisionLevel: 2 }, { stages, isCancelled: () => cancelled }),
    ).toThrow(/cancelled/i);
  });
});
