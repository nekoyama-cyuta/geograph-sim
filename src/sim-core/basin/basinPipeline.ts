import {
  advanceParentHistoryCoarse,
  buildDownsampledEvolutionGrid,
  createEvolutionScratch,
  extractCroppedPreviewField,
  prolongIntoEvolutionGrid,
  resampleSquareField,
  stepGeologicalEpoch,
  type EvolutionGrid,
} from '../geology/landscapeEvolution';
import {
  cloneRegionTimeHistory,
  fillChildParentTargetAtTime,
  type RegionTimeHistory,
} from '../geology/nestingLbc';
import { createTectonicForcingSampler } from '../geology/tectonicForcing';
import { PipelineCancelledError } from '../pipeline/planetPipeline';
import type { RegionGridState } from '../region/types';
import type { WorldviewProfile } from '../worldview/types';
import { computeBasinClimateAndSurface } from './basinClimateSurface';
import { computeBasinDiagnostics } from './basinDiagnostics';
import { applyRealWidthRiverChannels, computeBasinHydrology } from './basinHydrology';
import { projectRegionToBasinWorkGrid } from './basinProjection';
import {
  createEmptyBasinState,
  type BasinEpochPreviewFrame,
  type BasinEvolutionCheckpoint,
  type BasinGridState,
  type BasinRequest,
  type BasinTimeHistory,
  type BasinWorkGrid,
} from './types';

export interface BasinPipelineProgress {
  readonly stageId: string;
  readonly progress01: number;
}

