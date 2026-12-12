import { createSphericalNoise } from '../math/sphericalNoise';
import type { WorldviewProfile } from '../worldview/types';
import type { RegionWorkGrid } from './types';

export interface RegionHydrologyResult {
  readonly drainageElev: Float32Array;
  readonly receiver: Int32Array;
  readonly topoOrder: Int32Array;
}

const DR = [-1, -1, -1, 0, 0, 1, 1, 1];
const DC = [-1, 0, 1, -1, 1, -1, 0, 1];
const DIST_MULT = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];

class FlatMinHeap {
  private keys: Float64Array;
  private vals: Int32Array;
  size = 0;

  constructor(capacity: number) {
    this.keys = new Float64Array(capacity + 16);
    this.vals = new Int32Array(capacity + 16);
  }

  push(key: number, val: number): void {
    let i = this.size++;
    if (i >= this.keys.length) {
      const nextK = new Float64Array(this.keys.length * 2);
      const nextV = new Int32Array(this.vals.length * 2);
      nextK.set(this.keys);
      nextV.set(this.vals);
      this.keys = nextK;
      this.vals = nextV;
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

  minKey(): number {
    return this.size > 0 ? this.keys[0] : Infinity;
  }

  pop(): number {
    const top = this.vals[0];
    const n = --this.size;
    if (n > 0) {
      const lastK = this.keys[n];
      const lastV = this.vals[n];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        if (l >= n) break;
        const r = l + 1;
        let s = l;
        if (r < n && this.keys[r] < this.keys[l]) s = r;
        if (lastK <= this.keys[s]) break;
        this.keys[i] = this.keys[s];
        this.vals[i] = this.vals[s];
        i = s;
      }
      this.keys[i] = lastK;
      this.vals[i] = lastV;
    }
    return top;
  }
}

export function computeRegionHydrology(
  work: RegionWorkGrid,
  _profile: WorldviewProfile,
  computeExtras = true,
): RegionHydrologyResult {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellSizeKm = work.cellSizeKm;
  const cellSizeM = Math.max(10, cellSizeKm * 1000);
  const cellAreaKm2 = cellSizeKm * cellSizeKm;

  const rawElev = new Float32Array(cellCount);
  const drainageElev = new Float32Array(cellCount);
  const visited = new Uint8Array(cellCount);
  const floodParent = new Int32Array(cellCount).fill(-1);
  const receiver = new Int32Array(cellCount).fill(-1);
  const fillDepth = new Float32Array(cellCount);
  const spillSurface = new Float32Array(cellCount);

  work.isLake.fill(0);
  work.waterSurfaceMeters.fill(0);

  const heap = new FlatMinHeap(cellCount);
  let seeded = 0;
  let lowestIdx = 0;
  let lowestElev = Infinity;

  for (let r = 0; r < N; r++) {
    const isEdgeRow = r === 0 || r === N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const e = work.bedrockMeters[idx] + work.sedimentMeters[idx];
      const safeE = Number.isFinite(e) ? e : 0;
      rawElev[idx] = safeE;
      if (safeE < lowestElev) {
        lowestElev = safeE;
        lowestIdx = idx;
      }
      const isPerimeter = isEdgeRow || c === 0 || c === N - 1;
      const isOcean = safeE <= 0;
      // Seed ocean cells and non-inlet perimeter cells as drainage outlets
      if (isOcean || (isPerimeter && work.inletMask[idx] === 0)) {
        visited[idx] = 1;
        drainageElev[idx] = safeE;
        spillSurface[idx] = isOcean ? 0 : safeE;
        work.waterSurfaceMeters[idx] = isOcean ? 0 : safeE;
        heap.push(safeE, idx);
        seeded++;
      }
    }
  }

  if (seeded === 0 && cellCount > 0) {
    visited[lowestIdx] = 1;
    drainageElev[lowestIdx] = lowestElev;
    spillSurface[lowestIdx] = lowestElev;
    work.waterSurfaceMeters[lowestIdx] = lowestElev;
    heap.push(lowestElev, lowestIdx);
  }

