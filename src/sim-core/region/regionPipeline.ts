import { PipelineCancelledError } from '../pipeline/planetPipeline';
import type { GeodesicGrid, PlanetGridState, WorldviewProfile } from '../worldview/types';
import { computeRegionClimateAndBiomes } from './regionClimateBiome';
import { computeRegionDiagnostics } from './regionDiagnostics';
import { applyDropletErosion, applyRegionFluvialAndThermalErosion } from './regionErosion';
import { computeRegionHydrology } from './regionHydrology';
import { projectPlanetToRegionWorkGrid } from './regionProjection';
import { applyRegionStructuralRelief } from './regionRelief';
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

  checkCancel('region.relief');
  options.onProgress?.({ stageId: 'region.relief', progress01: 0.25 });
  applyRegionStructuralRelief(work, profile, req.seed);

  checkCancel('region.droplet_erosion');
  options.onProgress?.({ stageId: 'region.droplet_erosion', progress01: 0.42 });
  // Spec §3: 120,000 droplets at 512, ~260,000 droplets at 1024 (scales smoothly for smaller test grids)
  const dropletCount = Math.max(
    4000,
    Math.round(120000 * Math.pow(work.resolution / 512, 1.12)),
  );
  applyDropletErosion(work, profile, req.seed, dropletCount);

  checkCancel('region.fluvial_erosion');
  options.onProgress?.({ stageId: 'region.fluvial_erosion', progress01: 0.65 });
  applyRegionFluvialAndThermalErosion(work, profile, req.seed);

  checkCancel('region.hydrology_biome');
  options.onProgress?.({ stageId: 'region.hydrology_biome', progress01: 0.85 });
  // Final consistent hydrology + local climate + 17-biome classification
  computeRegionHydrology(work, profile);
  computeRegionClimateAndBiomes(work, profile);

  checkCancel('region.crop_diagnostics');
  options.onProgress?.({ stageId: 'region.crop_diagnostics', progress01: 0.95 });
  const state = createEmptyRegionState(req);
  const P = work.paddedSize;
  const H = work.haloCells;
  const R = work.resolution;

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

  const croppedBaseline = cropFloat32(work.baselineL0Elev, P, H, R);
  state.diagnostics = computeRegionDiagnostics(state, croppedBaseline, profile);

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return state;
}
