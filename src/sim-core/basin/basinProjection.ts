import { getLocalTangentBasis } from '../math/geodesicGrid';
import { createSphericalNoise } from '../math/sphericalNoise';
import { regionPointToSphereNormal } from '../region/regionProjection';
import type { RegionGridState } from '../region/types';
import type { BasinRequest, BasinWorkGrid } from './types';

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

function smoothField2D(field: Float32Array, size: number, radius: number): void {
  if (radius < 1 || size < 4) return;
  const tmp = new Float32Array(field.length);
  const win = radius * 2 + 1;
  for (let r = 0; r < size; r++) {
    const off = r * size;
    let sum = 0;
    for (let c = -radius; c <= radius; c++) {
      sum += field[off + (c < 0 ? 0 : c >= size ? size - 1 : c)];
    }
    for (let c = 0; c < size; c++) {
      tmp[off + c] = sum / win;
      const outC = c - radius;
      const inC = c + radius + 1;
      sum -= field[off + (outC < 0 ? 0 : outC)];
      sum += field[off + (inC >= size ? size - 1 : inC)];
    }
  }
  for (let c = 0; c < size; c++) {
    let sum = 0;
    for (let r = -radius; r <= radius; r++) {
      sum += tmp[(r < 0 ? 0 : r >= size ? size - 1 : r) * size + c];
    }
    for (let r = 0; r < size; r++) {
      field[r * size + c] = sum / win;
      const outR = r - radius;
      const inR = r + radius + 1;
      sum -= tmp[(outR < 0 ? 0 : outR) * size + c];
      sum += tmp[(inR >= size ? size - 1 : inR) * size + c];
    }
  }
}

