import type { PipelineProgress } from '../sim-core/pipeline/planetPipeline';
import type {
  ErosionConfig,
  PlanetGridState,
  PlanetPhysicsConfig,
  PlanetRunParams,
} from '../sim-core/worldview/types';
import type { WorkerResponseMessage, WorkerRunRequest } from './sim.worker';

export interface WorkerRunResult {
  readonly state: PlanetGridState;
  readonly elapsedMs: number;
}

export interface SimWorkerClient {
  run(args: {
    params: PlanetRunParams;
    worldviewId: string;
    physicsOverrides?: Partial<PlanetPhysicsConfig>;
    erosionOverrides?: Partial<ErosionConfig>;
  }): Promise<WorkerRunResult>;
  cancel(): void;
  onProgress(cb: (progress: PipelineProgress) => void): () => void;
  dispose(): void;
}

export function createSimWorkerClient(): SimWorkerClient {
  let worker: Worker | null = null;
  let nextRequestId = 1;
  let currentRequestId = 0;
  let pendingResolve: ((res: WorkerRunResult) => void) | null = null;
  let pendingReject: ((err: Error) => void) | null = null;
  const progressListeners = new Set<(p: PipelineProgress) => void>();

  const spawnWorker = (): Worker => {
    const w = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
      if (w !== worker) return;
      const msg = event.data;
      if (msg.requestId !== currentRequestId) {
        // Ignore stale messages from superseded or cancelled jobs
        return;
      }
      if (msg.type === 'progress') {
        for (const cb of progressListeners) cb(msg.progress);
      } else if (msg.type === 'complete') {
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
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      reject?.(new Error(e.message || 'Worker runtime error'));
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
      // Cancel any in-flight generation by terminating & respawning worker so heavy L7 loops abort immediately
      if (pendingReject) {
        resetWorker();
      }
      if (!worker) {
        worker = spawnWorker();
      }
      const reqId = nextRequestId++;
      currentRequestId = reqId;

      return new Promise<WorkerRunResult>((resolve, reject) => {
        pendingResolve = resolve;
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

    cancel() {
      currentRequestId = 0;
      resetWorker();
    },

    onProgress(cb) {
      progressListeners.add(cb);
      return () => progressListeners.delete(cb);
    },

    dispose() {
      progressListeners.clear();
      currentRequestId = 0;
      resetWorker();
    },
  };
}
