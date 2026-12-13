import { createRng } from '../math/prng';
import { createSphericalNoise } from '../math/sphericalNoise';
import type { WorldviewProfile } from '../worldview/types';
import type { FieldWorkGrid } from './types';

export interface FieldHydrologyResult {
  readonly drainageElev: Float32Array;
  readonly receiver: Int32Array;
  readonly topoOrder: Int32Array;
  readonly topoCount: number;
}

const DR = [-1, -1, -1, 0, 0, 1, 1, 1];
const DC = [-1, 0, 1, -1, 1, -1, 0, 1];
const DIST_MULT = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];

const BRUSH_DR = [-1, -1, -1, 0, 0, 0, 1, 1, 1];
const BRUSH_DC = [-1, 0, 1, -1, 0, 1, -1, 0, 1];
const BRUSH_W = [
  0.0625, 0.125, 0.0625,
  0.125,  0.25,  0.125,
  0.0625, 0.125, 0.0625,
];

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

function runFieldPriorityFloodAndFlow(
  work: FieldWorkGrid,
  detectLakes: boolean,
): FieldHydrologyResult {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellAreaKm2 = work.cellSizeKm * work.cellSizeKm;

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

  const cellSizeM = Math.max(0.05, work.cellSizeKm * 1000);
  const EPS = Math.min(0.006, cellSizeM * 0.003);
  const meanderNoise = createSphericalNoise(`${work.seed}:l3-flat-meander`);
  const fMeander = 28000 * Math.max(0.25, work.radiusKm / 6371);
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
        const stepInc = EPS * DIST_MULT[d] * (0.30 + 1.40 * mVal * mVal);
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

  // Pond / alpine tarn detection in humid L3 basins
  if (detectLakes) {
    const minLakeCells = Math.max(24, Math.round(0.002 / Math.max(1e-6, cellAreaKm2)));
    const lakeDepthThreshM = 1.8;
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
      if (tail >= minLakeCells && avgPrecip >= 300) {
        for (let k = 0; k < tail; k++) {
          const cIdx = compQueue[k];
          work.isLake[cIdx] = 1;
          work.waterSurfaceMeters[cIdx] = Math.max(rawElev[cIdx], minSpill);
          work.waterDepthMeters[cIdx] = Math.max(0, minSpill - rawElev[cIdx]);
        }
      }
    }

    // Preserve inherited L2 inland lakes (C2 fix): still water even when spill rim lies outside L3 box
    for (let i = 0; i < cellCount; i++) {
      if (work.inheritedIsLake[i] === 1 && rawElev[i] > 0) {
        const surf = Math.max(rawElev[i], work.inheritedWaterSurf[i]);
        if (surf > rawElev[i] + 0.05) {
          work.isLake[i] = 1;
          work.waterSurfaceMeters[i] = surf;
          work.waterDepthMeters[i] = surf - rawElev[i];
        }
      }
    }
  }

  // Exact O(V) Kahn topological sort directly over receiver[]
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

  return { drainageElev, receiver, topoOrder, topoCount: tTail };
}

