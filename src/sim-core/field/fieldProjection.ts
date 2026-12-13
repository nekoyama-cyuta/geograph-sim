import type { BasinGridState } from '../basin/types';
import { getLocalTangentBasis } from '../math/geodesicGrid';
import { createSphericalNoise } from '../math/sphericalNoise';
import { regionPointToSphereNormal } from '../region/regionProjection';
import type { FieldRequest, FieldWorkGrid } from './types';

function clampIdx(v: number, maxExclusive: number): number {
  return v < 0 ? 0 : v >= maxExclusive ? maxExclusive - 1 : v;
}

function sampleCatmullRomPrecomputed(
  field: Float32Array,
  x0: number, x1: number, x2: number, x3: number,
  y0: number, y1: number, y2: number, y3: number,
  wx0: number, wx1: number, wx2: number, wx3: number,
  wy0: number, wy1: number, wy2: number, wy3: number,
): number {
  const r0 = field[y0 + x0] * wx0 + field[y0 + x1] * wx1 + field[y0 + x2] * wx2 + field[y0 + x3] * wx3;
  const r1 = field[y1 + x0] * wx0 + field[y1 + x1] * wx1 + field[y1 + x2] * wx2 + field[y1 + x3] * wx3;
  const r2 = field[y2 + x0] * wx0 + field[y2 + x1] * wx1 + field[y2 + x2] * wx2 + field[y2 + x3] * wx3;
  const r3 = field[y3 + x0] * wx0 + field[y3 + x1] * wx1 + field[y3 + x2] * wx2 + field[y3 + x3] * wx3;
  return r0 * wy0 + r1 * wy1 + r2 * wy2 + r3 * wy3;
}

