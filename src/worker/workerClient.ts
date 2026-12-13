import type {
  BasinEpochPreviewFrame,
  BasinEvolutionCheckpoint,
  BasinGridState,
  BasinRequest,
  BasinTimeHistory,
} from '../sim-core/basin/types';
import type { FieldGridState, FieldRequest } from '../sim-core/field/types';
import type { PipelineProgress } from '../sim-core/pipeline/planetPipeline';
import type { RegionGridState, RegionRequest } from '../sim-core/region/types';
import type {
  ErosionConfig,
  PlanetGridState,
  PlanetPhysicsConfig,
  PlanetRunParams,
} from '../sim-core/worldview/types';
import type {
  WorkerExtendBasinTimeRequest,
  WorkerFinalizeBasinEpochRequest,
  WorkerResponseMessage,
  WorkerRunBasinRequest,
  WorkerRunCloseupRequest,
  WorkerRunFieldRequest,
  WorkerRunRegionRequest,
  WorkerRunRequest,
} from './sim.worker';

export interface WorkerRunResult {
  readonly state: PlanetGridState;
  readonly elapsedMs: number;
}

export interface WorkerRegionResult {
  readonly state: RegionGridState;
  readonly elapsedMs: number;
}

export interface WorkerBasinResult {
  readonly state: BasinGridState;
  readonly elapsedMs: number;
}

export interface WorkerFieldResult {
  readonly state: FieldGridState;
  readonly elapsedMs: number;
}

export interface SimWorkerClient {
  run(args: {
    params: PlanetRunParams;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
  }): Promise<WorkerRunResult>;
  runRegion(args: {
    planet: PlanetGridState;
    planetSubdivisionLevel: number;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
    regionRequest: RegionRequest;
  }): Promise<WorkerRegionResult>;
  runBasin(args: {
    region: RegionGridState;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
    basinRequest: BasinRequest;
  }): Promise<WorkerBasinResult>;
  extendBasinTime(args: {
    checkpoint: BasinEvolutionCheckpoint;
    timeHistory: BasinTimeHistory;
    region: RegionGridState;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
    basinRequest: BasinRequest;
    deltaMyr: number;
    upliftActive: boolean;
  }): Promise<WorkerBasinResult>;
  finalizeBasinEpoch(args: {
    basin: BasinGridState;
    region: RegionGridState;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
    basinRequest: BasinRequest;
    frameIndex: number;
  }): Promise<WorkerBasinResult>;
  runField(args: {
    basin: BasinGridState;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
    fieldRequest: FieldRequest;
  }): Promise<WorkerFieldResult>;
  runCloseup(args: {
    field: FieldGridState;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
    closeupRequest: FieldRequest;
  }): Promise<WorkerFieldResult>;
  cancel(): void;
  onProgress(cb: (progress: PipelineProgress) => void): () => void;
  onBasinEpoch(cb: (frame: BasinEpochPreviewFrame) => void): () => void;
  dispose(): void;
}