export function applyFieldMicroErosion(
  work: FieldWorkGrid,
  profile: WorldviewProfile,
  seed: string,
  dropletCount: number,
): void {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellSizeM = Math.max(0.05, work.cellSizeKm * 1000);
  const { bedrockMeters, sedimentMeters, hardness, rockType, precipMmYr } = work;
  if (N < 6) return;

  // 1. Inlined strata-coupled micro-droplet rill & gully erosion
  const elev = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    elev[i] = bedrockMeters[i] + sedimentMeters[i];
  }

  if (dropletCount > 0) {
    const rng = createRng(`${seed}:l3-droplets:${N}`);
    const inertia = 0.20;
    const oneMinusInertia = 1 - inertia;
    const capacityFactor = 1.65;
    const minSlopeM = Math.min(0.035, cellSizeM * 0.018);
    const depositSpeed = 0.30;
    const erodeSpeed = 0.105 * Math.max(0.25, profile.erosion.streamPowerK / 0.018);
    const evaporateFactor = 1 - 0.025;
    // Longer droplet runs carve crisp downhill rills, chutes & micro-gullies
    const maxLifetime = Math.min(68, Math.max(30, Math.floor(N * 0.105)));
    const maxErodePerStep = Math.min(1.1, Math.max(0.12, cellSizeM * 0.55));
    const minCoord = 1.5;
    const spanCoord = N - 2.5 - minCoord;

    for (let d = 0; d < dropletCount; d++) {
      let px = minCoord + rng.nextFloat() * spanCoord;
      let py = minCoord + rng.nextFloat() * spanCoord;
      const startIdx = (py | 0) * N + (px | 0);
      if (elev[startIdx] <= 0.25) continue;

      const localRain = precipMmYr[startIdx];
      let water = 0.35 + 1.05 * (localRain < 1600 ? localRain / 1600 : 1);
      let dirX = 0;
      let dirY = 0;
      let speed = 1.0;
      let carriedSed = 0;

      for (let step = 0; step < maxLifetime; step++) {
        const col = px | 0;
        const row = py | 0;
        if (col < 1 || col >= N - 2 || row < 1 || row >= N - 2) break;

        const fx = px - col;
        const fy = py - row;
        const ifx = 1 - fx;
        const ify = 1 - fy;
        const i00 = row * N + col;
        const i10 = i00 + 1;
        const i01 = i00 + N;
        const i11 = i01 + 1;

        const h00 = elev[i00];
        const h10 = elev[i10];
        const h01 = elev[i01];
        const h11 = elev[i11];

        const gx = (h10 - h00) * ify + (h11 - h01) * fy;
        const gy = (h01 - h00) * ifx + (h11 - h10) * fx;
        const oldH = h00 * ifx * ify + h10 * fx * ify + h01 * ifx * fy + h11 * fx * fy;
        if (oldH <= 0.15) break;

        dirX = dirX * inertia - gx * oneMinusInertia;
        dirY = dirY * inertia - gy * oneMinusInertia;
        const lenSq = dirX * dirX + dirY * dirY;
        if (lenSq < 1e-10) {
          const ang = rng.nextFloat() * 6.283185307179586;
          dirX = Math.cos(ang);
          dirY = Math.sin(ang);
        } else {
          const invLen = 1 / Math.sqrt(lenSq);
          dirX *= invLen;
          dirY *= invLen;
        }

        const nx = px + dirX;
        const ny = py + dirY;
        if (nx < 1 || nx >= N - 2 || ny < 1 || ny >= N - 2) break;

        const nCol = nx | 0;
        const nRow = ny | 0;
        const nfx = nx - nCol;
        const nfy = ny - nRow;
        const ni00 = nRow * N + nCol;
        const newH =
          elev[ni00] * (1 - nfx) * (1 - nfy) +
          elev[ni00 + 1] * nfx * (1 - nfy) +
          elev[ni00 + N] * (1 - nfx) * nfy +
          elev[ni00 + N + 1] * nfx * nfy;

        if (newH <= 0.1) break;

        const deltaH = newH - oldH;
        const slopeVal = -deltaH > minSlopeM ? -deltaH : minSlopeM;
        const capacity = slopeVal * speed * water * capacityFactor;

        if (carriedSed > capacity || deltaH > 0) {
          const dep =
            deltaH > 0
              ? deltaH < carriedSed
                ? deltaH
                : carriedSed
              : (carriedSed - capacity) * depositSpeed;
          if (dep > 0) {
            carriedSed -= dep;
            if (carriedSed < 0) carriedSed = 0;
            const d00 = dep * ifx * ify;
            const d10 = dep * fx * ify;
            const d01 = dep * ifx * fy;
            const d11 = dep * fx * fy;
            sedimentMeters[i00] += d00; elev[i00] += d00;
            sedimentMeters[i10] += d10; elev[i10] += d10;
            sedimentMeters[i01] += d01; elev[i01] += d01;
            sedimentMeters[i11] += d11; elev[i11] += d11;
          }
        } else {
          const hRaw = hardness[i00] || 0.5;
          const hard = hRaw < 0.1 ? 0.1 : hRaw > 1.0 ? 1.0 : hRaw;
          const rockFactor = Math.pow(1.16 - hard, 1.6);
          let erodeAmt = (capacity - carriedSed) * erodeSpeed * rockFactor;
          const capH = -deltaH * 0.78;
          if (erodeAmt > capH) erodeAmt = capH;
          if (erodeAmt > maxErodePerStep) erodeAmt = maxErodePerStep;

          if (erodeAmt > 1e-4) {
            for (let b = 0; b < 9; b++) {
              const cIdx = (row + BRUSH_DR[b]) * N + (col + BRUSH_DC[b]);
              // Preserve >0.1m sea-level floor on low land cells
              const avail = elev[cIdx] - 0.12;
              if (avail <= 0) continue;
              const amt = erodeAmt * BRUSH_W[b] < avail ? erodeAmt * BRUSH_W[b] : avail;
              const sed = sedimentMeters[cIdx];
              if (sed >= amt) {
                sedimentMeters[cIdx] = sed - amt;
              } else {
                sedimentMeters[cIdx] = 0;
                bedrockMeters[cIdx] -= amt - sed;
              }
              elev[cIdx] -= amt;
            }
            carriedSed += erodeAmt;
          }
        }

        const accel = -deltaH * 0.6;
        const clampedAccel = accel < -8 ? -8 : accel > 20 ? 20 : accel;
        const sp2 = speed * speed + clampedAccel;
        speed = Math.sqrt(sp2 > 0.05 ? sp2 : 0.05);
        water *= evaporateFactor;
        if (water < 0.05) break;
        px = nx;
        py = ny;
      }
    }
  }

  // 1b. Coupled D8 Stream-Power ravine & spur dissection (carves 100-250m branching V-gullies
  //     and deposits flat valley-bottom alluvium, closing the smooth-ramp gap vs real mountains)
  const spK = Math.max(0.25, profile.erosion.streamPowerK / 0.018);
  if (spK > 0.05 && N >= 16) {
    const hydroPass = runFieldPriorityFloodAndFlow(work, false);
    const { topoOrder, topoCount, receiver } = hydroPass;
    const maxInciseM = Math.min(13.5, Math.max(0.6, work.spanKm * 13.5));
    const maxDepM = Math.min(2.4, Math.max(0.15, work.spanKm * 2.4));
    const spScale = 0.26 * spK * Math.min(1.0, Math.pow(work.spanKm, 0.65));
    const dBedSp = new Float32Array(cellCount);
    const dSedSp = new Float32Array(cellCount);

    for (let k = 0; k < topoCount; k++) {
      const u = topoOrder[k];
      const rec = receiver[u];
      if (rec < 0 || work.inheritedIsLake[u] === 1) continue;
      const hu = elev[u];
      const hr = elev[rec];
      if (hu <= 0.25 || hr <= 0.05) continue;

      const ur = (u / N) | 0;
      const uc = u - ur * N;
      const rr = (rec / N) | 0;
      const rc = rec - rr * N;
      const distM = ur !== rr && uc !== rc ? cellSizeM * Math.SQRT2 : cellSizeM;
      const drop = hu - hr;
      const slopeTan = drop / distM;
      const qEff = work.flowAccum[u] * 1e6; // effective discharge proxy (areaM2 * rainM)

      if (slopeTan > 0.065 && qEff > 18) {
        const hard = clamp(hardness[u] || 0.5, 0.1, 1.0);
        const erodibility = Math.pow(1.18 - hard, 1.35);
        // Sub-linear area exponent carves dense mid-slope branching gullies without over-deepening main stems
        const qTerm = Math.pow(Math.min(qEff, 250000), 0.36);
        const rawIncise = spScale * erodibility * qTerm * Math.pow(slopeTan, 1.05);
        const availFloor = Math.max(0, hu - 0.14);
        const incise = Math.min(maxInciseM, availFloor, drop * 0.68, rawIncise);

        if (incise > 0.01) {
          // Carve thalweg + gentle 4-neighbor V-bank bevel (avoids 1px slits)
          const centerCut = incise * 0.64;
          const bankCut = incise * 0.09;
          dBedSp[u] -= centerCut;
          if (ur > 1 && ur < N - 2 && uc > 1 && uc < N - 2) {
            const n0 = u - N, n1 = u + N, n2 = u - 1, n3 = u + 1;
            if (elev[n0] > hu - 0.5 && elev[n0] > 0.25) dBedSp[n0] -= Math.min(bankCut, Math.max(0, elev[n0] - 0.14));
            if (elev[n1] > hu - 0.5 && elev[n1] > 0.25) dBedSp[n1] -= Math.min(bankCut, Math.max(0, elev[n1] - 0.14));
            if (elev[n2] > hu - 0.5 && elev[n2] > 0.25) dBedSp[n2] -= Math.min(bankCut, Math.max(0, elev[n2] - 0.14));
            if (elev[n3] > hu - 0.5 && elev[n3] > 0.25) dBedSp[n3] -= Math.min(bankCut, Math.max(0, elev[n3] - 0.14));
          }
        }
      } else if (slopeTan >= 0 && slopeTan < 0.048 && qEff > 350 && work.riverCorridorMask[u] < 0.4) {
        // Gentle alluvial valley-floor aggradation where steep ravines meet flat valley bottoms
        const flatT = 1 - slopeTan / 0.048;
        const dep = Math.min(maxDepM, flatT * Math.log10(1 + qEff / 350) * 0.32 * work.spanKm);
        dSedSp[u] += dep;
      }
    }

    for (let i = 0; i < cellCount; i++) {
      const cut = -dBedSp[i];
      if (cut > 0) {
        const curElev = bedrockMeters[i] + sedimentMeters[i];
        const safeCut = Math.min(cut, Math.max(0, curElev - 0.14));
        const fromSed = Math.min(sedimentMeters[i], safeCut);
        sedimentMeters[i] -= fromSed;
        bedrockMeters[i] -= safeCut - fromSed;
      }
      if (dSedSp[i] > 0) {
        sedimentMeters[i] += dSedSp[i];
      }
      elev[i] = bedrockMeters[i] + sedimentMeters[i];
    }
  }

  // 2. Two passes of rock-repose-angle thermal talus creep (widens carved gullies into realistic V-valleys & scree aprons)
  const diffBase = Math.max(0, Math.min(0.45, profile.erosion.thermalDiffusion));
  if (diffBase > 1e-4) {
    const reposeTanByRock = new Float32Array(8).fill(0.95);
    for (const rDef of profile.lithology) {
      reposeTanByRock[rDef.id] = Math.tan((rDef.reposeAngleDeg * Math.PI) / 180) * 0.92;
    }
    const dSed = new Float32Array(cellCount);
    const dBed = new Float32Array(cellCount);
    const rate = diffBase * 0.42;

    for (let pass = 0; pass < 2; pass++) {
      dSed.fill(0);
      dBed.fill(0);
      for (let r = 1; r < N - 1; r++) {
        const rowOff = r * N;
        for (let c = 1; c < N - 1; c++) {
          const idx = rowOff + c;
          const h = elev[idx];
          if (h <= 0.15) continue;
          const talusH = reposeTanByRock[rockType[idx]] * cellSizeM;

          const n0 = idx - N, n1 = idx + N, n2 = idx - 1, n3 = idx + 1;
          const e0 = Math.max(0, h - elev[n0] - talusH);
          const e1 = Math.max(0, h - elev[n1] - talusH);
          const e2 = Math.max(0, h - elev[n2] - talusH);
          const e3 = Math.max(0, h - elev[n3] - talusH);
          const sumEx = e0 + e1 + e2 + e3;
          if (sumEx > 0) {
            const maxEx = Math.max(e0, e1, e2, e3);
            // Clamp talus removal so inland cells > 0.15m never drop below 0.12m sea-level floor (I3)
            const availLand = Math.max(0, h - 0.12);
            const moveTotal = Math.min(availLand, Math.min(maxEx * 0.45, sumEx * 0.25) * rate);
            if (moveTotal <= 0) continue;
            const curSed = sedimentMeters[idx];
            const fromSed = Math.min(curSed, moveTotal);
            dSed[idx] -= fromSed;
            dBed[idx] -= moveTotal - fromSed;
            const invSum = moveTotal / sumEx;
            if (e0 > 0) dSed[n0] += e0 * invSum;
            if (e1 > 0) dSed[n1] += e1 * invSum;
            if (e2 > 0) dSed[n2] += e2 * invSum;
            if (e3 > 0) dSed[n3] += e3 * invSum;
          } else if (precipMmYr[idx] > 480 && hardness[idx] < 0.72) {
            // Humid hillslope soil creep: smoothly rounds soil-covered micro-slopes while keeping gullies crisp
            const avgNb = (elev[n0] + elev[n1] + elev[n2] + elev[n3]) * 0.25;
            const lap = avgNb - h;
            const creepK = Math.min(0.14, ((precipMmYr[idx] - 480) / 1400) * 0.14);
            const dc = lap * creepK;
            if (dc > 0) {
              dSed[idx] += dc;
            } else {
              const rem = Math.min(Math.max(0, h - 0.12), -dc);
              const fromSed = Math.min(sedimentMeters[idx], rem);
              dSed[idx] -= fromSed;
              dBed[idx] -= (rem - fromSed) * 0.5;
            }
          }
        }
      }

      for (let i = 0; i < cellCount; i++) {
        bedrockMeters[i] += dBed[i];
        sedimentMeters[i] = Math.max(0, sedimentMeters[i] + dSed[i]);
        elev[i] = bedrockMeters[i] + sedimentMeters[i];
      }
    }
  }
}

