import { describe, it, expect, afterEach } from 'vitest';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { createSimWorkerClient } from '../src/worker/workerClient';
import type { WorkerRequestMessage, WorkerResponseMessage } from '../src/worker/sim.worker';

class MockWorker {
  static instances: MockWorker[] = [];
  onmessage: ((event: MessageEvent<WorkerResponseMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  posted: WorkerRequestMessage[] = [];

  constructor() {
    MockWorker.instances.push(this);
  }

  postMessage(msg: WorkerRequestMessage): void {
    this.posted.push(msg);
  }

  terminate(): void {
    this.terminated = true;
  }

  emitMessage(data: WorkerResponseMessage): void {
    this.onmessage?.({ data } as MessageEvent<WorkerResponseMessage>);
  }

  emitError(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }
}

describe('SimWorkerClient race and cancellation safety (Review Focus #2)', () => {
  const origWorker = globalThis.Worker;

  afterEach(() => {
    MockWorker.instances = [];
    globalThis.Worker = origWorker;
  });

  it('ignores stale messages and stale worker errors after superseding run() calls', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    const client = createSimWorkerClient();

    const run1 = client.run({
      params: { seed: 's1', subdivisionLevel: 4 },
      worldviewId: 'standard-fantasy',
    });
    const w1 = MockWorker.instances[0];
    expect(w1).toBeDefined();

    // Start run2 before run1 finishes -> w1 must be terminated and run1 rejected
    const run2 = client.run({
      params: { seed: 's2', subdivisionLevel: 6 },
      worldviewId: 'standard-fantasy',
    });
    const w2 = MockWorker.instances[1];
    expect(w1.terminated).toBe(true);
    await expect(run1).rejects.toThrow(/cancelled/i);

    // Late teardown error from superseded w1 MUST NOT reject run2
    w1.emitError('late teardown error from w1');

    // Stale requestId message on w2 MUST be ignored
    const staleState = createEmptyPlanetState(12);
    w2.emitMessage({ type: 'complete', requestId: 1, state: staleState, elapsedMs: 10 });

    // Valid completion for requestId 2 resolves run2
    const goodState = createEmptyPlanetState(42);
    w2.emitMessage({ type: 'complete', requestId: 2, state: goodState, elapsedMs: 55 });

    const res = await run2;
    expect(res.state.cellCount).toBe(42);
    expect(res.elapsedMs).toBe(55);
    client.dispose();
  });
});
