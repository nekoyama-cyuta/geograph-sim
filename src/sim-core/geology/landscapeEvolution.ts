import { getLocalTangentBasis } from '../math/geodesicGrid';
import { createSphericalNoise } from '../math/sphericalNoise';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';
import {
  applyDaviesSpongeRelaxation,
  type ParentHistoryStaticFields,
  type RegionTimeHistory,
  type TectonicHistoryFrame,
} from './nestingLbc';
import type { TectonicForcingSampler } from './tectonicForcing';

const DR = [-1, -1, -1, 0, 0, 1, 1, 1];
const DC = [-1, 0, 1, -1, 1, -1, 0, 1];
const DIST_MULT = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];

export interface EvolutionGrid {
  readonly size: number;
  readonly haloCells: number;
  readonly spanKm: number;
  readonly cellSizeKm: number;
  readonly radiusKm: number;
  readonly seed: string;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly rockType: Uint8Array;
  readonly baseHardness: Float32Array;
  readonly hardness: Float32Array;
  readonly strataLayer: Float32Array;
  readonly volcanism: Float32Array;
  readonly baseUpliftRate: Float32Array;
  readonly upliftRate: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly tempC: Float32Array;
  readonly boundaryInflow: Float32Array;
  readonly inletMask: Uint8Array;
  readonly flowAccum: Float32Array;
  readonly waterDepthMeters: Float32Array;
  readonly cumulativeUpliftMeters: Float32Array;
  readonly cumulativeErosionMeters: Float32Array;
}

export interface EvolutionScratch {
  readonly size: number;
  readonly cellCount: number;
  readonly rawElev: Float32Array;
  readonly drainageElev: Float32Array;
  readonly spillSurface: Float32Array;
  readonly visited: Uint8Array;
  readonly floodParent: Int32Array;
  readonly receiver: Int32Array;
  readonly inDeg: Uint8Array;
  readonly topoOrder: Int32Array;
  readonly sedFlux: Float32Array;
  readonly dBed: Float32Array;
  readonly dSed: Float32Array;
  readonly heapKeys: Float64Array;
  readonly heapVals: Int32Array;
  meanderBias: Float32Array | null;
  meanderSeedKey: string;
  cachedVolcRate: Float32Array | null;
  cachedForcingKey: string;
  stepCounter: number;
}

export interface StepEpochOptions {
  /** Use pre-populated grid.upliftRate instead of re-evaluating sampler.sampleUpliftMPerMyr */
  readonly usePresetUplift?: boolean;
  /** Keep grid.hardness fixed (for controlled unit tests) */
  readonly preserveStaticHardness?: boolean;
  /** Optional time-matched parent L1 targets for Davies halo sponge relaxation */
  readonly parentBedrock?: Float32Array;
  readonly parentSediment?: Float32Array;
  readonly spongeLambda?: number;
}

