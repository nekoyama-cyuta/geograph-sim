import { describe, it, expect, afterEach } from 'vitest';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { createEmptyRegionState, type RegionRequest } from '../src/sim-core/region/types';
import { createEmptyBasinState, type BasinRequest } from '../src/sim-core/basin/types';
import { createEmptyFieldState, type FieldRequest } from '../src/sim-core/field/types';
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

  it('supports runRegion with requestId gating and cancels stale region jobs cleanly (Review Focus #5)', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    const client = createSimWorkerClient();
    const planet = createEmptyPlanetState(16);
    const req: RegionRequest = {
      centerCellIndex: 0,
      centerLat: 0,
      centerLon: 0,
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'r-1',
    };

    const p1 = client.runRegion({
      planet,
      planetSubdivisionLevel: 4,
      worldviewId: 'standard-fantasy',
      regionRequest: req,
    });
    const w1 = MockWorker.instances[0];
    const p2 = client.runRegion({
      planet,
      planetSubdivisionLevel: 4,
      worldviewId: 'standard-fantasy',
      regionRequest: { ...req, resolution: 128 },
    });
    const w2 = MockWorker.instances[1];
    expect(w1.terminated).toBe(true);
    await expect(p1).rejects.toThrow(/cancelled/i);

    const regState = createEmptyRegionState({ ...req, resolution: 128 });
    w2.emitMessage({ type: 'regionComplete', requestId: 2, state: regState, elapsedMs: 123 });
    const res = await p2;
    expect(res.state.width).toBe(128);
    expect(res.elapsedMs).toBe(123);
    client.dispose();
  });

  it('keeps warm idle worker alive on idle cancel() and respawns a fresh worker after onerror', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    const client = createSimWorkerClient();

    const p1 = client.run({
      params: { seed: 's1', subdivisionLevel: 4 },
      worldviewId: 'standard-fantasy',
    });
    const w1 = MockWorker.instances[0];
    w1.emitMessage({ type: 'complete', requestId: 1, state: createEmptyPlanetState(16), elapsedMs: 10 });
    await p1;

    // Idle cancel() must NOT terminate the warm worker
    client.cancel();
    expect(w1.terminated).toBe(false);

    // Trigger onerror on next run -> must reject AND clear broken worker so next run spawns w2
    const p2 = client.run({
      params: { seed: 's2', subdivisionLevel: 4 },
      worldviewId: 'standard-fantasy',
    });
    w1.emitError('');
    await expect(p2).rejects.toThrow(/Worker/i);
    expect(w1.terminated).toBe(true);

    const p3 = client.run({
      params: { seed: 's3', subdivisionLevel: 4 },
      worldviewId: 'standard-fantasy',
    });
    expect(MockWorker.instances.length).toBe(2);
    const w2 = MockWorker.instances[1];
    w2.emitMessage({ type: 'complete', requestId: 3, state: createEmptyPlanetState(32), elapsedMs: 15 });
    const res3 = await p3;
    expect(res3.state.cellCount).toBe(32);
    client.dispose();
  });

  it('supports runBasin with requestId gating and cancels stale basin jobs cleanly', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    const client = createSimWorkerClient();
    const regReq: RegionRequest = {
      centerCellIndex: 0,
      centerLat: 0.3,
      centerLon: 0.4,
      spanKm: 512,
      resolution: 64,
      haloCells: 8,
      seed: 'b-1',
    };
    const region = createEmptyRegionState(regReq);
    const basinReq: BasinRequest = {
      centerCol: 32,
      centerRow: 32,
      spanKm: 32,
      resolution: 512,
      haloCells: 64,
      seed: 'b-1',
    };

    const p1 = client.runBasin({
      region,
      worldviewId: 'standard-fantasy',
      basinRequest: basinReq,
    });
    const w1 = MockWorker.instances[0];
    const p2 = client.runBasin({
      region,
      worldviewId: 'standard-fantasy',
      basinRequest: { ...basinReq, resolution: 1024 },
    });
    const w2 = MockWorker.instances[1];
    expect(w1.terminated).toBe(true);
    await expect(p1).rejects.toThrow(/cancelled/i);

    const staleBasin = createEmptyBasinState(basinReq, 0.3, 0.4);
    w2.emitMessage({ type: 'basinComplete', requestId: 1, state: staleBasin, elapsedMs: 50 });

    const goodBasin = createEmptyBasinState({ ...basinReq, resolution: 1024 }, 0.3, 0.4);
    w2.emitMessage({ type: 'basinComplete', requestId: 2, state: goodBasin, elapsedMs: 321 });

    const res = await p2;
    expect(res.state.width).toBe(1024);
    expect(res.elapsedMs).toBe(321);
    client.dispose();
  });

  it('supports runField with requestId gating and cancels stale field jobs cleanly', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    const client = createSimWorkerClient();
    const basinReq: BasinRequest = {
      centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 'f-1',
    };
    const basin = createEmptyBasinState(basinReq, 0.3, 0.4);
    const fieldReq: FieldRequest = {
      centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 512, haloCells: 64, seed: 'f-1',
    };

    const p1 = client.runField({
      basin,
      worldviewId: 'standard-fantasy',
      fieldRequest: fieldReq,
    });
    const w1 = MockWorker.instances[0];
    const p2 = client.runField({
      basin,
      worldviewId: 'standard-fantasy',
      fieldRequest: { ...fieldReq, resolution: 1024 },
    });
    const w2 = MockWorker.instances[1];
    expect(w1.terminated).toBe(true);
    await expect(p1).rejects.toThrow(/cancelled/i);

    const goodField = createEmptyFieldState({ ...fieldReq, resolution: 1024 }, 0.3, 0.4);
    w2.emitMessage({ type: 'fieldComplete', requestId: 2, state: goodField, elapsedMs: 222 });
    const res = await p2;
    expect(res.state.width).toBe(1024);
    expect(res.elapsedMs).toBe(222);
    client.dispose();
  });

  it('supports runCloseup with requestId gating and cancels stale closeup jobs cleanly', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    const client = createSimWorkerClient();
    const fieldReq: FieldRequest = {
      centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 64, haloCells: 8, seed: 'c-1',
    };
    const field = createEmptyFieldState(fieldReq, 0.3, 0.4);
    const closeupReq: FieldRequest = {
      centerCol: 32, centerRow: 32, spanKm: 0.128, resolution: 512, haloCells: 64, seed: 'c-1',
    };

    const p1 = client.runCloseup({
      field,
      worldviewId: 'standard-fantasy',
      closeupRequest: closeupReq,
    });
    const w1 = MockWorker.instances[0];
    const p2 = client.runCloseup({
      field,
      worldviewId: 'standard-fantasy',
      closeupRequest: { ...closeupReq, resolution: 1024 },
    });
    const w2 = MockWorker.instances[1];
    expect(w1.terminated).toBe(true);
    await expect(p1).rejects.toThrow(/cancelled/i);

    const goodCloseup = createEmptyFieldState({ ...closeupReq, resolution: 1024 }, 0.3, 0.4);
    w2.emitMessage({ type: 'closeupComplete', requestId: 2, state: goodCloseup, elapsedMs: 199 });
    const res = await p2;
    expect(res.state.width).toBe(1024);
    expect(res.state.spanKm).toBeCloseTo(0.128, 6);
    expect(res.elapsedMs).toBe(199);
    client.dispose();
  });

  it('streams basinEpoch live preview frames and supports extendBasinTime & finalizeBasinEpoch with requestId gating', async () => {
    globalThis.Worker = MockWorker as unknown as typeof Worker;
    const client = createSimWorkerClient();
    const regReq: RegionRequest = {
      centerCol: 0, centerRow: 0, centerCellIndex: 0, centerLat: 0.3, centerLon: 0.4,
      spanKm: 512, resolution: 64, haloCells: 8, seed: 't-1',
    } as unknown as RegionRequest;
    const region = createEmptyRegionState(regReq);
    const basinReq: BasinRequest = {
      centerCol: 32, centerRow: 32, spanKm: 32, resolution: 64, haloCells: 8, seed: 't-1',
    };

    const receivedEpochs: number[] = [];
    const unsub = client.onBasinEpoch((frame) => receivedEpochs.push(frame.timeMyr));

    const pRun = client.runBasin({
      region,
      worldviewId: 'standard-fantasy',
      basinRequest: basinReq,
    });
    const w1 = MockWorker.instances[0];
    w1.emitMessage({
      type: 'basinEpoch',
      requestId: 1,
      frame: {
        timeMyr: 1.5,
        previewSize: 16,
        bedrockMeters: new Float32Array(256),
        sedimentMeters: new Float32Array(256),
        waterDepthMeters: new Float32Array(256),
        cumulativeErosionMeters: new Float32Array(256),
      },
    });
    // Stale requestId epoch must be ignored
    w1.emitMessage({
      type: 'basinEpoch',
      requestId: 99,
      frame: {
        timeMyr: 9.9,
        previewSize: 16,
        bedrockMeters: new Float32Array(256),
        sedimentMeters: new Float32Array(256),
        waterDepthMeters: new Float32Array(256),
        cumulativeErosionMeters: new Float32Array(256),
      },
    });
    const baseState = createEmptyBasinState(basinReq, 0.3, 0.4);
    baseState.timeMyr = 4.0;
    w1.emitMessage({ type: 'basinComplete', requestId: 1, state: baseState, elapsedMs: 120 });
    await pRun;
    expect(receivedEpochs).toEqual([1.5]);

    const pExt = client.extendBasinTime({
      checkpoint: {
        paddedSize: 80,
        haloCells: 8,
        timeMyr: 4.0,
        bedrockMeters: new Float32Array(6400),
        sedimentMeters: new Float32Array(6400),
        cumulativeUpliftMeters: new Float32Array(6400),
        cumulativeErosionMeters: new Float32Array(6400),
      },
      timeHistory: { previewSize: 16, frames: [] },
      region,
      worldviewId: 'standard-fantasy',
      basinRequest: basinReq,
      deltaMyr: 1.0,
      upliftActive: false,
    });
    const extState = createEmptyBasinState(basinReq, 0.3, 0.4);
    extState.timeMyr = 5.0;
    w1.emitMessage({ type: 'basinComplete', requestId: 2, state: extState, elapsedMs: 95 });
    const extRes = await pExt;
    expect(extRes.state.timeMyr).toBeCloseTo(5.0, 2);

    const pFin = client.finalizeBasinEpoch({
      basin: extState,
      region,
      worldviewId: 'standard-fantasy',
      basinRequest: basinReq,
      frameIndex: 0,
    });
    const finState = createEmptyBasinState(basinReq, 0.3, 0.4);
    finState.timeMyr = 1.5;
    w1.emitMessage({ type: 'basinComplete', requestId: 3, state: finState, elapsedMs: 55 });
    const finRes = await pFin;
    expect(finRes.state.timeMyr).toBeCloseTo(1.5, 2);

    unsub();
    client.dispose();
  });
});
