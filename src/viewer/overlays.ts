import * as THREE from 'three';
import { getLocalTangentBasis } from '../sim-core/math/geodesicGrid';
import {
  BoundaryTypeId,
  type GeodesicGrid,
  type PlanetGridState,
  type WorldviewProfile,
} from '../sim-core/worldview/types';

export type OverlayMode =
  | 'normal'
  | 'elevation'
  | 'plates'
  | 'lithology'
  | 'temperature'
  | 'precipitation'
  | 'hydrology'
  | 'biome';

export const OVERLAY_LABELS: ReadonlyArray<{ id: OverlayMode; label: string }> = [
  { id: 'normal', label: '通常（バイオーム）' },
  { id: 'elevation', label: '標高（ヒプソメトリ）' },
  { id: 'plates', label: 'プレート＆境界' },
  { id: 'lithology', label: '岩質・硬さ' },
  { id: 'temperature', label: '気温' },
  { id: 'precipitation', label: '降水量＋風' },
  { id: 'hydrology', label: '河川・流域・湖' },
  { id: 'biome', label: 'バイオーム純色' },
];

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function lerpColor(
  c1: [number, number, number],
  c2: [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [
    c1[0] + (c2[0] - c1[0]) * k,
    c1[1] + (c2[1] - c1[1]) * k,
    c1[2] + (c2[2] - c1[2]) * k,
  ];
}

function sampleRamp(
  stops: ReadonlyArray<[number, [number, number, number]]>,
  value: number,
): [number, number, number] {
  if (value <= stops[0][0]) return stops[0][1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [v0, c0] = stops[i];
    const [v1, c1] = stops[i + 1];
    if (value <= v1) {
      const t = (value - v0) / Math.max(1e-6, v1 - v0);
      return lerpColor(c0, c1, t);
    }
  }
  return stops[stops.length - 1][1];
}

const ELEV_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [-8000, [0.02, 0.08, 0.24]],
  [-4000, [0.05, 0.19, 0.42]],
  [-200, [0.14, 0.44, 0.65]],
  [0, [0.22, 0.58, 0.72]],
  [1, [0.18, 0.48, 0.25]],
  [400, [0.42, 0.64, 0.28]],
  [1100, [0.76, 0.71, 0.42]],
  [2200, [0.62, 0.44, 0.28]],
  [3800, [0.48, 0.43, 0.41]],
  [5500, [0.94, 0.96, 0.98]],
];

const TEMP_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [-30, [0.15, 0.25, 0.65]],
  [-10, [0.2, 0.55, 0.88]],
  [0, [0.42, 0.82, 0.9]],
  [10, [0.35, 0.76, 0.42]],
  [20, [0.92, 0.82, 0.28]],
  [30, [0.9, 0.35, 0.16]],
  [40, [0.65, 0.08, 0.12]],
];

const PRECIP_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [0, [0.78, 0.66, 0.42]],
  [250, [0.85, 0.8, 0.5]],
  [700, [0.46, 0.76, 0.48]],
  [1400, [0.16, 0.62, 0.66]],
  [2400, [0.08, 0.35, 0.74]],
  [3600, [0.14, 0.14, 0.55]],
];

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = new THREE.Color().setHSL(h % 1, s, l);
  return [c.r, c.g, c.b];
}