export function createEvolutionScratch(size: number): EvolutionScratch {
  const cellCount = size * size;
  return {
    size,
    cellCount,
    rawElev: new Float32Array(cellCount),
    drainageElev: new Float32Array(cellCount),
    spillSurface: new Float32Array(cellCount),
    visited: new Uint8Array(cellCount),
    floodParent: new Int32Array(cellCount),
    receiver: new Int32Array(cellCount),
    inDeg: new Uint8Array(cellCount),
    topoOrder: new Int32Array(cellCount),
    sedFlux: new Float32Array(cellCount),
    dBed: new Float32Array(cellCount),
    dSed: new Float32Array(cellCount),
    heapKeys: new Float64Array(cellCount + 32),
    heapVals: new Int32Array(cellCount + 32),
    meanderBias: null,
    meanderSeedKey: '',
    cachedVolcRate: null,
    cachedForcingKey: '',
    stepCounter: 0,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function ensureMeanderBias(grid: EvolutionGrid, scratch: EvolutionScratch): Float32Array {
  const key = `${grid.seed}:${grid.size}:${grid.spanKm.toFixed(2)}`;
  if (scratch.meanderBias && scratch.meanderSeedKey === key) {
    return scratch.meanderBias;
  }
  const bias = new Float32Array(scratch.cellCount);
  const noise = createSphericalNoise(`${grid.seed}:p3-evo-meander`);
  const sf = Math.max(0.25, grid.radiusKm / 6371);
  const f = (grid.spanKm > 120 ? 180 : 1850) * sf;
  const { nx, ny, nz } = grid;
  for (let i = 0; i < scratch.cellCount; i++) {
    const m = 0.5 + 0.5 * noise.sample3D(nx[i] * f, ny[i] * f, nz[i] * f);
    bias[i] = 0.28 + 1.44 * m * m;
  }
  scratch.meanderBias = bias;
  scratch.meanderSeedKey = key;
  return bias;
}

/**
 * Executes one unconditionally-stable geological time step (dtMyr, typically 0.12-0.20 Myr):
 *   1. Tectonic fault-block uplift/subsidence + volcanic extrusion + 3D depth-dependent lithology exposure
 *   2. Priority-Flood + Kahn D8 drainage network & spillway resolution
 *   3. Implicit FastScape (Braun & Willett 2013) bedrock/sediment incision + SPACE sediment-flux alluvial deposition
 *   4. Alluvial fan/valley lateral sediment spreading + critical-slope landsliding (repose talus) & humid soil creep
 *   5. Optional Davies (1976) halo sponge relaxation toward parent L1 time-matched LBCs
 */
export function stepGeologicalEpoch(
  grid: EvolutionGrid,
  scratch: EvolutionScratch,
  sampler: TectonicForcingSampler,
  profile: WorldviewProfile,
  dtMyr: number,
  upliftActive: boolean,
  options: StepEpochOptions = {},
): void {
  const N = grid.size;
  const cellCount = N * N;
  if (N < 4 || dtMyr <= 0) return;

  const cellSizeKm = Math.max(0.01, grid.cellSizeKm);
  const cellSizeM = cellSizeKm * 1000;
  const cellAreaKm2 = cellSizeKm * cellSizeKm;
  const {
    nx,
    ny,
    nz,
    bedrockMeters,
    sedimentMeters,
    rockType,
    baseHardness,
    hardness,
    strataLayer,
    volcanism,
    baseUpliftRate,
    upliftRate,
    precipMmYr,
    tempC,
    boundaryInflow,
    inletMask,
    flowAccum,
    waterDepthMeters,
    cumulativeUpliftMeters,
    cumulativeErosionMeters,
  } = grid;

  // -------------------------------------------------------------------------
  // 1. Tectonic uplift/subsidence, volcanic cone growth & 3D strata exposure
  //    (Static spatial uplift & volcanic growth rates are cached once per grid level!)
  // -------------------------------------------------------------------------
  const usePresetUplift = options.usePresetUplift === true;
  const preserveHard = options.preserveStaticHardness === true;
  const glacierTemp = profile.erosion.glacierTempThresholdC;

  const forcingKey = `${grid.seed}:${N}:${grid.spanKm.toFixed(2)}:${usePresetUplift ? 1 : 0}`;
  const needInitForcing = scratch.cachedForcingKey !== forcingKey || !scratch.cachedVolcRate;
  if (needInitForcing) {
    if (!scratch.cachedVolcRate) scratch.cachedVolcRate = new Float32Array(cellCount);
    const volcArr = scratch.cachedVolcRate;
    for (let i = 0; i < cellCount; i++) {
      const curElev = bedrockMeters[i] + sedimentMeters[i];
      if (!usePresetUplift) {
        upliftRate[i] = sampler.sampleUpliftMPerMyr(nx[i], ny[i], nz[i], baseUpliftRate[i], curElev);
      }
      volcArr[i] = sampler.sampleVolcanicGrowthMPerMyr(nx[i], ny[i], nz[i], volcanism[i], curElev);
    }
    scratch.cachedForcingKey = forcingKey;
  }

  const volcArr = scratch.cachedVolcRate!;
  const updateStrataNow = !preserveHard && (needInitForcing || scratch.stepCounter % 2 === 0);
  scratch.stepCounter++;

  for (let r = 0; r < N; r++) {
    const isEdgeR = r === 0 || r === N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const i = rowOff + c;
      const isRim = isEdgeR || c === 0 || c === N - 1;

      // Outermost base-level rim (d === 0) stays anchored to regional datum (or parent LBC in nested mode)
      if (upliftActive && !isRim) {
        const curElev = bedrockMeters[i] + sedimentMeters[i];
        const totalUp = (upliftRate[i] + volcArr[i]) * dtMyr;
        // Preserve shoreline stability on very shallow coastal land
        if (curElev > 0.2 && curElev + totalUp < 0.2 && upliftRate[i] < 0) {
          const applied = Math.max(totalUp, -(curElev - 0.2) * 0.65);
          bedrockMeters[i] += applied;
          cumulativeUpliftMeters[i] += applied;
        } else {
          bedrockMeters[i] += totalUp;
          cumulativeUpliftMeters[i] += totalUp;
        }
      }

      if (updateStrataNow) {
        const sh = sampler.sampleStrataHardness(
          nx[i],
          ny[i],
          nz[i],
          bedrockMeters[i],
          rockType[i],
          baseHardness[i],
        );
        hardness[i] = sh.hardness;
        strataLayer[i] = sh.strataLayer;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Fast Priority-Flood + Kahn D8 Drainage Network (preallocated scratch)
  // -------------------------------------------------------------------------
  const {
    rawElev,
    drainageElev,
    spillSurface,
    visited,
    floodParent,
    receiver,
    inDeg,
    topoOrder,
    sedFlux,
    dBed,
    dSed,
    heapKeys,
    heapVals,
  } = scratch;

  visited.fill(0);
  floodParent.fill(-1);
  receiver.fill(-1);
  inDeg.fill(0);

  let heapSize = 0;
  const heapPush = (key: number, val: number) => {
    let i = heapSize++;
    heapKeys[i] = key;
    heapVals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapKeys[p] <= heapKeys[i]) break;
      const tk = heapKeys[p];
      const tv = heapVals[p];
      heapKeys[p] = heapKeys[i];
      heapVals[p] = heapVals[i];
      heapKeys[i] = tk;
      heapVals[i] = tv;
      i = p;
    }
  };
  const heapPop = (): number => {
    const top = heapVals[0];
    const n = --heapSize;
    if (n > 0) {
      const lastK = heapKeys[n];
      const lastV = heapVals[n];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        if (l >= n) break;
        const r = l + 1;
        let s = l;
        if (r < n && heapKeys[r] < heapKeys[l]) s = r;
        if (lastK <= heapKeys[s]) break;
        heapKeys[i] = heapKeys[s];
        heapVals[i] = heapVals[s];
        i = s;
      }
      heapKeys[i] = lastK;
      heapVals[i] = lastV;
    }
    return top;
  };

  let lowestIdx = 0;
  let lowestElev = Infinity;
  for (let r = 0; r < N; r++) {
    const isEdgeRow = r === 0 || r === N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const e = bedrockMeters[idx] + sedimentMeters[idx];
      const safeE = Number.isFinite(e) ? e : 0;
      rawElev[idx] = safeE;
      if (safeE < lowestElev) {
        lowestElev = safeE;
        lowestIdx = idx;
      }
      const isPerimeter = isEdgeRow || c === 0 || c === N - 1;
      const isOcean = safeE <= 0;
      if (isOcean || (isPerimeter && inletMask[idx] === 0)) {
        visited[idx] = 1;
        drainageElev[idx] = safeE;
        spillSurface[idx] = isOcean ? 0 : safeE;
        heapPush(safeE, idx);
      }
    }
  }
  if (heapSize === 0 && cellCount > 0) {
    visited[lowestIdx] = 1;
    drainageElev[lowestIdx] = lowestElev;
    spillSurface[lowestIdx] = lowestElev;
    heapPush(lowestElev, lowestIdx);
  }

  const meanderBias = ensureMeanderBias(grid, scratch);
  const EPS = Math.min(0.04, Math.max(0.008, cellSizeKm * 0.05));

  while (heapSize > 0) {
    const u = heapPop();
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
        const raised = elevU + EPS * DIST_MULT[d] * meanderBias[v];
        drainageElev[v] = raised;
        spillSurface[v] = spillU;
        heapPush(raised, v);
      } else {
        drainageElev[v] = rv;
        spillSurface[v] = rv;
        heapPush(rv, v);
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
        receiver[idx] = -1;
        waterDepthMeters[idx] = -raw;
        continue;
      }
      waterDepthMeters[idx] = Math.max(0, spillSurface[idx] - raw);
      if ((isEdgeRow || c === 0 || c === N - 1) && inletMask[idx] === 0) {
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
          // Subtle coherent spherical anisotropy breaker on hillslopes (>~2.5 deg) breaks D8 45/90-deg
          // parallel comb grooves into organic branching dendritic valleys while keeping flat alluvial
          // plains true to steepest descent and strictly preserving elevJ < elevI (DAG guaranteed).
          const rawSl = (elevI - elevJ) / DIST_MULT[d];
          const slopeWeight = Math.min(1, rawSl / (cellSizeM * 0.045));
          const biasMult = 1 + slopeWeight * (0.22 * meanderBias[j] - 0.18);
          const sl = rawSl * biasMult;
          if (sl > bestSlope) {
            bestSlope = sl;
            bestRec = j;
          }
        }
      }
      receiver[idx] = bestRec;
      if (bestRec >= 0) inDeg[bestRec]++;
    }
  }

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
    flowAccum[i] =
      rawElev[i] > 0
        ? (Math.max(40, precipMmYr[i]) / 1000) * cellAreaKm2 + boundaryInflow[i]
        : 0;
  }
  for (let k = 0; k < tTail; k++) {
    const u = topoOrder[k];
    const rec = receiver[u];
    if (rec >= 0) flowAccum[rec] += flowAccum[u];
  }

  // -------------------------------------------------------------------------
  // 3. Implicit FastScape Bedrock/Sediment Incision (downstream -> upstream)
  //    coupled with SPACE Sediment-Flux Alluvial Plain Deposition (upstream -> downstream)
  // -------------------------------------------------------------------------
  const kRatio = clamp(profile.erosion.streamPowerK / 0.018, 0.25, 2.5);
  // Scale-invariant physical incision erodibility K0 [km/Myr]:
  // S_steady = U [m/Myr] / (K0 * rockFactor * Q^0.45) [m/km]
  // Calibrated so average rock (rockFactor ~ 0.51) dissects 32 km uplifted blocks into crisp dendritic
  // mountain valleys (~14-28 deg) while hard granite (rockFactor ~ 0.11) forms towering steep crags.
  const k0KmPerMyr = 3.5 * kRatio;
  // Use dBed as newElev scratch buffer during implicit reverse topological sweep
  dBed.set(rawElev);
  dSed.fill(0); // stores eroded thickness per cell for upstream->downstream sediment transport

  for (let k = tTail - 1; k >= 0; k--) {
    const u = topoOrder[k];
    const rec = receiver[u];
    const hOld = rawElev[u];
    if (hOld <= 0.2 || rec < 0) continue;

    const hRecNew = Math.max(0.15, dBed[rec]);
    if (hOld <= hRecNew) {
      // Submerged depression cell: do not incise, let downstream spillway breach and incoming sediment fill it
      continue;
    }

    const ur = (u / N) | 0;
    const uc = u - ur * N;
    const rr = (rec / N) | 0;
    const rc = rec - rr * N;
    const distKm = ur !== rr && uc !== rc ? cellSizeKm * Math.SQRT2 : cellSizeKm;

    const q = flowAccum[u];
    const hard = clamp(hardness[u] || 0.5, 0.1, 1.0);
    const rockFactor = Math.pow(1.18 - hard, 1.72);
    // Sediment cover erodes ~2.1x faster than solid bedrock when present, shielding bedrock underneath
    const sedCoverBoost = sedimentMeters[u] > 0.5 ? 2.1 : 1.0;
    const glacierBoost = tempC[u] <= glacierTemp && hOld > 900 ? 1.32 : 1.0;
    const karstBoost =
      rockType[u] === RockTypeId.Limestone && precipMmYr[u] > 550 && tempC[u] > 4 ? 1.25 : 1.0;

    const kEff = k0KmPerMyr * rockFactor * sedCoverBoost * glacierBoost * karstBoost;
    const alpha = (kEff * Math.pow(Math.max(1e-5, q), 0.45) * dtMyr) / distKm;

    // Braun & Willett (2013) unconditionally-stable O(1) implicit FastScape update
    let hNew = (hOld + alpha * hRecNew) / (1 + alpha);
    // Cap per-epoch single-cell incision cleanly while keeping fast knickpoint retreat
    const maxStepCut = 340 * dtMyr + 55;
    if (hOld - hNew > maxStepCut) hNew = hOld - maxStepCut;
    if (hNew < 0.18) hNew = 0.18;

    const cut = hOld - hNew;
    if (cut > 0) {
      dBed[u] = hNew;
      dSed[u] = cut;
      const fromSed = Math.min(sedimentMeters[u], cut);
      sedimentMeters[u] -= fromSed;
      const fromBed = cut - fromSed;
      bedrockMeters[u] -= fromBed;
      cumulativeErosionMeters[u] += fromBed;
    }
  }

  // Upstream -> downstream SPACE sediment flux & alluvial plain / fan / depression filling
  sedFlux.fill(0);
  // Dimensionally calibrated transport capacity: steep mountain gorges (S > 0.05) flush sediment cleanly
  // (detachment-limited), while low-slope basins & mountain fronts (S < 0.025) drop thick alluvial fans & plains!
  const ktTransport = 1800.0 * kRatio;
  const maxDepPerEpoch = 36 * dtMyr + 10;

  for (let k = 0; k < tTail; k++) {
    const u = topoOrder[k];
    const rec = receiver[u];
    const hU = bedrockMeters[u] + sedimentMeters[u];
    if (hU <= 0 || rec < 0) continue;

    // Newly eroded bedrock/regolith enters sediment transport flux [m * km^2]
    let fluxIn = sedFlux[u] + dSed[u] * cellAreaKm2 * 0.80;
    if (fluxIn <= 1e-6) continue;

    const hR = bedrockMeters[rec] + sedimentMeters[rec];
    const ur = (u / N) | 0;
    const uc = u - ur * N;
    const rr = (rec / N) | 0;
    const rc = rec - rr * N;
    const distM = (ur !== rr && uc !== rc ? cellSizeKm * Math.SQRT2 : cellSizeKm) * 1000;
    const slopeTan = Math.max(0, (hU - Math.max(0, hR)) / distM);

    let depositM = 0;
    // Closed depression / lake-bed trapping fills old noise bowls into flat alluvial plains
    const fillGap = spillSurface[u] - hU;
    if (fillGap > 0.25) {
      const trapAvail = fluxIn / cellAreaKm2;
      depositM = Math.min(fillGap * 0.65, trapAvail * 0.75, maxDepPerEpoch);
    } else if (hR <= 0) {
      // Coastal river delta deposition at sea level
      depositM = Math.min(maxDepPerEpoch * 0.8, (fluxIn / cellAreaKm2) * 0.45);
    } else if (slopeTan < 0.055) {
      // SPACE transport capacity: detachment-limited mountain gorges (slope >= 3.1 deg) flush sediment cleanly
      // downhill, while gentle piedmont fans & flat valley plains (< 3.1 deg) drop thick alluvial aprons!
      const q = Math.max(1e-4, flowAccum[u]);
      const capacity = ktTransport * Math.pow(q, 0.80) * Math.pow(slopeTan, 1.50) * dtMyr;
      if (fluxIn > capacity) {
        const excess = fluxIn - capacity;
        const gentleBoost = 0.25 + 0.65 * (1 - slopeTan / 0.055);
        depositM = Math.min(maxDepPerEpoch, (excess / cellAreaKm2) * gentleBoost);
      }
    }

    if (depositM > 1e-4) {
      sedimentMeters[u] += depositM;
      fluxIn = Math.max(0, fluxIn - depositM * cellAreaKm2);
    }

    if (fluxIn > 1e-6) {
      sedFlux[rec] += fluxIn * 0.94;
    }
  }

  // -------------------------------------------------------------------------
  // 4. Alluvial Fan/Plain Lateral Sediment Spreading + Critical-Slope Landsliding
  // -------------------------------------------------------------------------
  const diffBase = clamp(profile.erosion.thermalDiffusion, 0.05, 0.45);
  const reposeTanByRock = new Float32Array(8).fill(0.85);
  for (const rDef of profile.lithology) {
    reposeTanByRock[rDef.id] = Math.tan((rDef.reposeAngleDeg * Math.PI) / 180) * 0.95;
  }

  // Pass 4a: Lateral alluvial spreading (sediment-only! Flattens mountain-front fans & valley bottoms)
  const diffPasses = N >= 480 ? 1 : 2;
  for (let pass = 0; pass < diffPasses; pass++) {
    for (let i = 0; i < cellCount; i++) rawElev[i] = bedrockMeters[i] + sedimentMeters[i];
    dSed.fill(0);

    for (let r = 1; r < N - 1; r++) {
      const rowOff = r * N;
      for (let c = 1; c < N - 1; c++) {
        const idx = rowOff + c;
        const sedC = sedimentMeters[idx];
        if (sedC <= 0.15) continue;
        const h = rawElev[idx];
        if (h <= 0.1) continue;

        const n0 = idx - N, n1 = idx + N, n2 = idx - 1, n3 = idx + 1;
        const e0 = Math.max(0, h - rawElev[n0]);
        const e1 = Math.max(0, h - rawElev[n1]);
        const e2 = Math.max(0, h - rawElev[n2]);
        const e3 = Math.max(0, h - rawElev[n3]);
        const sumE = e0 + e1 + e2 + e3;
        if (sumE <= 0.02) continue;

        // Thick alluvium spreads rapidly across flat basins & piedmont aprons
        const spreadK = Math.min(0.42, 0.16 + Math.min(1, sedC / 14) * 0.26);
        const move = Math.min(sedC * 0.72, sumE * 0.25 * spreadK);
        if (move <= 1e-4) continue;
        dSed[idx] -= move;
        const invS = move / sumE;
        if (e0 > 0) dSed[n0] += e0 * invS;
        if (e1 > 0) dSed[n1] += e1 * invS;
        if (e2 > 0) dSed[n2] += e2 * invS;
        if (e3 > 0) dSed[n3] += e3 * invS;
      }
    }

    for (let i = 0; i < cellCount; i++) {
      sedimentMeters[i] = Math.max(0, sedimentMeters[i] + dSed[i]);
    }
  }

  // Pass 4b: Nonlinear critical-slope hillslope landsliding (widens D8 canyons into V-valleys & sharp ridges)
  // + humid regolith creep (suppressed in arid regions to preserve sharp mesa/cuesta cliffs!)
  for (let pass = 0; pass < diffPasses; pass++) {
    for (let i = 0; i < cellCount; i++) rawElev[i] = bedrockMeters[i] + sedimentMeters[i];
    dBed.fill(0);
    dSed.fill(0);
    const landslideRate = clamp(diffBase * 1.15, 0.12, 0.48);

    for (let r = 1; r < N - 1; r++) {
      const rowOff = r * N;
      for (let c = 1; c < N - 1; c++) {
        const idx = rowOff + c;
        const h = rawElev[idx];
        if (h <= 0.25) continue;

        const talusH = reposeTanByRock[rockType[idx]] * cellSizeM;
        const n0 = idx - N, n1 = idx + N, n2 = idx - 1, n3 = idx + 1;
        const e0 = Math.max(0, h - rawElev[n0] - talusH);
        const e1 = Math.max(0, h - rawElev[n1] - talusH);
        const e2 = Math.max(0, h - rawElev[n2] - talusH);
        const e3 = Math.max(0, h - rawElev[n3] - talusH);
        const sumEx = e0 + e1 + e2 + e3;

        if (sumEx > 0) {
          const maxEx = Math.max(e0, e1, e2, e3);
          const avail = Math.max(0, h - 0.18);
          const move = Math.min(avail, Math.min(maxEx * 0.48, sumEx * 0.25) * landslideRate);
          if (move <= 1e-4) continue;
          const fromSed = Math.min(sedimentMeters[idx], move);
          const fromBed = move - fromSed;
          dSed[idx] -= fromSed;
          dBed[idx] -= fromBed;
          cumulativeErosionMeters[idx] += fromBed;
          const invSum = move / sumEx;
          if (e0 > 0) dSed[n0] += e0 * invSum;
          if (e1 > 0) dSed[n1] += e1 * invSum;
          if (e2 > 0) dSed[n2] += e2 * invSum;
          if (e3 > 0) dSed[n3] += e3 * invSum;
        } else {
          // Humid hillslope soil creep + subtle universal crest rounding:
          // softens 1-cell razor fins into broad-shouldered spurs while preserving arid scarps & alluvial plains
          const avgNb = (rawElev[n0] + rawElev[n1] + rawElev[n2] + rawElev[n3]) * 0.25;
          const lap = avgNb - h;
          const isHumidSoft = precipMmYr[idx] > 450 && hardness[idx] < 0.78;
          const humidK = isHumidSoft
            ? Math.min(0.11, ((precipMmYr[idx] - 450) / 1500) * 0.11)
            : 0;
          // Arid/hard rock only gets subtle convex crest rounding (lap < 0), preserving angular cliffs & valleys
          const creepK = (lap < 0 ? Math.max(0.028, humidK) : humidK) * Math.min(1.5, dtMyr * 6);
          if (creepK > 0) {
            const dc = lap * creepK;
            if (dc > 0) {
              dSed[idx] += dc;
            } else {
              const rem = Math.min(Math.max(0, h - 0.18), -dc);
              const fromSed = Math.min(sedimentMeters[idx], rem);
              dSed[idx] -= fromSed;
              dBed[idx] -= (rem - fromSed) * 0.5;
            }
          }
        }
      }
    }

    for (let i = 0; i < cellCount; i++) {
      bedrockMeters[i] += dBed[i];
      sedimentMeters[i] = Math.max(0, sedimentMeters[i] + dSed[i]);
    }
  }

  // -------------------------------------------------------------------------
  // 5. Optional JMA-style Davies Sponge Halo Relaxation (nested L2 only)
  // -------------------------------------------------------------------------
  if (options.parentBedrock && options.parentSediment) {
    applyDaviesSpongeRelaxation(
      bedrockMeters,
      sedimentMeters,
      options.parentBedrock,
      options.parentSediment,
      N,
      grid.haloCells,
      options.spongeLambda ?? 0.38,
    );
  }
}