export function computeFieldHydrologyAndRapids(
  work: FieldWorkGrid,
  _profile: WorldviewProfile,
): FieldHydrologyResult {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellSizeM = Math.max(0.05, work.cellSizeKm * 1000);

  const hydro = runFieldPriorityFloodAndFlow(work, true);
  const { topoOrder, topoCount, receiver } = hydro;

  const rawElev = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    rawElev[i] = work.bedrockMeters[i] + work.sedimentMeters[i];
  }

  // Monotonically non-increasing river reference surface respecting lake spill rims AND inherited parent river water surfaces
  const riverRefSurf = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    if (work.isLake[i] === 1) {
      riverRefSurf[i] = Math.max(0.15, work.waterSurfaceMeters[i]);
    } else if (
      work.inheritedIsLake[i] === 0 &&
      work.inheritedWaterDepth[i] > 0.25 &&
      work.inheritedWaterSurf[i] > rawElev[i] + 0.05
    ) {
      // Keep D8 river centerline water surface flush with inherited broad river surface (prevents vertical water walls on L4!)
      riverRefSurf[i] = Math.max(0.15, work.inheritedWaterSurf[i]);
    } else {
      riverRefSurf[i] = Math.max(0.15, rawElev[i]);
    }
  }
  for (let k = 0; k < topoCount; k++) {
    const u = topoOrder[k];
    const rec = receiver[u];
    if (rec >= 0 && rawElev[u] > 0 && rawElev[rec] > 0) {
      const uSurf =
        work.isLake[u] === 1
          ? Math.max(riverRefSurf[u], work.waterSurfaceMeters[u])
          : riverRefSurf[u];
      if (work.isLake[rec] === 0 && riverRefSurf[rec] > uSurf) {
        riverRefSurf[rec] = Math.max(uSurf, rawElev[rec] - 4.0);
      }
    }
  }

  // Protect lake spill-rim cells from undercutting below the adjacent lake's water surface (I2)
  const lakeRimMinElev = new Float32Array(cellCount);
  for (let r = 1; r < N - 1; r++) {
    const rowOff = r * N;
    for (let c = 1; c < N - 1; c++) {
      const idx = rowOff + c;
      if (work.isLake[idx] !== 1) continue;
      const lakeSurf = work.waterSurfaceMeters[idx];
      for (let d = 0; d < 8; d++) {
        const nb = (r + DR[d]) * N + (c + DC[d]);
        if (work.isLake[nb] === 0 && lakeSurf > lakeRimMinElev[nb]) {
          lakeRimMinElev[nb] = lakeSurf;
        }
      }
    }
  }

  // Sculpt real-width L3/L4 streams/rivers, waterfalls, plunge pools & merge inherited river water smoothly
  const bestDepth = new Float32Array(cellCount);
  const bestSurf = new Float32Array(cellCount);
  const bestBedSlope = new Float32Array(cellCount);
  const bestDirX = new Float32Array(cellCount);
  const bestDirZ = new Float32Array(cellCount);
  const bestFallDrop = new Float32Array(cellCount);
  const isCenterline = new Uint8Array(cellCount);
  const FLOW_THRESH = 25; // ~0.8 m^3/s creek shows real width at 2m/px!
  // Physical meter cap (~120 m half-width) rather than fixed cell count so 512 & 1024 keep identical river widths (I4)
  const maxChanCells = Math.max(8, Math.min(96, Math.ceil(120 / cellSizeM)));

  // First compute per-cell downstream flow direction & cumulative waterfall cascade drop along D8 reaches
  const reachDirX = new Float32Array(cellCount);
  const reachDirZ = new Float32Array(cellCount);
  const reachDropM = new Float32Array(cellCount);
  const cascadeAccumDrop = new Float32Array(cellCount);
  const plungePools: Array<{ r: number; c: number; dropM: number; widthM: number; baseSurf: number }> = [];
  const minCascadeSlope = work.spanKm < 0.3 ? 0.24 : 0.28;
  const minFallDropM = work.spanKm < 0.3 ? 0.55 : 1.4;

  for (let k = 0; k < topoCount; k++) {
    const u = topoOrder[k];
    if (work.flowAccum[u] < FLOW_THRESH || rawElev[u] <= 0 || work.isLake[u] === 1) continue;
    const rec = receiver[u];
    if (rec < 0) continue;

    const ur = (u / N) | 0;
    const uc = u - ur * N;
    const rr = (rec / N) | 0;
    const rc = rec - rr * N;
    const ddx = rc - uc;
    const ddz = rr - ur;
    const dLen = Math.hypot(ddx, ddz) || 1;
    reachDirX[u] = ddx / dLen;
    reachDirZ[u] = ddz / dLen;

    const uSurf = Math.max(0.2, riverRefSurf[u]);
    const recIsOcean = rawElev[rec] <= 0;
    const recSurf = recIsOcean ? 0 : Math.max(0.2, riverRefSurf[rec]);
    const stepDrop = Math.max(0, uSurf - recSurf);
    const distM = dLen * cellSizeM;
    const slope = stepDrop / distM;

    const isHardCaprock = work.hardness[u] >= 0.52 && work.hardness[rec] < work.hardness[u] - 0.06;
    const isSeaCliff = recIsOcean && uSurf >= minFallDropM;
    const steepThresh = isHardCaprock ? minCascadeSlope * 0.72 : minCascadeSlope;

    if (isSeaCliff || slope >= steepThresh) {
      const totalDrop = cascadeAccumDrop[u] + stepDrop;
      reachDropM[u] = totalDrop;
      if (!recIsOcean) {
        if (totalDrop > cascadeAccumDrop[rec]) cascadeAccumDrop[rec] = totalDrop;
      } else if (totalDrop >= minFallDropM) {
        const qM3s = work.flowAccum[u] / 31.5576;
        const wM = clamp(7.2 * Math.pow(qM3s, 0.45), 3.0, 240);
        plungePools.push({ r: rr, c: rc, dropM: totalDrop, widthM: wM, baseSurf: 0 });
      }
    } else if (cascadeAccumDrop[u] >= minFallDropM) {
      // Foot of a waterfall cascade -> record physical plunge pool location!
      const qM3s = work.flowAccum[u] / 31.5576;
      const wM = clamp(7.2 * Math.pow(qM3s, 0.45), 3.0, 240);
      plungePools.push({
        r: ur,
        c: uc,
        dropM: cascadeAccumDrop[u],
        widthM: wM,
        baseSurf: uSurf,
      });
    }
  }

  // Propagate total cascade drop back upstream across contiguous waterfall cells so lip & face report full height
  for (let k = topoCount - 1; k >= 0; k--) {
    const u = topoOrder[k];
    if (reachDropM[u] <= 0) continue;
    const rec = receiver[u];
    if (rec >= 0 && reachDropM[rec] > reachDropM[u]) {
      reachDropM[u] = reachDropM[rec];
    }
  }

  for (let r = 0; r < N; r++) {
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const flow = work.flowAccum[idx];
      if (flow < FLOW_THRESH || rawElev[idx] <= 0 || work.isLake[idx] === 1) continue;

      const qM3s = flow / 31.5576;
      const widthM = clamp(7.2 * Math.pow(qM3s, 0.45), 3.0, 240);
      const depthM = clamp(0.42 * Math.pow(qM3s, 0.35), 0.25, 18);
      const halfWidthM = widthM * 0.5;
      const refSurf = Math.max(0.2, riverRefSurf[idx]);
      isCenterline[idx] = 1;

      // Local downstream water-surface energy slope for Manning open-channel velocity
      const rec = receiver[idx];
      let bedSlope = 0.002;
      if (rec >= 0) {
        const rr = (rec / N) | 0;
        const rc = rec - rr * N;
        const distM = rr !== r && rc !== c ? cellSizeM * Math.SQRT2 : cellSizeM;
        const recSurf = rawElev[rec] <= 0 ? 0 : riverRefSurf[rec];
        bedSlope = Math.max(0.0005, (riverRefSurf[idx] - recSurf) / distM);
      }

      const dirX = reachDirX[idx];
      const dirZ = reachDirZ[idx];
      const fallDrop = reachDropM[idx] >= minFallDropM ? reachDropM[idx] : 0;

      const rChan = Math.min(maxChanCells, Math.max(1, Math.ceil(halfWidthM / cellSizeM)));
      const rMin = Math.max(0, r - rChan);
      const rMax = Math.min(N - 1, r + rChan);
      const cMin = Math.max(0, c - rChan);
      const cMax = Math.min(N - 1, c + rChan);
      const maxBankAboveSurf = Math.min(8.0, depthM * 1.3 + 2.5);

      for (let nr = rMin; nr <= rMax; nr++) {
        const nRowOff = nr * N;
        const dy = (nr - r) * cellSizeM;
        for (let nc = cMin; nc <= cMax; nc++) {
          const j = nRowOff + nc;
          if (rawElev[j] <= 0 || work.isLake[j] === 1) continue;
          const dx = (nc - c) * cellSizeM;
          const distM = Math.hypot(dx, dy);
          if (j === idx || distM <= halfWidthM) {
            if (j !== idx && rawElev[j] > refSurf + maxBankAboveSurf) continue;
            const u = halfWidthM > 0 ? Math.min(1, distM / halfWidthM) : 0;
            const localDepth = depthM * Math.max(0.22, 1 - 0.78 * u * u);
            if (localDepth > bestDepth[j]) {
              bestDepth[j] = localDepth;
              bestSurf[j] = refSurf;
              bestBedSlope[j] = bedSlope;
              bestDirX[j] = dirX;
              bestDirZ[j] = dirZ;
            }
            if (fallDrop > bestFallDrop[j]) {
              bestFallDrop[j] = fallDrop;
            }
          }
        }
      }
    }
  }

  work.flowVelocityMs.fill(0);
  work.flowDirX.fill(0);
  work.flowDirZ.fill(0);
  work.waterfallDropMeters.fill(0);
  work.rapidFoam.fill(0);

  // Apply river channel carving (strictly >0m inland floor!), Manning velocity, and whitewater foam
  // Natural gravel/cobble channel Manning roughness n = 0.065 (plains 0.4-2.5 m/s, steep rapids 3-10 m/s)
  const MANNING_N = 0.065;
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
    if (dChan > 0) {
      const hasInhRiver =
        work.inheritedIsLake[i] === 0 &&
        work.inheritedWaterDepth[i] > 0.25 &&
        work.inheritedWaterSurf[i] > raw + 0.05;
      const surf = hasInhRiver ? Math.max(bestSurf[i], work.inheritedWaterSurf[i]) : bestSurf[i];
      // Enforce strictly positive sea-level floor for inland rivers & protect lake spill rims (I2, Review Focus #2)
      const rimFloor = lakeRimMinElev[i] > 0 ? lakeRimMinElev[i] - 0.1 : 0;
      const minInlandBed = Math.max(raw > 0.3 ? 0.12 : 0.03, rimFloor);
      const targetBed = hasInhRiver
        ? Math.max(minInlandBed, raw - Math.min(1.5, dChan * 0.25))
        : Math.max(minInlandBed, surf - dChan, raw - Math.min(12, dChan * 1.4 + 4));
      const carve = raw - targetBed;
      if (carve > 0) {
        const sedRemove = Math.min(work.sedimentMeters[i], carve);
        work.sedimentMeters[i] -= sedRemove;
        const bedRemove = carve - sedRemove;
        if (bedRemove > 0) work.bedrockMeters[i] -= bedRemove;
      }
      if (work.sedimentMeters[i] < 0) work.sedimentMeters[i] = 0;
      const finalElev = work.bedrockMeters[i] + work.sedimentMeters[i];

      let depth = 0;
      if (isCenterline[i] === 1) {
        const finalSurf = Math.max(finalElev + Math.min(dChan, 0.35), surf);
        work.waterSurfaceMeters[i] = finalSurf;
        depth = Math.max(0, finalSurf - finalElev);
        work.waterDepthMeters[i] = depth;
      } else if (surf > finalElev + 0.04) {
        work.waterSurfaceMeters[i] = surf;
        depth = surf - finalElev;
        work.waterDepthMeters[i] = depth;
      } else {
        work.waterSurfaceMeters[i] = finalElev;
        work.waterDepthMeters[i] = 0;
      }

      if (depth > 0.05) {
        // Manning open-channel velocity: v = (1/n) * R^(2/3) * S^(1/2)
        const S = Math.max(0.001, bestBedSlope[i]);
        const fallDrop = bestFallDrop[i];
        const vManning = (1 / MANNING_N) * Math.pow(Math.min(6, depth), 2 / 3) * Math.sqrt(S);
        const vFall = fallDrop > 0 ? Math.sqrt(2 * 9.81 * Math.min(30, fallDrop)) * 0.65 : 0;
        const v = clamp(Math.max(vManning, vFall), 0.05, 16.0);
        work.flowVelocityMs[i] = v;
        work.flowDirX[i] = bestDirX[i];
        work.flowDirZ[i] = bestDirZ[i];
        work.waterfallDropMeters[i] = fallDrop;
        const fallFoam = fallDrop > 0 ? clamp(0.65 + fallDrop / 10, 0.65, 1.0) : 0;
        const foam = clamp(Math.max(fallFoam, (v - 1.3) / 3.0 + Math.max(0, S - 0.05) * 3.5), 0, 1);
        work.rapidFoam[i] = foam;
      }
    } else if (
      work.inheritedIsLake[i] === 0 &&
      work.inheritedWaterDepth[i] > 0.25 &&
      work.inheritedWaterSurf[i] > raw + 0.08
    ) {
      // Preserve smooth inherited broad river water surface where D8 centerline didn't cover wide meanders
      const surf = work.inheritedWaterSurf[i];
      work.waterSurfaceMeters[i] = surf;
      work.waterDepthMeters[i] = Math.max(0, surf - raw);
      work.flowVelocityMs[i] = 0.6;
      // Estimate local downstream direction from steepest neighboring inherited water surface
      const rec = receiver[i];
      if (rec >= 0) {
        const ir = (i / N) | 0;
        const ic = i - ir * N;
        const rr = (rec / N) | 0;
        const rc = rec - rr * N;
        const ddx = rc - ic;
        const ddz = rr - ir;
        const dl = Math.hypot(ddx, ddz) || 1;
        work.flowDirX[i] = ddx / dl;
        work.flowDirZ[i] = ddz / dl;
      }
    }
  }

  // Scour physical plunge pools (滝壺) at waterfall bases with turbulent whitewater froth
  for (const pool of plungePools) {
    if (pool.baseSurf <= 0.1) {
      // Sea-cliff waterfall splash zone on flat sea surface
      const splashR = Math.max(1, Math.min(10, Math.ceil(clamp(pool.widthM * 0.5 + pool.dropM * 0.3, 2, 12) / cellSizeM)));
      const r0 = Math.max(1, pool.r - splashR);
      const r1 = Math.min(N - 2, pool.r + splashR);
      const c0 = Math.max(1, pool.c - splashR);
      const c1 = Math.min(N - 2, pool.c + splashR);
      for (let rr = r0; rr <= r1; rr++) {
        for (let cc = c0; cc <= c1; cc++) {
          const j = rr * N + cc;
          const distM = Math.hypot(cc - pool.c, rr - pool.r) * cellSizeM;
          const t = 1 - distM / (splashR * cellSizeM + 1e-4);
          if (t > 0 && work.waterDepthMeters[j] > 0.05) {
            work.rapidFoam[j] = Math.max(work.rapidFoam[j], clamp(t * 0.95, 0, 1));
          }
        }
      }
      continue;
    }

    const poolRadiusM = clamp(pool.widthM * 0.62 + pool.dropM * 0.35, 2.5, 16);
    const poolDepthM = clamp(pool.dropM * 0.25, 0.55, 4.2);
    const rCells = Math.max(1, Math.min(18, Math.ceil(poolRadiusM / cellSizeM)));
    const r0 = Math.max(1, pool.r - rCells);
    const r1 = Math.min(N - 2, pool.r + rCells);
    const c0 = Math.max(1, pool.c - rCells);
    const c1 = Math.min(N - 2, pool.c + rCells);
    for (let rr = r0; rr <= r1; rr++) {
      const dy = (rr - pool.r) * cellSizeM;
      for (let cc = c0; cc <= c1; cc++) {
        const dx = (cc - pool.c) * cellSizeM;
        const distM = Math.hypot(dx, dy);
        if (distM > poolRadiusM) continue;
        const j = rr * N + cc;
        const curE = work.bedrockMeters[j] + work.sedimentMeters[j];
        if (curE <= 0.15 || curE > pool.baseSurf + 2.5) continue;
        const u = distM / poolRadiusM;
        const bowl = (1 - u * u) * poolDepthM;
        const targetBed = Math.max(0.15, pool.baseSurf - bowl);
        const carve = curE - targetBed;
        if (carve > 0) {
          const sedRem = Math.min(work.sedimentMeters[j], carve);
          work.sedimentMeters[j] -= sedRem;
          work.bedrockMeters[j] -= carve - sedRem;
        }
        const newE = work.bedrockMeters[j] + work.sedimentMeters[j];
        if (pool.baseSurf > newE + 0.05) {
          work.waterSurfaceMeters[j] = Math.max(work.waterSurfaceMeters[j], pool.baseSurf);
          work.waterDepthMeters[j] = Math.max(0, work.waterSurfaceMeters[j] - newE);
          work.rapidFoam[j] = Math.max(work.rapidFoam[j], clamp((1 - u * 0.75) * 0.92, 0.2, 0.98));
        }
      }
    }
  }

  // Smooth river waterSurfaceMeters across connected non-lake, non-waterfall wet cells to eliminate
  // vertical step curtains while strictly preserving crisp waterfall drops & horizontal ocean/lakes!
  const tmpSurf = new Float32Array(cellCount);
  const maxSmoothStepM = Math.max(0.35, cellSizeM * 0.26);
  const smoothPasses = work.spanKm < 0.3 ? 8 : 4;
  for (let pass = 0; pass < smoothPasses; pass++) {
    tmpSurf.set(work.waterSurfaceMeters);
    for (let r = 1; r < N - 1; r++) {
      const rowOff = r * N;
      for (let c = 1; c < N - 1; c++) {
        const idx = rowOff + c;
        if (
          work.waterDepthMeters[idx] <= 0.05 ||
          work.isLake[idx] === 1 ||
          work.waterfallDropMeters[idx] > 0
        ) {
          continue;
        }
        const elevC = work.bedrockMeters[idx] + work.sedimentMeters[idx];
        if (elevC <= 0) continue;

        const sC = tmpSurf[idx];
        let sum = sC * 2;
        let wSum = 2;
        const n0 = idx - N, n1 = idx + N, n2 = idx - 1, n3 = idx + 1;
        const tryNb = (nb: number) => {
          if (
            work.waterDepthMeters[nb] > 0.05 &&
            work.isLake[nb] === 0 &&
            work.waterfallDropMeters[nb] === 0 &&
            work.bedrockMeters[nb] + work.sedimentMeters[nb] > 0 &&
            Math.abs(tmpSurf[nb] - sC) <= maxSmoothStepM
          ) {
            sum += tmpSurf[nb];
            wSum += 1;
          }
        };
        tryNb(n0);
        tryNb(n1);
        tryNb(n2);
        tryNb(n3);

        const smoothed = Math.max(elevC + 0.08, sum / wSum);
        work.waterSurfaceMeters[idx] = smoothed;
        work.waterDepthMeters[idx] = smoothed - elevC;
      }
    }
  }

  // Recompute physical slopeRad, soilMoisture, and shoreline capillary wetnessMask
  const inv2d = 1 / (2 * cellSizeM);
  work.wetnessMask.fill(0);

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
        work.wetnessMask[idx] = 1.0;
      } else {
        const precipTerm = Math.min(1, work.precipMmYr[idx] / 2100);
        const flowTerm = Math.min(1, Math.log10(1 + work.flowAccum[idx]) / 4.2);
        const flatBonus = Math.max(0, 1 - slope / 0.35) * 0.16;
        work.soilMoisture[idx] = clamp(
          precipTerm * 0.54 + flowTerm * 0.34 + flatBonus * Math.min(1, flowTerm + precipTerm),
          0,
          1,
        );
      }
    }
  }

  // Propagate shoreline/riverbank damp capillary wetnessMask (~3-8m horizontally, < 1.6m vertical rise)
  const wetRadius = Math.max(4, Math.min(12, Math.round(3.5 / cellSizeM)));
  for (let r = 0; r < N; r++) {
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      if (work.waterDepthMeters[idx] <= 0.05) continue;
      const wSurf = work.waterSurfaceMeters[idx];
      const r0 = Math.max(0, r - wetRadius);
      const r1 = Math.min(N - 1, r + wetRadius);
      const c0 = Math.max(0, c - wetRadius);
      const c1 = Math.min(N - 1, c + wetRadius);
      for (let nr = r0; nr <= r1; nr++) {
        const nOff = nr * N;
        const dy = nr - r;
        for (let nc = c0; nc <= c1; nc++) {
          const j = nOff + nc;
          if (work.waterDepthMeters[j] > 0.05) continue;
          const dist = Math.hypot(nc - c, dy);
          if (dist > wetRadius) continue;
          const elevJ = work.bedrockMeters[j] + work.sedimentMeters[j];
          const heightAbove = Math.max(0, elevJ - wSurf);
          if (heightAbove > 1.6) continue;
          const w = (1 - dist / (wetRadius + 0.5)) * (1 - heightAbove / 1.6);
          if (w > work.wetnessMask[j]) {
            work.wetnessMask[j] = w;
            work.soilMoisture[j] = Math.max(work.soilMoisture[j], 0.55 + w * 0.45);
          }
        }
      }
    }
  }

  return hydro;
}
