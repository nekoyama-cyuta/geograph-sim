import { PipelineCancelledError } from '../pipeline/planetPipeline';
import type { RegionGridState } from '../region/types';
import type { WorldviewProfile } from '../worldview/types';
import { computeBasinClimateAndSurface } from './basinClimateSurface';
import { computeBasinDiagnostics } from './basinDiagnostics';
import { applyBasinDropletErosion, applyBasinFluvialAndTalusErosion } from './basinErosion';
import { applyRealWidthRiverChannels, computeBasinHydrology } from './basinHydrology';
import { projectRegionToBasinWorkGrid } from './basinProjection';
import { applyBasinStrataAndRelief } from './basinStrataRelief';
import { createEmptyBasinState, type BasinGridState, type BasinRequest } from './types';

export interface BasinPipelineProgress {
  readonly stageId: string;
  readonly progress01: number;
}

export interface BasinPipelineOptions {
  readonly onProgress?: (p: BasinPipelineProgress) => void;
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
  options.onProgress?.({ stageId: 'basin.projection', progress01: 0.1 });
  const work = projectRegionToBasinWorkGrid(region, req, radiusKm);

  checkCancel('basin.strata_relief');
  options.onProgress?.({ stageId: 'basin.strata_relief', progress01: 0.24 });
  applyBasinStrataAndRelief(work, profile, req.seed);

  checkCancel('basin.droplet_erosion');
  options.onProgress?.({ stageId: 'basin.droplet_erosion', progress01: 0.44 });
  // Spec §2.1: 150,000 droplets at 512, ~320,000 droplets at 1024
  const dropletCount = Math.max(
    4000,
    Math.round(150000 * Math.pow(work.resolution / 512, 1.09)),
  );
  applyBasinDropletErosion(work, profile, req.seed, dropletCount);

  checkCancel('basin.fluvial_talus');
  options.onProgress?.({ stageId: 'basin.fluvial_talus', progress01: 0.66 });
  applyBasinFluvialAndTalusErosion(work, profile, req.seed);

  checkCancel('basin.hydrology_rivers');
  options.onProgress?.({ stageId: 'basin.hydrology_rivers', progress01: 0.80 });
  const hydro = computeBasinHydrology(work, profile, true);
  applyRealWidthRiverChannels(work, hydro);

  checkCancel('basin.climate_surface');
  options.onProgress?.({ stageId: 'basin.climate_surface', progress01: 0.90 });
  computeBasinClimateAndSurface(work, profile);

  checkCancel('basin.crop_diagnostics');
  options.onProgress?.({ stageId: 'basin.crop_diagnostics', progress01: 0.96 });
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
  state.soilMoisture.set(cropFloat32(work.soilMoisture, P, H, R));
  state.slopeRad.set(cropFloat32(work.slopeRad, P, H, R));
  state.solarAspect.set(cropFloat32(work.solarAspect, P, H, R));
  state.biomeId.set(cropUint8(work.biomeId, P, H, R));
  state.surfaceCover.set(cropUint8(work.surfaceCover, P, H, R));
  state.splatWeights.set(cropSplat8(work.splatWeights, P, H, R));

  const croppedBaseline = cropFloat32(work.baselineL1Elev, P, H, R);
  state.diagnostics = computeBasinDiagnostics(state, croppedBaseline, profile);

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return state;
}