/**
 * Bilinearly resamples a square Float32Array field from srcSize x srcSize to dstSize x dstSize.
 */
export function resampleSquareField(
  src: Float32Array,
  srcSize: number,
  dstSize: number,
  clampNonNegative = false,
): Float32Array {
  if (srcSize === dstSize) {
    const out = new Float32Array(src);
    if (clampNonNegative) {
      for (let i = 0; i < out.length; i++) if (out[i] < 0) out[i] = 0;
    }
    return out;
  }
  const dst = new Float32Array(dstSize * dstSize);
  const scale = (srcSize - 1) / Math.max(1, dstSize - 1);
  const maxS = srcSize - 1;

  for (let r = 0; r < dstSize; r++) {
    const sf = r * scale;
    const r0 = Math.floor(sf);
    const r1 = r0 < maxS ? r0 + 1 : maxS;
    const fy = sf - r0;
    const ify = 1 - fy;
    const sOff0 = r0 * srcSize;
    const sOff1 = r1 * srcSize;
    const dOff = r * dstSize;

    for (let c = 0; c < dstSize; c++) {
      const cf = c * scale;
      const c0 = Math.floor(cf);
      const c1 = c0 < maxS ? c0 + 1 : maxS;
      const fx = cf - c0;
      const ifx = 1 - fx;
      let v =
        src[sOff0 + c0] * ifx * ify +
        src[sOff0 + c1] * fx * ify +
        src[sOff1 + c0] * ifx * fy +
        src[sOff1 + c1] * fx * fy;
      if (clampNonNegative && v < 0) v = 0;
      dst[dOff + c] = v;
    }
  }
  return dst;
}