export function createSimWorkerClient(): SimWorkerClient {
  let worker: Worker | null = null;
  let nextRequestId = 1;
  let currentRequestId = 0;
  let pendingResolve: ((res: unknown) => void) | null = null;
  let pendingReject: ((err: Error) => void) | null = null;
  const progressListeners = new Set<(p: PipelineProgress) => void>();
  const basinEpochListeners = new Set<(frame: BasinEpochPreviewFrame) => void>();

  const spawnWorker = (): Worker => {
    const w = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
      if (w !== worker) return;
      const msg = event.data;
      if (msg.requestId !== currentRequestId) {
        return;
      }
      if (msg.type === 'progress') {
        for (const cb of progressListeners) cb(msg.progress);
      } else if (msg.type === 'basinEpoch') {
        for (const cb of basinEpochListeners) cb(msg.frame);
      } else if (msg.type === 'complete') {
        const resolve = pendingResolve;
        pendingResolve = null;
        pendingReject = null;
        resolve?.({ state: msg.state, elapsedMs: msg.elapsedMs });
      } else if (msg.type === 'regionComplete') {
        const resolve = pendingResolve;
        pendingResolve = null;
        pendingReject = null;
        resolve?.({ state: msg.state, elapsedMs: msg.elapsedMs });
      } else if (msg.type === 'basinComplete') {
        const resolve = pendingResolve;
        pendingResolve = null;
        pendingReject = null;
        resolve?.({ state: msg.state, elapsedMs: msg.elapsedMs });
      } else if (msg.type === 'fieldComplete' || msg.type === 'closeupComplete') {
        const resolve = pendingResolve;
        pendingResolve = null;
        pendingReject = null;
        resolve?.({ state: msg.state, elapsedMs: msg.elapsedMs });
      } else if (msg.type === 'cancelled') {
        const reject = pendingReject;
        pendingResolve = null;
        pendingReject = null;
        reject?.(new Error('Generation cancelled'));
      } else if (msg.type === 'error') {
        const reject = pendingReject;
        pendingResolve = null;
        pendingReject = null;
        reject?.(new Error(msg.message));
      }
    };
    w.onerror = (e) => {
      if (w !== worker) return;
      const detail = e.message?.trim();
      w.terminate();
      worker = null;
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      reject?.(
        new Error(
          detail ||
            'Worker の読み込みまたは実行に失敗しました（開発サーバーが起動中か確認して再読込してください）',
        ),
      );
    };
    w.onmessageerror = () => {
      if (w !== worker) return;
      w.terminate();
      worker = null;
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      reject?.(new Error('Worker メッセージのデシリアライズに失敗しました'));
    };
    return w;
  };

  const resetWorker = (): void => {
    if (worker) {
      worker.terminate();
      worker = null;
    }
    if (pendingReject) {
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      reject(new Error('Generation cancelled'));
    }
  };

  return {
    run(args) {
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerRunResult>((resolve, reject) => {
        pendingResolve = resolve as (res: unknown) => void;
        pendingReject = reject;
        const req: WorkerRunRequest = {
          type: 'run',
          requestId: reqId,
          params: args.params,
          worldviewId: args.worldviewId,
          physicsOverrides: args.physicsOverrides,
          erosionOverrides: args.erosionOverrides,
        };
        worker!.postMessage(req);
      });
    },

    runRegion(args) {
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerRegionResult>((resolve, reject) => {
        pendingResolve = resolve as (res: unknown) => void;
        pendingReject = reject;
        const req: WorkerRunRegionRequest = {
          type: 'runRegion',
          requestId: reqId,
          planet: args.planet,
          planetSubdivisionLevel: args.planetSubdivisionLevel,
          worldviewId: args.worldviewId,
          physicsOverrides: args.physicsOverrides,
          erosionOverrides: args.erosionOverrides,
          regionRequest: args.regionRequest,
        };
        worker!.postMessage(req);
      });
    },

    runBasin(args) {
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerBasinResult>((resolve, reject) => {
        pendingResolve = resolve as (res: unknown) => void;
        pendingReject = reject;
        const req: WorkerRunBasinRequest = {
          type: 'runBasin',
          requestId: reqId,
          region: args.region,
          worldviewId: args.worldviewId,
          physicsOverrides: args.physicsOverrides,
          erosionOverrides: args.erosionOverrides,
          basinRequest: args.basinRequest,
        };
        worker!.postMessage(req);
      });
    },

    extendBasinTime(args) {
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerBasinResult>((resolve, reject) => {
        pendingResolve = resolve as (res: unknown) => void;
        pendingReject = reject;
        const req: WorkerExtendBasinTimeRequest = {
          type: 'extendBasinTime',
          requestId: reqId,
          checkpoint: args.checkpoint,
          timeHistory: args.timeHistory,
          region: args.region,
          worldviewId: args.worldviewId,
          physicsOverrides: args.physicsOverrides,
          erosionOverrides: args.erosionOverrides,
          basinRequest: args.basinRequest,
          deltaMyr: args.deltaMyr,
          upliftActive: args.upliftActive,
        };
        worker!.postMessage(req);
      });
    },

    finalizeBasinEpoch(args) {
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerBasinResult>((resolve, reject) => {
        pendingResolve = resolve as (res: unknown) => void;
        pendingReject = reject;
        const req: WorkerFinalizeBasinEpochRequest = {
          type: 'finalizeBasinEpoch',
          requestId: reqId,
          basin: args.basin,
          region: args.region,
          worldviewId: args.worldviewId,
          physicsOverrides: args.physicsOverrides,
          erosionOverrides: args.erosionOverrides,
          basinRequest: args.basinRequest,
          frameIndex: args.frameIndex,
        };
        worker!.postMessage(req);
      });
    },

    runField(args) {
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerFieldResult>((resolve, reject) => {
        pendingResolve = resolve as (res: unknown) => void;
        pendingReject = reject;
        const req: WorkerRunFieldRequest = {
          type: 'runField',
          requestId: reqId,
          basin: args.basin,
          worldviewId: args.worldviewId,
          physicsOverrides: args.physicsOverrides,
          erosionOverrides: args.erosionOverrides,
          fieldRequest: args.fieldRequest,
        };
        worker!.postMessage(req);
      });
    },

    runCloseup(args) {
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerFieldResult>((resolve, reject) => {
        pendingResolve = resolve as (res: unknown) => void;
        pendingReject = reject;
        const req: WorkerRunCloseupRequest = {
          type: 'runCloseup',
          requestId: reqId,
          field: args.field,
          worldviewId: args.worldviewId,
          physicsOverrides: args.physicsOverrides,
          erosionOverrides: args.erosionOverrides,
          closeupRequest: args.closeupRequest,
        };
        worker!.postMessage(req);
      });
    },

    cancel() {
      currentRequestId = 0;
      // Only terminate if a job is actually in-flight; keep warm idle worker & cached grids alive
      if (pendingReject) {
        resetWorker();
      }
    },

    onProgress(cb) {
      progressListeners.add(cb);
      return () => progressListeners.delete(cb);
    },

    onBasinEpoch(cb) {
      basinEpochListeners.add(cb);
      return () => basinEpochListeners.delete(cb);
    },

    dispose() {
      progressListeners.clear();
      basinEpochListeners.clear();
      currentRequestId = 0;
      resetWorker();
    },
  };
}