export interface BasinPipelineOptions {
  readonly onProgress?: (p: BasinPipelineProgress) => void;
  readonly onEpochPreview?: (frame: BasinEpochPreviewFrame) => void;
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

function cropSplat8(src: Uint8Array, paddedSize: number, halo: number, res: number): Uint8Array {
  const dst = new Uint8Array(res * res * 8);
  const rowSpan = res * 8;
  for (let r = 0; r < res; r++) {
    const srcOff = ((r + halo) * paddedSize + halo) * 8;
    dst.set(src.subarray(srcOff, srcOff + rowSpan), r * rowSpan);
  }
  return dst;
}

function makePreviewFrame(
  grid: EvolutionGrid,
  timeMyr: number,
  previewSize: number,
): BasinEpochPreviewFrame {
  return {
    timeMyr: Number(timeMyr.toFixed(3)),
    previewSize,
    bedrockMeters: extractCroppedPreviewField(grid.bedrockMeters, grid.size, grid.haloCells, previewSize, false),
    sedimentMeters: extractCroppedPreviewField(grid.sedimentMeters, grid.size, grid.haloCells, previewSize, true),
    waterDepthMeters: extractCroppedPreviewField(grid.waterDepthMeters, grid.size, grid.haloCells, previewSize, true),
    cumulativeErosionMeters: extractCroppedPreviewField(
      grid.cumulativeErosionMeters,
      grid.size,
      grid.haloCells,
      previewSize,
      true,
    ),
  };
}

function finalizeWorkGridToBasinState(
  work: BasinWorkGrid,
  req: BasinRequest,
  profile: WorldviewProfile,
  cumulativeUpliftPadded: Float32Array,
  cumulativeErosionPadded: Float32Array,
  timeMyr: number,
  timeHistory: BasinTimeHistory,
  checkpoint: BasinEvolutionCheckpoint,
  baselineOverridePadded?: Float32Array,
): BasinGridState {
  const hydro = computeBasinHydrology(work, profile, true);
  applyRealWidthRiverChannels(work, hydro);
  computeBasinClimateAndSurface(work, profile);

  const state = createEmptyBasinState(req, work.centerLat, work.centerLon);
  const P = work.paddedSize;
  const H = work.haloCells;
  const R = work.resolution;

  state.bedrockMeters.set(cropFloat32(work.bedrockMeters, P, H, R));
  state.sedimentMeters.set(cropFloat32(work.sedimentMeters, P, H, R));
  state.rockType.set(cropUint8(work.rockType, P, H, R));
  state.hardness.set(cropFloat32(work.hardness, P, H, R));
  state.strataLayer.set(cropFloat32(work.strataLayer, P, H, R));
  state.volcanism.set(cropFloat32(work.volcanism, P, H, R));
  state.upliftRate.set(cropFloat32(work.upliftRate, P, H, R));
  state.tempC.set(cropFloat32(work.tempC, P, H, R));
  state.precipMmYr.set(cropFloat32(work.precipMmYr, P, H, R));
  state.windEast.set(cropFloat32(work.windEast, P, H, R));
  state.windNorth.set(cropFloat32(work.windNorth, P, H, R));
  state.flowAccum.set(cropFloat32(work.flowAccum, P, H, R));
  state.waterSurfaceMeters.set(cropFloat32(work.waterSurfaceMeters, P, H, R));
  state.waterDepthMeters.set(cropFloat32(work.waterDepthMeters, P, H, R));
  state.isLake.set(cropUint8(work.isLake, P, H, R));
  state.flowDirX.set(cropFloat32(work.flowDirX, P, H, R));
  state.flowDirZ.set(cropFloat32(work.flowDirZ, P, H, R));
  state.waterfallDropMeters.set(cropFloat32(work.waterfallDropMeters, P, H, R));
  state.soilMoisture.set(cropFloat32(work.soilMoisture, P, H, R));
  state.slopeRad.set(cropFloat32(work.slopeRad, P, H, R));
  state.solarAspect.set(cropFloat32(work.solarAspect, P, H, R));
  state.biomeId.set(cropUint8(work.biomeId, P, H, R));
  state.surfaceCover.set(cropUint8(work.surfaceCover, P, H, R));
  state.splatWeights.set(cropSplat8(work.splatWeights, P, H, R));
  state.cumulativeUpliftMeters.set(cropFloat32(cumulativeUpliftPadded, P, H, R));
  state.cumulativeErosionMeters.set(cropFloat32(cumulativeErosionPadded, P, H, R));
  state.timeMyr = Number(timeMyr.toFixed(3));
  state.timeHistory = timeHistory;
  state.checkpoint = checkpoint;

  const croppedBaseline = cropFloat32(baselineOverridePadded ?? work.baselineL1Elev, P, H, R);
  state.diagnostics = computeBasinDiagnostics(state, croppedBaseline, profile);
  return state;
}

export function runBasinPipeline(
  region: RegionGridState,
  profile: WorldviewProfile,
  req: BasinRequest,
  radiusKm: number,
  options: BasinPipelineOptions = {},
): BasinGridState {
  const checkCancel = (stage: string) => {
    if (options.isCancelled?.()) {
      throw new PipelineCancelledError(stage);
    }
  };

  checkCancel('basin.projection');
  options.onProgress?.({ stageId: 'basin.projection', progress01: 0.08 });
  const work = projectRegionToBasinWorkGrid(region, req, radiusKm);

  const P = work.paddedSize;
  const H = work.haloCells;
  const R = work.resolution;
  const previewSize = Math.min(256, R);

  const l1HalfX = (region.width - 1) * 0.5;
  const l1HalfY = (region.height - 1) * 0.5;
  const basinCenterDxKm = (req.centerCol - l1HalfX) * region.cellSizeKm;
  const basinCenterDyKm = (l1HalfY - req.centerRow) * region.cellSizeKm;

  const hasParentHistory = Boolean(region.timeHistory && region.timeHistory.frames.length > 0);
  const parentHistory: RegionTimeHistory | undefined = hasParentHistory
    ? cloneRegionTimeHistory(region.timeHistory!)
    : undefined;

  // Initialize L2 t=0 from L1 t=0 when RegionTimeHistory exists (prevents double-applying 4 Myr of evolution!)
  // Keep static fallback snapshot when synthetic tests pass a RegionGridState without timeHistory.
  const staticParentBed = new Float32Array(work.bedrockMeters);
  const staticParentSed = new Float32Array(work.sedimentMeters);
  if (parentHistory) {
    fillChildParentTargetAtTime(
      parentHistory,
      parentHistory.frames[0].timeMyr,
      P,
      work.cellSizeKm,
      basinCenterDxKm,
      basinCenterDyKm,
      work.bedrockMeters,
      work.sedimentMeters,
    );
  }

  checkCancel('basin.tectonic_seed');
  options.onProgress?.({ stageId: 'basin.tectonic_seed', progress01: 0.14 });
  const sampler = createTectonicForcingSampler(req.seed, work.radiusKm, profile);

  const baseHardness = new Float32Array(work.hardness);
  const baseUpliftRate = new Float32Array(work.upliftRate);
  const cumulativeUplift = new Float32Array(work.cellCount);
  const cumulativeErosion = new Float32Array(work.cellCount);

  for (let i = 0; i < work.cellCount; i++) {
    const e = work.bedrockMeters[i] + work.sedimentMeters[i];
    let delta = sampler.sampleInitialMicroSeedM(work.nx[i], work.ny[i], work.nz[i], e);
    const corr = work.riverCorridorMask[i];
    if (corr > 0.01 && e > 0) {
      if (delta > 0) delta *= 1 - 0.85 * corr;
      delta -= corr * 18 * Math.min(1, e / 120);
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
    strataLayer: work.strataLayer,
    volcanism: work.volcanism,
    baseUpliftRate,
    upliftRate: work.upliftRate,
    precipMmYr: work.precipMmYr,
    tempC: work.tempC,
    boundaryInflow: work.boundaryInflow,
    inletMask: work.inletMask,
    flowAccum: work.flowAccum,
    waterDepthMeters: work.waterDepthMeters,
    cumulativeUpliftMeters: cumulativeUplift,
    cumulativeErosionMeters: cumulativeErosion,
  };

  // When parent L1 carries RegionTimeHistory, evolve full nested 0 -> 4.0 Myr with tectonic uplift;
  // for legacy synthetic regions without timeHistory (already at final macro shape), run 1.2 Myr fluvial refinement.
  const totalTimeMyr = parentHistory ? parentHistory.totalTimeMyr : 1.2;
  const runTectonicUplift = hasParentHistory;
  const previewFrames: BasinEpochPreviewFrame[] = [];
  const emitPreview = (grid: EvolutionGrid, tMyr: number) => {
    const frame = makePreviewFrame(grid, tMyr, previewSize);
    previewFrames.push(frame);
    options.onEpochPreview?.(frame);
  };

  const getLbcBuffers = (size: number, cellKm: number, tMyr: number, outBed: Float32Array, outSed: Float32Array) => {
    if (parentHistory) {
      fillChildParentTargetAtTime(
        parentHistory,
        tMyr,
        size,
        cellKm,
        basinCenterDxKm,
        basinCenterDyKm,
        outBed,
        outSed,
      );
    } else if (size === P) {
      outBed.set(staticParentBed);
      outSed.set(staticParentSed);
    } else {
      outBed.set(resampleSquareField(staticParentBed, P, size, false));
      outSed.set(resampleSquareField(staticParentSed, P, size, true));
    }
  };

  checkCancel('basin.time_evolution');
  options.onProgress?.({ stageId: 'basin.time_evolution', progress01: 0.22 });

  if (P >= 480) {
    // Stage 1: 160x160 (0.0 -> 1.5 Myr, 12 steps x 0.125 Myr)
    const c1Halo = Math.max(4, Math.round(H * (160 / P)));
    const coarse1 = buildDownsampledEvolutionGrid(fullEvo, 160, c1Halo);
    const scratch1 = createEvolutionScratch(160);
    const lbc1Bed = new Float32Array(160 * 160);
    const lbc1Sed = new Float32Array(160 * 160);
    emitPreview(coarse1, 0.0);

    let curT = 0;
    const dt1 = (totalTimeMyr * 0.375) / 12;
    for (let s = 1; s <= 12; s++) {
      curT += dt1;
      getLbcBuffers(160, coarse1.cellSizeKm, curT, lbc1Bed, lbc1Sed);
      stepGeologicalEpoch(coarse1, scratch1, sampler, profile, dt1, runTectonicUplift, {
        parentBedrock: lbc1Bed,
        parentSediment: lbc1Sed,
        spongeLambda: 0.38,
      });
      if (s % 4 === 0) emitPreview(coarse1, curT);
    }

    checkCancel('basin.time_evolution.mid');
    options.onProgress?.({ stageId: 'basin.time_evolution', progress01: 0.44 });

    // Stage 2: 320x320 (1.5 -> 2.75 Myr, 10 steps)
    const c2Halo = Math.max(8, Math.round(H * (320 / P)));
    const coarse2 = buildDownsampledEvolutionGrid(fullEvo, 320, c2Halo);
    prolongIntoEvolutionGrid(coarse1, coarse2, sampler, 0.34);
    const scratch2 = createEvolutionScratch(320);
    const lbc2Bed = new Float32Array(320 * 320);
    const lbc2Sed = new Float32Array(320 * 320);

    const dt2 = (totalTimeMyr * 0.3125) / 10;
    for (let s = 1; s <= 10; s++) {
      curT += dt2;
      getLbcBuffers(320, coarse2.cellSizeKm, curT, lbc2Bed, lbc2Sed);
      stepGeologicalEpoch(coarse2, scratch2, sampler, profile, dt2, runTectonicUplift, {
        parentBedrock: lbc2Bed,
        parentSediment: lbc2Sed,
        spongeLambda: 0.38,
      });
      if (s === 5 || s === 10) emitPreview(coarse2, curT);
    }

    checkCancel('basin.time_evolution.fine');
    options.onProgress?.({ stageId: 'basin.time_evolution', progress01: 0.65 });

    // Stage 3: Full resolution (640x640 or 1152x1152, 2.75 -> 4.0 Myr)
    prolongIntoEvolutionGrid(coarse2, fullEvo, sampler, 0.24);
    const fineSteps = P > 800 ? 3 : 5;
    const dt3 = (totalTimeMyr - curT) / fineSteps;
    const scratchFine = createEvolutionScratch(P);
    const lbcFineBed = new Float32Array(P * P);
    const lbcFineSed = new Float32Array(P * P);
    const midStep = Math.floor(fineSteps / 2);

    for (let s = 1; s <= fineSteps; s++) {
      checkCancel(`basin.time_evolution.fine.${s}`);
      curT += dt3;
      getLbcBuffers(P, fullEvo.cellSizeKm, curT, lbcFineBed, lbcFineSed);
      stepGeologicalEpoch(fullEvo, scratchFine, sampler, profile, dt3, runTectonicUplift, {
        parentBedrock: lbcFineBed,
        parentSediment: lbcFineSed,
        spongeLambda: 0.38,
      });
      if (s === midStep || s === fineSteps) {
        emitPreview(fullEvo, curT);
      }
      options.onProgress?.({
        stageId: `basin.epoch_${curT.toFixed(1)}Myr`,
        progress01: 0.65 + (s / fineSteps) * 0.20,
      });
    }
  } else {
    // Fast single-grid evolution for smaller unit-test grids (64x64 / 128x128)
    const scratch = createEvolutionScratch(P);
    const lbcBed = new Float32Array(P * P);
    const lbcSed = new Float32Array(P * P);
    emitPreview(fullEvo, 0.0);

    const steps = 16;
    const dt = totalTimeMyr / steps;
    let curT = 0;
    for (let s = 1; s <= steps; s++) {
      curT += dt;
      getLbcBuffers(P, fullEvo.cellSizeKm, curT, lbcBed, lbcSed);
      stepGeologicalEpoch(fullEvo, scratch, sampler, profile, dt, runTectonicUplift, {
        parentBedrock: lbcBed,
        parentSediment: lbcSed,
        spongeLambda: 0.38,
      });
      if (s % 4 === 0) emitPreview(fullEvo, curT);
    }
  }

  checkCancel('basin.hydrology_surface');
  options.onProgress?.({ stageId: 'basin.hydrology_surface', progress01: 0.90 });

  const checkpoint: BasinEvolutionCheckpoint = {
    paddedSize: P,
    haloCells: H,
    timeMyr: Number(totalTimeMyr.toFixed(3)),
    bedrockMeters: new Float32Array(work.bedrockMeters),
    sedimentMeters: new Float32Array(work.sedimentMeters),
    cumulativeUpliftMeters: new Float32Array(cumulativeUplift),
    cumulativeErosionMeters: new Float32Array(cumulativeErosion),
    parentTimeHistory: parentHistory,
  };

  const timeHistory: BasinTimeHistory = {
    previewSize,
    frames: previewFrames,
  };

  const state = finalizeWorkGridToBasinState(
    work,
    req,
    profile,
    cumulativeUplift,
    cumulativeErosion,
    totalTimeMyr,
    timeHistory,
    checkpoint,
  );

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return state;
}

/**
 * Advances an existing L2 basin forward by deltaMyr (e.g. +1.0 Myr) while first stepping its private
 * cloned L1 coarse boundary history forward by deltaMyr under the same tectonic regime (upliftActive),
 * preserving JMA-style parent-child nesting without mutating the original RegionGridState.timeHistory.
 */
export function extendBasinEvolution(
  checkpoint: BasinEvolutionCheckpoint,
  existingHistory: BasinTimeHistory,
  region: RegionGridState,
  profile: WorldviewProfile,
  req: BasinRequest,
  radiusKm: number,
  deltaMyr = 1.0,
  upliftActive = true,
  options: BasinPipelineOptions = {},
): BasinGridState {
  const checkCancel = (stage: string) => {
    if (options.isCancelled?.()) {
      throw new PipelineCancelledError(stage);
    }
  };

  checkCancel('basin.extend.init');
  options.onProgress?.({ stageId: 'basin.extend.parent_lbc', progress01: 0.12 });

  const work = projectRegionToBasinWorkGrid(region, req, radiusKm);
  const P = work.paddedSize;
  const H = work.haloCells;
  if (checkpoint.paddedSize !== P) {
    throw new Error(`Checkpoint paddedSize (${checkpoint.paddedSize}) does not match request (${P})`);
  }

  work.bedrockMeters.set(checkpoint.bedrockMeters);
  work.sedimentMeters.set(checkpoint.sedimentMeters);
  const cumulativeUplift = new Float32Array(checkpoint.cumulativeUpliftMeters);
  const cumulativeErosion = new Float32Array(checkpoint.cumulativeErosionMeters);
  const baseHardness = new Float32Array(work.hardness);
  const baseUpliftRate = new Float32Array(work.upliftRate);

  const sampler = createTectonicForcingSampler(req.seed, work.radiusKm, profile);

  // Step private cloned L1 coarse parent history forward FIRST so nested LBCs stay time-synchronized!
  let parentHistory = checkpoint.parentTimeHistory
    ? cloneRegionTimeHistory(checkpoint.parentTimeHistory)
    : undefined;
  const steps = P > 800 ? 4 : 6;
  if (parentHistory) {
    parentHistory = advanceParentHistoryCoarse(parentHistory, sampler, profile, deltaMyr, upliftActive, steps);
  }

  const l1HalfX = (region.width - 1) * 0.5;
  const l1HalfY = (region.height - 1) * 0.5;
  const basinCenterDxKm = (req.centerCol - l1HalfX) * region.cellSizeKm;
  const basinCenterDyKm = (l1HalfY - req.centerRow) * region.cellSizeKm;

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
    strataLayer: work.strataLayer,
    volcanism: work.volcanism,
    baseUpliftRate,
    upliftRate: work.upliftRate,
    precipMmYr: work.precipMmYr,
    tempC: work.tempC,
    boundaryInflow: work.boundaryInflow,
    inletMask: work.inletMask,
    flowAccum: work.flowAccum,
    waterDepthMeters: work.waterDepthMeters,
    cumulativeUpliftMeters: cumulativeUplift,
    cumulativeErosionMeters: cumulativeErosion,
  };

  const scratch = createEvolutionScratch(P);
  const lbcBed = new Float32Array(P * P);
  const lbcSed = new Float32Array(P * P);
  const staticBed = new Float32Array(work.bedrockMeters);
  const staticSed = new Float32Array(work.sedimentMeters);

  const previewFrames: BasinEpochPreviewFrame[] = existingHistory.frames.map((f) => ({
    timeMyr: f.timeMyr,
    previewSize: f.previewSize,
    bedrockMeters: new Float32Array(f.bedrockMeters),
    sedimentMeters: new Float32Array(f.sedimentMeters),
    waterDepthMeters: new Float32Array(f.waterDepthMeters),
    cumulativeErosionMeters: new Float32Array(f.cumulativeErosionMeters),
  }));

  const dt = deltaMyr / steps;
  const midStep = Math.floor(steps / 2);
  let curT = checkpoint.timeMyr;

  for (let s = 1; s <= steps; s++) {
    checkCancel(`basin.extend.step.${s}`);
    curT += dt;
    if (parentHistory) {
      fillChildParentTargetAtTime(
        parentHistory,
        curT,
        P,
        work.cellSizeKm,
        basinCenterDxKm,
        basinCenterDyKm,
        lbcBed,
        lbcSed,
      );
    } else {
      lbcBed.set(staticBed);
      lbcSed.set(staticSed);
    }

    stepGeologicalEpoch(fullEvo, scratch, sampler, profile, dt, upliftActive, {
      parentBedrock: lbcBed,
      parentSediment: lbcSed,
      spongeLambda: 0.38,
    });

    if (s === midStep || s === steps) {
      const frame = makePreviewFrame(fullEvo, curT, existingHistory.previewSize);
      previewFrames.push(frame);
      options.onEpochPreview?.(frame);
    }
    options.onProgress?.({
      stageId: `basin.extend_${curT.toFixed(1)}Myr`,
      progress01: 0.18 + (s / steps) * 0.68,
    });
  }

  // Baseline for l1Correlation at extended time t > 4.0 Myr is the synchronized L1 frame at t!
  const extendedBaseline = new Float32Array(P * P);
  if (parentHistory) {
    for (let i = 0; i < P * P; i++) extendedBaseline[i] = lbcBed[i] + lbcSed[i];
  } else {
    extendedBaseline.set(work.baselineL1Elev);
  }

  const nextCheckpoint: BasinEvolutionCheckpoint = {
    paddedSize: P,
    haloCells: H,
    timeMyr: Number(curT.toFixed(3)),
    bedrockMeters: new Float32Array(work.bedrockMeters),
    sedimentMeters: new Float32Array(work.sedimentMeters),
    cumulativeUpliftMeters: new Float32Array(cumulativeUplift),
    cumulativeErosionMeters: new Float32Array(cumulativeErosion),
    parentTimeHistory: parentHistory,
  };

  const state = finalizeWorkGridToBasinState(
    work,
    req,
    profile,
    cumulativeUplift,
    cumulativeErosion,
    curT,
    { previewSize: existingHistory.previewSize, frames: previewFrames },
    nextCheckpoint,
    extendedBaseline,
  );

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return state;
}

/**
 * Reconstructs a crisp full-resolution BasinGridState from a past scrubbed keyframe in BasinTimeHistory
 * (upsampling + 2 fine-grid polish epochs + full hydrology/climate/surface) so L3 drilldown works from ANY epoch!
 */
export function finalizeBasinEpoch(
  basin: BasinGridState,
  region: RegionGridState,
  profile: WorldviewProfile,
  req: BasinRequest,
  radiusKm: number,
  frameIndex: number,
  options: BasinPipelineOptions = {},
): BasinGridState {
  const hist = basin.timeHistory;
  if (!hist || hist.frames.length === 0) return basin;
  const clampedIdx = Math.max(0, Math.min(hist.frames.length - 1, frameIndex));
  if (clampedIdx === hist.frames.length - 1) return basin;

  const frame = hist.frames[clampedIdx];
  const work = projectRegionToBasinWorkGrid(region, req, radiusKm);
  const P = work.paddedSize;
  const H = work.haloCells;
  const R = work.resolution;

  const l1HalfX = (region.width - 1) * 0.5;
  const l1HalfY = (region.height - 1) * 0.5;
  const basinCenterDxKm = (req.centerCol - l1HalfX) * region.cellSizeKm;
  const basinCenterDyKm = (l1HalfY - req.centerRow) * region.cellSizeKm;

  const parentHist = basin.checkpoint?.parentTimeHistory ?? region.timeHistory;
  const lbcBed = new Float32Array(P * P);
  const lbcSed = new Float32Array(P * P);
  if (parentHist) {
    fillChildParentTargetAtTime(parentHist, frame.timeMyr, P, work.cellSizeKm, basinCenterDxKm, basinCenterDyKm, lbcBed, lbcSed);
    work.bedrockMeters.set(lbcBed);
    work.sedimentMeters.set(lbcSed);
  } else {
    lbcBed.set(work.bedrockMeters);
    lbcSed.set(work.sedimentMeters);
  }

  // Stamp the upsampled 256x256 interior keyframe into the padded core (halo stays smoothly matched to L1 at frame.timeMyr)
  const upBed = resampleSquareField(frame.bedrockMeters, frame.previewSize, R, false);
  const upSed = resampleSquareField(frame.sedimentMeters, frame.previewSize, R, true);
  const upEro = resampleSquareField(frame.cumulativeErosionMeters, frame.previewSize, R, true);
  const cumUp = new Float32Array(P * P);
  const cumEro = new Float32Array(P * P);

  for (let r = 0; r < R; r++) {
    const dstOff = (r + H) * P + H;
    const srcOff = r * R;
    work.bedrockMeters.set(upBed.subarray(srcOff, srcOff + R), dstOff);
    work.sedimentMeters.set(upSed.subarray(srcOff, srcOff + R), dstOff);
    cumEro.set(upEro.subarray(srcOff, srcOff + R), dstOff);
  }

  const sampler = createTectonicForcingSampler(req.seed, work.radiusKm, profile);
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
    baseHardness: new Float32Array(work.hardness),
    hardness: work.hardness,
    strataLayer: work.strataLayer,
    volcanism: work.volcanism,
    baseUpliftRate: new Float32Array(work.upliftRate),
    upliftRate: work.upliftRate,
    precipMmYr: work.precipMmYr,
    tempC: work.tempC,
    boundaryInflow: work.boundaryInflow,
    inletMask: work.inletMask,
    flowAccum: work.flowAccum,
    waterDepthMeters: work.waterDepthMeters,
    cumulativeUpliftMeters: cumUp,
    cumulativeErosionMeters: cumEro,
  };

  // 2 light fine-grid polish steps (0.04 Myr each) sharpen gullies & join core smoothly to halo
  const scratch = createEvolutionScratch(P);
  for (let s = 0; s < 2; s++) {
    stepGeologicalEpoch(fullEvo, scratch, sampler, profile, 0.04, false, {
      parentBedrock: lbcBed,
      parentSediment: lbcSed,
      spongeLambda: 0.45,
    });
  }

  const baseline = new Float32Array(P * P);
  for (let i = 0; i < P * P; i++) baseline[i] = lbcBed[i] + lbcSed[i];

  const checkpoint: BasinEvolutionCheckpoint = {
    paddedSize: P,
    haloCells: H,
    timeMyr: frame.timeMyr,
    bedrockMeters: new Float32Array(work.bedrockMeters),
    sedimentMeters: new Float32Array(work.sedimentMeters),
    cumulativeUpliftMeters: cumUp,
    cumulativeErosionMeters: cumEro,
    parentTimeHistory: parentHist ? cloneRegionTimeHistory(parentHist) : undefined,
  };

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return finalizeWorkGridToBasinState(
    work,
    req,
    profile,
    cumUp,
    cumEro,
    frame.timeMyr,
    hist,
    checkpoint,
    baseline,
  );
}
