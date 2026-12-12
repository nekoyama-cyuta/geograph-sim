import type { GeodesicGrid, PlanetGridState } from '../../worldview/types';

export interface PriorityFloodResult {
  readonly drainageElev: Float32Array;
  readonly receiver: Int32Array;
  readonly topoOrder: Int32Array;
}

class MinHeap {
  private keys: Float64Array;
  private vals: Int32Array;
  size = 0;

  constructor(capacity: number) {
    this.keys = new Float64Array(capacity + 4);
    this.vals = new Int32Array(capacity + 4);
  }

  push(key: number, val: number): void {
    let i = this.size++;
    if (i >= this.keys.length) {
      const nextKeys = new Float64Array(this.keys.length * 2);
      const nextVals = new Int32Array(this.vals.length * 2);
      nextKeys.set(this.keys);
      nextVals.set(this.vals);
      this.keys = nextKeys;
      this.vals = nextVals;
    }
    this.keys[i] = key;
    this.vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      const tk = this.keys[p];
      const tv = this.vals[p];
      this.keys[p] = this.keys[i];
      this.vals[p] = this.vals[i];
      this.keys[i] = tk;
      this.vals[i] = tv;
      i = p;
    }
  }

  pop(): number {
    const top = this.vals[0];
    this.size--;
    if (this.size > 0) {
      this.keys[0] = this.keys[this.size];
      this.vals[0] = this.vals[this.size];
      let i = 0;
      const n = this.size;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && this.keys[l] < this.keys[smallest]) smallest = l;
        if (r < n && this.keys[r] < this.keys[smallest]) smallest = r;
        if (smallest === i) break;
        const tk = this.keys[i];
        const tv = this.vals[i];
        this.keys[i] = this.keys[smallest];
        this.vals[i] = this.vals[smallest];
        this.keys[smallest] = tk;
        this.vals[smallest] = tv;
        i = smallest;
      }
    }
    return top;
  }
}

export function runPriorityFlood(
  grid: GeodesicGrid,
  state: PlanetGridState,
  minLakeCells?: number,
): PriorityFloodResult {
  const { cellCount, neighborOffsets, neighborIndices, edgeLengthsKm } = grid;
  const rawElev = new Float32Array(cellCount);
  const drainageElev = new Float32Array(cellCount);
  const visited = new Uint8Array(cellCount);
  const floodParent = new Int32Array(cellCount).fill(-1);
  const receiver = new Int32Array(cellCount).fill(-1);
  const fillDepth = new Float32Array(cellCount);
  const spillSurface = new Float32Array(cellCount);

  state.isLake.fill(0);
  state.waterSurfaceMeters.fill(0);

  const heap = new MinHeap(cellCount);
  let seededOcean = 0;
  let lowestCell = 0;
  let lowestElev = Infinity;

  for (let i = 0; i < cellCount; i++) {
    const e = state.bedrockMeters[i] + state.sedimentMeters[i];
    const safeE = Number.isFinite(e) ? e : 0;
    rawElev[i] = safeE;
    if (safeE < lowestElev) {
      lowestElev = safeE;
      lowestCell = i;
    }
    if (safeE <= 0) {
      visited[i] = 1;
      drainageElev[i] = safeE;
      spillSurface[i] = 0;
      state.waterSurfaceMeters[i] = 0;
      heap.push(safeE, i);
      seededOcean++;
    }
  }

  // Fallback for all-land planets (Review Focus #1): seed global minimum cell as drainage sink
  if (seededOcean === 0 && cellCount > 0) {
    visited[lowestCell] = 1;
    drainageElev[lowestCell] = lowestElev;
    spillSurface[lowestCell] = lowestElev;
    state.waterSurfaceMeters[lowestCell] = lowestElev;
    heap.push(lowestElev, lowestCell);
  }

  const EPS = 0.02; // 2 cm strict increment, safely representable in Float32 even at 9,000 m
  const popOrder = new Int32Array(cellCount);
  let popCount = 0;

  while (heap.size > 0) {
    const u = heap.pop();
    popOrder[popCount++] = u;
    const elevU = drainageElev[u];
    const spillU = spillSurface[u];

    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighborIndices[e];
      if (visited[v] === 1) continue;
      visited[v] = 1;
      floodParent[v] = u;

      const rv = rawElev[v];
      if (rv <= elevU) {
        const raised = elevU + EPS;
        drainageElev[v] = raised;
        fillDepth[v] = Math.max(0, spillU - rv);
        spillSurface[v] = spillU;
        heap.push(raised, v);
      } else {
        drainageElev[v] = rv;
        fillDepth[v] = 0;
        spillSurface[v] = rv;
        heap.push(rv, v);
      }
    }
  }

  // Build strict steepest-descent receiver pointers for every land cell
  for (let i = 0; i < cellCount; i++) {
    if (rawElev[i] <= 0) {
      receiver[i] = -1;
      continue;
    }
    const elevI = drainageElev[i];
    let bestReceiver = floodParent[i];
    let bestSlope = -1;

    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    for (let e = start; e < end; e++) {
      const j = neighborIndices[e];
      const elevJ = drainageElev[j];
      if (elevJ < elevI) {
        const slope = (elevI - elevJ) / Math.max(0.1, edgeLengthsKm[e]);
        if (slope > bestSlope) {
          bestSlope = slope;
          bestReceiver = j;
        }
      }
    }
    receiver[i] = bestReceiver;
    state.waterSurfaceMeters[i] = rawElev[i];
  }

  // Identify large deep endorheic depressions as inland lakes
  const lakeThresholdCells = minLakeCells ?? Math.max(5, Math.round(cellCount / 4500));
  const lakeDepthThresholdM = 35;
  const seenComp = new Uint8Array(cellCount);
  const compQueue = new Int32Array(cellCount);

  for (let i = 0; i < cellCount; i++) {
    if (seenComp[i] === 1 || rawElev[i] <= 0 || fillDepth[i] < lakeDepthThresholdM) continue;

    let head = 0;
    let tail = 0;
    seenComp[i] = 1;
    compQueue[tail++] = i;
    let precipSum = 0;
    let maxSpill = spillSurface[i];

    while (head < tail) {
      const u = compQueue[head++];
      precipSum += state.precipMmYr[u];
      if (spillSurface[u] > maxSpill) maxSpill = spillSurface[u];
      const start = neighborOffsets[u];
      const end = neighborOffsets[u + 1];
      for (let e = start; e < end; e++) {
        const v = neighborIndices[e];
        if (seenComp[v] === 0 && rawElev[v] > 0 && fillDepth[v] >= lakeDepthThresholdM) {
          seenComp[v] = 1;
          compQueue[tail++] = v;
        }
      }
    }

    const avgPrecip = tail > 0 ? precipSum / tail : 0;
    if (tail >= lakeThresholdCells && avgPrecip >= 120) {
      for (let k = 0; k < tail; k++) {
        const c = compQueue[k];
        state.isLake[c] = 1;
        state.waterSurfaceMeters[c] = maxSpill;
      }
    }
  }

  // Reverse pop order gives descending drainageElev topological order (upstream -> downstream)
  const topoOrder = new Int32Array(popCount);
  for (let i = 0; i < popCount; i++) {
    topoOrder[i] = popOrder[popCount - 1 - i];
  }

  return { drainageElev, receiver, topoOrder };
}
