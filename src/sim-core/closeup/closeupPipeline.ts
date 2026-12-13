import { computeFieldDiagnostics } from '../field/fieldDiagnostics';
import {
  applyFieldMicroErosion,
  computeFieldHydrologyAndRapids,
} from '../field/fieldHydrologyErosion';
import type { FieldPipelineOptions } from '../field/fieldPipeline';
import {
  computeFieldSurfaceAndWalkability,
  generateFieldScatter,
} from '../field/fieldSurfaceWalkScatter';
import {
  createEmptyFieldState,
  type FieldGridState,
  type FieldRequest,
  type FieldWorkGrid,
} from '../field/types';
import { getLocalTangentBasis } from '../math/geodesicGrid';
import { createSphericalNoise } from '../math/sphericalNoise';
import { PipelineCancelledError } from '../pipeline/planetPipeline';
import { regionPointToSphereNormal } from '../region/regionProjection';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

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

function cropFloat32(src: Float32Array, paddedSize: number, halo: number, res: number): Float32Array {
  const dst = new Float32Array(res * res);
  for (let r = 0; r < res; r++) {
    const srcOff = (r + halo) * paddedSize + halo;
    dst.set(src.subarray(srcOff, srcOff + res), r * res);
  }
  return dst;
}

function cropUint8(src: Uint8Array, paddedSize: number, halo: number, res: number): Uint8Array {
  const dst = new Uint8Array(res * res);
  for (let r = 0; r < res; r++) {
    const srcOff = (r + halo) * paddedSize + halo;
    dst.set(src.subarray(srcOff, srcOff + res), r * res);
  }
  return dst;
}

function cropSplat8(src: Uint8Array, paddedSize: number, halo: number, res: number): Uint8Array {
  const dst = new Uint8Array(res * res * 8);
  const rowSpan = res * 8;
  for (let r = 0; r < res; r++) {
    const srcOff = ((r + halo) * paddedSize + halo) * 8;
    dst.set(src.subarray(srcOff, srcOff + rowSpan), r * rowSpan);
  }
  return dst;
}

/**
 * Projects a 128 m x 128 m play-area window (with halo) from a parent L3 FieldGridState
 * using clamped Catmull-Rom bicubic interpolation and global 3D sphere normals.
 */
