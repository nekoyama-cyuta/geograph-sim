import type { GeodesicGrid } from '../worldview/types';

export type { GeodesicGrid };

const gridCache = new Map<string, GeodesicGrid>();

const PHI = (1 + Math.sqrt(5)) / 2;

const BASE_VERTS: ReadonlyArray<[number, number, number]> = [
  [-1, PHI, 0],
  [1, PHI, 0],
  [-1, -PHI, 0],
  [1, -PHI, 0],
  [0, -1, PHI],
  [0, 1, PHI],
  [0, -1, -PHI],
  [0, 1, -PHI],
  [PHI, 0, -1],
  [PHI, 0, 1],
  [-PHI, 0, -1],
  [-PHI, 0, 1],
];

const BASE_FACES: ReadonlyArray<[number, number, number]> = [
  [0, 11, 5],
  [0, 5, 1],
  [0, 1, 7],
  [0, 7, 10],
  [0, 10, 11],
  [1, 5, 9],
  [5, 11, 4],
  [11, 10, 2],
  [10, 7, 6],
  [7, 1, 8],
  [3, 9, 4],
  [3, 4, 2],
  [3, 2, 6],
  [3, 6, 8],
  [3, 8, 9],
  [4, 9, 5],
  [2, 4, 11],
  [6, 2, 10],
  [8, 6, 7],
  [9, 8, 1],
];

export function getLocalTangentBasis(
  nx: number,
  ny: number,
  nz: number,
): { east: [number, number, number]; north: [number, number, number] } {
  // East is tangent pointing toward increasing longitude: normalize(up × n) = (-nz, 0, nx) / hypot(nx, nz)
  const horiz = Math.hypot(nx, nz);
  let ex: number;
  let ey: number;
  let ez: number;
  if (horiz < 1e-6) {
    // At exact north/south pole, choose a deterministic orthonormal basis
    ex = 1;
    ey = 0;
    ez = 0;
  } else {
    ex = -nz / horiz;
    ey = 0;
    ez = nx / horiz;
  }
  // North = east × n (points toward +Y / increasing latitude)
  let northX = ey * nz - ez * ny;
  let northY = ez * nx - ex * nz;
  let northZ = ex * ny - ey * nx;
  const nLen = Math.hypot(northX, northY, northZ) || 1;
  northX /= nLen;
  northY /= nLen;
  northZ /= nLen;

  return {
    east: [ex, ey, ez],
    north: [northX, northY, northZ],
  };
}

