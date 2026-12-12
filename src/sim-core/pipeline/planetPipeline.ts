import { createRng } from '../math/prng';
import { atmosphereStage } from '../stages/climate/atmosphere';
import { temperatureStage } from '../stages/climate/temperature';
import { isostasyStage } from '../stages/geology/isostasy';
import { lithologyStage } from '../stages/geology/lithology';
import { platePartitionStage } from '../stages/geology/plates';
import { tectonicsStressStage } from '../stages/geology/tectonics';
import { hydrologyStage } from '../stages/hydrology/rivers';
import {
  createEmptyPlanetState,
  type GeodesicGrid,
  type PlanetGridState,
  type PlanetRunParams,
  type SimulationContext,
  type SimulationLayer,
  type SimulationStage,
  type WorldviewProfile,
} from '../worldview/types';

export interface PipelineProgress {
  readonly stageId: string;
  readonly layer: SimulationLayer;
  readonly index: number;
  readonly total: number;
  readonly progress01: number;
}

export interface PipelineRunOptions {
  readonly stages?: ReadonlyArray<SimulationStage<PlanetGridState>>;
  readonly onProgress?: (progress: PipelineProgress) => void;
  readonly isCancelled?: () => boolean;
}

export class PipelineCancelledError extends Error {
  constructor(stageId?: string) {
    super(stageId ? `Pipeline cancelled before stage "${stageId}"` : 'Pipeline cancelled');
    this.name = 'PipelineCancelledError';
  }
}

export function buildDefaultStages(): SimulationStage<PlanetGridState>[] {
  return [
    platePartitionStage,
    tectonicsStressStage,
    lithologyStage,
    isostasyStage,
    temperatureStage,
    atmosphereStage,
    hydrologyStage,
  ];
}

function resolveStages(
  baseStages: ReadonlyArray<SimulationStage<PlanetGridState>>,
  profile: WorldviewProfile,
): SimulationStage<PlanetGridState>[] {
  const list = [...baseStages];
  const overrides = profile.stageOverrides ?? [];

  for (const ov of overrides) {
    const idx = list.findIndex((s) => s.id === ov.targetStageId);
    if (idx === -1) {
      throw new Error(
        `Worldview "${profile.id}" stageOverride references unknown targetStageId "${ov.targetStageId}"`,
      );
    }
    if (ov.mode === 'skip') {
      list.splice(idx, 1);
    } else if (ov.mode === 'replace') {
      if (!ov.stage) {
        throw new Error(`stageOverride mode "replace" for "${ov.targetStageId}" requires a stage`);
      }
      list.splice(idx, 1, ov.stage);
    } else if (ov.mode === 'before') {
      if (!ov.stage) {
        throw new Error(`stageOverride mode "before" for "${ov.targetStageId}" requires a stage`);
      }
      list.splice(idx, 0, ov.stage);
    } else if (ov.mode === 'after') {
      if (!ov.stage) {
        throw new Error(`stageOverride mode "after" for "${ov.targetStageId}" requires a stage`);
      }
      list.splice(idx + 1, 0, ov.stage);
    }
  }

  if (profile.extensionStages && profile.extensionStages.length > 0) {
    list.push(...profile.extensionStages);
  }
  return list;
}

export function runPlanetPipeline(
  grid: GeodesicGrid,
  profile: WorldviewProfile,
  params: PlanetRunParams,
  options: PipelineRunOptions = {},
): PlanetGridState {
  const baseStages = options.stages ?? buildDefaultStages();
  const stages = resolveStages(baseStages, profile);
  const state = createEmptyPlanetState(grid.cellCount);
  const rootRng = createRng(`${profile.id}:${params.seed}`);

  const total = stages.length;
  for (let i = 0; i < total; i++) {
    const stage = stages[i];
    if (options.isCancelled?.()) {
      throw new PipelineCancelledError(stage.id);
    }
    options.onProgress?.({
      stageId: stage.id,
      layer: stage.layer,
      index: i,
      total,
      progress01: total > 0 ? i / total : 1,
    });

    const ctx: SimulationContext = {
      grid,
      profile,
      params,
      rng: rootRng.fork(stage.id),
    };
    stage.run(state, ctx);
  }

  if (options.isCancelled?.()) {
    throw new PipelineCancelledError();
  }

  options.onProgress?.({
    stageId: 'complete',
    layer: 'biome_surface',
    index: total,
    total,
    progress01: 1,
  });

  return state;
}

export function collectTransferableBuffers(state: PlanetGridState): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const add = (arr: ArrayBufferView): void => {
    const buf = arr.buffer;
    if (buf instanceof ArrayBuffer) {
      seen.add(buf);
    }
  };

  add(state.bedrockMeters);
  add(state.sedimentMeters);
  add(state.plateId);
  add(state.boundaryType);
  add(state.upliftRate);
  add(state.rockType);
  add(state.hardness);
  add(state.volcanism);
  add(state.tempC);
  add(state.precipMmYr);
  add(state.windEast);
  add(state.windNorth);
  add(state.flowAccum);
  add(state.waterSurfaceMeters);
  add(state.isLake);
  add(state.soilMoisture);
  add(state.slopeRad);
  add(state.biomeId);

  for (const river of state.rivers) {
    add(river.cells);
  }
  for (const ext of Object.values(state.extensions)) {
    add(ext);
  }

  return Array.from(seen);
}
