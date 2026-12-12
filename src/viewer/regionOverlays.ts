import type { RegionGridState } from '../sim-core/region/types';
import type { WorldviewProfile } from '../sim-core/worldview/types';

export type RegionOverlayMode =
  | 'normal'
  | 'elevation'
  | 'lithology'
  | 'temperature'
  | 'precipitation'
  | 'hydrology'
  | 'slope';

export const REGION_OVERLAY_LABELS: ReadonlyArray<{ id: RegionOverlayMode; label: string }> = [
  { id: 'normal', label: '通常（バイオーム＋河川）' },
  { id: 'elevation', label: '標高（ヒプソメトリ）' },
  { id: 'lithology', label: '岩質・硬さ' },
  { id: 'temperature', label: '気温' },
  { id: 'precipitation', label: '降水量（局所雨陰）' },
  { id: 'hydrology', label: '河川網・流域・湖' },
  { id: 'slope', label: '傾斜角（崖・谷）' },
];

function hexToRgb01(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function sampleRamp(
  stops: ReadonlyArray<[number, [number, number, number]]>,
  v: number,
): [number, number, number] {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [v0, c0] = stops[i];
    const [v1, c1] = stops[i + 1];
    if (v <= v1) {
      return lerpRgb(c0, c1, (v - v0) / Math.max(1e-6, v1 - v0));
    }
  }
  return stops[stops.length - 1][1];
}

const ELEV_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [-5000, [0.03, 0.1, 0.28]],
  [-1500, [0.07, 0.25, 0.48]],
  [-150, [0.15, 0.48, 0.68]],
  [0, [0.22, 0.58, 0.72]],
  [1, [0.18, 0.48, 0.25]],
  [350, [0.42, 0.65, 0.29]],
  [1000, [0.76, 0.71, 0.42]],
  [2000, [0.62, 0.44, 0.28]],
  [3400, [0.48, 0.44, 0.42]],
  [4800, [0.95, 0.97, 0.99]],
];

const TEMP_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [-25, [0.15, 0.25, 0.65]],
  [-5, [0.25, 0.62, 0.9]],
  [5, [0.35, 0.8, 0.52]],
  [15, [0.82, 0.85, 0.3]],
  [25, [0.92, 0.42, 0.18]],
  [35, [0.68, 0.08, 0.12]],
];

const PRECIP_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [0, [0.78, 0.66, 0.42]],
  [250, [0.85, 0.8, 0.5]],
  [700, [0.46, 0.76, 0.48]],
  [1400, [0.16, 0.62, 0.66]],
  [2400, [0.08, 0.35, 0.74]],
  [3600, [0.14, 0.14, 0.55]],
];

const SLOPE_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [0, [0.16, 0.32, 0.26]],
  [3, [0.34, 0.58, 0.32]],
  [8, [0.84, 0.78, 0.32]],
  [16, [0.9, 0.42, 0.18]],
  [28, [0.78, 0.12, 0.18]],
];

