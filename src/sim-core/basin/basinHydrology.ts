import { createSphericalNoise } from '../math/sphericalNoise';
import type { WorldviewProfile } from '../worldview/types';
import type { BasinWorkGrid } from './types';

export interface BasinHydrologyResult {
  readonly drainageElev: Float32Array;
  readonly receiver: Int32Array;
  readonly topoOrder: Int32Array;
  readonly topoCount: number;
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

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function recomputeSlopeAndMoisture(work: BasinWorkGrid): void {
  const N = work.paddedSize;
  const cellSizeM = Math.max(5, work.cellSizeKm * 1000);
  const inv2d = 1 / (2 * cellSizeM);

  for (let r = 0; r < N; r++) {
    const rUp = r > 0 ? r - 1 : 0;
    const rDn = r < N - 1 ? r + 1 : N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const cLt = c > 0 ? c - 1 : 0;
      const cRt = c < N - 1 ? c + 1 : N - 1;

      const eLt = work.bedrockMeters[rowOff + cLt] + work.sedimentMeters[rowOff + cLt];
      const eRt = work.bedrockMeters[rowOff + cRt] + work.sedimentMeters[rowOff + cRt];
      const eUp = work.bedrockMeters[rUp * N + c] + work.sedimentMeters[rUp * N + c];
      const eDn = work.bedrockMeters[rDn * N + c] + work.sedimentMeters[rDn * N + c];
      const eC = work.bedrockMeters[idx] + work.sedimentMeters[idx];

      const dzdx = (eRt - eLt) * inv2d;
      const dzdy = (eDn - eUp) * inv2d;
      const slope = Math.atan(Math.hypot(dzdx, dzdy));
      work.slopeRad[idx] = slope;

      if (eC <= 0 || work.isLake[idx] === 1 || work.waterDepthMeters[idx] > 0.05) {
        work.soilMoisture[idx] = 1.0;
      } else {
        const precipTerm = Math.min(1, work.precipMmYr[idx] / 2100);
        const flowTerm = Math.min(1, Math.log10(1 + work.flowAccum[idx]) / 4.4);
        const flatBonus = Math.max(0, 1 - slope / 0.25) * 0.16;
        const nearWater =
          eUp <= 0 ||
          eDn <= 0 ||
          eLt <= 0 ||
          eRt <= 0 ||
          work.waterDepthMeters[rUp * N + c] > 0.05 ||
          work.waterDepthMeters[rDn * N + c] > 0.05 ||
          work.waterDepthMeters[rowOff + cLt] > 0.05 ||
          work.waterDepthMeters[rowOff + cRt] > 0.05;
        const waterBonus = nearWater ? 0.18 : 0;
        const moist =
          precipTerm * 0.54 +
          flowTerm * 0.34 +
          flatBonus * Math.min(1, flowTerm + precipTerm) +
          waterBonus;
        work.soilMoisture[idx] = clamp(moist, 0, 1);
      }
    }
  }
}

