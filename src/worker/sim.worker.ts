import { getGeodesicGrid } from '../sim-core/math/geodesicGrid';
import {
  collectTransferableBuffers,
  PipelineCancelledError,
  runPlanetPipeline,
  type PipelineProgress,
} from '../sim-core/pipeline/planetPipeline';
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

export interface WorkerCancelRequest {
  readonly type: 'cancel';
  readonly requestId: number;
}

export type WorkerRequestMessage = WorkerRunRequest | WorkerCancelRequest;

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
  | WorkerCompleteMessage
  | WorkerErrorMessage
  | WorkerCancelledMessage;

const WORLDVIEW_REGISTRY: Record<string, WorldviewProfile> = {
  [standardFantasyProfile.id]: standardFantasyProfile,
};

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
    const baseProfile = WORLDVIEW_REGISTRY[msg.worldviewId] ?? standardFantasyProfile;
    const profile: WorldviewProfile = {
      ...baseProfile,
      planetPhysics: {
        ...baseProfile.planetPhysics,
        ...(msg.physicsOverrides ?? {}),
      },
      erosion: {
        ...baseProfile.erosion,
        ...(msg.erosionOverrides ?? {}),
      },
    };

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
