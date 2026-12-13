import { getLocalTangentBasis } from '../math/geodesicGrid';
import { createSphericalNoise } from '../math/sphericalNoise';
import type { GeodesicGrid, PlanetGridState } from '../worldview/types';
import type { RegionRequest, RegionWorkGrid } from './types';

interface CubeTriangleIndex {
  readonly gridSize: number;
  readonly bucketOffsets: Uint32Array;
  readonly bucketTris: Uint32Array;
  readonly triInvVol: Float32Array;
}

const spatialIndexCache = new WeakMap<GeodesicGrid, CubeTriangleIndex>();

function projectToCubeFace(x: number, y: number, z: number): [number, number, number] {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  if (ax >= ay && ax >= az) {
    if (x >= 0) return [0, -z / (ax || 1), y / (ax || 1)];
    return [1, z / (ax || 1), y / (ax || 1)];
  }
  if (ay >= ax && ay >= az) {
    if (y >= 0) return [2, x / (ay || 1), -z / (ay || 1)];
    return [3, x / (ay || 1), z / (ay || 1)];
  }
  if (z >= 0) return [4, x / (az || 1), y / (az || 1)];
  return [5, -x / (az || 1), y / (az || 1)];
}

function getCubeTriangleIndex(grid: GeodesicGrid): CubeTriangleIndex {
  const cached = spatialIndexCache.get(grid);
  if (cached) return cached;

  const G = 16;
  const numBuckets = 6 * G * G;
  const triCount = grid.triangles.length / 3;
  const triInvVol = new Float32Array(triCount);

  const buckets: number[][] = Array.from({ length: numBuckets }, () => []);
  const { nx, ny, nz, triangles } = grid;

  const addToFaceBucket = (triIdx: number, face: number, u: number, v: number): void => {
    const bu = Math.max(0, Math.min(G - 1, Math.floor((u + 1) * 0.5 * G)));
    const bv = Math.max(0, Math.min(G - 1, Math.floor((v + 1) * 0.5 * G)));
    // Register into a 3x3 neighborhood around (bu, bv) on that face to cover cross-boundary triangles
    const u0 = Math.max(0, bu - 1);
    const u1 = Math.min(G - 1, bu + 1);
    const v0 = Math.max(0, bv - 1);
    const v1 = Math.min(G - 1, bv + 1);
    for (let j = v0; j <= v1; j++) {
      for (let i = u0; i <= u1; i++) {
        const bIdx = face * G * G + j * G + i;
        const arr = buckets[bIdx];
        if (arr.length === 0 || arr[arr.length - 1] !== triIdx) {
          arr.push(triIdx);
        }
      }
    }
  };

  for (let t = 0; t < triCount; t++) {
    const a = triangles[t * 3];
    const b = triangles[t * 3 + 1];
    const c = triangles[t * 3 + 2];

    const ax = nx[a], ay = ny[a], az = nz[a];
    const bx = nx[b], by = ny[b], bz = nz[b];
    const cx = nx[c], cy = ny[c], cz = nz[c];

    const bcx = by * cz - bz * cy;
    const bcy = bz * cx - bx * cz;
    const bcz = bx * cy - by * cx;
    const vol = ax * bcx + ay * bcy + az * bcz;
    triInvVol[t] = Math.abs(vol) > 1e-12 ? 1 / vol : 0;

    // Register centroid + all 3 vertices into cube-face buckets
    const mx = ax + bx + cx;
    const my = ay + by + cy;
    const mz = az + bz + cz;
    const [fm, um, vm] = projectToCubeFace(mx, my, mz);
    addToFaceBucket(t, fm, um, vm);

    const verts: ReadonlyArray<[number, number, number]> = [
      [ax, ay, az],
      [bx, by, bz],
      [cx, cy, cz],
    ];
    for (let k = 0; k < 3; k++) {
      const [fv, uv, vv] = projectToCubeFace(verts[k][0], verts[k][1], verts[k][2]);
      addToFaceBucket(t, fv, uv, vv);
    }
  }

  const bucketOffsets = new Uint32Array(numBuckets + 1);
  let totalEntries = 0;
  for (let b = 0; b < numBuckets; b++) {
    bucketOffsets[b] = totalEntries;
    totalEntries += buckets[b].length;
  }
  bucketOffsets[numBuckets] = totalEntries;

  const bucketTris = new Uint32Array(totalEntries);
  for (let b = 0; b < numBuckets; b++) {
    const arr = buckets[b];
    const off = bucketOffsets[b];
    for (let k = 0; k < arr.length; k++) {
      bucketTris[off + k] = arr[k];
    }
  }

  const index: CubeTriangleIndex = { gridSize: G, bucketOffsets, bucketTris, triInvVol };
  spatialIndexCache.set(grid, index);
  return index;
}