export function computeOverlayColors(
  grid: GeodesicGrid,
  state: PlanetGridState,
  profile: WorldviewProfile,
  mode: OverlayMode,
): Float32Array {
  const n = grid.cellCount;
  const out = new Float32Array(n * 3);

  const rockRgb = new Map<number, [number, number, number]>();
  for (const r of profile.lithology) rockRgb.set(r.id, hexToRgb01(r.colorHex));

  const biomeRgb = new Map<number, [number, number, number]>();
  for (const b of profile.biomes) biomeRgb.set(b.id, hexToRgb01(b.colorHex));

  const plateColors: Array<[number, number, number]> = state.plates.map((p, idx) =>
    hslToRgb((idx * 0.61803398875) % 1, p.isContinental ? 0.58 : 0.45, p.isContinental ? 0.56 : 0.3),
  );

  for (let i = 0; i < n; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    let rgb: [number, number, number];

    if (mode === 'elevation') {
      rgb = sampleRamp(ELEV_STOPS, elev);
    } else if (mode === 'plates') {
      const b = state.boundaryType[i];
      if (b === BoundaryTypeId.Convergent) {
        rgb = [0.95, 0.24, 0.24];
      } else if (b === BoundaryTypeId.Divergent) {
        rgb = [0.18, 0.85, 0.92];
      } else if (b === BoundaryTypeId.Transform) {
        rgb = [0.96, 0.72, 0.18];
      } else {
        rgb = plateColors[state.plateId[i]] ?? [0.4, 0.4, 0.45];
      }
    } else if (mode === 'lithology') {
      const base = rockRgb.get(state.rockType[i]) ?? [0.5, 0.5, 0.5];
      const shade = 0.62 + state.hardness[i] * 0.48;
      rgb = [Math.min(1, base[0] * shade), Math.min(1, base[1] * shade), Math.min(1, base[2] * shade)];
    } else if (mode === 'temperature') {
      rgb = sampleRamp(TEMP_STOPS, state.tempC[i]);
    } else if (mode === 'precipitation') {
      if (elev <= 0) {
        rgb = [0.06, 0.14, 0.26];
      } else {
        rgb = sampleRamp(PRECIP_STOPS, state.precipMmYr[i]);
      }
    } else if (mode === 'hydrology') {
      if (elev <= 0) {
        rgb = [0.05, 0.14, 0.28];
      } else if (state.isLake[i] === 1) {
        rgb = [0.18, 0.68, 0.95];
      } else {
        const m = state.soilMoisture[i];
        const f = Math.min(1, Math.log10(1 + state.flowAccum[i]) / 5.5);
        rgb = lerpColor([0.28, 0.24, 0.2], [0.12, 0.62, 0.78], Math.max(m * 0.75, f));
      }
    } else if (mode === 'biome') {
      rgb = biomeRgb.get(state.biomeId[i]) ?? sampleRamp(ELEV_STOPS, elev);
    } else {
      // 'normal': Biome color blended with bathymetry, steep cliff rock tint, and alpine snow
      const hasBiome = biomeRgb.has(state.biomeId[i]);
      if (elev <= 0) {
        const depthT = Math.min(1, Math.max(0, -elev / 5500));
        rgb = lerpColor([0.14, 0.48, 0.68], [0.03, 0.11, 0.28], Math.pow(depthT, 0.65));
      } else if (state.isLake[i] === 1) {
        rgb = [0.16, 0.54, 0.78];
      } else {
        let base = hasBiome ? biomeRgb.get(state.biomeId[i])! : sampleRamp(ELEV_STOPS, elev);
        // Steep slopes expose underlying rock color
        const cliffFactor = Math.min(0.65, Math.max(0, (state.slopeRad[i] - 0.02) * 14));
        if (cliffFactor > 0.02) {
          const rock = rockRgb.get(state.rockType[i]) ?? [0.45, 0.45, 0.45];
          base = lerpColor(base, rock, cliffFactor);
        }
        // High peaks brighten with alpine rock/snow
        if (elev > 3000) {
          const snowT = Math.min(0.85, (elev - 3000) / 2200);
          base = lerpColor(base, [0.92, 0.95, 0.98], snowT);
        }
        rgb = base;
      }
    }

    out[i * 3] = rgb[0];
    out[i * 3 + 1] = rgb[1];
    out[i * 3 + 2] = rgb[2];
  }

  return out;
}

export function buildPlateMotionArrows(
  grid: GeodesicGrid,
  state: PlanetGridState,
  exaggeration: number,
): THREE.LineSegments {
  const positions: number[] = [];
  const scale = exaggeration / (grid.radiusKm * 1000);
  const stride = Math.max(1, Math.floor(grid.cellCount / 420));

  for (let i = 0; i < grid.cellCount; i += stride) {
    const plate = state.plates[state.plateId[i]];
    if (!plate) continue;
    const x = grid.nx[i], y = grid.ny[i], z = grid.nz[i];
    const [ex, ey, ez] = plate.eulerPole;
    const w = plate.angularVelocity;
    const vx = w * (ey * z - ez * y);
    const vy = w * (ez * x - ex * z);
    const vz = w * (ex * y - ey * x);
    const vLen = Math.hypot(vx, vy, vz);
    if (vLen < 1e-4) continue;

    const elev = Math.max(0, state.bedrockMeters[i] + state.sedimentMeters[i]);
    const r = 1.0 + elev * scale + 0.008;
    const sx = x * r, sy = y * r, sz = z * r;
    const arrowLen = Math.min(0.065, 0.025 + vLen * 0.032);
    const tx = sx + (vx / vLen) * arrowLen;
    const ty = sy + (vy / vLen) * arrowLen;
    const tz = sz + (vz / vLen) * arrowLen;
    positions.push(sx, sy, sz, tx, ty, tz);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.72 });
  return new THREE.LineSegments(geo, mat);
}

export function buildWindArrows(
  grid: GeodesicGrid,
  state: PlanetGridState,
  exaggeration: number,
): THREE.LineSegments {
  const positions: number[] = [];
  const scale = exaggeration / (grid.radiusKm * 1000);
  const stride = Math.max(1, Math.floor(grid.cellCount / 550));

  for (let i = 0; i < grid.cellCount; i += stride) {
    const we = state.windEast[i];
    const wn = state.windNorth[i];
    const speed = Math.hypot(we, wn);
    if (speed < 0.08) continue;

    const { east, north } = getLocalTangentBasis(grid.nx[i], grid.ny[i], grid.nz[i]);
    const wx = east[0] * we + north[0] * wn;
    const wy = east[1] * we + north[1] * wn;
    const wz = east[2] * we + north[2] * wn;

    const elev = Math.max(0, state.bedrockMeters[i] + state.sedimentMeters[i]);
    const r = 1.0 + elev * scale + 0.01;
    const sx = grid.nx[i] * r;
    const sy = grid.ny[i] * r;
    const sz = grid.nz[i] * r;
    const len = Math.min(0.055, 0.02 + speed * 0.03);
    const tx = sx + (wx / speed) * len;
    const ty = sy + (wy / speed) * len;
    const tz = sz + (wz / speed) * len;
    positions.push(sx, sy, sz, tx, ty, tz);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({ color: '#e0f2fe', transparent: true, opacity: 0.72 });
  return new THREE.LineSegments(geo, mat);
}
