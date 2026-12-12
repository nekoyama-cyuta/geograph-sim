import { createRng } from '../math/prng';
import type { WorldviewProfile } from '../worldview/types';
import { computeRegionHydrology } from './regionHydrology';
import type { RegionWorkGrid } from './types';

// Normalized 3x3 radial erosion brush offsets & weights (sum = 1.0)
const BRUSH_DR = [-1, -1, -1, 0, 0, 0, 1, 1, 1];
const BRUSH_DC = [-1, 0, 1, -1, 0, 1, -1, 0, 1];
const BRUSH_W = [
  0.0625, 0.125, 0.0625,
  0.125,  0.25,  0.125,
  0.0625, 0.125, 0.0625,
];

export function applyDropletErosion(
  work: RegionWorkGrid,
  profile: WorldviewProfile,
  seed: string,
  dropletCount: number,
): void {
  const N = work.paddedSize;
  const { bedrockMeters, sedimentMeters, hardness, precipMmYr } = work;
  if (N < 6 || dropletCount <= 0) return;

  const rng = createRng(`${seed}:l1-droplets:${N}`);

  // Maintain total elevation cache for fast bilinear gradient & height lookup
  const elev = new Float32Array(work.cellCount);
  for (let i = 0; i < work.cellCount; i++) {
    elev[i] = bedrockMeters[i] + sedimentMeters[i];
  }

  const inertia = 0.25;
  const capacityFactor = 1.8;
  const minSlopeM = 1.2;
  const depositSpeed = 0.28;
  const erodeSpeed = 0.08 * Math.max(0.25, profile.erosion.streamPowerK / 0.018);
  const evaporateSpeed = 0.035;
  const maxLifetime = Math.min(56, Math.max(24, Math.floor(N * 0.12)));
  const maxErodePerStep = 24.0;
  const minCoord = 1.5;
  const maxCoord = N - 2.5;

  const depositAt = (idx: number, amount: number): void => {
    if (amount <= 0) return;
    sedimentMeters[idx] += amount;
    elev[idx] += amount;
  };

  const erodeCell = (idx: number, amount: number): void => {
    if (amount <= 0) return;
    const sed = sedimentMeters[idx];
    const fromSed = sed >= amount ? amount : sed;
    sedimentMeters[idx] = Math.max(0, sed - fromSed);
    const rem = amount - fromSed;
    if (rem > 0) {
      bedrockMeters[idx] -= rem;
    }
    elev[idx] = bedrockMeters[idx] + sedimentMeters[idx];
  };

  for (let d = 0; d < dropletCount; d++) {
    let px = minCoord + rng.nextFloat() * (maxCoord - minCoord);
    let py = minCoord + rng.nextFloat() * (maxCoord - minCoord);

    const startCol = px | 0;
    const startRow = py | 0;
    const startIdx = startRow * N + startCol;
    if (elev[startIdx] <= 2) continue;

    // Rainfall-weighted initial droplet water volume
    const localRain = precipMmYr[startIdx];
    let water = 0.35 + 1.15 * Math.min(1, localRain / 1500);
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
      const i00 = row * N + col;
      const i10 = i00 + 1;
      const i01 = i00 + N;
      const i11 = i01 + 1;

      const h00 = elev[i00];
      const h10 = elev[i10];
      const h01 = elev[i01];
      const h11 = elev[i11];

      const gx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy;
      const gy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx;
      const oldH =
        h00 * (1 - fx) * (1 - fy) +
        h10 * fx * (1 - fy) +
        h01 * (1 - fx) * fy +
        h11 * fx * fy;

      if (oldH <= 0) break;

      dirX = dirX * inertia - gx * (1 - inertia);
      dirY = dirY * inertia - gy * (1 - inertia);
      const len = Math.hypot(dirX, dirY);
      if (len < 1e-5) {
        const ang = rng.nextFloat() * Math.PI * 2;
        dirX = Math.cos(ang);
        dirY = Math.sin(ang);
      } else {
        dirX /= len;
        dirY /= len;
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

      // Entering sea/shoreline: deposit alluvial delta and terminate droplet
      if (newH <= 0) {
        if (carriedSed > 0) {
          const dep = Math.min(8, carriedSed * 0.65);
          depositAt(i00, dep * (1 - fx) * (1 - fy));
          depositAt(i10, dep * fx * (1 - fy));
          depositAt(i01, dep * (1 - fx) * fy);
          depositAt(i11, dep * fx * fy);
        }
        break;
      }

      const deltaH = newH - oldH;
      const capacity = Math.max(-deltaH, minSlopeM) * speed * water * capacityFactor;

      if (carriedSed > capacity || deltaH > 0) {
        const dep = deltaH > 0
          ? Math.min(deltaH, carriedSed)
          : (carriedSed - capacity) * depositSpeed;
        carriedSed = Math.max(0, carriedSed - dep);
        depositAt(i00, dep * (1 - fx) * (1 - fy));
        depositAt(i10, dep * fx * (1 - fy));
        depositAt(i01, dep * (1 - fx) * fy);
        depositAt(i11, dep * fx * fy);
      } else {
        const hard = Math.max(0.1, Math.min(1.0, hardness[i00] || 0.5));
        const rockFactor = Math.pow(1.18 - hard, 1.45);
        const rawErode = (capacity - carriedSed) * erodeSpeed * rockFactor;
        const erodeAmt = Math.max(0, Math.min(rawErode, -deltaH * 0.85, maxErodePerStep));

        if (erodeAmt > 1e-4) {
          for (let b = 0; b < 9; b++) {
            const br = row + BRUSH_DR[b];
            const bc = col + BRUSH_DC[b];
            erodeCell(br * N + bc, erodeAmt * BRUSH_W[b]);
          }
          carriedSed += erodeAmt;
        }
      }

      speed = Math.sqrt(Math.max(0.05, speed * speed + Math.max(-15, Math.min(40, -deltaH * 0.2))));
      water *= 1 - evaporateSpeed;
      if (water < 0.04) break;
      px = nx;
      py = ny;
    }
  }
}