function testTriangleBarycentric(
  grid: GeodesicGrid,
  invVol: number,
  t: number,
  px: number,
  py: number,
  pz: number,
  outWeights: [number, number, number],
  tolerance = -2e-4,
): boolean {
  if (invVol === 0) return false;
  const a = grid.triangles[t * 3];
  const b = grid.triangles[t * 3 + 1];
  const c = grid.triangles[t * 3 + 2];

  const ax = grid.nx[a], ay = grid.ny[a], az = grid.nz[a];
  const bx = grid.nx[b], by = grid.ny[b], bz = grid.nz[b];
  const cx = grid.nx[c], cy = grid.ny[c], cz = grid.nz[c];

  // wa = det(p, b, c) / det(a, b, c)
  const wa = (px * (by * cz - bz * cy) + py * (bz * cx - bx * cz) + pz * (bx * cy - by * cx)) * invVol;
  if (wa < tolerance) return false;

  // wb = det(a, p, c) / det(a, b, c)
  const wb = (ax * (py * cz - pz * cy) + ay * (pz * cx - px * cz) + az * (px * cy - py * cx)) * invVol;
  if (wb < tolerance) return false;

  // wc = det(a, b, p) / det(a, b, c)
  const wc = (ax * (by * pz - bz * py) + ay * (bz * px - bx * pz) + az * (bx * py - by * px)) * invVol;
  if (wc < tolerance) return false;

  const ca = Math.max(0, wa);
  const cb = Math.max(0, wb);
  const cc = Math.max(0, wc);
  const sum = ca + cb + cc || 1;
  outWeights[0] = ca / sum;
  outWeights[1] = cb / sum;
  outWeights[2] = cc / sum;
  return true;
}

export function regionPointToSphereNormal(
  centerLat: number,
  centerLon: number,
  dxKm: number,
  dyKm: number,
  radiusKm: number,
): [number, number, number] {
  const cosLat = Math.cos(centerLat);
  const cx = cosLat * Math.cos(centerLon);
  const cy = Math.sin(centerLat);
  const cz = cosLat * Math.sin(centerLon);

  const distKm = Math.hypot(dxKm, dyKm);
  if (distKm < 1e-6) {
    return [cx, cy, cz];
  }

  const { east, north } = getLocalTangentBasis(cx, cy, cz);
  const ang = distKm / Math.max(100, radiusKm);
  const sinA = Math.sin(ang);
  const cosA = Math.cos(ang);
  const ux = dxKm / distKm;
  const uy = dyKm / distKm;

  const tx = east[0] * ux + north[0] * uy;
  const ty = east[1] * ux + north[1] * uy;
  const tz = east[2] * ux + north[2] * uy;

  let px = cx * cosA + tx * sinA;
  let py = cy * cosA + ty * sinA;
  let pz = cz * cosA + tz * sinA;
  const len = Math.hypot(px, py, pz) || 1;
  px /= len;
  py /= len;
  pz /= len;
  return [px, py, pz];
}

function sphereNormalToRegionKm(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  east: [number, number, number],
  north: [number, number, number],
  radiusKm: number,
): [number, number] | null {
  const cosAng = px * cx + py * cy + pz * cz;
  if (cosAng < 0.25) return null; // Far hemisphere
  const clamped = Math.max(-1, Math.min(1, cosAng));
  const ang = Math.acos(clamped);
  if (ang < 1e-7) return [0, 0];

  const tx = px - clamped * cx;
  const ty = py - clamped * cy;
  const tz = pz - clamped * cz;
  const tLen = Math.hypot(tx, ty, tz) || 1;
  const distKm = ang * radiusKm;
  const dxKm = ((tx * east[0] + ty * east[1] + tz * east[2]) / tLen) * distKm;
  const dyKm = ((tx * north[0] + ty * north[1] + tz * north[2]) / tLen) * distKm;
  return [dxKm, dyKm];
}