function resampleNearestUint8(src: Uint8Array, srcSize: number, dstSize: number): Uint8Array {
  if (srcSize === dstSize) return new Uint8Array(src);
  const dst = new Uint8Array(dstSize * dstSize);
  const scale = (srcSize - 1) / Math.max(1, dstSize - 1);
  const maxS = srcSize - 1;
  for (let r = 0; r < dstSize; r++) {
    const sr = Math.min(maxS, Math.round(r * scale));
    const sOff = sr * srcSize;
    const dOff = r * dstSize;
    for (let c = 0; c < dstSize; c++) {
      const sc = Math.min(maxS, Math.round(c * scale));
      dst[dOff + c] = src[sOff + sc];
    }
  }
  return dst;
}

/**
 * Downsamples a full padded EvolutionGrid into a coarse multigrid level (e.g. 160x160 or 320x320)
 * preserving unit sphere normals, categorical rockType, and perimeter river inlets.
 */
export function buildDownsampledEvolutionGrid(
  full: EvolutionGrid,
  targetSize: number,
  targetHalo: number,
): EvolutionGrid {
  const N = targetSize;
  const cellCount = N * N;
  const paddedSpanKm = full.cellSizeKm * (full.size - 1);
  const targetCellKm = paddedSpanKm / Math.max(1, N - 1);

  const nx = resampleSquareField(full.nx, full.size, N, false);
  const ny = resampleSquareField(full.ny, full.size, N, false);
  const nz = resampleSquareField(full.nz, full.size, N, false);
  for (let i = 0; i < cellCount; i++) {
    const len = Math.hypot(nx[i], ny[i], nz[i]) || 1;
    nx[i] /= len;
    ny[i] /= len;
    nz[i] /= len;
  }

  // Conserve boundary river inflows onto the coarse perimeter cells
  const boundaryInflow = new Float32Array(cellCount);
  const inletMask = new Uint8Array(cellCount);
  const fN = full.size;
  const invScale = (N - 1) / Math.max(1, fN - 1);
  for (let r = 0; r < fN; r++) {
    const rowOff = r * fN;
    for (let c = 0; c < fN; c++) {
      const idx = rowOff + c;
      const bi = full.boundaryInflow[idx];
      const im = full.inletMask[idx];
      if (bi > 0 || im > 0) {
        const cr = Math.min(N - 1, Math.round(r * invScale));
        const cc = Math.min(N - 1, Math.round(c * invScale));
        const cIdx = cr * N + cc;
        if (bi > boundaryInflow[cIdx]) boundaryInflow[cIdx] = bi;
        if (im > 0) inletMask[cIdx] = 1;
      }
    }
  }

  return {
    size: N,
    haloCells: targetHalo,
    spanKm: full.spanKm,
    cellSizeKm: targetCellKm,
    radiusKm: full.radiusKm,
    seed: full.seed,
    nx,
    ny,
    nz,
    bedrockMeters: resampleSquareField(full.bedrockMeters, full.size, N, false),
    sedimentMeters: resampleSquareField(full.sedimentMeters, full.size, N, true),
    rockType: resampleNearestUint8(full.rockType, full.size, N),
    baseHardness: resampleSquareField(full.baseHardness, full.size, N, true),
    hardness: resampleSquareField(full.hardness, full.size, N, true),
    strataLayer: resampleSquareField(full.strataLayer, full.size, N, true),
    volcanism: resampleSquareField(full.volcanism, full.size, N, true),
    baseUpliftRate: resampleSquareField(full.baseUpliftRate, full.size, N, false),
    upliftRate: resampleSquareField(full.upliftRate, full.size, N, false),
    precipMmYr: resampleSquareField(full.precipMmYr, full.size, N, true),
    tempC: resampleSquareField(full.tempC, full.size, N, false),
    boundaryInflow,
    inletMask,
    flowAccum: new Float32Array(cellCount),
    waterDepthMeters: new Float32Array(cellCount),
    cumulativeUpliftMeters: resampleSquareField(full.cumulativeUpliftMeters, full.size, N, false),
    cumulativeErosionMeters: resampleSquareField(full.cumulativeErosionMeters, full.size, N, true),
  };
}

