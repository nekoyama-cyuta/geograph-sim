import {
  buildDownsampledEvolutionGrid,
  createEvolutionScratch,
  downsampleEvolutionSnapshot,
  extractParentStaticFields,
  prolongIntoEvolutionGrid,
  stepGeologicalEpoch,
  type EvolutionGrid,
} from '../geology/landscapeEvolution';
import type { RegionTimeHistory, TectonicHistoryFrame } from '../geology/nestingLbc';
import { createTectonicForcingSampler } from '../geology/tectonicForcing';
import { PipelineCancelledError } from '../pipeline/planetPipeline';
import type { GeodesicGrid, PlanetGridState, WorldviewProfile } from '../worldview/types';
import { computeRegionClimateAndBiomes } from './regionClimateBiome';
import { computeRegionDiagnostics } from './regionDiagnostics';
import { computeRegionHydrology } from './regionHydrology';
import { projectPlanetToRegionWorkGrid } from './regionProjection';
import { createEmptyRegionState, type RegionGridState, type RegionRequest } from './types';

export interface RegionPipelineProgress {
  readonly stageId: string;
  readonly progress01: number;
}

export interface RegionPipelineOptions {
  readonly onProgress?: (p: RegionPipelineProgress) => void;
  readonly isCancelled?: () => boolean;
}

function cropFloat32(src: Float32Array, paddedSize: number, halo: number, res: number): Float32Array {
  const dst = new Float32Array(res * res);
  for (let r = 0; r < res; r++) {
    const srcOff = (r + halo) * paddedSize + halo;
    dst.set(src.subarray(srcOff, srcOff + res), r * res);
  }
  return dst;
}

function cropUint8(src: Uint8Array, paddedSize: number, halo: number, res: number): Uint8Array {
  const dst = new Uint8Array(res * res);
  for (let r = 0; r < res; r++) {
    const srcOff = (r + halo) * paddedSize + halo;
    dst.set(src.subarray(srcOff, srcOff + res), r * res);
  }
  return dst;
}

