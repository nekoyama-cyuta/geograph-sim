import type { BasinGridState } from '../basin/types';
import { PipelineCancelledError } from '../pipeline/planetPipeline';
import type { WorldviewProfile } from '../worldview/types';
import { computeFieldDiagnostics } from './fieldDiagnostics';
import {
  applyFieldMicroErosion,
  computeFieldHydrologyAndRapids,
} from './fieldHydrologyErosion';
import { applyFieldMicroStrataAndRelief } from './fieldMicroRelief';
import { projectBasinToFieldWorkGrid } from './fieldProjection';
import {
  computeFieldSurfaceAndWalkability,
  generateFieldScatter,
} from './fieldSurfaceWalkScatter';
import { createEmptyFieldState, type FieldGridState, type FieldRequest } from './types';

export interface FieldPipelineProgress {
  readonly stageId: string;
  readonly progress01: number;
}

export interface FieldPipelineOptions {
  readonly onProgress?: (p: FieldPipelineProgress) => void;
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

export function runFieldPipeline(
  basin: BasinGridState,
  profile: WorldviewProfile,
  req: FieldRequest,
  radiusKm: number,
  options: FieldPipelineOptions = {},
): FieldGridState {
  const checkCancel = (stage: string) => {
    if (options.isCancelled?.()) {
      throw new PipelineCancelledError(stage);
    }
  };

  checkCancel('field.projection');
  options.onProgress?.({ stageId: 'field.projection', progress01: 0.1 });
  const work = projectBasinToFieldWorkGrid(basin, req, radiusKm);

  checkCancel('field.micro_strata');
  options.onProgress?.({ stageId: 'field.micro_strata', progress01: 0.25 });
  applyFieldMicroStrataAndRelief(work, profile, req.seed);

  checkCancel('field.micro_erosion');
  options.onProgress?.({ stageId: 'field.micro_erosion', progress01: 0.45 });
  const dropletCount = Math.max(
    3000,
    Math.round(90000 * Math.pow(work.resolution / 512, 1.08)),
  );
  applyFieldMicroErosion(work, profile, req.seed, dropletCount);

  checkCancel('field.hydrology_rapids');
  options.onProgress?.({ stageId: 'field.hydrology_rapids', progress01: 0.68 });
  computeFieldHydrologyAndRapids(work, profile);

  checkCancel('field.surface_walkability');
  options.onProgress?.({ stageId: 'field.surface_walkability', progress01: 0.84 });
  computeFieldSurfaceAndWalkability(work, profile);

  checkCancel('field.crop_scatter');
  options.onProgress?.({ stageId: 'field.crop_scatter', progress01: 0.93 });
  const state = createEmptyFieldState(req, work.centerLat, work.centerLon);
  const P = work.paddedSize;
  const H = work.haloCells;
  const R = work.resolution;

  state.bedrockMeters.set(cropFloat32(work.bedrockMeters, P, H, R));
  state.sedimentMeters.set(cropFloat32(work.sedimentMeters, P, H, R));
  state.rockType.set(cropUint8(work.rockType, P, H, R));
  state.hardness.set(cropFloat32(work.hardness, P, H, R));
  state.strataLayer.set(cropFloat32(work.strataLayer, P, H, R));
  state.volcanism.set(cropFloat32(work.volcanism, P, H, R));
  state.tempC.set(cropFloat32(work.tempC, P, H, R));
  state.precipMmYr.set(cropFloat32(work.precipMmYr, P, H, R));
  state.flowAccum.set(cropFloat32(work.flowAccum, P, H, R));
  state.waterSurfaceMeters.set(cropFloat32(work.waterSurfaceMeters, P, H, R));
  state.waterDepthMeters.set(cropFloat32(work.waterDepthMeters, P, H, R));
  state.isLake.set(cropUint8(work.isLake, P, H, R));
  state.soilMoisture.set(cropFloat32(work.soilMoisture, P, H, R));
  state.slopeRad.set(cropFloat32(work.slopeRad, P, H, R));
  state.solarAspect.set(cropFloat32(work.solarAspect, P, H, R));
  state.biomeId.set(cropUint8(work.biomeId, P, H, R));
  state.surfaceCover.set(cropUint8(work.surfaceCover, P, H, R));
  state.splatWeights.set(cropSplat8(work.splatWeights, P, H, R));
  state.flowVelocityMs.set(cropFloat32(work.flowVelocityMs, P, H, R));
  state.flowDirX.set(cropFloat32(work.flowDirX, P, H, R));
  state.flowDirZ.set(cropFloat32(work.flowDirZ, P, H, R));
  state.waterfallDropMeters.set(cropFloat32(work.waterfallDropMeters, P, H, R));
  state.rapidFoam.set(cropFloat32(work.rapidFoam, P, H, R));
  state.wetnessMask.set(cropFloat32(work.wetnessMask, P, H, R));
  state.walkability.set(cropUint8(work.walkability, P, H, R));
  state.moveCost.set(cropFloat32(work.moveCost, P, H, R));

  state.scatter = generateFieldScatter(state, profile, req.seed);

  const croppedBaseline = cropFloat32(work.baselineL2Elev, P, H, R);
  state.diagnostics = computeFieldDiagnostics(state, croppedBaseline, profile);

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return state;
}
