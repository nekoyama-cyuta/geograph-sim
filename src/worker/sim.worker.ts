import {
  extendBasinEvolution,
  finalizeBasinEpoch,
  runBasinPipeline,
} from '../sim-core/basin/basinPipeline';
import {
  collectBasinTransferableBuffers,
  type BasinEpochPreviewFrame,
  type BasinEvolutionCheckpoint,
  type BasinGridState,
  type BasinRequest,
  type BasinTimeHistory,
} from '../sim-core/basin/types';
import { runCloseupPipeline } from '../sim-core/closeup/closeupPipeline';
import { runFieldPipeline } from '../sim-core/field/fieldPipeline';
import {
  collectFieldTransferableBuffers,
  type FieldGridState,
  type FieldRequest,
} from '../sim-core/field/types';
import { getGeodesicGrid } from '../sim-core/math/geodesicGrid';
import {
  collectTransferableBuffers,
  PipelineCancelledError,
  runPlanetPipeline,
  type PipelineProgress,
} from '../sim-core/pipeline/planetPipeline';
import { runRegionPipeline } from '../sim-core/region/regionPipeline';
import {
  collectRegionTransferableBuffers,
  type RegionGridState,
  type RegionRequest,
} from '../sim-core/region/types';
import { standardFantasyProfile } from '../sim-core/worldview/standardFantasy';
import type {
  ErosionConfig,
  PlanetGridState,
  PlanetPhysicsConfig,
  PlanetRunParams,
  WorldviewProfile,
} from '../sim-core/worldview/types';

export interface WorkerRunRequest {
  readonly type: 'run';
  readonly requestId: number;
  readonly params: PlanetRunParams;
  readonly worldviewId: string;
  readonly physicsOverrides?: Partial<PlanetPhysicsConfig>;
  readonly erosionOverrides?: Partial<ErosionConfig>;
}

export interface WorkerRunRegionRequest {
  readonly type: 'runRegion';
  readonly requestId: number;
  readonly planet: PlanetGridState;
  readonly planetSubdivisionLevel: number;
  readonly worldviewId: string;
  readonly physicsOverrides?: Partial<PlanetPhysicsConfig>;
  readonly erosionOverrides?: Partial<ErosionConfig>;
  readonly regionRequest: RegionRequest;
}

export interface WorkerRunBasinRequest {
  readonly type: 'runBasin';
  readonly requestId: number;
  readonly region: RegionGridState;
  readonly worldviewId: string;
  readonly physicsOverrides?: Partial<PlanetPhysicsConfig>;
  readonly erosionOverrides?: Partial<ErosionConfig>;
  readonly basinRequest: BasinRequest;
}

export interface WorkerExtendBasinTimeRequest {
  readonly type: 'extendBasinTime';
  readonly requestId: number;
  readonly checkpoint: BasinEvolutionCheckpoint;
  readonly timeHistory: BasinTimeHistory;
  readonly region: RegionGridState;
  readonly worldviewId: string;
  readonly physicsOverrides?: Partial<PlanetPhysicsConfig>;
  readonly erosionOverrides?: Partial<ErosionConfig>;
  readonly basinRequest: BasinRequest;
  readonly deltaMyr: number;
  readonly upliftActive: boolean;
}

export interface WorkerFinalizeBasinEpochRequest {
  readonly type: 'finalizeBasinEpoch';
  readonly requestId: number;
  readonly basin: BasinGridState;
  readonly region: RegionGridState;
  readonly worldviewId: string;
  readonly physicsOverrides?: Partial<PlanetPhysicsConfig>;
  readonly erosionOverrides?: Partial<ErosionConfig>;
  readonly basinRequest: BasinRequest;
  readonly frameIndex: number;
}

export interface WorkerRunFieldRequest {
  readonly type: 'runField';
  readonly requestId: number;
  readonly basin: BasinGridState;
  readonly worldviewId: string;
  readonly physicsOverrides?: Partial<PlanetPhysicsConfig>;
  readonly erosionOverrides?: Partial<ErosionConfig>;
  readonly fieldRequest: FieldRequest;
}