export function projectPlanetToRegionWorkGrid(
  grid: GeodesicGrid,
  planet: PlanetGridState,
  req: RegionRequest,
): RegionWorkGrid {
  const resolution = Math.max(16, Math.floor(req.resolution));
  const haloCells = Math.max(2, Math.floor(req.haloCells));
  const paddedSize = resolution + 2 * haloCells;
  const cellCount = paddedSize * paddedSize;
  const cellSizeKm = req.spanKm / resolution;
  const radiusKm = grid.radiusKm;

  const nxArr = new Float32Array(cellCount);
  const nyArr = new Float32Array(cellCount);
  const nzArr = new Float32Array(cellCount);
  const baselineL0Elev = new Float32Array(cellCount);
  const bedrockMeters = new Float32Array(cellCount);
  const sedimentMeters = new Float32Array(cellCount);
  const rockType = new Uint8Array(cellCount);
  const hardness = new Float32Array(cellCount);
  const volcanism = new Float32Array(cellCount);
  const upliftRate = new Float32Array(cellCount);
  const tempC = new Float32Array(cellCount);
  const baselineL0TempC = new Float32Array(cellCount);
  const precipMmYr = new Float32Array(cellCount);
  const baselineL0Precip = new Float32Array(cellCount);
  const windEast = new Float32Array(cellCount);
  const windNorth = new Float32Array(cellCount);
  const boundaryInflow = new Float32Array(cellCount);
  const inletMask = new Uint8Array(cellCount);
  const riverCorridorMask = new Float32Array(cellCount);

  const cosLat = Math.cos(req.centerLat);
  const cx = cosLat * Math.cos(req.centerLon);
  const cy = Math.sin(req.centerLat);
  const cz = cosLat * Math.sin(req.centerLon);
  const { east, north } = getLocalTangentBasis(cx, cy, cz);

  const index = getCubeTriangleIndex(grid);
  const G = index.gridSize;
  const halfCenterIdx = (paddedSize - 1) * 0.5;
  const weights: [number, number, number] = [1, 0, 0];
  const climateWeights: [number, number, number] = [1, 0, 0];
  let lastTri = -1;
  let lastClimateTri = -1;

  // Multi-scale coherent 3D spherical domain warp for climate & lithology boundaries so 60km L0
  // hexagons/triangles never produce straight-line stripes or 120-degree polygon corners in L1.
  const climateWarp = createSphericalNoise(`${req.seed}:l1-climate-warp`);
  const sf = Math.max(0.25, radiusKm / 6371);
  const warpFreq1 = 26 * sf;  // ~245 km macro bend
  const warpFreq2 = 74 * sf;  // ~86 km meso bend
  const warpFreq3 = 210 * sf; // ~30 km fine edge breakup
  const warpAmp1 = 82 / Math.max(500, radiusKm);
  const warpAmp2 = 34 / Math.max(500, radiusKm);
  const warpAmp3 = 13 / Math.max(500, radiusKm);

  const findEnclosingTri = (
    px: number,
    py: number,
    pz: number,
    hintTri: number,
    outW: [number, number, number],
  ): number => {
    if (hintTri >= 0 && testTriangleBarycentric(grid, index.triInvVol[hintTri], hintTri, px, py, pz, outW, -2e-4)) {
      return hintTri;
    }
    const [face, u, v] = projectToCubeFace(px, py, pz);
    const bu = Math.max(0, Math.min(G - 1, Math.floor((u + 1) * 0.5 * G)));
    const bv = Math.max(0, Math.min(G - 1, Math.floor((v + 1) * 0.5 * G)));
    const bIdx = face * G * G + bv * G + bu;
    const start = index.bucketOffsets[bIdx];
    const end = index.bucketOffsets[bIdx + 1];
    for (let k = start; k < end; k++) {
      const t = index.bucketTris[k];
      if (testTriangleBarycentric(grid, index.triInvVol[t], t, px, py, pz, outW, -2e-4)) {
        return t;
      }
    }
    for (let k = start; k < end; k++) {
      const t = index.bucketTris[k];
      if (testTriangleBarycentric(grid, index.triInvVol[t], t, px, py, pz, outW, -1.5e-2)) {
        return t;
      }
    }
    return -1;
  };

  for (let row = 0; row < paddedSize; row++) {
    // Row 0 is northern edge (+dyKm), row paddedSize-1 is southern edge (-dyKm)
    const dyKm = (halfCenterIdx - row) * cellSizeKm;
    for (let col = 0; col < paddedSize; col++) {
      const dxKm = (col - halfCenterIdx) * cellSizeKm;
      const idx = row * paddedSize + col;

      const distKm = Math.hypot(dxKm, dyKm);
      let px: number;
      let py: number;
      let pz: number;
      if (distKm < 1e-6) {
        px = cx;
        py = cy;
        pz = cz;
      } else {
        const ang = distKm / radiusKm;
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
        const invL = 1 / (Math.hypot(px, py, pz) || 1);
        px *= invL;
        py *= invL;
        pz *= invL;
      }

      nxArr[idx] = px;
      nyArr[idx] = py;
      nzArr[idx] = pz;

      // Locate enclosing L0 geodesic triangle for exact elevation & tectonic alignment
      const foundTri = findEnclosingTri(px, py, pz, lastTri, weights);
      if (foundTri >= 0) {
        lastTri = foundTri;
        const a = grid.triangles[foundTri * 3];
        const b = grid.triangles[foundTri * 3 + 1];
        const c = grid.triangles[foundTri * 3 + 2];
        const w0 = weights[0];
        const w1 = weights[1];
        const w2 = weights[2];

        const bed = planet.bedrockMeters[a] * w0 + planet.bedrockMeters[b] * w1 + planet.bedrockMeters[c] * w2;
        const sed = Math.max(
          0,
          planet.sedimentMeters[a] * w0 + planet.sedimentMeters[b] * w1 + planet.sedimentMeters[c] * w2,
        );
        bedrockMeters[idx] = bed;
        sedimentMeters[idx] = sed;
        baselineL0Elev[idx] = bed + sed;

        volcanism[idx] = planet.volcanism[a] * w0 + planet.volcanism[b] * w1 + planet.volcanism[c] * w2;
        upliftRate[idx] = planet.upliftRate[a] * w0 + planet.upliftRate[b] * w1 + planet.upliftRate[c] * w2;
        windEast[idx] = planet.windEast[a] * w0 + planet.windEast[b] * w1 + planet.windEast[c] * w2;
        windNorth[idx] = planet.windNorth[a] * w0 + planet.windNorth[b] * w1 + planet.windNorth[c] * w2;

        // Multi-scale domain-warped spherical lookup for climate & lithology
        const n1x = climateWarp.sample3D(px * warpFreq1, py * warpFreq1, pz * warpFreq1);
        const n1y = climateWarp.sample3D(px * warpFreq1 + 17.3, py * warpFreq1 - 11.7, pz * warpFreq1 + 29.1);
        const n1z = climateWarp.sample3D(px * warpFreq1 - 23.1, py * warpFreq1 + 13.9, pz * warpFreq1 - 7.4);
        const n2x = climateWarp.sample3D(px * warpFreq2 + 5.1, py * warpFreq2 + 9.2, pz * warpFreq2 - 3.7);
        const n2y = climateWarp.sample3D(px * warpFreq2 - 8.4, py * warpFreq2 + 15.6, pz * warpFreq2 + 4.3);
        const n2z = climateWarp.sample3D(px * warpFreq2 + 12.8, py * warpFreq2 - 6.9, pz * warpFreq2 + 18.2);
        const n3x = climateWarp.sample3D(px * warpFreq3 - 14.2, py * warpFreq3 + 21.5, pz * warpFreq3 - 9.8);
        const n3y = climateWarp.sample3D(px * warpFreq3 + 19.7, py * warpFreq3 - 3.4, pz * warpFreq3 + 11.1);
        const n3z = climateWarp.sample3D(px * warpFreq3 - 6.5, py * warpFreq3 - 18.3, pz * warpFreq3 + 7.9);

        let wpx = px + n1x * warpAmp1 + n2x * warpAmp2 + n3x * warpAmp3;
        let wpy = py + n1y * warpAmp1 + n2y * warpAmp2 + n3y * warpAmp3;
        let wpz = pz + n1z * warpAmp1 + n2z * warpAmp2 + n3z * warpAmp3;
        const wInv = 1 / (Math.hypot(wpx, wpy, wpz) || 1);
        wpx *= wInv;
        wpy *= wInv;
        wpz *= wInv;

        const cTri = findEnclosingTri(wpx, wpy, wpz, lastClimateTri >= 0 ? lastClimateTri : foundTri, climateWeights);
        const useTri = cTri >= 0 ? cTri : foundTri;
        if (cTri >= 0) lastClimateTri = cTri;
        const ca = grid.triangles[useTri * 3];
        const cb = grid.triangles[useTri * 3 + 1];
        const cc = grid.triangles[useTri * 3 + 2];
        const cw0 = cTri >= 0 ? climateWeights[0] : w0;
        const cw1 = cTri >= 0 ? climateWeights[1] : w1;
        const cw2 = cTri >= 0 ? climateWeights[2] : w2;

        const dominant = cw0 >= cw1 && cw0 >= cw2 ? ca : cw1 >= cw2 ? cb : cc;
        rockType[idx] = planet.rockType[dominant];
        hardness[idx] = planet.hardness[ca] * cw0 + planet.hardness[cb] * cw1 + planet.hardness[cc] * cw2;

        const tc = planet.tempC[ca] * cw0 + planet.tempC[cb] * cw1 + planet.tempC[cc] * cw2;
        tempC[idx] = tc;
        baselineL0TempC[idx] = tc;

        const pr = Math.max(0, planet.precipMmYr[ca] * cw0 + planet.precipMmYr[cb] * cw1 + planet.precipMmYr[cc] * cw2);
        precipMmYr[idx] = pr;
        baselineL0Precip[idx] = pr;
      } else {
        // Rare numerical edge fallback: find nearest L0 vertex
        let bestV = req.centerCellIndex;
        let bestDot = -2;
        for (let vIdx = 0; vIdx < grid.cellCount; vIdx++) {
          const d = px * grid.nx[vIdx] + py * grid.ny[vIdx] + pz * grid.nz[vIdx];
          if (d > bestDot) {
            bestDot = d;
            bestV = vIdx;
          }
        }
        bedrockMeters[idx] = planet.bedrockMeters[bestV];
        sedimentMeters[idx] = Math.max(0, planet.sedimentMeters[bestV]);
        baselineL0Elev[idx] = bedrockMeters[idx] + sedimentMeters[idx];
        rockType[idx] = planet.rockType[bestV];
        hardness[idx] = planet.hardness[bestV];
        volcanism[idx] = planet.volcanism[bestV];
        upliftRate[idx] = planet.upliftRate[bestV];
        tempC[idx] = planet.tempC[bestV];
        baselineL0TempC[idx] = planet.tempC[bestV];
        precipMmYr[idx] = Math.max(0, planet.precipMmYr[bestV]);
        baselineL0Precip[idx] = precipMmYr[idx];
        windEast[idx] = planet.windEast[bestV];
        windNorth[idx] = planet.windNorth[bestV];
      }
    }
  }

  // 2-pass O(N) separable sliding-window smoothing on L0 baseline climate fields removes sharp
  // 120-degree L0 hexagon corners and turns narrow cliff bands into broad organic climate gradients.
  const smoothField2D = (field: Float32Array, size: number, radius: number): void => {
    if (radius < 1 || size < 4) return;
    const tmp = new Float32Array(field.length);
    // Horizontal pass
    for (let r = 0; r < size; r++) {
      const off = r * size;
      let sum = 0;
      for (let c = -radius; c <= radius; c++) {
        sum += field[off + (c < 0 ? 0 : c >= size ? size - 1 : c)];
      }
      const win = radius * 2 + 1;
      for (let c = 0; c < size; c++) {
        tmp[off + c] = sum / win;
        const outC = c - radius;
        const inC = c + radius + 1;
        sum -= field[off + (outC < 0 ? 0 : outC)];
        sum += field[off + (inC >= size ? size - 1 : inC)];
      }
    }
    // Vertical pass
    for (let c = 0; c < size; c++) {
      let sum = 0;
      for (let r = -radius; r <= radius; r++) {
        sum += tmp[(r < 0 ? 0 : r >= size ? size - 1 : r) * size + c];
      }
      const win = radius * 2 + 1;
      for (let r = 0; r < size; r++) {
        field[r * size + c] = sum / win;
        const outR = r - radius;
        const inR = r + radius + 1;
        sum -= tmp[(outR < 0 ? 0 : outR) * size + c];
        sum += tmp[(inR >= size ? size - 1 : inR) * size + c];
      }
    }
  };

  const climateSmoothRadius = Math.max(2, Math.min(Math.floor(paddedSize / 12), Math.round(28 / cellSizeKm)));
  smoothField2D(baselineL0Precip, paddedSize, climateSmoothRadius);
  smoothField2D(baselineL0Precip, paddedSize, climateSmoothRadius);
  precipMmYr.set(baselineL0Precip);
  smoothField2D(baselineL0TempC, paddedSize, Math.max(1, Math.floor(climateSmoothRadius * 0.6)));
  tempC.set(baselineL0TempC);

  // Project L0 major rivers into padded L1 plane for valley corridor guidance and halo boundaryInflow
  const halfPaddedKm = halfCenterIdx * cellSizeKm;
  const meanderNoise = createSphericalNoise(`${req.seed}:l1-river-meander`);

  for (const river of planet.rivers) {
    const cells = river.cells;
    if (cells.length < 2) continue;

    // Track inside/outside state across the entire river polyline (Important #1)
    let prevInside: boolean | null = null;
    let riverEntryInjected = false;

    for (let k = 0; k < cells.length - 1; k++) {
      const cA = cells[k];
      const cB = cells[k + 1];
      const pA = sphereNormalToRegionKm(
        grid.nx[cA], grid.ny[cA], grid.nz[cA],
        cx, cy, cz, east, north, radiusKm,
      );
      const pB = sphereNormalToRegionKm(
        grid.nx[cB], grid.ny[cB], grid.nz[cB],
        cx, cy, cz, east, north, radiusKm,
      );
      if (!pA || !pB) {
        prevInside = false;
        continue;
      }

      const margin = halfPaddedKm + 40;
      const minX = Math.min(pA[0], pB[0]);
      const maxX = Math.max(pA[0], pB[0]);
      const minY = Math.min(pA[1], pB[1]);
      const maxY = Math.max(pA[1], pB[1]);
      if (maxX < -margin || minX > margin || maxY < -margin || minY > margin) {
        prevInside = false;
        continue;
      }

      const flowA = planet.flowAccum[cA];
      const flowB = planet.flowAccum[cB];
      const maxSegFlow = Math.max(flowA, flowB);
      const flowStrength = Math.min(1, Math.max(0.25, (Math.log10(1 + maxSegFlow) - 4.0) / 2.2));
      const corridorWidthKm = 10 + 12 * flowStrength;
      const corridorCells = Math.max(2, Math.ceil(corridorWidthKm / cellSizeKm));

      const segLenKm = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
      const steps = Math.max(4, Math.ceil(segLenKm / Math.max(0.5, cellSizeKm * 0.75)));
      const perpX = segLenKm > 1e-3 ? -(pB[1] - pA[1]) / segLenKm : 0;
      const perpY = segLenKm > 1e-3 ? (pB[0] - pA[0]) / segLenKm : 0;

      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        let xKm = pA[0] + (pB[0] - pA[0]) * t;
        let yKm = pA[1] + (pB[1] - pA[1]) * t;

        // Add subtle organic meander along long 60km L0 chords (pinned to 0 at segment endpoints)
        const endpointEnv = Math.sin(t * Math.PI);
        const mx = Math.floor(xKm / cellSizeKm + halfCenterIdx);
        const my = Math.floor(halfCenterIdx - yKm / cellSizeKm);
        const sampleCol = Math.max(0, Math.min(paddedSize - 1, mx));
        const sampleRow = Math.max(0, Math.min(paddedSize - 1, my));
        const sIdx = sampleRow * paddedSize + sampleCol;
        const meander = meanderNoise.fbm(nxArr[sIdx], nyArr[sIdx], nzArr[sIdx], 2, 32, 0.5, 2.0);
        const meanderKm = meander * Math.min(14, segLenKm * 0.22) * endpointEnv;
        xKm += perpX * meanderKm;
        yKm += perpY * meanderKm;

        const colF = xKm / cellSizeKm + halfCenterIdx;
        const rowF = halfCenterIdx - yKm / cellSizeKm;
        const inside = colF >= 0 && colF <= paddedSize - 1 && rowF >= 0 && rowF <= paddedSize - 1;

        if (inside) {
          const col = Math.round(colF);
          const row = Math.round(rowF);

          // Detect genuine outside-to-inside crossing once per river entry and snap to true outer rim (Critical #2)
          if (prevInside === false && !riverEntryInjected) {
            riverEntryInjected = true;
            const localFlow = flowA * (1 - t) + flowB * t;
            const distTop = row;
            const distBot = paddedSize - 1 - row;
            const distLeft = col;
            const distRight = paddedSize - 1 - col;
            const minEdge = Math.min(distTop, distBot, distLeft, distRight);

            let rimR = row;
            let rimC = col;
            if (minEdge === distTop) rimR = 0;
            else if (minEdge === distBot) rimR = paddedSize - 1;
            else if (minEdge === distLeft) rimC = 0;
            else rimC = paddedSize - 1;

            const bIdx = rimR * paddedSize + rimC;
            if (localFlow > boundaryInflow[bIdx]) {
              boundaryInflow[bIdx] = localFlow;
            }

            // Guard perimeter across the valley entry width so inflow drains inward rather than leaking out rim
            const guardHalf = Math.max(2, Math.ceil(corridorCells * 0.65));
            if (rimR === 0 || rimR === paddedSize - 1) {
              const rIn = rimR === 0 ? 1 : paddedSize - 2;
              for (let dc = -guardHalf; dc <= guardHalf; dc++) {
                const cc = rimC + dc;
                if (cc >= 0 && cc < paddedSize) {
                  inletMask[rimR * paddedSize + cc] = 1;
                  inletMask[rIn * paddedSize + cc] = 1;
                }
              }
            } else {
              const cIn = rimC === 0 ? 1 : paddedSize - 2;
              for (let dr = -guardHalf; dr <= guardHalf; dr++) {
                const rr = rimR + dr;
                if (rr >= 0 && rr < paddedSize) {
                  inletMask[rr * paddedSize + rimC] = 1;
                  inletMask[rr * paddedSize + cIn] = 1;
                }
              }
            }
          }

          // Paint soft Gaussian valley corridor mask
          const r0 = Math.max(0, row - corridorCells);
          const r1 = Math.min(paddedSize - 1, row + corridorCells);
          const c0 = Math.max(0, col - corridorCells);
          const c1 = Math.min(paddedSize - 1, col + corridorCells);
          const invW2 = 1 / Math.max(1, corridorWidthKm * corridorWidthKm * 0.45);
          for (let rr = r0; rr <= r1; rr++) {
            const dY = (rr - rowF) * cellSizeKm;
            for (let cc = c0; cc <= c1; cc++) {
              const dX = (cc - colF) * cellSizeKm;
              const d2 = dX * dX + dY * dY;
              const w = Math.exp(-d2 * invW2) * flowStrength;
              const ci = rr * paddedSize + cc;
              if (w > riverCorridorMask[ci]) {
                riverCorridorMask[ci] = w;
              }
            }
          }
        }
        prevInside = inside;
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
    centerCellIndex: req.centerCellIndex,
    centerLat: req.centerLat,
    centerLon: req.centerLon,
    nx: nxArr,
    ny: nyArr,
    nz: nzArr,
    baselineL0Elev,
    bedrockMeters,
    sedimentMeters,
    rockType,
    hardness,
    volcanism,
    upliftRate,
    tempC,
    baselineL0TempC,
    precipMmYr,
    baselineL0Precip,
    windEast,
    windNorth,
    boundaryInflow,
    inletMask,
    riverCorridorMask,
    flowAccum: new Float32Array(cellCount),
    waterSurfaceMeters: new Float32Array(cellCount),
    isLake: new Uint8Array(cellCount),
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
  };
}