export function computeRegionOverlayColors(
  state: RegionGridState,
  profile: WorldviewProfile,
  mode: RegionOverlayMode,
): Float32Array {
  const n = state.cellCount;
  const W = state.width;
  const H = state.height;
  const out = new Float32Array(n * 3);

  const rockRgb = new Map<number, [number, number, number]>();
  for (const r of profile.lithology) rockRgb.set(r.id, hexToRgb01(r.colorHex));
  const biomeRgb = new Map<number, [number, number, number]>();
  for (const b of profile.biomes) biomeRgb.set(b.id, hexToRgb01(b.colorHex));

  // Precompute continuous river mask bridging diagonal D8 steps across shared cardinal vertices
  // so 1-cell diagonal rivers never appear dashed/ladder-like on PlaneGeometry triangles.
  let riverMask: Float32Array | null = null;
  if (mode === 'normal' || mode === 'hydrology') {
    riverMask = new Float32Array(n);
    const minFlow = mode === 'hydrology' ? 350 : 520;
    const logMin = Math.log10(minFlow);
    for (let i = 0; i < n; i++) {
      const e = state.bedrockMeters[i] + state.sedimentMeters[i];
      if (e > 0 && state.isLake[i] === 0 && state.flowAccum[i] >= minFlow) {
        riverMask[i] = Math.min(1, 0.38 + ((Math.log10(state.flowAccum[i]) - logMin) / 2.0) * 0.62);
      }
    }
    // Bridge diagonal pairs (r,c)-(r+1,c+1) and (r,c+1)-(r+1,c) onto the lower shared cardinal neighbor
    for (let r = 0; r < H - 1; r++) {
      const rowOff = r * W;
      const nextOff = rowOff + W;
      for (let c = 0; c < W - 1; c++) {
        const i00 = rowOff + c;
        const i10 = i00 + 1;
        const i01 = nextOff + c;
        const i11 = i01 + 1;
        const m00 = riverMask[i00];
        const m11 = riverMask[i11];
        if (m00 > 0 && m11 > 0 && riverMask[i10] === 0 && riverMask[i01] === 0) {
          const e10 = state.bedrockMeters[i10] + state.sedimentMeters[i10];
          const e01 = state.bedrockMeters[i01] + state.sedimentMeters[i01];
          const bridgeIdx = e10 <= e01 ? i10 : i01;
          riverMask[bridgeIdx] = Math.max(riverMask[bridgeIdx], Math.min(m00, m11) * 0.85);
        }
        const m10 = riverMask[i10];
        const m01 = riverMask[i01];
        if (m10 > 0 && m01 > 0 && riverMask[i00] === 0 && riverMask[i11] === 0) {
          const e00 = state.bedrockMeters[i00] + state.sedimentMeters[i00];
          const e11 = state.bedrockMeters[i11] + state.sedimentMeters[i11];
          const bridgeIdx = e00 <= e11 ? i00 : i11;
          riverMask[bridgeIdx] = Math.max(riverMask[bridgeIdx], Math.min(m10, m01) * 0.85);
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    let rgb: [number, number, number];

    if (mode === 'elevation') {
      rgb = sampleRamp(ELEV_STOPS, elev);
    } else if (mode === 'lithology') {
      const base = rockRgb.get(state.rockType[i]) ?? [0.5, 0.5, 0.5];
      const shade = 0.62 + state.hardness[i] * 0.48;
      rgb = [Math.min(1, base[0] * shade), Math.min(1, base[1] * shade), Math.min(1, base[2] * shade)];
    } else if (mode === 'temperature') {
      rgb = sampleRamp(TEMP_STOPS, state.tempC[i]);
    } else if (mode === 'precipitation') {
      rgb = elev <= 0 ? [0.06, 0.14, 0.26] : sampleRamp(PRECIP_STOPS, state.precipMmYr[i]);
    } else if (mode === 'slope') {
      if (elev <= 0) {
        rgb = [0.06, 0.14, 0.26];
      } else {
        const slopeDeg = (state.slopeRad[i] * 180) / Math.PI;
        rgb = sampleRamp(SLOPE_STOPS, slopeDeg);
      }
    } else if (mode === 'hydrology') {
      if (elev <= 0) {
        rgb = [0.05, 0.14, 0.28];
      } else if (state.isLake[i] === 1) {
        rgb = [0.16, 0.68, 0.95];
      } else {
        const riverT = riverMask ? riverMask[i] : 0;
        if (riverT > 0.05) {
          rgb = lerpRgb([0.16, 0.52, 0.72], [0.45, 0.88, 1.0], riverT);
        } else {
          const m = state.soilMoisture[i];
          rgb = lerpRgb([0.26, 0.23, 0.19], [0.18, 0.48, 0.52], m * 0.8);
        }
      }
    } else {
      // 'normal': Biome + bathymetry + steep rock exposure + snow + continuous bridged rivers/lakes
      if (elev <= 0) {
        const depthT = Math.min(1, Math.max(0, -elev / 3500));
        rgb = lerpRgb([0.15, 0.48, 0.68], [0.03, 0.11, 0.28], Math.pow(depthT, 0.65));
      } else if (state.isLake[i] === 1) {
        rgb = [0.15, 0.55, 0.82];
      } else {
        let base = biomeRgb.get(state.biomeId[i]) ?? sampleRamp(ELEV_STOPS, elev);

        // Expose rock cliff color on steep valley walls & mountain escarpments (> 9 deg)
        const slopeDeg = (state.slopeRad[i] * 180) / Math.PI;
        if (slopeDeg > 9) {
          const rock = rockRgb.get(state.rockType[i]) ?? [0.46, 0.45, 0.44];
          const cliffT = Math.min(0.72, (slopeDeg - 9) / 18);
          base = lerpRgb(base, rock, cliffT);
        }

        // Snow/glacier cap above snowline
        if (elev > 2800 && state.tempC[i] < 1) {
          const snowT = Math.min(0.88, (elev - 2800) / 1600);
          base = lerpRgb(base, [0.93, 0.96, 0.99], snowT);
        }

        // Continuous blue-cyan river channels carved into the terrain
        const riverBlend = riverMask ? riverMask[i] : 0;
        if (riverBlend > 0.05) {
          base = lerpRgb(base, [0.18, 0.62, 0.86], riverBlend * 0.92);
        }

        rgb = base;
      }
    }

    out[i * 3] = rgb[0];
    out[i * 3 + 1] = rgb[1];
    out[i * 3 + 2] = rgb[2];
  }

  // Subtle 1-pass land biome color feathering in 'normal' mode softens harsh 1-pixel categorical edges
  if (mode === 'normal' && W > 4 && H > 4) {
    const smoothed = new Float32Array(out);
    for (let r = 1; r < H - 1; r++) {
      const rowOff = r * W;
      for (let c = 1; c < W - 1; c++) {
        const idx = rowOff + c;
        const elev = state.bedrockMeters[idx] + state.sedimentMeters[idx];
        if (elev <= 0 || state.isLake[idx] === 1 || (riverMask && riverMask[idx] > 0.1)) continue;
        // Blend 60% center + 40% land-only 4-neighbors so coastlines, lakes, and rivers stay sharp
        let sr = out[idx * 3] * 1.5;
        let sg = out[idx * 3 + 1] * 1.5;
        let sb = out[idx * 3 + 2] * 1.5;
        let wSum = 1.5;
        const n0 = idx - W, n1 = idx + W, n2 = idx - 1, n3 = idx + 1;
        const nbs = [n0, n1, n2, n3];
        for (let k = 0; k < 4; k++) {
          const nb = nbs[k];
          const ne = state.bedrockMeters[nb] + state.sedimentMeters[nb];
          if (ne > 0 && state.isLake[nb] === 0 && (!riverMask || riverMask[nb] <= 0.1)) {
            sr += out[nb * 3] * 0.25;
            sg += out[nb * 3 + 1] * 0.25;
            sb += out[nb * 3 + 2] * 0.25;
            wSum += 0.25;
          }
        }
        smoothed[idx * 3] = sr / wSum;
        smoothed[idx * 3 + 1] = sg / wSum;
        smoothed[idx * 3 + 2] = sb / wSum;
      }
    }
    return smoothed;
  }

  return out;
}