  const EPS = 0.025; // Base strict increment safely representable in Float32
  // Coherent 3D spherical meander resistance field breaks square Chebyshev rings in flat depressions
  // into curved Euclidean meandering drainage paths without sacrificing strict downhill topology.
  const meanderNoise = createSphericalNoise(`${work.seed}:l1-flat-meander`);
  const fMeander = 260 * Math.max(0.25, work.radiusKm / 6371);
  const { nx, ny, nz } = work;

  while (heap.size > 0) {
    const u = heap.pop();
    const elevU = drainageElev[u];
    const spillU = spillSurface[u];
    const ur = (u / N) | 0;
    const uc = u - ur * N;

    for (let d = 0; d < 8; d++) {
      const vr = ur + DR[d];
      const vc = uc + DC[d];
      if (vr < 0 || vr >= N || vc < 0 || vc >= N) continue;
      const v = vr * N + vc;
      if (visited[v] === 1) continue;
      visited[v] = 1;
      floodParent[v] = u;

      const rv = rawElev[v];
      if (rv <= elevU) {
        // Weighted Euclidean + coherent meandering step via min-heap produces curved lowland rivers
        const mVal = 0.5 + 0.5 * meanderNoise.sample3D(nx[v] * fMeander, ny[v] * fMeander, nz[v] * fMeander);
        const stepInc = EPS * DIST_MULT[d] * (0.28 + 1.44 * mVal * mVal);
        const raised = elevU + stepInc;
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

  // Steepest-descent D8 receiver pointers (always strictly downhill in drainageElev)
  for (let r = 0; r < N; r++) {
    const isEdgeRow = r === 0 || r === N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const raw = rawElev[idx];
      work.waterSurfaceMeters[idx] = raw <= 0 ? 0 : raw;
      const isPerimeterExit = (isEdgeRow || c === 0 || c === N - 1) && work.inletMask[idx] === 0;
      if (raw <= 0 || isPerimeterExit) {
        receiver[idx] = -1;
        continue;
      }

      const elevI = drainageElev[idx];
      let bestRec = floodParent[idx];
      let bestSlope = -1;
      for (let d = 0; d < 8; d++) {
        const nr = r + DR[d];
        const nc = c + DC[d];
        if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
        const j = nr * N + nc;
        const elevJ = drainageElev[j];
        if (elevJ < elevI) {
          const slope = (elevI - elevJ) / DIST_MULT[d];
          if (slope > bestSlope) {
            bestSlope = slope;
            bestRec = j;
          }
        }
      }
      receiver[idx] = bestRec;
    }
  }

  // Detect large deep inland basins as endorheic lakes (skipped during intermediate erosion passes)
  if (computeExtras) {
    const minLakeAreaKm2 = 30;
    const minLakeCells = Math.max(16, Math.round(minLakeAreaKm2 / Math.max(0.05, cellAreaKm2)));
    const lakeDepthThreshM = 18;
    const seenComp = new Uint8Array(cellCount);
    const compQueue = new Int32Array(cellCount);

    for (let i = 0; i < cellCount; i++) {
      if (seenComp[i] === 1 || rawElev[i] <= 0 || fillDepth[i] < lakeDepthThreshM) continue;
      let head = 0;
      let tail = 0;
      seenComp[i] = 1;
      compQueue[tail++] = i;
      let precipSum = 0;
      let maxSpill = spillSurface[i];

      while (head < tail) {
        const u = compQueue[head++];
        precipSum += work.precipMmYr[u];
        if (spillSurface[u] > maxSpill) maxSpill = spillSurface[u];
        const ur = (u / N) | 0;
        const uc = u - ur * N;
        for (let d = 0; d < 8; d++) {
          const vr = ur + DR[d];
          const vc = uc + DC[d];
          if (vr < 0 || vr >= N || vc < 0 || vc >= N) continue;
          const v = vr * N + vc;
          if (seenComp[v] === 0 && rawElev[v] > 0 && fillDepth[v] >= lakeDepthThreshM) {
            seenComp[v] = 1;
            compQueue[tail++] = v;
          }
        }
      }

      const avgPrecip = tail > 0 ? precipSum / tail : 0;
      if (tail >= minLakeCells && avgPrecip >= 120) {
        for (let k = 0; k < tail; k++) {
          const cIdx = compQueue[k];
          work.isLake[cIdx] = 1;
          work.waterSurfaceMeters[cIdx] = maxSpill;
        }
      }
    }
  }

  // Exact O(V) Kahn topological sort directly over receiver[] (guarantees zero flow/sediment drops)
  const inDeg = new Uint8Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const rec = receiver[i];
    if (rec >= 0) inDeg[rec]++;
  }
  const topoOrder = new Int32Array(cellCount);
  let tHead = 0;
  let tTail = 0;
  for (let i = 0; i < cellCount; i++) {
    if (inDeg[i] === 0) topoOrder[tTail++] = i;
  }
  while (tHead < tTail) {
    const u = topoOrder[tHead++];
    const rec = receiver[u];
    if (rec >= 0) {
      inDeg[rec]--;
      if (inDeg[rec] === 0) topoOrder[tTail++] = rec;
    }
  }

  // Flow accumulation in exact Phase 1 physical units: (m/yr) * km^2 + inherited L0 boundaryInflow
  for (let i = 0; i < cellCount; i++) {
    if (rawElev[i] > 0) {
      work.flowAccum[i] = (Math.max(0, work.precipMmYr[i]) / 1000) * cellAreaKm2 + work.boundaryInflow[i];
    } else {
      work.flowAccum[i] = 0;
    }
  }

  for (let k = 0; k < tTail; k++) {
    const u = topoOrder[k];
    const rec = receiver[u];
    if (rec >= 0) {
      work.flowAccum[rec] += work.flowAccum[u];
    }
  }

  // Physical slopeRad (central finite differences) & soilMoisture (0..1)
  if (!computeExtras) {
    return { drainageElev, receiver, topoOrder };
  }
  const inv2d = 1 / (2 * cellSizeM);
  for (let r = 0; r < N; r++) {
    const rUp = r > 0 ? r - 1 : 0;
    const rDn = r < N - 1 ? r + 1 : N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const cLt = c > 0 ? c - 1 : 0;
      const cRt = c < N - 1 ? c + 1 : N - 1;

      const dzdx = (rawElev[rowOff + cRt] - rawElev[rowOff + cLt]) * inv2d;
      const dzdy = (rawElev[rDn * N + c] - rawElev[rUp * N + c]) * inv2d;
      const grad = Math.hypot(dzdx, dzdy);
      const slope = Math.atan(grad);
      work.slopeRad[idx] = slope;

      if (rawElev[idx] <= 0 || work.isLake[idx] === 1) {
        work.soilMoisture[idx] = 1.0;
      } else {
        const precipTerm = Math.min(1, work.precipMmYr[idx] / 2100);
        const flowTerm = Math.min(1, Math.log10(1 + work.flowAccum[idx]) / 4.8);
        const flatBonus = Math.max(0, 1 - slope / 0.14) * 0.18;
        const nearWater =
          rawElev[rUp * N + c] <= 0 ||
          rawElev[rDn * N + c] <= 0 ||
          rawElev[rowOff + cLt] <= 0 ||
          rawElev[rowOff + cRt] <= 0 ||
          work.isLake[rUp * N + c] === 1 ||
          work.isLake[rDn * N + c] === 1 ||
          work.isLake[rowOff + cLt] === 1 ||
          work.isLake[rowOff + cRt] === 1;
        const waterBonus = nearWater ? 0.12 : 0;
        const moist =
          precipTerm * 0.56 +
          flowTerm * 0.36 +
          flatBonus * Math.min(1, flowTerm + precipTerm) +
          waterBonus;
        work.soilMoisture[idx] = Math.max(0, Math.min(1, moist));
      }
    }
  }

  return { drainageElev, receiver, topoOrder };
}