export function projectRegionToBasinWorkGrid(
  region: RegionGridState,
  req: BasinRequest,
  radiusKm = 6371,
): BasinWorkGrid {
  const resolution = Math.max(16, Math.floor(req.resolution));
  const haloCells = Math.max(2, Math.floor(req.haloCells));
  const paddedSize = resolution + 2 * haloCells;
  const cellCount = paddedSize * paddedSize;
  const cellSizeKm = req.spanKm / resolution;

  const rw = region.width;
  const rh = region.height;
  const l1CellKm = region.cellSizeKm;
  const l1HalfIdxX = (rw - 1) * 0.5;
  const l1HalfIdxY = (rh - 1) * 0.5;

  // Offset of basin center relative to L1 region center [km]
  const basinCenterDxKm = (req.centerCol - l1HalfIdxX) * l1CellKm;
  const basinCenterDyKm = (l1HalfIdxY - req.centerRow) * l1CellKm;
  const [bcx, bcy, bcz] = regionPointToSphereNormal(
    region.centerLat,
    region.centerLon,
    basinCenterDxKm,
    basinCenterDyKm,
    radiusKm,
  );
  const centerLat = Math.asin(Math.max(-1, Math.min(1, bcy)));
  const centerLon = Math.atan2(bcz, bcx);

  const nxArr = new Float32Array(cellCount);
  const nyArr = new Float32Array(cellCount);
  const nzArr = new Float32Array(cellCount);
  const baselineL1Elev = new Float32Array(cellCount);
  const bedrockMeters = new Float32Array(cellCount);
  const sedimentMeters = new Float32Array(cellCount);
  const rockType = new Uint8Array(cellCount);
  const hardness = new Float32Array(cellCount);
  const strataLayer = new Float32Array(cellCount);
  const volcanism = new Float32Array(cellCount);
  const upliftRate = new Float32Array(cellCount);
  const tempC = new Float32Array(cellCount);
  const baselineL1TempC = new Float32Array(cellCount);
  const precipMmYr = new Float32Array(cellCount);
  const baselineL1Precip = new Float32Array(cellCount);
  const windEast = new Float32Array(cellCount);
  const windNorth = new Float32Array(cellCount);
  const boundaryInflow = new Float32Array(cellCount);
  const inletMask = new Uint8Array(cellCount);
  const riverCorridorMask = new Float32Array(cellCount);

  const warpNoise = createSphericalNoise(`${req.seed}:l2-climate-warp`);
  const sf = Math.max(0.25, radiusKm / 6371);
  const wf1 = 360 * sf;
  const wf2 = 980 * sf;
  const warpCells = 1.6 / Math.max(0.15, l1CellKm); // ~1.6 km climate/rock boundary undulation

  const halfPadded = (paddedSize - 1) * 0.5;
  const ratioCells = cellSizeKm / l1CellKm;
  const safeRadius = Math.max(100, radiusKm);

  // Precompute L1 region center tangent basis once (zero per-cell trig/array allocations)
  const cosRLat = Math.cos(region.centerLat);
  const rcx = cosRLat * Math.cos(region.centerLon);
  const rcy = Math.sin(region.centerLat);
  const rcz = cosRLat * Math.sin(region.centerLon);
  const { east: rEast, north: rNorth } = getLocalTangentBasis(rcx, rcy, rcz);
  const ex = rEast[0], ey = rEast[1], ez = rEast[2];
  const nox = rNorth[0], noy = rNorth[1], noz = rNorth[2];

  const rwMax = rw - 1;
  const rhMax = rh - 1;

  for (let row = 0; row < paddedSize; row++) {
    const offYCells = row - halfPadded;
    const vL1 = req.centerRow + offYCells * ratioCells;
    const dyRegionKm = basinCenterDyKm - offYCells * cellSizeKm;

    // Precompute row y-indices & Catmull-Rom y-weights once per row
    const cv = vL1 < 0 ? 0 : vL1 > rhMax ? rhMax : vL1;
    const iy = Math.floor(cv);
    const fy = cv - iy;
    const fy2 = fy * fy;
    const fy3 = fy2 * fy;
    const wy0 = 0.5 * (-fy + 2 * fy2 - fy3);
    const wy1 = 0.5 * (2 - 5 * fy2 + 3 * fy3);
    const wy2 = 0.5 * (fy + 4 * fy2 - 3 * fy3);
    const wy3 = 0.5 * (-fy2 + fy3);
    const y0 = clampIdx(iy - 1, rh) * rw;
    const y1 = clampIdx(iy, rh) * rw;
    const y2 = clampIdx(iy + 1, rh) * rw;
    const y3 = clampIdx(iy + 2, rh) * rw;

    const rowOff = row * paddedSize;
    for (let col = 0; col < paddedSize; col++) {
      const offXCells = col - halfPadded;
      const uL1 = req.centerCol + offXCells * ratioCells;
      const dxRegionKm = basinCenterDxKm + offXCells * cellSizeKm;
      const idx = rowOff + col;

      // Exact geodesic sphere normal using precomputed tangent basis
      const distKm = Math.sqrt(dxRegionKm * dxRegionKm + dyRegionKm * dyRegionKm);
      let px = rcx, py = rcy, pz = rcz;
      if (distKm >= 1e-6) {
        const ang = distKm / safeRadius;
        const sinA = Math.sin(ang);
        const cosA = Math.cos(ang);
        const invDist = 1 / distKm;
        const ux = dxRegionKm * invDist;
        const uy = dyRegionKm * invDist;
        const tx = ex * ux + nox * uy;
        const ty = ey * ux + noy * uy;
        const tz = ez * ux + noz * uy;
        px = rcx * cosA + tx * sinA;
        py = rcy * cosA + ty * sinA;
        pz = rcz * cosA + tz * sinA;
        const len = Math.sqrt(px * px + py * py + pz * pz) || 1;
        px /= len; py /= len; pz /= len;
      }
      nxArr[idx] = px;
      nyArr[idx] = py;
      nzArr[idx] = pz;

      // Shared Catmull-Rom x-indices & weights for all primary L1 channels at (uL1, vL1)
      const cu = uL1 < 0 ? 0 : uL1 > rwMax ? rwMax : uL1;
      const ix = Math.floor(cu);
      const fx = cu - ix;
      const fx2 = fx * fx;
      const fx3 = fx2 * fx;
      const wx0 = 0.5 * (-fx + 2 * fx2 - fx3);
      const wx1 = 0.5 * (2 - 5 * fx2 + 3 * fx3);
      const wx2 = 0.5 * (fx + 4 * fx2 - 3 * fx3);
      const wx3 = 0.5 * (-fx2 + fx3);
      const x0 = clampIdx(ix - 1, rw);
      const x1 = clampIdx(ix, rw);
      const x2 = clampIdx(ix + 1, rw);
      const x3 = clampIdx(ix + 2, rw);

      const bed = sampleCatmullRomPrecomputed(region.bedrockMeters, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const sedRaw = sampleCatmullRomPrecomputed(region.sedimentMeters, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      const sed = sedRaw > 0 ? sedRaw : 0;
      bedrockMeters[idx] = bed;
      sedimentMeters[idx] = sed;
      baselineL1Elev[idx] = bed + sed;

      const volRaw = sampleCatmullRomPrecomputed(region.volcanism, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      volcanism[idx] = volRaw < 0 ? 0 : volRaw > 1 ? 1 : volRaw;
      upliftRate[idx] = sampleCatmullRomPrecomputed(region.upliftRate, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      windEast[idx] = sampleCatmullRomPrecomputed(region.windEast, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);
      windNorth[idx] = sampleCatmullRomPrecomputed(region.windNorth, x0, x1, x2, x3, y0, y1, y2, y3, wx0, wx1, wx2, wx3, wy0, wy1, wy2, wy3);

      // Gently warped sampling for climate & rockType so L1 pixel edges never show as straight lines
      const wX =
        warpNoise.sample3D(px * wf1, py * wf1, pz * wf1) * 0.65 +
        warpNoise.sample3D(px * wf2 + 7.1, py * wf2 - 4.3, pz * wf2 + 9.2) * 0.35;
      const wY =
        warpNoise.sample3D(px * wf1 - 11.4, py * wf1 + 19.2, pz * wf1 - 6.7) * 0.65 +
        warpNoise.sample3D(px * wf2 + 15.8, py * wf2 + 3.6, pz * wf2 - 12.1) * 0.35;
      const wu = uL1 + wX * warpCells;
      const wv = vL1 + wY * warpCells;

      const nearC = clampIdx(Math.round(wu), rw);
      const nearR = clampIdx(Math.round(wv), rh);
      rockType[idx] = region.rockType[nearR * rw + nearC];

      // Shared warped Catmull-Rom indices & weights for hardness, tempC, precipMmYr
      const cwu = wu < 0 ? 0 : wu > rwMax ? rwMax : wu;
      const cwv = wv < 0 ? 0 : wv > rhMax ? rhMax : wv;
      const wix = Math.floor(cwu);
      const wiy = Math.floor(cwv);
      const wfx = cwu - wix;
      const wfy = cwv - wiy;
      const wfx2 = wfx * wfx, wfx3 = wfx2 * wfx;
      const wfy2 = wfy * wfy, wfy3 = wfy2 * wfy;
      const wwx0 = 0.5 * (-wfx + 2 * wfx2 - wfx3);
      const wwx1 = 0.5 * (2 - 5 * wfx2 + 3 * wfx3);
      const wwx2 = 0.5 * (wfx + 4 * wfx2 - 3 * wfx3);
      const wwx3 = 0.5 * (-wfx2 + wfx3);
      const wwy0 = 0.5 * (-wfy + 2 * wfy2 - wfy3);
      const wwy1 = 0.5 * (2 - 5 * wfy2 + 3 * wfy3);
      const wwy2 = 0.5 * (wfy + 4 * wfy2 - 3 * wfy3);
      const wwy3 = 0.5 * (-wfy2 + wfy3);
      const bx0 = clampIdx(wix - 1, rw), bx1 = clampIdx(wix, rw), bx2 = clampIdx(wix + 1, rw), bx3 = clampIdx(wix + 2, rw);
      const by0 = clampIdx(wiy - 1, rh) * rw, by1 = clampIdx(wiy, rh) * rw, by2 = clampIdx(wiy + 1, rh) * rw, by3 = clampIdx(wiy + 2, rh) * rw;

      const hRaw = sampleCatmullRomPrecomputed(region.hardness, bx0, bx1, bx2, bx3, by0, by1, by2, by3, wwx0, wwx1, wwx2, wwx3, wwy0, wwy1, wwy2, wwy3);
      hardness[idx] = hRaw < 0.1 ? 0.1 : hRaw > 1.0 ? 1.0 : hRaw;

      const tc = sampleCatmullRomPrecomputed(region.tempC, bx0, bx1, bx2, bx3, by0, by1, by2, by3, wwx0, wwx1, wwx2, wwx3, wwy0, wwy1, wwy2, wwy3);
      tempC[idx] = tc;
      baselineL1TempC[idx] = tc;

      const prRaw = sampleCatmullRomPrecomputed(region.precipMmYr, bx0, bx1, bx2, bx3, by0, by1, by2, by3, wwx0, wwx1, wwx2, wwx3, wwy0, wwy1, wwy2, wwy3);
      const pr = prRaw > 0 ? prRaw : 0;
      precipMmYr[idx] = pr;
      baselineL1Precip[idx] = pr;
    }
  }

  // Smooth L1 climate baselines slightly to remove any residual 1km L1 pixel stepping
  const climSmoothR = Math.max(1, Math.min(Math.floor(paddedSize / 16), Math.round(1.5 / cellSizeKm)));
  smoothField2D(baselineL1Precip, paddedSize, climSmoothR);
  precipMmYr.set(baselineL1Precip);
  smoothField2D(baselineL1TempC, paddedSize, climSmoothR);
  tempC.set(baselineL1TempC);

  // Inherit L1 rivers crossing into the padded L2 box (corridor guidance + perimeter boundaryInflow)
  const halfPaddedL1 = halfPadded * ratioCells;
  const minU = Math.max(0, Math.floor(req.centerCol - halfPaddedL1 - 2));
  const maxU = Math.min(rw - 1, Math.ceil(req.centerCol + halfPaddedL1 + 2));
  const minV = Math.max(0, Math.floor(req.centerRow - halfPaddedL1 - 2));
  const maxV = Math.min(rh - 1, Math.ceil(req.centerRow + halfPaddedL1 + 2));

  const meanderNoise = createSphericalNoise(`${req.seed}:l2-river-meander`);
  const DR8 = [-1, -1, -1, 0, 0, 1, 1, 1];
  const DC8 = [-1, 0, 1, -1, 1, -1, 0, 1];
  const DIST8 = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];

  const riverFlowMin = 400;
  // Track perimeter inlet clusters so one L1 river only injects once on the rim
  const rimInlets: Array<{ r: number; c: number; flow: number; guardHalf: number }> = [];

  for (let r1 = minV; r1 <= maxV; r1++) {
    for (let c1 = minU; c1 <= maxU; c1++) {
      const idx1 = r1 * rw + c1;
      const f1 = region.flowAccum[idx1];
      if (f1 < riverFlowMin) continue;
      const e1 = region.bedrockMeters[idx1] + region.sedimentMeters[idx1];
      if (e1 <= 0) continue;

      // Find steepest downhill L1 neighbor; fallback to higher-flowAccum neighbor on flat floodplains (Important #9)
      let bestC = -1;
      let bestR = -1;
      let bestSlope = 0;
      let bestFlowC = -1;
      let bestFlowR = -1;
      let bestFlowVal = f1;
      for (let d = 0; d < 8; d++) {
        const nr = r1 + DR8[d];
        const nc = c1 + DC8[d];
        if (nr < 0 || nr >= rh || nc < 0 || nc >= rw) continue;
        const nIdx = nr * rw + nc;
        const eN = region.bedrockMeters[nIdx] + region.sedimentMeters[nIdx];
        const sl = (e1 - eN) / DIST8[d];
        if (sl > bestSlope) {
          bestSlope = sl;
          bestC = nc;
          bestR = nr;
        }
        const fN = region.flowAccum[nIdx];
        if ((eN <= 0 && bestFlowVal === f1) || fN > bestFlowVal) {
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

      const x0 = (c1 - req.centerCol) / ratioCells + halfPadded;
      const y0 = (r1 - req.centerRow) / ratioCells + halfPadded;
      const x1 = (bestC - req.centerCol) / ratioCells + halfPadded;
      const y1 = (bestR - req.centerRow) / ratioCells + halfPadded;

      const in0 = x0 >= 0 && x0 <= paddedSize - 1 && y0 >= 0 && y0 <= paddedSize - 1;
      const in1 = x1 >= 0 && x1 <= paddedSize - 1 && y1 >= 0 && y1 <= paddedSize - 1;
      if (!in0 && !in1) continue;

      const flowStrength = Math.min(1, Math.max(0.2, (Math.log10(1 + f1) - 2.6) / 2.6));
      const corridorWidthKm = 0.7 + 1.4 * flowStrength;
      const corridorCells = Math.max(2, Math.ceil(corridorWidthKm / cellSizeKm));
      const invW2 = 1 / Math.max(0.05, corridorWidthKm * corridorWidthKm * 0.45);

      // If segment crosses from outside L2 padded box to inside -> register rim inlet
      if (!in0 && in1) {
        // Intersect segment (x0,y0)->(x1,y1) with box [0, P-1]^2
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
        // Snap strictly onto outer rim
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
          flow: f1,
          guardHalf: Math.max(3, Math.ceil(corridorCells * 0.7)),
        });
      }

      // Paint soft meandering valley corridor along the L1 river segment (strided Gaussian brush for ~5x speedup, Minor #10)
      const segCells = Math.max(3, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
      const segStep = Math.max(1, Math.min(segCells, Math.round(corridorCells * 0.28)));
      const perpX = segCells > 0 ? -(y1 - y0) / segCells : 0;
      const perpY = segCells > 0 ? (x1 - x0) / segCells : 0;
      for (let s = 0; s <= segCells; s += segStep) {
        const sClamped = s > segCells ? segCells : s;
        const t = sClamped / segCells;
        const env = Math.sin(t * Math.PI);
        const mx = Math.max(0, Math.min(paddedSize - 1, Math.round(x0 + (x1 - x0) * t)));
        const my = Math.max(0, Math.min(paddedSize - 1, Math.round(y0 + (y1 - y0) * t)));
        const sIdx = my * paddedSize + mx;
        const mn = meanderNoise.sample3D(nxArr[sIdx] * 520 * sf, nyArr[sIdx] * 520 * sf, nzArr[sIdx] * 520 * sf);
        const cxF = x0 + (x1 - x0) * t + perpX * mn * 4.5 * env;
        const cyF = y0 + (y1 - y0) * t + perpY * mn * 4.5 * env;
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

  // Deduplicate adjacent rim inlets (keep highest flow within cluster radius ~ 1.8 km)
  rimInlets.sort((a, b) => b.flow - a.flow);
  const clusterDistCells = Math.max(4, Math.round(1.8 / cellSizeKm));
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
    baselineL1Elev,
    bedrockMeters,
    sedimentMeters,
    rockType,
    hardness,
    strataLayer,
    volcanism,
    upliftRate,
    tempC,
    baselineL1TempC,
    precipMmYr,
    baselineL1Precip,
    windEast,
    windNorth,
    boundaryInflow,
    inletMask,
    riverCorridorMask,
    flowAccum: new Float32Array(cellCount),
    waterSurfaceMeters: new Float32Array(cellCount),
    waterDepthMeters: new Float32Array(cellCount),
    isLake: new Uint8Array(cellCount),
    flowDirX: new Float32Array(cellCount),
    flowDirZ: new Float32Array(cellCount),
    waterfallDropMeters: new Float32Array(cellCount),
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    solarAspect: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    surfaceCover: new Uint8Array(cellCount),
    splatWeights: new Uint8Array(cellCount * 8),
  };
}