export function applyRegionFluvialAndThermalErosion(
  work: RegionWorkGrid,
  profile: WorldviewProfile,
  _seed: string,
): void {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellSizeM = Math.max(10, work.cellSizeKm * 1000);
  const { bedrockMeters, sedimentMeters, hardness, rockType, tempC } = work;

  const reposeTanByRock = new Float32Array(8).fill(0.65);
  for (const rDef of profile.lithology) {
    reposeTanByRock[rDef.id] = Math.tan((rDef.reposeAngleDeg * Math.PI) / 180) * 0.55;
  }

  const kBase = Math.max(0, profile.erosion.streamPowerK);
  const diffBase = Math.max(0, Math.min(0.45, profile.erosion.thermalDiffusion));
  const glacierTemp = profile.erosion.glacierTempThresholdC;

  // 2 coupled passes of D8 Stream-Power river valley carving + repose-angle thermal diffusion
  const passes = 2;
  const elev = new Float32Array(cellCount);
  const sedLoad = new Float32Array(cellCount);
  const dBed = new Float32Array(cellCount);
  const dSed = new Float32Array(cellCount);

  for (let pass = 0; pass < passes; pass++) {
    const hydro = computeRegionHydrology(work, profile);
    const { receiver, topoOrder } = hydro;

    for (let i = 0; i < cellCount; i++) {
      elev[i] = bedrockMeters[i] + sedimentMeters[i];
    }
    sedLoad.fill(0);
    dBed.fill(0);
    dSed.fill(0);

    for (let k = 0; k < topoOrder.length; k++) {
      const u = topoOrder[k];
      const r = receiver[u];
      const hU = elev[u];
      if (hU <= 0 || r < 0 || work.isLake[u] === 1) continue;

      const hR = elev[r];
      const dropM = Math.max(0, hU - hR);
      const ur = (u / N) | 0;
      const uc = u - ur * N;
      const rr = (r / N) | 0;
      const rc = r - rr * N;
      const isDiag = ur !== rr && uc !== rc;
      const distM = isDiag ? cellSizeM * Math.SQRT2 : cellSizeM;
      const slope = dropM / distM;
      const discharge = Math.max(0, work.flowAccum[u]);
      const hard = Math.max(0.1, Math.min(1.0, hardness[u] || 0.5));

      const rockFactor = Math.pow(1.18 - hard, 1.4);
      const glacierBoost = tempC[u] <= glacierTemp && hU > 900 ? 1.2 : 1.0;

      const rawInc =
        kBase * 58 * rockFactor * glacierBoost * Math.pow(discharge, 0.36) * Math.pow(slope, 1.05);
      const inc = Math.max(0, Math.min(85, dropM * 0.4, rawInc));

      let load = sedLoad[u];
      if (inc > 0) {
        const curSed = Math.max(0, sedimentMeters[u] + dSed[u]);
        const fromSed = Math.min(curSed, inc * 1.3);
        const rem = Math.max(0, inc - fromSed * 0.76);
        dSed[u] -= fromSed;
        dBed[u] -= rem;
        load += (fromSed + rem) * 0.65;
      }

      const isTerminal = hR <= 0 || work.isLake[r] === 1;
      const depositFrac = isTerminal ? 0.5 : slope < 0.025 ? (1 - slope / 0.025) * 0.38 : 0.03;
      const deposited = Math.min(22, load * depositFrac);
      if (deposited > 0) {
        dSed[u] += deposited;
        load -= deposited;
      }
      if (load > 0) {
        sedLoad[r] += load * 0.85;
      }
    }

    for (let i = 0; i < cellCount; i++) {
      bedrockMeters[i] += dBed[i];
      sedimentMeters[i] = Math.max(0, sedimentMeters[i] + dSed[i]);
      elev[i] = bedrockMeters[i] + sedimentMeters[i];
    }

    // Rock-repose-angle thermal diffusion (talus creep)
    if (diffBase > 1e-4) {
      dSed.fill(0);
      dBed.fill(0);
      const rate = diffBase * 0.42;

      for (let r = 1; r < N - 1; r++) {
        const rowOff = r * N;
        for (let c = 1; c < N - 1; c++) {
          const idx = rowOff + c;
          const h = elev[idx];
          if (h <= 0 || work.isLake[idx] === 1) continue;
          const talusH = reposeTanByRock[rockType[idx]] * cellSizeM;

          const n0 = idx - N;
          const n1 = idx + N;
          const n2 = idx - 1;
          const n3 = idx + 1;
          const neighbors = [n0, n1, n2, n3];

          let maxDiff = 0;
          let sumExcess = 0;
          for (let m = 0; m < 4; m++) {
            const diff = h - elev[neighbors[m]];
            if (diff > talusH) {
              const ex = diff - talusH;
              sumExcess += ex;
              if (ex > maxDiff) maxDiff = ex;
            }
          }
          if (sumExcess > 0) {
            const moveTotal = Math.min(maxDiff * 0.5, sumExcess * 0.25) * rate;
            const curSed = sedimentMeters[idx];
            const fromSed = Math.min(curSed, moveTotal);
            dSed[idx] -= fromSed;
            dBed[idx] -= moveTotal - fromSed;
            for (let m = 0; m < 4; m++) {
              const nb = neighbors[m];
              const diff = h - elev[nb];
              if (diff > talusH) {
                dSed[nb] += moveTotal * ((diff - talusH) / sumExcess);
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
  }
}