export interface WorkerRunCloseupRequest {
  readonly type: 'runCloseup';
  readonly requestId: number;
  readonly field: FieldGridState;
  readonly worldviewId: string;
  readonly physicsOverrides?: Partial<PlanetPhysicsConfig>;
  readonly erosionOverrides?: Partial<ErosionConfig>;
  readonly closeupRequest: FieldRequest;
}

export interface WorkerCancelRequest {
  readonly type: 'cancel';
  readonly requestId: number;
}

export type WorkerRequestMessage =
  | WorkerRunRequest
  | WorkerRunRegionRequest
  | WorkerRunBasinRequest
  | WorkerExtendBasinTimeRequest
  | WorkerFinalizeBasinEpochRequest
  | WorkerRunFieldRequest
  | WorkerRunCloseupRequest
  | WorkerCancelRequest;

export interface WorkerProgressMessage {
  readonly type: 'progress';
  readonly requestId: number;
  readonly progress: PipelineProgress;
}

export interface WorkerCompleteMessage {
  readonly type: 'complete';
  readonly requestId: number;
  readonly state: PlanetGridState;
  readonly elapsedMs: number;
}

export interface WorkerRegionCompleteMessage {
  readonly type: 'regionComplete';
  readonly requestId: number;
  readonly state: RegionGridState;
  readonly elapsedMs: number;
}

export interface WorkerBasinEpochMessage {
  readonly type: 'basinEpoch';
  readonly requestId: number;
  readonly frame: BasinEpochPreviewFrame;
}

export interface WorkerBasinCompleteMessage {
  readonly type: 'basinComplete';
  readonly requestId: number;
  readonly state: BasinGridState;
  readonly elapsedMs: number;
}

export interface WorkerFieldCompleteMessage {
  readonly type: 'fieldComplete';
  readonly requestId: number;
  readonly state: FieldGridState;
  readonly elapsedMs: number;
}

export interface WorkerCloseupCompleteMessage {
  readonly type: 'closeupComplete';
  readonly requestId: number;
  readonly state: FieldGridState;
  readonly elapsedMs: number;
}

export interface WorkerErrorMessage {
  readonly type: 'error';
  readonly requestId: number;
  readonly message: string;
}

export interface WorkerCancelledMessage {
  readonly type: 'cancelled';
  readonly requestId: number;
}

export type WorkerResponseMessage =
  | WorkerProgressMessage
  | WorkerBasinEpochMessage
  | WorkerCompleteMessage
  | WorkerRegionCompleteMessage
  | WorkerBasinCompleteMessage
  | WorkerFieldCompleteMessage
  | WorkerCloseupCompleteMessage
  | WorkerErrorMessage
  | WorkerCancelledMessage;

const WORLDVIEW_REGISTRY: Record<string, WorldviewProfile> = {
  [standardFantasyProfile.id]: standardFantasyProfile,
};

function resolveProfile(
  worldviewId: string,
  physicsOverrides?: Partial<PlanetPhysicsConfig>,
  erosionOverrides?: Partial<ErosionConfig>,
): WorldviewProfile {
  const baseProfile = WORLDVIEW_REGISTRY[worldviewId] ?? standardFantasyProfile;
  return {
    ...baseProfile,
    planetPhysics: {
      ...baseProfile.planetPhysics,
      ...(physicsOverrides ?? {}),
    },
    erosion: {
      ...baseProfile.erosion,
      ...(erosionOverrides ?? {}),
    },
  };
}

let activeRequestId = 0;

