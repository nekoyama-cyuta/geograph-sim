import { createRng } from '../math/prng';
import type { WorldviewProfile } from '../worldview/types';
import { computeBasinHydrology } from './basinHydrology';
import type { BasinWorkGrid } from './types';

// Normalized 3x3 radial erosion brush offsets & weights (sum = 1.0)
const BRUSH_DR = [-1, -1, -1, 0, 0, 0, 1, 1, 1];
const BRUSH_DC = [-1, 0, 1, -1, 0, 1, -1, 0, 1];
const BRUSH_W = [
  0.0625, 0.125, 0.0625,
  0.125,  0.25,  0.125,
  0.0625, 0.125, 0.0625,
];

export function applyBasinDropletErosion(
  work: BasinWorkGrid,
  profile: WorldviewProfile,
  seed: string,
  dropletCount: number,
): void {
  const N = work.paddedSize;
  const { bedrockMeters, sedimentMeters, hardness, precipMmYr } = work;
  if (N < 6 || dropletCount <= 0) return;

  const rng = createRng(`${seed}:l2-droplets:${N}`);

  const elev = new Float32Array(work.cellCount);
  for (let i = 0; i < work.cellCount; i++) {
    elev[i] = bedrockMeters[i] + sedimentMeters[i];
  }

  const inertia = 0.22;
  const oneMinusInertia = 1 - inertia;
  const capacityFactor = 1.85;
  const minSlopeM = 0.24;
  const depositSpeed = 0.28;
  const erodeSpeed = 0.125 * Math.max(0.25, profile.erosion.streamPowerK / 0.018);
  const evaporateFactor = 1 - 0.024;
  // Longer droplet lifetimes carve interconnected downhill dendritic gullies & spurs perpendicular to contours
  const maxLifetime = Math.min(76, Math.max(36, Math.floor(N * 0.12)));
  const maxErodePerStep = 8.5;
  const minCoord = 1.5;
  const spanCoord = N - 2.5 - minCoord;

  for (let d = 0; d < dropletCount; d++) {
    let px = minCoord + rng.nextFloat() * spanCoord;
    let py = minCoord + rng.nextFloat() * spanCoord;

    const startIdx = (py | 0) * N + (px | 0);
    if (elev[startIdx] <= 0.5) continue;

    const localRain = precipMmYr[startIdx];
    let water = 0.35 + 1.15 * (localRain < 1600 ? localRain / 1600 : 1);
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
      if (oldH <= 0) break;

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

      // Shoreline alluvial delta deposition
      if (newH <= 0) {
        if (carriedSed > 0) {
          const dep = carriedSed * 0.65 < 3.5 ? carriedSed * 0.65 : 3.5;
          const d00 = dep * ifx * ify;
          const d10 = dep * fx * ify;
          const d01 = dep * ifx * fy;
          const d11 = dep * fx * fy;
          sedimentMeters[i00] += d00; elev[i00] += d00;
          sedimentMeters[i10] += d10; elev[i10] += d10;
          sedimentMeters[i01] += d01; elev[i01] += d01;
          sedimentMeters[i11] += d11; elev[i11] += d11;
        }
        break;
      }

      const deltaH = newH - oldH;
      const slopeVal = -deltaH > minSlopeM ? -deltaH : minSlopeM;
      const capacity = slopeVal * speed * water * capacityFactor;

      if (carriedSed > capacity || deltaH > 0) {
        const dep = deltaH > 0
          ? (deltaH < carriedSed ? deltaH : carriedSed)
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
        // Strata-coupled differential erodibility: soft shale erodes significantly faster than hard caprock
        const rockFactor = Math.pow(1.16 - hard, 1.65);
        let erodeAmt = (capacity - carriedSed) * erodeSpeed * rockFactor;
        const capH = -deltaH * 0.82;
        if (erodeAmt > capH) erodeAmt = capH;
        if (erodeAmt > maxErodePerStep) erodeAmt = maxErodePerStep;

        if (erodeAmt > 1e-4) {
          for (let b = 0; b < 9; b++) {
            const cIdx = (row + BRUSH_DR[b]) * N + (col + BRUSH_DC[b]);
            const amt = erodeAmt * BRUSH_W[b];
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

      const accel = -deltaH * 0.35;
      const clampedAccel = accel < -12 ? -12 : accel > 32 ? 32 : accel;
      const sp2 = speed * speed + clampedAccel;
      speed = Math.sqrt(sp2 > 0.05 ? sp2 : 0.05);
      water *= evaporateFactor;
      if (water < 0.04) break;
      px = nx;
      py = ny;
    }
  }
}

export function applyBasinFluvialAndTalusErosion(
  work: BasinWorkGrid,
  profile: WorldviewProfile,
  _seed: string,
): void {
  const N = work.paddedSize;
  const cellCount = work.cellCount;
  const cellSizeM = Math.max(5, work.cellSizeKm * 1000);
  const { bedrockMeters, sedimentMeters, hardness, rockType, tempC } = work;

  const reposeTanByRock = new Float32Array(8).fill(0.85);
  for (const rDef of profile.lithology) {
    reposeTanByRock[rDef.id] = Math.tan((rDef.reposeAngleDeg * Math.PI) / 180) * 0.82;
  }

  const kBase = Math.max(0, profile.erosion.streamPowerK);
  const diffBase = Math.max(0, Math.min(0.45, profile.erosion.thermalDiffusion));
  const glacierTemp = profile.erosion.glacierTempThresholdC;

  const passes = 2;
  const elev = new Float32Array(cellCount);
  const sedLoad = new Float32Array(cellCount);
  const dBed = new Float32Array(cellCount);
  const dSed = new Float32Array(cellCount);

  for (let pass = 0; pass < passes; pass++) {
    const hydro = computeBasinHydrology(work, profile, false);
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
      const dropM = hU > hR ? hU - hR : 0;
      const ur = (u / N) | 0;
      const uc = u - ur * N;
      const rr = (r / N) | 0;
      const rc = r - rr * N;
      const distM = ur !== rr && uc !== rc ? cellSizeM * Math.SQRT2 : cellSizeM;
      const slope = dropM / distM;
      const discharge = work.flowAccum[u] > 0 ? work.flowAccum[u] : 0;
      const hRaw = hardness[u] || 0.5;
      const hard = hRaw < 0.1 ? 0.1 : hRaw > 1.0 ? 1.0 : hRaw;

      const rockFactor = Math.pow(1.16 - hard, 1.55);
      const glacierBoost = tempC[u] <= glacierTemp && hU > 900 ? 1.25 : 1.0;

      const rawInc =
        kBase * 18 * rockFactor * glacierBoost * Math.pow(discharge, 0.34) * Math.pow(slope, 1.05);
      const inc = Math.max(0, Math.min(26, dropM * 0.38, rawInc));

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
      const depositFrac = isTerminal ? 0.55 : slope < 0.03 ? (1 - slope / 0.03) * 0.42 : 0.03;
      const deposited = Math.min(8, load * depositFrac);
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

    // Rock-repose-angle thermal talus diffusion (forms talus aprons below strata ledges & cliffs)
    if (diffBase > 1e-4) {
      dSed.fill(0);
      dBed.fill(0);
      const rate = diffBase * 0.52;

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

          const d0 = h - elev[n0] - talusH;
          const d1 = h - elev[n1] - talusH;
          const d2 = h - elev[n2] - talusH;
          const d3 = h - elev[n3] - talusH;

          const e0 = d0 > 0 ? d0 : 0;
          const e1 = d1 > 0 ? d1 : 0;
          const e2 = d2 > 0 ? d2 : 0;
          const e3 = d3 > 0 ? d3 : 0;
          const sumExcess = e0 + e1 + e2 + e3;
          if (sumExcess > 0) {
            const maxEx = Math.max(e0, e1, e2, e3);
            const moveTotal = Math.min(maxEx * 0.5, sumExcess * 0.25) * rate;
            const curSed = sedimentMeters[idx];
            const fromSed = Math.min(curSed, moveTotal);
            dSed[idx] -= fromSed;
            dBed[idx] -= moveTotal - fromSed;
            const invSum = moveTotal / sumExcess;
            if (e0 > 0) dSed[n0] += e0 * invSum;
            if (e1 > 0) dSed[n1] += e1 * invSum;
            if (e2 > 0) dSed[n2] += e2 * invSum;
            if (e3 > 0) dSed[n3] += e3 * invSum;
          } else if (work.precipMmYr[idx] > 480 && work.hardness[idx] < 0.72) {
            // Humid hillslope soil creep: gently rounds convex soil-mantled ridges between sharp V-valleys
            const avgNb = (elev[n0] + elev[n1] + elev[n2] + elev[n3]) * 0.25;
            const lap = avgNb - h;
            const creepK = Math.min(0.14, ((work.precipMmYr[idx] - 480) / 1400) * 0.14);
            const deltaCreep = lap * creepK;
            if (deltaCreep > 0) {
              dSed[idx] += deltaCreep;
            } else {
              const rem = -deltaCreep;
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
      }
    }
  }
}