export function projectBasinToFieldWorkGrid(
  basin: BasinGridState,
  req: FieldRequest,
  radiusKm = 6371,
): FieldWorkGrid {
  const resolution = Math.max(16, Math.floor(req.resolution));
  const haloCells = Math.max(2, Math.floor(req.haloCells));
  const paddedSize = resolution + 2 * haloCells;
  const cellCount = paddedSize * paddedSize;
  const cellSizeKm = req.spanKm / resolution;

  const bw = basin.width;
  const bh = basin.height;
  const l2CellKm = basin.cellSizeKm;
  const l2HalfIdxX = (bw - 1) * 0.5;
  const l2HalfIdxY = (bh - 1) * 0.5;

  const fieldCenterDxKm = (req.centerCol - l2HalfIdxX) * l2CellKm;
  const fieldCenterDyKm = (l2HalfIdxY - req.centerRow) * l2CellKm;
  const [fcx, fcy, fcz] = regionPointToSphereNormal(
    basin.centerLat,
    basin.centerLon,
    fieldCenterDxKm,
    fieldCenterDyKm,
    radiusKm,
  );
  const centerLat = Math.asin(Math.max(-1, Math.min(1, fcy)));
  const centerLon = Math.atan2(fcz, fcx);

  const nxArr = new Float32Array(cellCount);
  const nyArr = new Float32Array(cellCount);
  const nzArr = new Float32Array(cellCount);
  const baselineL2Elev = new Float32Array(cellCount);
  const bedrockMeters = new Float32Array(cellCount);
  const sedimentMeters = new Float32Array(cellCount);
  const rockType = new Uint8Array(cellCount);
  const hardness = new Float32Array(cellCount);
  const strataLayer = new Float32Array(cellCount);
  const volcanism = new Float32Array(cellCount);
  const tempC = new Float32Array(cellCount);
  const baselineL2TempC = new Float32Array(cellCount);
  const precipMmYr = new Float32Array(cellCount);
  const baselineL2Precip = new Float32Array(cellCount);
  const boundaryInflow = new Float32Array(cellCount);
  const inletMask = new Uint8Array(cellCount);
  const riverCorridorMask = new Float32Array(cellCount);
  const inheritedWaterDepth = new Float32Array(cellCount);
  const inheritedWaterSurf = new Float32Array(cellCount);
  const inheritedIsLake = new Uint8Array(cellCount);

  const warpNoise = createSphericalNoise(`${req.seed}:l3-rock-warp`);
  const sf = Math.max(0.25, radiusKm / 6371);
  const wf1 = 4200 * sf;
  const warpCells = 0.08 / Math.max(0.01, l2CellKm); // ~80 m subtle boundary undulation

  const halfPadded = (paddedSize - 1) * 0.5;
  const ratioCells = cellSizeKm / l2CellKm;
  const safeRadius = Math.max(100, radiusKm);

  const cosBLat = Math.cos(basin.centerLat);
  const bcx = cosBLat * Math.cos(basin.centerLon);
  const bcy = Math.sin(basin.centerLat);
  const bcz = cosBLat * Math.sin(basin.centerLon);
  const { east: bEast, north: bNorth } = getLocalTangentBasis(bcx, bcy, bcz);
  const ex = bEast[0], ey = bEast[1], ez = bEast[2];
  const nox = bNorth[0], noy = bNorth[1], noz = bNorth[2];

  const bwMax = bw - 1;
  const bhMax = bh - 1;

  for (let row = 0; row < paddedSize; row++) {
    const offYCells = row - halfPadded;
    const vL2 = req.centerRow + offYCells * ratioCells;
    const dyBasinKm = fieldCenterDyKm - offYCells * cellSizeKm;

    const cv = vL2 < 0 ? 0 : vL2 > bhMax ? bhMax : vL2;
    const iy = Math.floor(cv);
    const fy = cv - iy;
    const fy2 = fy * fy;
    const fy3 = fy2 * fy;
    const wy0 = 0.5 * (-fy + 2 * fy2 - fy3);
    const wy1 = 0.5 * (2 - 5 * fy2 + 3 * fy3);
    const wy2 = 0.5 * (fy + 4 * fy2 - 3 * fy3);
    const wy3 = 0.5 * (-fy2 + fy3);
    const y0 = clampIdx(iy - 1, bh) * bw;
    const y1 = clampIdx(iy, bh) * bw;
    const y2 = clampIdx(iy + 1, bh) * bw;
    const y3 = clampIdx(iy + 2, bh) * bw;

    const rowOff = row * paddedSize;
    for (let col = 0; col < paddedSize; col++) {
      const offXCells = col - halfPadded;
      const uL2 = req.centerCol + offXCells * ratioCells;
      const dxBasinKm = fieldCenterDxKm + offXCells * cellSizeKm;
      const idx = rowOff + col;

      const distKm = Math.sqrt(dxBasinKm * dxBasinKm + dyBasinKm * dyBasinKm);
      let px = bcx, py = bcy, pz = bcz;
      if (distKm >= 1e-6) {
        const ang = distKm / safeRadius;
        const sinA = Math.sin(ang);
        const cosA = Math.cos(ang);
        const invDist = 1 / distKm;
        const ux = dxBasinKm * invDist;
        const uy = dyBasinKm * invDist;
        const tx = ex * ux + nox * uy;
        const ty = ey * ux + noy * uy;
        const tz = ez * ux + noz * uy;
        px = bcx * cosA + tx * sinA;
        py = bcy * cosA + ty * sinA;
        pz = bcz * cosA + tz * sinA;
        const len = Math.sqrt(px * px + py * py + pz * pz) || 1;
        px /= len; py /= len; pz /= len;
      }
      nxArr[idx] = px;
      nyArr[idx] = py;
      nzArr[idx] = pz;

      const cu = uL2 < 0 ? 0 : uL2 > bwMax ? bwMax : uL2;
      const ix = Math.floor(cu);
      const fx = cu - ix;
      const fx2 = fx * fx;
      const fx3 = fx2 * fx;
      const wx0 = 0.5 * (-fx + 2 * fx2 - fx3);
      const wx1 = 0.5 * (2 - 5 * fx2 + 3 * fx3);
      const wx2 = 0.5 * (fx + 4 * fx2 - 3 * fx3);
      const wx3 = 0.5 * (-fx2 + fx3);
      const x0 = clampIdx(ix - 1, bw);
      const x1 = clampIdx(ix, bw);
      const x2 = clampIdx(ix + 1, bw);
      const x3 = clampIdx(ix + 2, bw);

      const bed = sampleCatmullRomPrecomputed(basin.bedrockMeters, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const sedRaw = sampleCatmullRomPrecomputed(basin.sedimentMeters, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const sed = sedRaw > 0 ? sedRaw : 0;
      bedrockMeters[idx] = bed;
      sedimentMeters[idx] = sed;
      baselineL2Elev[idx] = bed + sed;

      const hardRaw = sampleCatmullRomPrecomputed(basin.hardness, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      hardness[idx] = hardRaw < 0.1 ? 0.1 : hardRaw > 1.0 ? 1.0 : hardRaw;

      const stRaw = sampleCatmullRomPrecomputed(basin.strataLayer, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      strataLayer[idx] = stRaw < 0 ? 0 : stRaw > 1 ? 1 : stRaw;

      const volRaw = sampleCatmullRomPrecomputed(basin.volcanism, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      volcanism[idx] = volRaw < 0 ? 0 : volRaw > 1 ? 1 : volRaw;

      const tc = sampleCatmullRomPrecomputed(basin.tempC, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      tempC[idx] = tc;
      baselineL2TempC[idx] = tc;

      const prRaw = sampleCatmullRomPrecomputed(basin.precipMmYr, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const pr = prRaw > 0 ? prRaw : 0;
      precipMmYr[idx] = pr;
      baselineL2Precip[idx] = pr;

      // Strictly masked water inheritance: NEVER bilinearly blend Ocean (elev <= 0) or dry land
      // with inland rivers/lakes! That previously dragged ocean water up coastal hillsides.
      const ixNext = x2;
      const iyNext = y2;
      const ifx = 1 - fx;
      const ify = 1 - fy;
      const c00 = y1 + x1;
      const c10 = y1 + ixNext;
      const c01 = iyNext + x1;
      const c11 = iyNext + ixNext;
      const w00 = ifx * ify;
      const w10 = fx * ify;
      const w01 = ifx * fy;
      const w11 = fx * fy;

      let riverW = 0;
      let riverDepthSum = 0;
      let riverSurfSum = 0;
      let lakeW = 0;
      let lakeSurfSum = 0;

      const accumCorner = (ci: number, w: number) => {
        const pElev = basin.bedrockMeters[ci] + basin.sedimentMeters[ci];
        if (pElev <= 0.05) return; // Ocean is strictly hydrostatic y=0, never inherited as river/lake!
        const pDepth = basin.waterDepthMeters[ci];
        if (pDepth <= 0.08) return; // Dry land never contaminates waterSurfaceMeters!
        if (basin.isLake[ci] === 1) {
          lakeW += w;
          lakeSurfSum += basin.waterSurfaceMeters[ci] * w;
        } else {
          riverW += w;
          riverDepthSum += pDepth * w;
          riverSurfSum += basin.waterSurfaceMeters[ci] * w;
        }
      };
      accumCorner(c00, w00);
      accumCorner(c10, w10);
      accumCorner(c01, w01);
      accumCorner(c11, w11);

      if (lakeW >= 0.5 && bed + sed > 0.02) {
        inheritedIsLake[idx] = 1;
        inheritedWaterSurf[idx] = lakeSurfSum / lakeW;
        inheritedWaterDepth[idx] = Math.max(0, inheritedWaterSurf[idx] - (bed + sed));
      } else if (riverW >= 0.45 && bed + sed > 0.02) {
        const rDepth = riverDepthSum / riverW;
        const rSurf = riverSurfSum / riverW;
        inheritedIsLake[idx] = 0;
        inheritedWaterDepth[idx] = rDepth;
        inheritedWaterSurf[idx] = rSurf;
        if (rDepth > 0.15) {
          riverCorridorMask[idx] = Math.min(1, rDepth / 2.5);
        }
      } else {
        inheritedIsLake[idx] = 0;
        inheritedWaterDepth[idx] = 0;
        inheritedWaterSurf[idx] = 0;
      }

      // Gently warped categorical rockType so L2 62.5m grid edges never show straight seams
      const wX = warpNoise.sample3D(px * wf1, py * wf1, pz * wf1);
      const wY = warpNoise.sample3D(px * wf1 + 13.4, py * wf1 - 7.9, pz * wf1 + 19.2);
      const nearC = clampIdx(Math.round(uL2 + wX * warpCells), bw);
      const nearR = clampIdx(Math.round(vL2 + wY * warpCells), bh);
      rockType[idx] = basin.rockType[nearR * bw + nearC];
    }
  }

  // Inherit L2 river segments crossing into the padded L3 box -> rim boundaryInflow + corridor
  const halfPaddedL2 = halfPadded * ratioCells;
  const minU = Math.max(0, Math.floor(req.centerCol - halfPaddedL2 - 2));
  const maxU = Math.min(bw - 1, Math.ceil(req.centerCol + halfPaddedL2 + 2));
  const minV = Math.max(0, Math.floor(req.centerRow - halfPaddedL2 - 2));
  const maxV = Math.min(bh - 1, Math.ceil(req.centerRow + halfPaddedL2 + 2));

  const DR8 = [-1, -1, -1, 0, 0, 1, 1, 1];
  const DC8 = [-1, 0, 1, -1, 1, -1, 0, 1];
  const DIST8 = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];
  const riverFlowMin = 150;
  const rimInlets: Array<{ r: number; c: number; flow: number; guardHalf: number }> = [];

  for (let r2 = minV; r2 <= maxV; r2++) {
    for (let c2 = minU; c2 <= maxU; c2++) {
      const idx2 = r2 * bw + c2;
      const f2 = basin.flowAccum[idx2];
      if (f2 < riverFlowMin) continue;
      const e2 = basin.bedrockMeters[idx2] + basin.sedimentMeters[idx2];
      if (e2 <= 0) continue;

      let bestC = -1;
      let bestR = -1;
      let bestSlope = 0;
      let bestFlowC = -1;
      let bestFlowR = -1;
      let bestFlowVal = f2;
      for (let d = 0; d < 8; d++) {
        const nr = r2 + DR8[d];
        const nc = c2 + DC8[d];
        if (nr < 0 || nr >= bh || nc < 0 || nc >= bw) continue;
        const nIdx = nr * bw + nc;
        const eN = basin.bedrockMeters[nIdx] + basin.sedimentMeters[nIdx];
        const sl = (e2 - eN) / DIST8[d];
        if (sl > bestSlope) {
          bestSlope = sl;
          bestC = nc;
          bestR = nr;
        }
        const fN = basin.flowAccum[nIdx];
        if ((eN <= 0 && bestFlowVal === f2) || fN > bestFlowVal) {
          bestFlowVal = fN;
          bestFlowC = nc;
          bestFlowR = nr;
        }
      }
      if (bestC < 0) {
        bestC = bestFlowC;
        bestR = bestFlowR;
      }
      if (bestC < 0) continue;

      const x0 = (c2 - req.centerCol) / ratioCells + halfPadded;
      const y0 = (r2 - req.centerRow) / ratioCells + halfPadded;
      const x1 = (bestC - req.centerCol) / ratioCells + halfPadded;
      const y1 = (bestR - req.centerRow) / ratioCells + halfPadded;
      const in0 = x0 >= 0 && x0 <= paddedSize - 1 && y0 >= 0 && y0 <= paddedSize - 1;
      const in1 = x1 >= 0 && x1 <= paddedSize - 1 && y1 >= 0 && y1 <= paddedSize - 1;
      if (!in0 && !in1) continue;

      const flowStrength = Math.min(1, Math.max(0.25, (Math.log10(1 + f2) - 2.1) / 2.6));
      const corridorWidthKm = 0.025 + 0.08 * flowStrength;
      const corridorCells = Math.max(3, Math.ceil(corridorWidthKm / cellSizeKm));
      const invW2 = 1 / Math.max(0.0002, corridorWidthKm * corridorWidthKm * 0.5);

      if (!in0 && in1) {
        let tEnter = 0;
        const dx = x1 - x0;
        const dy = y1 - y0;
        if (x0 < 0 && dx > 0) tEnter = Math.max(tEnter, (0 - x0) / dx);
        if (x0 > paddedSize - 1 && dx < 0) tEnter = Math.max(tEnter, (paddedSize - 1 - x0) / dx);
        if (y0 < 0 && dy > 0) tEnter = Math.max(tEnter, (0 - y0) / dy);
        if (y0 > paddedSize - 1 && dy < 0) tEnter = Math.max(tEnter, (paddedSize - 1 - y0) / dy);
        tEnter = Math.max(0, Math.min(1, tEnter));

        const rx = Math.max(0, Math.min(paddedSize - 1, Math.round(x0 + dx * tEnter)));
        const ry = Math.max(0, Math.min(paddedSize - 1, Math.round(y0 + dy * tEnter)));
        const dTop = ry, dBot = paddedSize - 1 - ry, dLeft = rx, dRight = paddedSize - 1 - rx;
        const minE = Math.min(dTop, dBot, dLeft, dRight);
        let rimR = ry, rimC = rx;
        if (minE === dTop) rimR = 0;
        else if (minE === dBot) rimR = paddedSize - 1;
        else if (minE === dLeft) rimC = 0;
        else rimC = paddedSize - 1;

        rimInlets.push({
          r: rimR,
          c: rimC,
          flow: f2,
          guardHalf: Math.max(4, Math.ceil(corridorCells * 0.8)),
        });
      }

      // Strided Gaussian corridor stamp for fast, smooth L2 river axis guidance
      const segCells = Math.max(3, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
      const segStep = Math.max(1, Math.min(segCells, Math.round(corridorCells * 0.3)));
      for (let s = 0; s <= segCells; s += segStep) {
        const sClamped = s > segCells ? segCells : s;
        const t = sClamped / segCells;
        const cxF = x0 + (x1 - x0) * t;
        const cyF = y0 + (y1 - y0) * t;
        if (cxF < 0 || cxF > paddedSize - 1 || cyF < 0 || cyF > paddedSize - 1) continue;

        const cCenter = Math.round(cxF);
        const rCenter = Math.round(cyF);
        const rStart = Math.max(0, rCenter - corridorCells);
        const rEnd = Math.min(paddedSize - 1, rCenter + corridorCells);
        const cStart = Math.max(0, cCenter - corridorCells);
        const cEnd = Math.min(paddedSize - 1, cCenter + corridorCells);
        for (let rr = rStart; rr <= rEnd; rr++) {
          const dY = (rr - cyF) * cellSizeKm;
          const dY2 = dY * dY;
          const rowBase = rr * paddedSize;
          for (let cc = cStart; cc <= cEnd; cc++) {
            const dX = (cc - cxF) * cellSizeKm;
            const w = Math.exp(-(dX * dX + dY2) * invW2) * flowStrength;
            const ci = rowBase + cc;
            if (w > riverCorridorMask[ci]) riverCorridorMask[ci] = w;
          }
        }
        if (s < segCells && s + segStep > segCells) {
          s = segCells - segStep;
        }
      }
    }
  }

  // Deduplicate adjacent rim inlets (~80 m cluster radius)
  rimInlets.sort((a, b) => b.flow - a.flow);
  const clusterDistCells = Math.max(4, Math.round(0.08 / cellSizeKm));
  const accepted: typeof rimInlets = [];
  for (const cand of rimInlets) {
    if (accepted.some((a) => Math.hypot(a.r - cand.r, a.c - cand.c) < clusterDistCells)) continue;
    accepted.push(cand);
    const bIdx = cand.r * paddedSize + cand.c;
    boundaryInflow[bIdx] = Math.max(boundaryInflow[bIdx], cand.flow);

    if (cand.r === 0 || cand.r === paddedSize - 1) {
      const rIn = cand.r === 0 ? 1 : paddedSize - 2;
      for (let dc = -cand.guardHalf; dc <= cand.guardHalf; dc++) {
        const cc = cand.c + dc;
        if (cc >= 0 && cc < paddedSize) {
          inletMask[cand.r * paddedSize + cc] = 1;
          inletMask[rIn * paddedSize + cc] = 1;
        }
      }
    }
    if (cand.c === 0 || cand.c === paddedSize - 1) {
      const cIn = cand.c === 0 ? 1 : paddedSize - 2;
      for (let dr = -cand.guardHalf; dr <= cand.guardHalf; dr++) {
        const rr = cand.r + dr;
        if (rr >= 0 && rr < paddedSize) {
          inletMask[rr * paddedSize + cand.c] = 1;
          inletMask[rr * paddedSize + cIn] = 1;
        }
      }
    }
  }

  return {
    resolution,
    haloCells,
    paddedSize,
    cellCount,
    spanKm: req.spanKm,
    cellSizeKm,
    radiusKm,
    seed: req.seed,
    centerCol: req.centerCol,
    centerRow: req.centerRow,
    centerLat,
    centerLon,
    nx: nxArr,
    ny: nyArr,
    nz: nzArr,
    baselineL2Elev,
    bedrockMeters,
    sedimentMeters,
    rockType,
    hardness,
    strataLayer,
    volcanism,
    tempC,
    baselineL2TempC,
    precipMmYr,
    baselineL2Precip,
    boundaryInflow,
    inletMask,
    riverCorridorMask,
    inheritedWaterDepth,
    inheritedWaterSurf,
    inheritedIsLake,
    flowAccum: new Float32Array(cellCount),
    waterSurfaceMeters: new Float32Array(cellCount),
    waterDepthMeters: new Float32Array(cellCount),
    isLake: new Uint8Array(cellCount),
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    solarAspect: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    surfaceCover: new Uint8Array(cellCount),
    splatWeights: new Uint8Array(cellCount * 8),
    flowVelocityMs: new Float32Array(cellCount),
    flowDirX: new Float32Array(cellCount),
    flowDirZ: new Float32Array(cellCount),
    waterfallDropMeters: new Float32Array(cellCount),
    rapidFoam: new Float32Array(cellCount),
    wetnessMask: new Float32Array(cellCount),
    walkability: new Uint8Array(cellCount),
    moveCost: new Float32Array(cellCount),
  };
}