/**
 * Prolongs (upsamples) evolved dynamic fields from a coarse multigrid level into a finer EvolutionGrid,
 * adding an optional subtle symmetry-breaking micro-perturbation on land to seed fine-scale tributaries.
 */
export function prolongIntoEvolutionGrid(
  coarse: EvolutionGrid,
  fine: EvolutionGrid,
  sampler?: TectonicForcingSampler,
  microPerturbScale = 0.25,
): void {
  const N = fine.size;
  fine.bedrockMeters.set(resampleSquareField(coarse.bedrockMeters, coarse.size, N, false));
  fine.sedimentMeters.set(resampleSquareField(coarse.sedimentMeters, coarse.size, N, true));
  fine.cumulativeUpliftMeters.set(resampleSquareField(coarse.cumulativeUpliftMeters, coarse.size, N, false));
  fine.cumulativeErosionMeters.set(resampleSquareField(coarse.cumulativeErosionMeters, coarse.size, N, true));

  if (sampler && microPerturbScale > 0) {
    const cellCount = N * N;
    for (let i = 0; i < cellCount; i++) {
      const e = fine.bedrockMeters[i] + fine.sedimentMeters[i];
      if (e > 2.0 && fine.sedimentMeters[i] < 4.0) {
        const d = sampler.sampleInitialMicroSeedM(fine.nx[i], fine.ny[i], fine.nz[i], e) * microPerturbScale;
        fine.bedrockMeters[i] += d;
      }
    }
  }
}