export function computeBasinHydrology(
  work: BasinWorkGrid,
  _profile: WorldviewProfile,
  computeExtras = true,
): BasinHydrologyResult {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellSizeKm = work.cellSizeKm;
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
  work.waterDepthMeters.fill(0);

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
      if (isOcean || (isPerimeter && work.inletMask[idx] === 0)) {
        visited[idx] = 1;
        drainageElev[idx] = safeE;
        spillSurface[idx] = isOcean ? 0 : safeE;
        work.waterSurfaceMeters[idx] = isOcean ? 0 : safeE;
        work.waterDepthMeters[idx] = isOcean ? -safeE : 0;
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

  // Weighted Euclidean + coherent 3D spherical meander Priority-Flood (zero square Chebyshev rings)
  const EPS = 0.025;
  const meanderNoise = createSphericalNoise(`${work.seed}:l2-flat-meander`);
  const fMeander = 1650 * Math.max(0.25, work.radiusKm / 6371);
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

  // Steepest-descent D8 receiver pointers (strictly downhill in drainageElev)
  for (let r = 0; r < N; r++) {
    const isEdgeRow = r === 0 || r === N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const raw = rawElev[idx];
      if (raw <= 0) {
        work.waterSurfaceMeters[idx] = 0;
        work.waterDepthMeters[idx] = -raw;
        receiver[idx] = -1;
        continue;
      }
      work.waterSurfaceMeters[idx] = raw;
      work.waterDepthMeters[idx] = 0;

      const isPerimeterExit = (isEdgeRow || c === 0 || c === N - 1) && work.inletMask[idx] === 0;
      if (isPerimeterExit) {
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

  // Endorheic inland lake detection (L2 basin scale)
  if (computeExtras) {
    const minLakeAreaKm2 = 0.25;
    const minLakeCells = Math.max(12, Math.round(minLakeAreaKm2 / Math.max(0.0005, cellAreaKm2)));
    const lakeDepthThreshM = 6;
    const seenComp = new Uint8Array(cellCount);
    const compQueue = new Int32Array(cellCount);

    for (let i = 0; i < cellCount; i++) {
      if (seenComp[i] === 1 || rawElev[i] <= 0 || fillDepth[i] < lakeDepthThreshM) continue;
      let head = 0;
      let tail = 0;
      seenComp[i] = 1;
      compQueue[tail++] = i;
      let precipSum = 0;
      let minSpill = spillSurface[i];

      while (head < tail) {
        const u = compQueue[head++];
        precipSum += work.precipMmYr[u];
        if (spillSurface[u] < minSpill) minSpill = spillSurface[u];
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
      if (tail >= minLakeCells && avgPrecip >= 280) {
        for (let k = 0; k < tail; k++) {
          const cIdx = compQueue[k];
          if (rawElev[cIdx] < minSpill - 0.05) {
            work.isLake[cIdx] = 1;
            work.waterSurfaceMeters[cIdx] = minSpill;
            work.waterDepthMeters[cIdx] = minSpill - rawElev[cIdx];
          }
        }
      }
    }
  }

  // Exact O(V) Kahn topological sort directly over receiver[] (strict zero-drop flow conservation)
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

  // Exact physical units across L0/L1/L2: (m/yr) * km^2 + inherited L1 boundaryInflow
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

  if (computeExtras) {
    recomputeSlopeAndMoisture(work);
  }

  return { drainageElev, receiver, topoOrder, topoCount: tTail };
}

/**
 * Hydraulic-geometry real-width river channel & floodplain sculpting.
 * Converts D8 discharge flowAccum [(m/yr)*km^2] -> Q [m^3/s] = flowAccum / 31.5576,
 * computes physical river width W = clamp(8 * Q^0.45, 15, 1600) m and depth D = clamp(0.45 * Q^0.35, 0.5, 28) m,
 * carves smooth U-shaped multi-cell channels & deposits alluvial overbank floodplains,
 * and populates waterDepthMeters / waterSurfaceMeters without violating Kahn flowAccum or non-negativity.
 */
export function applyRealWidthRiverChannels(
  work: BasinWorkGrid,
  hydro: BasinHydrologyResult,
): void {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellSizeM = Math.max(5, work.cellSizeKm * 1000);

  const rawElev = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    rawElev[i] = work.bedrockMeters[i] + work.sedimentMeters[i];
  }

  // Compute monotonically non-increasing reference water surface along each D8 river reach.
  // Critical #2 fix: initialize lakes from their spill waterSurfaceMeters (never submerged lakebed rawElev!)
  // and iterate only valid topoOrder entries (0..hydro.topoCount).
  const riverRefSurf = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    riverRefSurf[i] =
      work.isLake[i] === 1
        ? Math.max(0.2, work.waterSurfaceMeters[i])
        : Math.max(0.2, rawElev[i]);
  }
  const { topoOrder, topoCount, receiver } = hydro;
  for (let k = 0; k < topoCount; k++) {
    const u = topoOrder[k];
    const rec = receiver[u];
    if (rec >= 0 && rawElev[u] > 0 && rawElev[rec] > 0) {
      // Do not propagate submerged depression bottoms below the downstream rim unless u is already a true river/lake surface
      const uSurf = work.isLake[u] === 1 ? Math.max(riverRefSurf[u], work.waterSurfaceMeters[u]) : riverRefSurf[u];
      if (work.isLake[rec] === 0 && riverRefSurf[rec] > uSurf) {
        riverRefSurf[rec] = Math.max(uSurf, rawElev[rec] - 12);
      }
    }
  }

  const bestDepth = new Float32Array(cellCount);
  const surfSum = new Float32Array(cellCount);
  const surfW = new Float32Array(cellCount);
  const dirXSum = new Float32Array(cellCount);
  const dirZSum = new Float32Array(cellCount);
  const bestFallDrop = new Float32Array(cellCount);
  const isCenterline = new Uint8Array(cellCount);
  const fpWeight = new Float32Array(cellCount);
  const fpTargetElev = new Float32Array(cellCount);

  work.flowDirX.fill(0);
  work.flowDirZ.fill(0);
  work.waterfallDropMeters.fill(0);

  // Threshold: flowAccum >= 180 ((m/yr)*km^2) ~ 5.7 m^3/s (stream width ~ 17.5 m)
  const FLOW_THRESH = 180;

  for (let r = 0; r < N; r++) {
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const flow = work.flowAccum[idx];
      if (flow < FLOW_THRESH || rawElev[idx] <= 0 || work.isLake[idx] === 1) continue;

      const qM3s = flow / 31.5576;
      const widthM = clamp(8.0 * Math.pow(qM3s, 0.45), 15, 1600);
      const depthM = clamp(0.45 * Math.pow(qM3s, 0.35), 0.5, 28);
      const halfWidthM = widthM * 0.5;
      const refSurf = Math.max(0.25, riverRefSurf[idx]);
      isCenterline[idx] = 1;

      // Physical downstream flow direction & knickpoint waterfall detection
      const rec = receiver[idx];
      let dirX = 0;
      let dirZ = 0;
      let fallDropM = 0;
      if (rec >= 0) {
        const rr = (rec / N) | 0;
        const rc = rec - rr * N;
        const ddx = rc - c;
        const ddz = rr - r;
        const dLen = Math.hypot(ddx, ddz) || 1;
        dirX = ddx / dLen;
        dirZ = ddz / dLen;
        const recSurf = rawElev[rec] <= 0 ? 0 : riverRefSurf[rec];
        const dropM = Math.max(0, refSurf - recSurf);
        const distM = dLen * cellSizeM;
        const slope = dropM / distM;
        // Steep gorge cataract, hard-rock caprock knickpoint, or sea-cliff waterfall
        const isSeaCliff = rawElev[rec] <= 0 && refSurf >= 8.0;
        const isHardCaprock = work.hardness[idx] >= 0.52 && work.hardness[rec] < work.hardness[idx] - 0.06;
        if (isSeaCliff || (dropM >= 12 && slope >= (isHardCaprock ? 0.16 : 0.22))) {
          fallDropM = dropM;
        }
      }

      // Small stream narrower than 0.7 cells still marks its own centerline channel
      const rChan = widthM >= cellSizeM * 0.7 ? Math.min(16, Math.ceil(halfWidthM / cellSizeM)) : 0;
      const fpRadiusM = halfWidthM * 1.9;
      const rFP = rChan > 0 ? Math.min(22, Math.ceil(fpRadiusM / cellSizeM)) : 0;

      const rMin = Math.max(0, r - rFP);
      const rMax = Math.min(N - 1, r + rFP);
      const cMin = Math.max(0, c - rFP);
      const cMax = Math.min(N - 1, c + rFP);

      // Important #4 fix: tighten lateral bank gate so sheer canyon walls aren't notched into wetted ledges
      const maxBankAboveSurf = Math.min(22, depthM * 1.35 + 8);

      for (let nr = rMin; nr <= rMax; nr++) {
        const nRowOff = nr * N;
        const dy = (nr - r) * cellSizeM;
        for (let nc = cMin; nc <= cMax; nc++) {
          const j = nRowOff + nc;
          if (rawElev[j] <= 0 || work.isLake[j] === 1) continue;
          const dx = (nc - c) * cellSizeM;
          const distM = Math.hypot(dx, dy);

          if (j === idx || (rChan > 0 && distM <= halfWidthM)) {
            if (j !== idx && (rawElev[j] > refSurf + maxBankAboveSurf || rawElev[j] < refSurf - maxBankAboveSurf)) continue;
            const u = halfWidthM > 0 ? Math.min(1, distM / halfWidthM) : 0;
            // Smooth parabolic U-shaped channel cross-section with distance-weighted continuous water surface
            const localDepth = depthM * Math.max(0.24, 1 - 0.78 * u * u);
            const w = Math.max(0.05, (1 - u * u) * (1 - u * u)) * (0.5 + depthM * 0.2);
            surfSum[j] += refSurf * w;
            surfW[j] += w;
            dirXSum[j] += dirX * w;
            dirZSum[j] += dirZ * w;
            if (localDepth > bestDepth[j]) {
              bestDepth[j] = localDepth;
            }
            if (fallDropM > 0 && distM <= Math.max(cellSizeM, halfWidthM * 0.65) && fallDropM > bestFallDrop[j]) {
              bestFallDrop[j] = fallDropM;
            }
          } else if (rFP > 0 && distM <= fpRadiusM) {
            // Gentle alluvial floodplain overbank zone
            if (rawElev[j] > refSurf - 2 && rawElev[j] < refSurf + 14) {
              const t = 1 - (distM - halfWidthM) / Math.max(1, fpRadiusM - halfWidthM);
              const w = t * t * 0.45;
              fpWeight[j] += w;
              fpTargetElev[j] += (refSurf + 1.4) * w;
            }
          }
        }
      }
    }
  }

  // Apply channel carving & alluvial floodplain deposition
  for (let i = 0; i < cellCount; i++) {
    const raw = rawElev[i];
    if (raw <= 0) {
      work.waterSurfaceMeters[i] = 0;
      work.waterDepthMeters[i] = Math.max(0, -raw);
      continue;
    }
    if (work.isLake[i] === 1) {
      const surf = Math.max(raw, work.waterSurfaceMeters[i]);
      work.waterSurfaceMeters[i] = surf;
      work.waterDepthMeters[i] = Math.max(0, surf - raw);
      continue;
    }

    const dChan = bestDepth[i];
    if (dChan > 0 && surfW[i] > 0) {
      const surf = Math.min(surfSum[i] / surfW[i], raw + Math.min(18, dChan * 1.2 + 2.5));
      const dx = dirXSum[i] / surfW[i];
      const dz = dirZSum[i] / surfW[i];
      const dLen = Math.hypot(dx, dz);
      const ndx = dLen > 0.05 ? dx / dLen : 0;
      const ndz = dLen > 0.05 ? dz / dLen : 0;
      // Critical #1 fix: enforce strictly positive sea-level floor for inland riverbeds so they are
      // never misclassified as Ocean (elev <= 0) or create fake inland CoastalBeaches.
      const minInlandBed = raw > 0.5 ? 0.15 : 0.03;
      const targetBed = Math.max(minInlandBed, surf - dChan, raw - Math.min(28, dChan * 1.5 + 10));
      const carve = raw - targetBed;
      if (carve > 0) {
        const sedRemove = Math.min(work.sedimentMeters[i], carve);
        work.sedimentMeters[i] -= sedRemove;
        const bedRemove = carve - sedRemove;
        if (bedRemove > 0) {
          work.bedrockMeters[i] -= bedRemove;
        }
      }
      if (work.sedimentMeters[i] < 0) work.sedimentMeters[i] = 0;
      const finalElev = work.bedrockMeters[i] + work.sedimentMeters[i];

      // Important #4 fix: lateral wall cells that remain above river surface stay dry instead of
      // receiving perched 0.35m water sheets; centerline river cells always carry flowing water.
      if (isCenterline[i] === 1) {
        const finalSurf = Math.max(finalElev + Math.min(dChan, 0.45), surf);
        work.waterSurfaceMeters[i] = finalSurf;
        work.waterDepthMeters[i] = Math.max(0, finalSurf - finalElev);
        work.flowDirX[i] = ndx;
        work.flowDirZ[i] = ndz;
        work.waterfallDropMeters[i] = bestFallDrop[i];
      } else if (surf > finalElev + 0.05) {
        work.waterSurfaceMeters[i] = surf;
        work.waterDepthMeters[i] = surf - finalElev;
        work.flowDirX[i] = ndx;
        work.flowDirZ[i] = ndz;
        work.waterfallDropMeters[i] = bestFallDrop[i];
      } else {
        work.waterSurfaceMeters[i] = finalElev;
        work.waterDepthMeters[i] = 0;
      }
    } else if (fpWeight[i] > 0) {
      // Gentle alluvial floodplain smoothing & silt deposit (strictly non-negative sediment & > 0m land floor)
      const target = fpTargetElev[i] / fpWeight[i];
      const blend = Math.min(0.45, fpWeight[i]);
      const diff = target - raw;
      if (diff > 0) {
        work.sedimentMeters[i] += Math.min(4.5, diff * blend);
      } else {
        const minLand = raw > 0.5 ? 0.2 : 0.04;
        const trim = Math.min(3.5, -diff * blend * 0.5, Math.max(0, raw - minLand));
        const sedRem = Math.min(work.sedimentMeters[i], trim);
        work.sedimentMeters[i] -= sedRem;
        work.bedrockMeters[i] -= trim - sedRem;
      }
      if (work.sedimentMeters[i] < 0) work.sedimentMeters[i] = 0;
      const newElev = work.bedrockMeters[i] + work.sedimentMeters[i];
      work.waterSurfaceMeters[i] = newElev <= 0 ? 0 : newElev;
      work.waterDepthMeters[i] = newElev <= 0 ? -newElev : 0;
    }
  }

  // Update physical slopeRad and soilMoisture to reflect carved riverbanks & floodplains
  recomputeSlopeAndMoisture(work);
}