export function projectFieldToCloseupWorkGrid(
  field: FieldGridState,
  req: FieldRequest,
  radiusKm = 6371,
): FieldWorkGrid {
  const resolution = Math.max(16, Math.floor(req.resolution));
  const haloCells = Math.max(2, Math.floor(req.haloCells));
  const paddedSize = resolution + 2 * haloCells;
  const cellCount = paddedSize * paddedSize;
  const cellSizeKm = req.spanKm / resolution;

  const fw = field.width;
  const fh = field.height;
  const l3CellKm = field.cellSizeKm;
  const l3HalfIdxX = (fw - 1) * 0.5;
  const l3HalfIdxY = (fh - 1) * 0.5;

  const centerDxKm = (req.centerCol - l3HalfIdxX) * l3CellKm;
  const centerDyKm = (l3HalfIdxY - req.centerRow) * l3CellKm;
  const [ccx, ccy, ccz] = regionPointToSphereNormal(
    field.centerLat,
    field.centerLon,
    centerDxKm,
    centerDyKm,
    radiusKm,
  );
  const centerLat = Math.asin(Math.max(-1, Math.min(1, ccy)));
  const centerLon = Math.atan2(ccz, ccx);

  const nxArr = new Float32Array(cellCount);
  const nyArr = new Float32Array(cellCount);
  const nzArr = new Float32Array(cellCount);
  const baselineElev = new Float32Array(cellCount);
  const bedrockMeters = new Float32Array(cellCount);
  const sedimentMeters = new Float32Array(cellCount);
  const rockType = new Uint8Array(cellCount);
  const hardness = new Float32Array(cellCount);
  const strataLayer = new Float32Array(cellCount);
  const volcanism = new Float32Array(cellCount);
  const tempC = new Float32Array(cellCount);
  const baselineTempC = new Float32Array(cellCount);
  const precipMmYr = new Float32Array(cellCount);
  const baselinePrecip = new Float32Array(cellCount);
  const boundaryInflow = new Float32Array(cellCount);
  const inletMask = new Uint8Array(cellCount);
  const riverCorridorMask = new Float32Array(cellCount);
  const inheritedWaterDepth = new Float32Array(cellCount);
  const inheritedWaterSurf = new Float32Array(cellCount);
  const inheritedIsLake = new Uint8Array(cellCount);

  const warpNoise = createSphericalNoise(`${req.seed}:l4-rock-warp`);
  const sf = Math.max(0.25, radiusKm / 6371);
  const wf1 = 36000 * sf;
  const warpCells = 0.006 / Math.max(0.0005, l3CellKm); // ~6 m subtle categorical undulation

  const halfPadded = (paddedSize - 1) * 0.5;
  const ratioCells = cellSizeKm / l3CellKm;
  const safeRadius = Math.max(100, radiusKm);

  const cosFLat = Math.cos(field.centerLat);
  const fcx = cosFLat * Math.cos(field.centerLon);
  const fcy = Math.sin(field.centerLat);
  const fcz = cosFLat * Math.sin(field.centerLon);
  const { east: fEast, north: fNorth } = getLocalTangentBasis(fcx, fcy, fcz);
  const ex = fEast[0], ey = fEast[1], ez = fEast[2];
  const nox = fNorth[0], noy = fNorth[1], noz = fNorth[2];

  const fwMax = fw - 1;
  const fhMax = fh - 1;

  for (let row = 0; row < paddedSize; row++) {
    const offYCells = row - halfPadded;
    const vL3 = req.centerRow + offYCells * ratioCells;
    const dyFieldKm = centerDyKm - offYCells * cellSizeKm;

    const cv = vL3 < 0 ? 0 : vL3 > fhMax ? fhMax : vL3;
    const iy = Math.floor(cv);
    const fy = cv - iy;
    const fy2 = fy * fy;
    const fy3 = fy2 * fy;
    const wy0 = 0.5 * (-fy + 2 * fy2 - fy3);
    const wy1 = 0.5 * (2 - 5 * fy2 + 3 * fy3);
    const wy2 = 0.5 * (fy + 4 * fy2 - 3 * fy3);
    const wy3 = 0.5 * (-fy2 + fy3);
    const y0 = clampIdx(iy - 1, fh) * fw;
    const y1 = clampIdx(iy, fh) * fw;
    const y2 = clampIdx(iy + 1, fh) * fw;
    const y3 = clampIdx(iy + 2, fh) * fw;

    const rowOff = row * paddedSize;
    for (let col = 0; col < paddedSize; col++) {
      const offXCells = col - halfPadded;
      const uL3 = req.centerCol + offXCells * ratioCells;
      const dxFieldKm = centerDxKm + offXCells * cellSizeKm;
      const idx = rowOff + col;

      const distKm = Math.sqrt(dxFieldKm * dxFieldKm + dyFieldKm * dyFieldKm);
      let px = fcx, py = fcy, pz = fcz;
      if (distKm >= 1e-7) {
        const ang = distKm / safeRadius;
        const sinA = Math.sin(ang);
        const cosA = Math.cos(ang);
        const invDist = 1 / distKm;
        const ux = dxFieldKm * invDist;
        const uy = dyFieldKm * invDist;
        const tx = ex * ux + nox * uy;
        const ty = ey * ux + noy * uy;
        const tz = ez * ux + noz * uy;
        px = fcx * cosA + tx * sinA;
        py = fcy * cosA + ty * sinA;
        pz = fcz * cosA + tz * sinA;
        const len = Math.sqrt(px * px + py * py + pz * pz) || 1;
        px /= len; py /= len; pz /= len;
      }
      nxArr[idx] = px;
      nyArr[idx] = py;
      nzArr[idx] = pz;

      const cu = uL3 < 0 ? 0 : uL3 > fwMax ? fwMax : uL3;
      const ix = Math.floor(cu);
      const fx = cu - ix;
      const fx2 = fx * fx;
      const fx3 = fx2 * fx;
      const wx0 = 0.5 * (-fx + 2 * fx2 - fx3);
      const wx1 = 0.5 * (2 - 5 * fx2 + 3 * fx3);
      const wx2 = 0.5 * (fx + 4 * fx2 - 3 * fx3);
      const wx3 = 0.5 * (-fx2 + fx3);
      const x0 = clampIdx(ix - 1, fw);
      const x1 = clampIdx(ix, fw);
      const x2 = clampIdx(ix + 1, fw);
      const x3 = clampIdx(ix + 2, fw);

      const bed = sampleCatmullRomPrecomputed(field.bedrockMeters, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const sedRaw = sampleCatmullRomPrecomputed(field.sedimentMeters, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const sed = sedRaw > 0 ? sedRaw : 0;
      bedrockMeters[idx] = bed;
      sedimentMeters[idx] = sed;
      baselineElev[idx] = bed + sed;

      const hardRaw = sampleCatmullRomPrecomputed(field.hardness, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      hardness[idx] = clamp(hardRaw, 0.1, 1.0);

      const stRaw = sampleCatmullRomPrecomputed(field.strataLayer, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      strataLayer[idx] = clamp01(stRaw);

      const volRaw = sampleCatmullRomPrecomputed(field.volcanism, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      volcanism[idx] = volRaw > 0 ? volRaw : 0;

      const tc = sampleCatmullRomPrecomputed(field.tempC, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      tempC[idx] = tc;
      baselineTempC[idx] = tc;

      const prRaw = sampleCatmullRomPrecomputed(field.precipMmYr, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const pr = prRaw > 0 ? prRaw : 0;
      precipMmYr[idx] = pr;
      baselinePrecip[idx] = pr;

      // Strictly masked water inheritance: never blend Ocean (elev <= 0) or dry banks with inland rivers/lakes!
      const ifx = 1 - fx;
      const ify = 1 - fy;
      const c00 = y1 + x1;
      const c10 = y1 + x2;
      const c01 = y2 + x1;
      const c11 = y2 + x2;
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
        const pElev = field.bedrockMeters[ci] + field.sedimentMeters[ci];
        if (pElev <= 0.05) return;
        const pDepth = field.waterDepthMeters[ci];
        if (pDepth <= 0.08) return;
        if (field.isLake[ci] === 1) {
          lakeW += w;
          lakeSurfSum += field.waterSurfaceMeters[ci] * w;
        } else {
          riverW += w;
          riverDepthSum += pDepth * w;
          riverSurfSum += field.waterSurfaceMeters[ci] * w;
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
        if (rDepth > 0.12) {
          riverCorridorMask[idx] = Math.min(1, rDepth / 1.8);
        }
      } else {
        inheritedIsLake[idx] = 0;
        inheritedWaterDepth[idx] = 0;
        inheritedWaterSurf[idx] = 0;
      }

      const wX = warpNoise.sample3D(px * wf1, py * wf1, pz * wf1);
      const wY = warpNoise.sample3D(px * wf1 + 11.7, py * wf1 - 5.3, pz * wf1 + 17.4);
      const nearC = clampIdx(Math.round(uL3 + wX * warpCells), fw);
      const nearR = clampIdx(Math.round(vL3 + wY * warpCells), fh);
      rockType[idx] = field.rockType[nearR * fw + nearC];
    }
  }

  // Inherit L3 stream/creek inflows entering the padded 128 m box
  const halfPaddedL3 = halfPadded * ratioCells;
  const minU = Math.max(0, Math.floor(req.centerCol - halfPaddedL3 - 2));
  const maxU = Math.min(fw - 1, Math.ceil(req.centerCol + halfPaddedL3 + 2));
  const minV = Math.max(0, Math.floor(req.centerRow - halfPaddedL3 - 2));
  const maxV = Math.min(fh - 1, Math.ceil(req.centerRow + halfPaddedL3 + 2));

  const DR8 = [-1, -1, -1, 0, 0, 1, 1, 1];
  const DC8 = [-1, 0, 1, -1, 1, -1, 0, 1];
  const DIST8 = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];
  const streamFlowMin = 25;
  const rimInlets: Array<{ r: number; c: number; flow: number; guardHalf: number }> = [];

  for (let r3 = minV; r3 <= maxV; r3++) {
    for (let c3 = minU; c3 <= maxU; c3++) {
      const idx3 = r3 * fw + c3;
      const f3 = field.flowAccum[idx3];
      if (f3 < streamFlowMin) continue;
      const e3 = field.bedrockMeters[idx3] + field.sedimentMeters[idx3];
      if (e3 <= 0) continue;

      let bestC = -1;
      let bestR = -1;
      let bestSlope = 0;
      let bestFlowC = -1;
      let bestFlowR = -1;
      let bestFlowVal = f3;
      for (let d = 0; d < 8; d++) {
        const nr = r3 + DR8[d];
        const nc = c3 + DC8[d];
        if (nr < 0 || nr >= fh || nc < 0 || nc >= fw) continue;
        const nIdx = nr * fw + nc;
        const eN = field.bedrockMeters[nIdx] + field.sedimentMeters[nIdx];
        const sl = (e3 - eN) / DIST8[d];
        if (sl > bestSlope) {
          bestSlope = sl;
          bestC = nc;
          bestR = nr;
        }
        const fN = field.flowAccum[nIdx];
        if ((eN <= 0 && bestFlowVal === f3) || fN > bestFlowVal) {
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

      const x0 = (c3 - req.centerCol) / ratioCells + halfPadded;
      const y0 = (r3 - req.centerRow) / ratioCells + halfPadded;
      const x1 = (bestC - req.centerCol) / ratioCells + halfPadded;
      const y1 = (bestR - req.centerRow) / ratioCells + halfPadded;
      const in0 = x0 >= 0 && x0 <= paddedSize - 1 && y0 >= 0 && y0 <= paddedSize - 1;
      const in1 = x1 >= 0 && x1 <= paddedSize - 1 && y1 >= 0 && y1 <= paddedSize - 1;
      if (!in0 && !in1) continue;

      const flowStrength = clamp((Math.log10(1 + f3) - 1.3) / 2.6, 0.25, 1.0);
      const corridorWidthKm = 0.004 + 0.012 * flowStrength; // 4m - 16m stream corridor
      const corridorCells = Math.max(3, Math.ceil(corridorWidthKm / cellSizeKm));
      const invW2 = 1 / Math.max(1e-6, corridorWidthKm * corridorWidthKm * 0.5);

      if (!in0 && in1) {
        let tEnter = 0;
        const dx = x1 - x0;
        const dy = y1 - y0;
        if (x0 < 0 && dx > 0) tEnter = Math.max(tEnter, (0 - x0) / dx);
        if (x0 > paddedSize - 1 && dx < 0) tEnter = Math.max(tEnter, (paddedSize - 1 - x0) / dx);
        if (y0 < 0 && dy > 0) tEnter = Math.max(tEnter, (0 - y0) / dy);
        if (y0 > paddedSize - 1 && dy < 0) tEnter = Math.max(tEnter, (paddedSize - 1 - y0) / dy);
        tEnter = clamp01(tEnter);

        const rx = clamp(Math.round(x0 + dx * tEnter), 0, paddedSize - 1);
        const ry = clamp(Math.round(y0 + dy * tEnter), 0, paddedSize - 1);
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
          flow: f3,
          guardHalf: Math.max(4, Math.ceil(corridorCells * 0.7)),
        });
      }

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

  rimInlets.sort((a, b) => b.flow - a.flow);
  const clusterDistCells = Math.max(4, Math.round(0.01 / cellSizeKm));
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
    baselineL2Elev: baselineElev,
    bedrockMeters,
    sedimentMeters,
    rockType,
    hardness,
    strataLayer,
    volcanism,
    tempC,
    baselineL2TempC: baselineTempC,
    precipMmYr,
    baselineL2Precip: baselinePrecip,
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

/**
 * Adds cm-scale rock joints, outcrop ledges, karst pockets, and soil hummocks (~0.12-1.35 m)
 * using global 3D unit-sphere coordinates (zero periodic sin(z) height waves!).
 */
function applyCloseupMicroRelief(
  work: FieldWorkGrid,
  profile: WorldviewProfile,
  planetSeed: string,
): void {
  const {
    cellCount,
    nx,
    ny,
    nz,
    bedrockMeters,
    sedimentMeters,
    rockType,
    hardness,
    strataLayer,
    volcanism,
    precipMmYr,
    tempC,
    riverCorridorMask,
    inheritedWaterDepth,
    inheritedIsLake,
    inletMask,
    radiusKm,
  } = work;

  const bedNoise = createSphericalNoise(`${planetSeed}:l4-cm-bed`);
  const cragNoise = createSphericalNoise(`${planetSeed}:l4-cm-crag`);
  const detailNoise = createSphericalNoise(`${planetSeed}:l4-cm-detail`);

  const sf = Math.max(0.25, radiusKm / 6371);
  const fCrag1 = 190000 * sf; // ~20 m ribs / outcrops
  const fCrag2 = 460000 * sf; // ~8 m blocks / rock shelves
  const fDet1 = 980000 * sf;  // ~3.5 m soil hummocks / boulder mounds
  const fDet2 = 2150000 * sf; // ~1.5 m micro-undulations

  const activity = clamp(profile.planetPhysics.tectonicActivity, 0.3, 1.5);

  for (let i = 0; i < cellCount; i++) {
    const x = nx[i];
    const y = ny[i];
    const z = nz[i];
    const baseElev = bedrockMeters[i] + sedimentMeters[i];
    const baseHard = clamp(hardness[i] || 0.5, 0.1, 1.0);
    const rock = rockType[i];
    const rain = precipMmYr[i];
    const temp = tempC[i];
    const corridor = riverCorridorMask[i];
    const inhWater = inheritedWaterDepth[i];

    // Aperiodic micro-fracture hardness variation only (never sin(z) elevation washboard!)
    const bedVar = bedNoise.sample3D((baseElev / 12.0) + x * 1800 * sf, y * 75000 * sf, z * 75000 * sf);
    strataLayer[i] = clamp01(strataLayer[i] * 0.82 + (0.5 + 0.5 * bedVar) * 0.18);
    const effHard = clamp(baseHard + bedVar * 0.10, 0.1, 1.0);
    hardness[i] = effHard;

    const r1 = 1 - Math.abs(cragNoise.sample3D(x * fCrag1, y * fCrag1, z * fCrag1));
    const r2 = 1 - Math.abs(cragNoise.sample3D(x * fCrag2, y * fCrag2, z * fCrag2));
    const ridged = r1 * r1 * 0.62 + r2 * r2 * 0.38 - 0.48;

    const d1 = detailNoise.sample3D(x * fDet1, y * fDet1, z * fDet1);
    const d2 = detailNoise.sample3D(x * fDet2, y * fDet2, z * fDet2);
    const detail = d1 * 0.68 + d2 * 0.32;

    const shelfT = clamp01((baseElev + 8) / 10);
    const landWeight = shelfT * shelfT * (3 - 2 * shelfT);
    const hardFactor = clamp01((effHard - 0.2) / 0.75);
    const aridity = smoothstep(500, 180, rain);
    const alpineCold = smoothstep(3.0, -4.0, temp) * smoothstep(1100, 2400, baseElev);

    let landDelta = 0;
    if (landWeight > 0) {
      if (rock === RockTypeId.Limestone && aridity < 0.7 && baseElev > 4) {
        const sink = -Math.pow(clamp01((-d1 - 0.28) / 0.6), 1.6) * 0.95 * (1 - aridity);
        landDelta = sink + detail * 0.28 + ridged * 0.35;
      } else if (rock === RockTypeId.Granite || rock === RockTypeId.Metamorphic || alpineCold > 0.35) {
        const sharpCrag = Math.pow(r1, 2.1) * 0.68 + Math.pow(r2, 1.9) * 0.32 - 0.35;
        landDelta = sharpCrag * (0.45 + 0.95 * hardFactor) * activity + detail * 0.28;
      } else if (aridity > 0.35) {
        const block = Math.tanh(d1 * 2.2) * (0.35 + 0.45 * hardFactor) * aridity;
        landDelta = block + detail * 0.20 + ridged * 0.28;
      } else {
        // Humid forest/hillslope soil hummocks & root mounds
        landDelta = detail * 0.24 + ridged * (0.18 + 0.35 * hardFactor);
      }

      if (volcanism[i] > 0.35) {
        landDelta += ridged * 0.65 * clamp01((volcanism[i] - 0.35) / 0.55);
      }
    }

    const subseaDelta = detail * 0.22 + ridged * 0.16;
    let delta = subseaDelta * (1 - landWeight) + landDelta * landWeight;

    if (inheritedIsLake[i] === 0 && (corridor > 0.02 || inhWater > 0.08) && baseElev > 0) {
      const mask = Math.max(corridor, clamp01(inhWater / 1.5));
      if (delta > 0) {
        delta *= 1 - 0.85 * mask;
      } else if (inletMask[i] === 1) {
        delta *= 0.25;
      }
      const coastTaper = Math.min(1, baseElev / 6);
      delta -= mask * 0.35 * coastTaper;
      if (baseElev > 0.12 && baseElev + delta < 0.12) {
        delta = 0.12 - baseElev;
      }
    }

    bedrockMeters[i] += delta;
    if (sedimentMeters[i] < 0) sedimentMeters[i] = 0;
  }
}

export function runCloseupPipeline(
  field: FieldGridState,
  profile: WorldviewProfile,
  req: FieldRequest,
  radiusKm: number,
  options: FieldPipelineOptions = {},
): FieldGridState {
  const checkCancel = (stage: string) => {
    if (options.isCancelled?.()) {
      throw new PipelineCancelledError(stage);
    }
  };

  checkCancel('closeup.projection');
  options.onProgress?.({ stageId: 'closeup.projection', progress01: 0.12 });
  const work = projectFieldToCloseupWorkGrid(field, req, radiusKm);

  checkCancel('closeup.micro_relief');
  options.onProgress?.({ stageId: 'closeup.micro_relief', progress01: 0.28 });
  applyCloseupMicroRelief(work, profile, req.seed);

  checkCancel('closeup.micro_erosion');
  options.onProgress?.({ stageId: 'closeup.micro_erosion', progress01: 0.48 });
  const dropletCount = Math.max(
    2500,
    Math.round(65000 * Math.pow(work.resolution / 512, 1.08)),
  );
  applyFieldMicroErosion(work, profile, `${req.seed}:l4`, dropletCount);

  checkCancel('closeup.hydrology_rapids');
  options.onProgress?.({ stageId: 'closeup.hydrology_rapids', progress01: 0.70 });
  computeFieldHydrologyAndRapids(work, profile);

  checkCancel('closeup.surface_walkability');
  options.onProgress?.({ stageId: 'closeup.surface_walkability', progress01: 0.85 });
  computeFieldSurfaceAndWalkability(work, profile);

  checkCancel('closeup.crop_scatter');
  options.onProgress?.({ stageId: 'closeup.crop_scatter', progress01: 0.94 });
  const state = createEmptyFieldState(req, work.centerLat, work.centerLon);
  const P = work.paddedSize;
  const H = work.haloCells;
  const R = work.resolution;

  state.bedrockMeters.set(cropFloat32(work.bedrockMeters, P, H, R));
  state.sedimentMeters.set(cropFloat32(work.sedimentMeters, P, H, R));
  state.rockType.set(cropUint8(work.rockType, P, H, R));
  state.hardness.set(cropFloat32(work.hardness, P, H, R));
  state.strataLayer.set(cropFloat32(work.strataLayer, P, H, R));
  state.volcanism.set(cropFloat32(work.volcanism, P, H, R));
  state.tempC.set(cropFloat32(work.tempC, P, H, R));
  state.precipMmYr.set(cropFloat32(work.precipMmYr, P, H, R));
  state.flowAccum.set(cropFloat32(work.flowAccum, P, H, R));
  state.waterSurfaceMeters.set(cropFloat32(work.waterSurfaceMeters, P, H, R));
  state.waterDepthMeters.set(cropFloat32(work.waterDepthMeters, P, H, R));
  state.isLake.set(cropUint8(work.isLake, P, H, R));
  state.soilMoisture.set(cropFloat32(work.soilMoisture, P, H, R));
  state.slopeRad.set(cropFloat32(work.slopeRad, P, H, R));
  state.solarAspect.set(cropFloat32(work.solarAspect, P, H, R));
  state.biomeId.set(cropUint8(work.biomeId, P, H, R));
  state.surfaceCover.set(cropUint8(work.surfaceCover, P, H, R));
  state.splatWeights.set(cropSplat8(work.splatWeights, P, H, R));
  state.flowVelocityMs.set(cropFloat32(work.flowVelocityMs, P, H, R));
  state.flowDirX.set(cropFloat32(work.flowDirX, P, H, R));
  state.flowDirZ.set(cropFloat32(work.flowDirZ, P, H, R));
  state.waterfallDropMeters.set(cropFloat32(work.waterfallDropMeters, P, H, R));
  state.rapidFoam.set(cropFloat32(work.rapidFoam, P, H, R));
  state.wetnessMask.set(cropFloat32(work.wetnessMask, P, H, R));
  state.walkability.set(cropUint8(work.walkability, P, H, R));
  state.moveCost.set(cropFloat32(work.moveCost, P, H, R));

  state.scatter = generateFieldScatter(state, profile, `${req.seed}:l4`);

  const croppedBaseline = cropFloat32(work.baselineL2Elev, P, H, R);
  state.diagnostics = computeFieldDiagnostics(state, croppedBaseline, profile);

  options.onProgress?.({ stageId: 'complete', progress01: 1.0 });
  return state;
}