/**
 * Extracts compact static fields from a coarse parent EvolutionGrid so a cloned RegionTimeHistory
 * can advance forward in time during nested L2 "+1.0 Myr" extensions without re-running full 512x512 L1.
 */
export function extractParentStaticFields(
  coarseGrid: EvolutionGrid,
  centerLat: number,
  centerLon: number,
): ParentHistoryStaticFields {
  return {
    centerLat,
    centerLon,
    radiusKm: coarseGrid.radiusKm,
    seed: coarseGrid.seed,
    rockType: new Uint8Array(coarseGrid.rockType),
    baseHardness: new Float32Array(coarseGrid.baseHardness),
    volcanism: new Float32Array(coarseGrid.volcanism),
    baseUpliftRate: new Float32Array(coarseGrid.baseUpliftRate),
    precipMmYr: new Float32Array(coarseGrid.precipMmYr),
    tempC: new Float32Array(coarseGrid.tempC),
    boundaryInflow: new Float32Array(coarseGrid.boundaryInflow),
    inletMask: new Uint8Array(coarseGrid.inletMask),
  };
}

/**
 * Advances a private cloned RegionTimeHistory forward by deltaMyr on its compact coarse grid
 * (typically 160x160, ~60-80ms for +1.0 Myr) so nested L2 extensions stay boundary-consistent!
 */