export function runRegionPipeline(
  grid: GeodesicGrid,
  planet: PlanetGridState,
  profile: WorldviewProfile,
  req: RegionRequest,
  options: RegionPipelineOptions = {},
): RegionGridState {
  const checkCancel = (stage: string) => {
    if (options.isCancelled?.()) {
      throw new PipelineCancelledError(stage);
    }
  };

  checkCancel('region.projection');
  options.onProgress?.({ stageId: 'region.projection', progress01: 0.1 });
  const work = projectPlanetToRegionWorkGrid(grid, planet, req);

  // Prepare continuous shared tectonic/lithology forcing + subtle t=0 micro-seed
  checkCancel('region.tectonic_seed');
  options.onProgress?.({ stageId: 'region.tectonic_seed', progress01: 0.2 });
  const sampler = createTectonicForcingSampler(req.seed, work.radiusKm, profile);
  const P = work.paddedSize;
  const H = work.haloCells;
  const R = work.resolution;

  const baseHardness = new Float32Array(work.hardness);
  const baseUpliftRate = new Float32Array(work.upliftRate);
  const strataLayer = new Float32Array(work.cellCount).fill(0.5);
  const waterDepthMeters = new Float32Array(work.cellCount);
  const cumulativeUpliftMeters = new Float32Array(work.cellCount);
  const cumulativeErosionMeters = new Float32Array(work.cellCount);

  for (let i = 0; i < work.cellCount; i++) {
    const e = work.bedrockMeters[i] + work.sedimentMeters[i];
    let delta = sampler.sampleInitialMicroSeedM(work.nx[i], work.ny[i], work.nz[i], e);
    const corr = work.riverCorridorMask[i];
    if (corr > 0.01 && e > 0) {
      if (delta > 0) delta *= 1 - 0.85 * corr;
      delta -= corr * 45 * Math.min(1, e / 180);
    }
    work.bedrockMeters[i] += delta;
    if (work.sedimentMeters[i] < 0) work.sedimentMeters[i] = 0;
  }

  const fullEvo: EvolutionGrid = {
    size: P,
    haloCells: H,
    spanKm: work.spanKm,
    cellSizeKm: work.cellSizeKm,
    radiusKm: work.radiusKm,
    seed: req.seed,
    nx: work.nx,
    ny: work.ny,
    nz: work.nz,
    bedrockMeters: work.bedrockMeters,
    sedimentMeters: work.sedimentMeters,
    rockType: work.rockType,
    baseHardness,
    hardness: work.hardness,
    strataLayer,
    volcanism: work.volcanism,
    baseUpliftRate,
    upliftRate: work.upliftRate,
    precipMmYr: work.precipMmYr,
    tempC: work.tempC,
    boundaryInflow: work.boundaryInflow,
    inletMask: work.inletMask,
    flowAccum: work.flowAccum,
    waterDepthMeters,
    cumulativeUpliftMeters,
    cumulativeErosionMeters,
  };

  // Coupled multi-grid geological time evolution: 0.0 -> 4.0 Myr, recording L1TimeHistory for L2 nesting
  checkCancel('region.time_evolution');
  options.onProgress?.({ stageId: 'region.time_evolution', progress01: 0.35 });

  const historyFrames: TectonicHistoryFrame[] = [];
  const paddedSpanKm = work.cellSizeKm * (P - 1);
  const totalTimeMyr = 4.0;
  const historySize = P >= 480 ? 160 : Math.min(80, P);
  let staticFields = extractParentStaticFields(
    P === historySize ? fullEvo : buildDownsampledEvolutionGrid(fullEvo, historySize, Math.max(2, Math.round(H * (historySize / P)))),
    work.centerLat,
    work.centerLon,
  );

  if (P >= 480) {
    // Stage 1: 160x160 (0.0 -> 2.0 Myr, 16 steps x 0.125 Myr)
    const c1Halo = Math.max(4, Math.round(H * (160 / P)));
    const coarse1 = buildDownsampledEvolutionGrid(fullEvo, 160, c1Halo);
    staticFields = extractParentStaticFields(coarse1, work.centerLat, work.centerLon);
    historyFrames.push(downsampleEvolutionSnapshot(coarse1, historySize, 0.0));

    const scratch1 = createEvolutionScratch(160);
    let curT = 0;
    for (let s = 1; s <= 16; s++) {
      stepGeologicalEpoch(coarse1, scratch1, sampler, profile, 0.125, true);
      curT += 0.125;
      if (s % 4 === 0) {
        historyFrames.push(downsampleEvolutionSnapshot(coarse1, historySize, Number(curT.toFixed(3))));
      }
    }

    checkCancel('region.time_evolution.mid');
    options.onProgress?.({ stageId: 'region.time_evolution', progress01: 0.54 });

    // Stage 2: 320x320 (2.0 -> 3.0 Myr, 8 steps x 0.125 Myr)
    const c2Halo = Math.max(8, Math.round(H * (320 / P)));
    const coarse2 = buildDownsampledEvolutionGrid(fullEvo, 320, c2Halo);
    prolongIntoEvolutionGrid(coarse1, coarse2, sampler, 0.32);
    const scratch2 = createEvolutionScratch(320);
    for (let s = 1; s <= 8; s++) {
      stepGeologicalEpoch(coarse2, scratch2, sampler, profile, 0.125, true);
      curT += 0.125;
      if (s % 4 === 0) {
        historyFrames.push(downsampleEvolutionSnapshot(coarse2, historySize, Number(curT.toFixed(3))));
      }
    }

    checkCancel('region.time_evolution.fine');
    options.onProgress?.({ stageId: 'region.time_evolution', progress01: 0.72 });

    // Stage 3: Full resolution (640x640 or 1152x1152, 3.0 -> 4.0 Myr)
    prolongIntoEvolutionGrid(coarse2, fullEvo, sampler, 0.22);
    const fineSteps = P > 800 ? 3 : 4;
    const fineDt = (totalTimeMyr - curT) / fineSteps;
    const scratchFine = createEvolutionScratch(P);
    const midFine = Math.floor(fineSteps / 2);
    for (let s = 1; s <= fineSteps; s++) {
      stepGeologicalEpoch(fullEvo, scratchFine, sampler, profile, fineDt, true);
      curT += fineDt;
      if (s === midFine || s === fineSteps) {
        historyFrames.push(downsampleEvolutionSnapshot(fullEvo, historySize, Number(curT.toFixed(3))));
      }
    }
  } else {
    // Fast single-grid evolution for smaller unit-test grids
    historyFrames.push(downsampleEvolutionSnapshot(fullEvo, historySize, 0.0));
    const scratch = createEvolutionScratch(P);
    const steps = 16;
    const dt = totalTimeMyr / steps;
    let curT = 0;
    for (let s = 1; s <= steps; s++) {
      stepGeologicalEpoch(fullEvo, scratch, sampler, profile, dt, true);
      curT += dt;
      if (s % 2 === 0) {
        historyFrames.push(downsampleEvolutionSnapshot(fullEvo, historySize, Number(curT.toFixed(3))));
      }
    }
  }

  const timeHistory: RegionTimeHistory = {
    historySize,
    paddedSpanKm,
    totalTimeMyr,
    upliftScale: 1.0,
    frames: historyFrames,
    staticFields,
  };

  checkCancel('region.hydrology_biome');
  options.onProgress?.({ stageId: 'region.hydrology_biome', progress01: 0.88 });
  computeRegionHydrology(work, profile);
  computeRegionClimateAndBiomes(work, profile);

  checkCancel('region.crop_diagnostics');
  options.onProgress?.({ stageId: 'region.crop_diagnostics', progress01: 0.96 });
  const state = createEmptyRegionState(req);

  state.bedrockMeters.set(cropFloat32(work.bedrockMeters, P, H, R));
  state.sedimentMeters.set(cropFloat32(work.sedimentMeters, P, H, R));
  state.rockType.set(cropUint8(work.rockType, P, H, R));
  state.hardness.set(cropFloat32(work.hardness, P, H, R));
  state.volcanism.set(cropFloat32(work.volcanism, P, H, R));
  state.upliftRate.set(cropFloat32(work.upliftRate, P, H, R));
  state.tempC.set(cropFloat32(work.tempC, P, H, R));
  state.precipMmYr.set(cropFloat32(work.precipMmYr, P, H, R));
  state.windEast.set(cropFloat32(work.windEast, P, H, R));
  state.windNorth.set(cropFloat32(work.windNorth, P, H, R));
  state.flowAccum.set(cropFloat32(work.flowAccum, P, H, R));
  state.waterSurfaceMeters.set(cropFloat32(work.waterSurfaceMeters, P, H, R));
  state.isLake.set(cropUint8(work.isLake, P, H, R));
  state.soilMoisture.set(cropFloat32(work.soilMoisture, P, H, R));
  state.slopeRad.set(cropFloat32(work.slopeRad, P, H, R));
  state.biomeId.set(cropUint8(work.biomeId, P, H, R));
  state.timeHistory = timeHistory;

  const croppedBaseline = cropFloat32(work.baselineL0Elev, P, H, R);
  state.diagnostics = computeRegionDiagnostics(state, croppedBaseline, profile);

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return state;
}
