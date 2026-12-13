import { createSphericalNoise } from '../math/sphericalNoise';
import { regionPointToSphereNormal } from '../region/regionProjection';
import type { RegionGridState } from '../region/types';
import type { BasinRequest, BasinWorkGrid } from './types';

function clampIdx(v: number, maxExclusive: number): number {
  return v < 0 ? 0 : v >= maxExclusive ? maxExclusive - 1 : v;
}

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function sampleCatmullRom(
  field: Float32Array,
  w: number,
  h: number,
  u: number,
  v: number,
): number {
  const cu = u < 0 ? 0 : u > w - 1 ? w - 1 : u;
  const cv = v < 0 ? 0 : v > h - 1 ? h - 1 : v;
  const ix = Math.floor(cu);
  const iy = Math.floor(cv);
  const fx = cu - ix;
  const fy = cv - iy;

  const x0 = clampIdx(ix - 1, w);
  const x1 = clampIdx(ix, w);
  const x2 = clampIdx(ix + 1, w);
  const x3 = clampIdx(ix + 2, w);

  const y0 = clampIdx(iy - 1, h) * w;
  const y1 = clampIdx(iy, h) * w;
  const y2 = clampIdx(iy + 1, h) * w;
  const y3 = clampIdx(iy + 2, h) * w;

  const r0 = catmullRom1D(field[y0 + x0], field[y0 + x1], field[y0 + x2], field[y0 + x3], fx);
  const r1 = catmullRom1D(field[y1 + x0], field[y1 + x1], field[y1 + x2], field[y1 + x3], fx);
  const r2 = catmullRom1D(field[y2 + x0], field[y2 + x1], field[y2 + x2], field[y2 + x3], fx);
  const r3 = catmullRom1D(field[y3 + x0], field[y3 + x1], field[y3 + x2], field[y3 + x3], fx);

  return catmullRom1D(r0, r1, r2, r3, fy);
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

  for (let row = 0; row < paddedSize; row++) {
    const offYCells = row - halfPadded;
    const vL1 = req.centerRow + offYCells * ratioCells;
    const dyRegionKm = basinCenterDyKm - offYCells * cellSizeKm;

    for (let col = 0; col < paddedSize; col++) {
      const offXCells = col - halfPadded;
      const uL1 = req.centerCol + offXCells * ratioCells;
      const dxRegionKm = basinCenterDxKm + offXCells * cellSizeKm;
      const idx = row * paddedSize + col;

      const [px, py, pz] = regionPointToSphereNormal(
        region.centerLat,
        region.centerLon,
        dxRegionKm,
        dyRegionKm,
        radiusKm,
      );
      nxArr[idx] = px;
      nyArr[idx] = py;
      nzArr[idx] = pz;

      // Catmull-Rom bicubic interpolation for smooth C1 elevation & physical fields (clamped at L1 edges)
      const bed = sampleCatmullRom(region.bedrockMeters, rw, rh, uL1, vL1);
      const sed = Math.max(0, sampleCatmullRom(region.sedimentMeters, rw, rh, uL1, vL1));
      bedrockMeters[idx] = bed;
      sedimentMeters[idx] = sed;
      baselineL1Elev[idx] = bed + sed;

      volcanism[idx] = Math.max(0, Math.min(1, sampleCatmullRom(region.volcanism, rw, rh, uL1, vL1)));
      upliftRate[idx] = sampleCatmullRom(region.upliftRate, rw, rh, uL1, vL1);
      windEast[idx] = sampleCatmullRom(region.windEast, rw, rh, uL1, vL1);
      windNorth[idx] = sampleCatmullRom(region.windNorth, rw, rh, uL1, vL1);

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
      hardness[idx] = Math.max(0.1, Math.min(1.0, sampleCatmullRom(region.hardness, rw, rh, wu, wv)));

      const tc = sampleCatmullRom(region.tempC, rw, rh, wu, wv);
      tempC[idx] = tc;
      baselineL1TempC[idx] = tc;

      const pr = Math.max(0, sampleCatmullRom(region.precipMmYr, rw, rh, wu, wv));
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

      // Find steepest downhill L1 neighbor to know local flow direction
      let bestC = -1;
      let bestR = -1;
      let bestSlope = 0;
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

      // Paint soft meandering valley corridor along the L1 river segment
      const segCells = Math.max(3, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
      const perpX = segCells > 0 ? -(y1 - y0) / segCells : 0;
      const perpY = segCells > 0 ? (x1 - x0) / segCells : 0;
      for (let s = 0; s <= segCells; s++) {
        const t = s / segCells;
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
          for (let cc = cStart; cc <= cEnd; cc++) {
            const dX = (cc - cxF) * cellSizeKm;
            const w = Math.exp(-(dX * dX + dY * dY) * invW2) * flowStrength;
            const ci = rr * paddedSize + cc;
            if (w > riverCorridorMask[ci]) riverCorridorMask[ci] = w;
          }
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
    } else {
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
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    solarAspect: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    surfaceCover: new Uint8Array(cellCount),
    splatWeights: new Uint8Array(cellCount * 8),
  };
}