export function advanceParentHistoryCoarse(
  history: RegionTimeHistory,
  sampler: TectonicForcingSampler,
  profile: WorldviewProfile,
  deltaMyr: number,
  upliftActive: boolean,
  steps = 6,
): RegionTimeHistory {
  const sf = history.staticFields;
  if (!sf || history.frames.length === 0 || deltaMyr <= 0) return history;

  const N = history.historySize;
  const cellCount = N * N;
  const lastFrame = history.frames[history.frames.length - 1];
  const cellKm = history.paddedSpanKm / Math.max(1, N - 1);
  const half = (N - 1) * 0.5;
  const safeR = Math.max(100, sf.radiusKm);

  const cosLat = Math.cos(sf.centerLat);
  const cx = cosLat * Math.cos(sf.centerLon);
  const cy = Math.sin(sf.centerLat);
  const cz = cosLat * Math.sin(sf.centerLon);
  const { east, north } = getLocalTangentBasis(cx, cy, cz);

  const nx = new Float32Array(cellCount);
  const ny = new Float32Array(cellCount);
  const nz = new Float32Array(cellCount);
  for (let r = 0; r < N; r++) {
    const dyKm = (half - r) * cellKm;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const dxKm = (c - half) * cellKm;
      const distKm = Math.hypot(dxKm, dyKm);
      let px = cx, py = cy, pz = cz;
      if (distKm >= 1e-6) {
        const ang = distKm / safeR;
        const sinA = Math.sin(ang);
        const cosA = Math.cos(ang);
        const ux = dxKm / distKm;
        const uy = dyKm / distKm;
        const tx = east[0] * ux + north[0] * uy;
        const ty = east[1] * ux + north[1] * uy;
        const tz = east[2] * ux + north[2] * uy;
        px = cx * cosA + tx * sinA;
        py = cy * cosA + ty * sinA;
        pz = cz * cosA + tz * sinA;
        const len = Math.hypot(px, py, pz) || 1;
        px /= len; py /= len; pz /= len;
      }
      const idx = rowOff + c;
      nx[idx] = px; ny[idx] = py; nz[idx] = pz;
    }
  }

  const coarseGrid: EvolutionGrid = {
    size: N,
    haloCells: Math.max(2, Math.round(N * 0.1)),
    spanKm: history.paddedSpanKm * 0.8,
    cellSizeKm: cellKm,
    radiusKm: sf.radiusKm,
    seed: sf.seed,
    nx,
    ny,
    nz,
    bedrockMeters: new Float32Array(lastFrame.bedrockMeters),
    sedimentMeters: new Float32Array(lastFrame.sedimentMeters),
    rockType: new Uint8Array(sf.rockType),
    baseHardness: new Float32Array(sf.baseHardness),
    hardness: new Float32Array(sf.baseHardness),
    strataLayer: new Float32Array(cellCount).fill(0.5),
    volcanism: new Float32Array(sf.volcanism),
    baseUpliftRate: new Float32Array(sf.baseUpliftRate),
    upliftRate: new Float32Array(sf.baseUpliftRate),
    precipMmYr: new Float32Array(sf.precipMmYr),
    tempC: new Float32Array(sf.tempC),
    boundaryInflow: new Float32Array(sf.boundaryInflow),
    inletMask: new Uint8Array(sf.inletMask),
    flowAccum: new Float32Array(lastFrame.flowAccum),
    waterDepthMeters: new Float32Array(cellCount),
    cumulativeUpliftMeters: new Float32Array(cellCount),
    cumulativeErosionMeters: new Float32Array(cellCount),
  };

  const scratch = createEvolutionScratch(N);
  const dt = deltaMyr / steps;
  const newFrames = [...history.frames];
  let curTime = lastFrame.timeMyr;
  const midStep = Math.floor(steps / 2);

  for (let s = 1; s <= steps; s++) {
    stepGeologicalEpoch(coarseGrid, scratch, sampler, profile, dt, upliftActive);
    curTime += dt;
    if (s === midStep || s === steps) {
      newFrames.push({
        timeMyr: Number(curTime.toFixed(3)),
        bedrockMeters: new Float32Array(coarseGrid.bedrockMeters),
        sedimentMeters: new Float32Array(coarseGrid.sedimentMeters),
        flowAccum: new Float32Array(coarseGrid.flowAccum),
      });
    }
  }

  return {
    ...history,
    totalTimeMyr: Number(curTime.toFixed(3)),
    frames: newFrames,
  };
}