function buildGeodesicGrid(level: number, radiusKm: number): GeodesicGrid {
  const safeLevel = Math.max(1, Math.min(7, Math.floor(level)));
  const finalVertCount = 10 * (1 << (2 * safeLevel)) + 2;

  const vx = new Float32Array(finalVertCount);
  const vy = new Float32Array(finalVertCount);
  const vz = new Float32Array(finalVertCount);

  let vertCount = BASE_VERTS.length;
  for (let i = 0; i < vertCount; i++) {
    const [x, y, z] = BASE_VERTS[i];
    const len = Math.hypot(x, y, z);
    vx[i] = x / len;
    vy[i] = y / len;
    vz[i] = z / len;
  }

  let faces = new Uint32Array(BASE_FACES.length * 3);
  for (let f = 0; f < BASE_FACES.length; f++) {
    faces[f * 3] = BASE_FACES[f][0];
    faces[f * 3 + 1] = BASE_FACES[f][1];
    faces[f * 3 + 2] = BASE_FACES[f][2];
  }

  const KEY_STRIDE = 262144;
  for (let s = 0; s < safeLevel; s++) {
    const midpointCache = new Map<number, number>();
    const faceCount = faces.length / 3;
    const nextFaces = new Uint32Array(faceCount * 12);

    const getMidpoint = (a: number, b: number): number => {
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = lo * KEY_STRIDE + hi;
      const existing = midpointCache.get(key);
      if (existing !== undefined) return existing;

      const mx = vx[a] + vx[b];
      const my = vy[a] + vy[b];
      const mz = vz[a] + vz[b];
      const invLen = 1 / Math.hypot(mx, my, mz);
      const idx = vertCount++;
      vx[idx] = mx * invLen;
      vy[idx] = my * invLen;
      vz[idx] = mz * invLen;
      midpointCache.set(key, idx);
      return idx;
    };

    let out = 0;
    for (let f = 0; f < faceCount; f++) {
      const a = faces[f * 3];
      const b = faces[f * 3 + 1];
      const c = faces[f * 3 + 2];

      const ab = getMidpoint(a, b);
      const bc = getMidpoint(b, c);
      const ca = getMidpoint(c, a);

      nextFaces[out++] = a;
      nextFaces[out++] = ab;
      nextFaces[out++] = ca;

      nextFaces[out++] = b;
      nextFaces[out++] = bc;
      nextFaces[out++] = ab;

      nextFaces[out++] = c;
      nextFaces[out++] = ca;
      nextFaces[out++] = bc;

      nextFaces[out++] = ab;
      nextFaces[out++] = bc;
      nextFaces[out++] = ca;
    }
    faces = nextFaces;
  }

  const cellCount = vertCount;
  const lat = new Float32Array(cellCount);
  const lon = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const y = Math.max(-1, Math.min(1, vy[i]));
    lat[i] = Math.asin(y);
    lon[i] = Math.atan2(vz[i], vx[i]);
  }

  // Max degree on icosahedron subdivision is 6 (12 vertices have degree 5)
  const rawAdj = new Int32Array(cellCount * 6).fill(-1);
  const deg = new Uint8Array(cellCount);
  const cellAreasKm2 = new Float32Array(cellCount);

  const addNeighbor = (u: number, v: number): void => {
    const base = u * 6;
    const count = deg[u];
    for (let k = 0; k < count; k++) {
      if (rawAdj[base + k] === v) return;
    }
    rawAdj[base + count] = v;
    deg[u] = count + 1;
  };

  const r2 = radiusKm * radiusKm;
  const triCount = faces.length / 3;
  for (let f = 0; f < triCount; f++) {
    const a = faces[f * 3];
    const b = faces[f * 3 + 1];
    const c = faces[f * 3 + 2];

    addNeighbor(a, b);
    addNeighbor(a, c);
    addNeighbor(b, a);
    addNeighbor(b, c);
    addNeighbor(c, a);
    addNeighbor(c, b);

    // Exact spherical triangle solid angle (van Oosterom & Strackee)
    const ax = vx[a], ay = vy[a], az = vz[a];
    const bx = vx[b], by = vy[b], bz = vz[b];
    const cx = vx[c], cy = vy[c], cz = vz[c];

    const cxX = by * cz - bz * cy;
    const cxY = bz * cx - bx * cz;
    const cxZ = bx * cy - by * cx;
    const num = Math.abs(ax * cxX + ay * cxY + az * cxZ);
    const den =
      1 +
      (ax * bx + ay * by + az * bz) +
      (bx * cx + by * cy + bz * cz) +
      (cx * ax + cy * ay + cz * az);
    const solidAngle = 2 * Math.atan2(num, den);
    const thirdArea = (solidAngle * r2) / 3;
    cellAreasKm2[a] += thirdArea;
    cellAreasKm2[b] += thirdArea;
    cellAreasKm2[c] += thirdArea;
  }

  const neighborOffsets = new Uint32Array(cellCount + 1);
  let totalEdges = 0;
  for (let i = 0; i < cellCount; i++) {
    neighborOffsets[i] = totalEdges;
    totalEdges += deg[i];
  }
  neighborOffsets[cellCount] = totalEdges;

  const neighborIndices = new Uint32Array(totalEdges);
  const edgeLengthsKm = new Float32Array(totalEdges);
  let edgeSum = 0;

  for (let i = 0; i < cellCount; i++) {
    const base = i * 6;
    const offset = neighborOffsets[i];
    const d = deg[i];
    const ix = vx[i], iy = vy[i], iz = vz[i];
    for (let k = 0; k < d; k++) {
      const j = rawAdj[base + k];
      neighborIndices[offset + k] = j;
      const dot = Math.max(-1, Math.min(1, ix * vx[j] + iy * vy[j] + iz * vz[j]));
      const distKm = radiusKm * Math.acos(dot);
      edgeLengthsKm[offset + k] = distKm;
      edgeSum += distKm;
    }
  }

  return {
    level: safeLevel,
    cellCount,
    radiusKm,
    nx: vx,
    ny: vy,
    nz: vz,
    lat,
    lon,
    triangles: faces,
    neighborOffsets,
    neighborIndices,
    edgeLengthsKm,
    cellAreasKm2,
    avgEdgeKm: totalEdges > 0 ? edgeSum / totalEdges : 0,
  };
}

export function getGeodesicGrid(level: number, radiusKm = 6371): GeodesicGrid {
  const key = `${Math.floor(level)}:${radiusKm.toFixed(2)}`;
  let grid = gridCache.get(key);
  if (!grid) {
    grid = buildGeodesicGrid(level, radiusKm);
    gridCache.set(key, grid);
  }
  return grid;
}