self.onmessage = (event: MessageEvent<WorkerRequestMessage>): void => {
  const msg = event.data;
  if (msg.type === 'cancel') {
    if (msg.requestId === activeRequestId) {
      activeRequestId = 0;
    }
    return;
  }

  const reqId = msg.requestId;
  activeRequestId = reqId;
  const start = performance.now();

  try {
    if (msg.type === 'run') {
      const profile = resolveProfile(msg.worldviewId, msg.physicsOverrides, msg.erosionOverrides);
      const grid = getGeodesicGrid(msg.params.subdivisionLevel, profile.planetPhysics.radiusKm);
      const state = runPlanetPipeline(grid, profile, msg.params, {
        isCancelled: () => activeRequestId !== reqId,
        onProgress: (progress) => {
          if (activeRequestId !== reqId) return;
          const progressMsg: WorkerProgressMessage = {
            type: 'progress',
            requestId: reqId,
            progress,
          };
          self.postMessage(progressMsg);
        },
      });

      const elapsedMs = performance.now() - start;
      const completeMsg: WorkerCompleteMessage = {
        type: 'complete',
        requestId: reqId,
        state,
        elapsedMs,
      };
      const transferables = collectTransferableBuffers(state);
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(completeMsg, transferables);
      return;
    }

    if (msg.type === 'runRegion') {
      const profile = resolveProfile(msg.worldviewId, msg.physicsOverrides, msg.erosionOverrides);
      const grid = getGeodesicGrid(msg.planetSubdivisionLevel, profile.planetPhysics.radiusKm);
      const state = runRegionPipeline(grid, msg.planet, profile, msg.regionRequest, {
        isCancelled: () => activeRequestId !== reqId,
        onProgress: (p) => {
          if (activeRequestId !== reqId) return;
          const progressMsg: WorkerProgressMessage = {
            type: 'progress',
            requestId: reqId,
            progress: {
              stageId: p.stageId,
              layer: 'climate_hydrology',
              index: 0,
              total: 5,
              progress01: p.progress01,
            },
          };
          self.postMessage(progressMsg);
        },
      });

      const elapsedMs = performance.now() - start;
      const completeMsg: WorkerRegionCompleteMessage = {
        type: 'regionComplete',
        requestId: reqId,
        state,
        elapsedMs,
      };
      const transferables = collectRegionTransferableBuffers(state);
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(completeMsg, transferables);
      return;
    }

    if (msg.type === 'runBasin') {
      const profile = resolveProfile(msg.worldviewId, msg.physicsOverrides, msg.erosionOverrides);
      const state = runBasinPipeline(
        msg.region,
        profile,
        msg.basinRequest,
        profile.planetPhysics.radiusKm,
        {
          isCancelled: () => activeRequestId !== reqId,
          onProgress: (p) => {
            if (activeRequestId !== reqId) return;
            const progressMsg: WorkerProgressMessage = {
              type: 'progress',
              requestId: reqId,
              progress: {
                stageId: p.stageId,
                layer: 'biome_surface',
                index: 0,
                total: 6,
                progress01: p.progress01,
              },
            };
            self.postMessage(progressMsg);
          },
          onEpochPreview: (frame) => {
            if (activeRequestId !== reqId) return;
            // Structured-clone preview frame without detaching buffers kept for final state.timeHistory
            const epochMsg: WorkerBasinEpochMessage = {
              type: 'basinEpoch',
              requestId: reqId,
              frame,
            };
            self.postMessage(epochMsg);
          },
        },
      );

      const elapsedMs = performance.now() - start;
      const completeMsg: WorkerBasinCompleteMessage = {
        type: 'basinComplete',
        requestId: reqId,
        state,
        elapsedMs,
      };
      const transferables = collectBasinTransferableBuffers(state);
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(completeMsg, transferables);
      return;
    }

    if (msg.type === 'extendBasinTime') {
      const profile = resolveProfile(msg.worldviewId, msg.physicsOverrides, msg.erosionOverrides);
      const state = extendBasinEvolution(
        msg.checkpoint,
        msg.timeHistory,
        msg.region,
        profile,
        msg.basinRequest,
        profile.planetPhysics.radiusKm,
        msg.deltaMyr,
        msg.upliftActive,
        {
          isCancelled: () => activeRequestId !== reqId,
          onProgress: (p) => {
            if (activeRequestId !== reqId) return;
            const progressMsg: WorkerProgressMessage = {
              type: 'progress',
              requestId: reqId,
              progress: {
                stageId: p.stageId,
                layer: 'biome_surface',
                index: 0,
                total: 6,
                progress01: p.progress01,
              },
            };
            self.postMessage(progressMsg);
          },
          onEpochPreview: (frame) => {
            if (activeRequestId !== reqId) return;
            const epochMsg: WorkerBasinEpochMessage = {
              type: 'basinEpoch',
              requestId: reqId,
              frame,
            };
            self.postMessage(epochMsg);
          },
        },
      );

      const elapsedMs = performance.now() - start;
      const completeMsg: WorkerBasinCompleteMessage = {
        type: 'basinComplete',
        requestId: reqId,
        state,
        elapsedMs,
      };
      const transferables = collectBasinTransferableBuffers(state);
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(completeMsg, transferables);
      return;
    }

    if (msg.type === 'finalizeBasinEpoch') {
      const profile = resolveProfile(msg.worldviewId, msg.physicsOverrides, msg.erosionOverrides);
      const state = finalizeBasinEpoch(
        msg.basin,
        msg.region,
        profile,
        msg.basinRequest,
        profile.planetPhysics.radiusKm,
        msg.frameIndex,
        {
          isCancelled: () => activeRequestId !== reqId,
        },
      );

      const elapsedMs = performance.now() - start;
      const completeMsg: WorkerBasinCompleteMessage = {
        type: 'basinComplete',
        requestId: reqId,
        state,
        elapsedMs,
      };
      const transferables = collectBasinTransferableBuffers(state);
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(completeMsg, transferables);
      return;
    }

    if (msg.type === 'runField') {
      const profile = resolveProfile(msg.worldviewId, msg.physicsOverrides, msg.erosionOverrides);
      const state = runFieldPipeline(
        msg.basin,
        profile,
        msg.fieldRequest,
        profile.planetPhysics.radiusKm,
        {
          isCancelled: () => activeRequestId !== reqId,
          onProgress: (p) => {
            if (activeRequestId !== reqId) return;
            const progressMsg: WorkerProgressMessage = {
              type: 'progress',
              requestId: reqId,
              progress: {
                stageId: p.stageId,
                layer: 'biome_surface',
                index: 0,
                total: 6,
                progress01: p.progress01,
              },
            };
            self.postMessage(progressMsg);
          },
        },
      );

      const elapsedMs = performance.now() - start;
      const completeMsg: WorkerFieldCompleteMessage = {
        type: 'fieldComplete',
        requestId: reqId,
        state,
        elapsedMs,
      };
      const transferables = collectFieldTransferableBuffers(state);
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(completeMsg, transferables);
      return;
    }

    if (msg.type === 'runCloseup') {
      const profile = resolveProfile(msg.worldviewId, msg.physicsOverrides, msg.erosionOverrides);
      const state = runCloseupPipeline(
        msg.field,
        profile,
        msg.closeupRequest,
        profile.planetPhysics.radiusKm,
        {
          isCancelled: () => activeRequestId !== reqId,
          onProgress: (p) => {
            if (activeRequestId !== reqId) return;
            const progressMsg: WorkerProgressMessage = {
              type: 'progress',
              requestId: reqId,
              progress: {
                stageId: p.stageId,
                layer: 'biome_surface',
                index: 0,
                total: 6,
                progress01: p.progress01,
              },
            };
            self.postMessage(progressMsg);
          },
        },
      );

      const elapsedMs = performance.now() - start;
      const completeMsg: WorkerCloseupCompleteMessage = {
        type: 'closeupComplete',
        requestId: reqId,
        state,
        elapsedMs,
      };
      const transferables = collectFieldTransferableBuffers(state);
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(completeMsg, transferables);
    }
  } catch (err) {
    if (err instanceof PipelineCancelledError) {
      const cancelMsg: WorkerCancelledMessage = { type: 'cancelled', requestId: reqId };
      self.postMessage(cancelMsg);
      return;
    }
    const errMsg: WorkerErrorMessage = {
      type: 'error',
      requestId: reqId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(errMsg);
  }
};