/**
 * Captures a compact downsampled snapshot (bedrock, sediment, flowAccum) for RegionTimeHistory.
 */
export function downsampleEvolutionSnapshot(
  grid: EvolutionGrid,
  targetSize: number,
  timeMyr: number,
): TectonicHistoryFrame {
  return {
    timeMyr,
    bedrockMeters: resampleSquareField(grid.bedrockMeters, grid.size, targetSize, false),
    sedimentMeters: resampleSquareField(grid.sedimentMeters, grid.size, targetSize, true),
    flowAccum: resampleSquareField(grid.flowAccum, grid.size, targetSize, true),
  };
}

/**
 * Crops the interior (excluding haloCells) and resamples to previewSize x previewSize for live timeline scrubbing.
 */
export function extractCroppedPreviewField(
  src: Float32Array,
  paddedSize: number,
  haloCells: number,
  previewSize: number,
  clampNonNegative = false,
): Float32Array {
  const res = paddedSize - 2 * haloCells;
  const dst = new Float32Array(previewSize * previewSize);
  const scale = (res - 1) / Math.max(1, previewSize - 1);
  const maxR = paddedSize - 1;

  for (let r = 0; r < previewSize; r++) {
    const sf = haloCells + r * scale;
    const r0 = Math.min(maxR, Math.floor(sf));
    const r1 = Math.min(maxR, r0 + 1);
    const fy = sf - r0;
    const ify = 1 - fy;
    const sOff0 = r0 * paddedSize;
    const sOff1 = r1 * paddedSize;
    const dOff = r * previewSize;

    for (let c = 0; c < previewSize; c++) {
      const cf = haloCells + c * scale;
      const c0 = Math.min(maxR, Math.floor(cf));
      const c1 = Math.min(maxR, c0 + 1);
      const fx = cf - c0;
      const ifx = 1 - fx;
      let v =
        src[sOff0 + c0] * ifx * ify +
        src[sOff0 + c1] * fx * ify +
        src[sOff1 + c0] * ifx * fy +
        src[sOff1 + c1] * fx * fy;
      if (clampNonNegative && v < 0) v = 0;
      dst[dOff + c] = v;
    }
  }
  return dst;
}
