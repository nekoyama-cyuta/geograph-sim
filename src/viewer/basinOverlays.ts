import { SurfaceCoverId, type BasinGridState } from '../sim-core/basin/types';
import type { WorldviewProfile } from '../sim-core/worldview/types';

export type BasinOverlayMode =
  | 'normal'
  | 'elevation'
  | 'strata'
  | 'geological_budget'
  | 'temperature'
  | 'precipitation'
  | 'hydrology'
  | 'slope'
  | 'aspect';

export const BASIN_OVERLAY_LABELS: ReadonlyArray<{ id: BasinOverlayMode; label: string }> = [
  { id: 'normal', label: '通常（地表被覆＋水面）' },
  { id: 'elevation', label: '標高（ヒプソメトリ）' },
  { id: 'strata', label: '地層・岩質＆有効硬さ' },
  { id: 'geological_budget', label: '地質収支（侵食／堆積厚）' },
  { id: 'temperature', label: '気温（微気候）' },
  { id: 'precipitation', label: '降水量（局所雨陰）' },
  { id: 'hydrology', label: '河川・水深・流域' },
  { id: 'slope', label: '傾斜角（崖・段丘）' },
  { id: 'aspect', label: '斜面日射（Solar Aspect）' },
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
  [-2000, [0.04, 0.14, 0.34]],
  [-150, [0.14, 0.46, 0.66]],
  [0, [0.22, 0.58, 0.72]],
  [1, [0.19, 0.50, 0.26]],
  [300, [0.43, 0.66, 0.30]],
  [900, [0.76, 0.71, 0.42]],
  [1800, [0.62, 0.44, 0.28]],
  [3000, [0.48, 0.44, 0.42]],
  [4400, [0.95, 0.97, 0.99]],
];

const TEMP_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [-20, [0.14, 0.24, 0.66]],
  [-4, [0.24, 0.60, 0.90]],
  [6, [0.34, 0.80, 0.52]],
  [15, [0.84, 0.86, 0.30]],
  [24, [0.92, 0.44, 0.18]],
  [34, [0.68, 0.09, 0.12]],
];

const PRECIP_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [0, [0.78, 0.66, 0.42]],
  [280, [0.85, 0.80, 0.50]],
  [750, [0.46, 0.76, 0.48]],
  [1400, [0.16, 0.62, 0.66]],
  [2400, [0.08, 0.35, 0.74]],
  [3600, [0.14, 0.14, 0.55]],
];

const SLOPE_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [0, [0.15, 0.31, 0.26]],
  [8, [0.34, 0.58, 0.32]],
  [18, [0.84, 0.78, 0.32]],
  [32, [0.90, 0.42, 0.18]],
  [48, [0.78, 0.12, 0.18]],
];

const ASPECT_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [-1.0, [0.14, 0.32, 0.72]],
  [-0.4, [0.30, 0.58, 0.86]],
  [0.0, [0.46, 0.50, 0.54]],
  [0.4, [0.90, 0.72, 0.32]],
  [1.0, [0.96, 0.42, 0.16]],
];

export function computeBasinOverlayColors(
  state: BasinGridState,
  profile: WorldviewProfile,
  mode: BasinOverlayMode,
): Float32Array {
  const n = state.cellCount;
  const W = state.width;
  const H = state.height;
  const out = new Float32Array(n * 3);

  const rockRgb = new Map<number, [number, number, number]>();
  for (const r of profile.lithology) rockRgb.set(r.id, hexToRgb01(r.colorHex));
  const biomeRgb = new Map<number, [number, number, number]>();
  for (const b of profile.biomes) biomeRgb.set(b.id, hexToRgb01(b.colorHex));

  // Bridge thin diagonal D8 stream pixels for clean visual continuity in hydrology mode
  let streamMask: Float32Array | null = null;
  if (mode === 'hydrology' || mode === 'normal') {
    streamMask = new Float32Array(n);
    const minFlow = mode === 'hydrology' ? 140 : 220;
    const logMin = Math.log10(minFlow);
    for (let i = 0; i < n; i++) {
      const e = state.bedrockMeters[i] + state.sedimentMeters[i];
      if (e > 0 && state.isLake[i] === 0) {
        if (state.waterDepthMeters[i] > 0.08) {
          streamMask[i] = Math.min(1, 0.55 + Math.min(1, state.waterDepthMeters[i] / 6) * 0.45);
        } else if (state.flowAccum[i] >= minFlow) {
          streamMask[i] = Math.min(1, 0.35 + ((Math.log10(state.flowAccum[i]) - logMin) / 2.2) * 0.55);
        }
      }
    }
    for (let r = 0; r < H - 1; r++) {
      const rowOff = r * W;
      const nextOff = rowOff + W;
      for (let c = 0; c < W - 1; c++) {
        const i00 = rowOff + c;
        const i10 = i00 + 1;
        const i01 = nextOff + c;
        const i11 = i01 + 1;
        if (streamMask[i00] > 0 && streamMask[i11] > 0 && streamMask[i10] === 0 && streamMask[i01] === 0) {
          const e10 = state.bedrockMeters[i10] + state.sedimentMeters[i10];
          const e01 = state.bedrockMeters[i01] + state.sedimentMeters[i01];
          const b = e10 <= e01 ? i10 : i01;
          streamMask[b] = Math.max(streamMask[b], Math.min(streamMask[i00], streamMask[i11]) * 0.85);
        }
        if (streamMask[i10] > 0 && streamMask[i01] > 0 && streamMask[i00] === 0 && streamMask[i11] === 0) {
          const e00 = state.bedrockMeters[i00] + state.sedimentMeters[i00];
          const e11 = state.bedrockMeters[i11] + state.sedimentMeters[i11];
          const b = e00 <= e11 ? i00 : i11;
          streamMask[b] = Math.max(streamMask[b], Math.min(streamMask[i10], streamMask[i01]) * 0.85);
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    let rgb: [number, number, number];

    if (mode === 'elevation') {
      rgb = sampleRamp(ELEV_STOPS, elev);
    } else if (mode === 'strata') {
      const base = rockRgb.get(state.rockType[i]) ?? [0.5, 0.5, 0.5];
      const sLayer = state.strataLayer[i];
      const hard = state.hardness[i];
      // Distinct alternating geological strata bands modulated by effective hardness
      const band = 0.55 + sLayer * 0.60;
      const warmTint = sLayer > 0.55 ? 1.06 : 0.92;
      const shade = (0.72 + hard * 0.38) * band;
      rgb = [
        Math.min(1, base[0] * shade * warmTint),
        Math.min(1, base[1] * shade),
        Math.min(1, base[2] * shade * (2 - warmTint)),
      ];
    } else if (mode === 'geological_budget') {
      if (elev <= 0) {
        rgb = [0.06, 0.14, 0.26];
      } else {
        const ero = state.cumulativeErosionMeters[i] ?? 0;
        const sed = state.sedimentMeters[i] ?? 0;
        if (sed > 2.0 && sed >= ero * 0.25) {
          // Thick alluvial plain / piedmont fan deposition: warm golden sand -> bright cyan-teal deep basin fill
          const t = Math.min(1, sed / 35);
          rgb = lerpRgb([0.78, 0.68, 0.34], [0.18, 0.78, 0.84], t);
        } else if (ero > 5.0) {
          // Active mountain exhumation / deep canyon incision: ochre -> fiery orange-red
          const t = Math.min(1, Math.log10(1 + ero / 25) / 1.45);
          rgb = lerpRgb([0.52, 0.48, 0.42], [0.88, 0.24, 0.14], t);
        } else {
          rgb = [0.36, 0.40, 0.38];
        }
      }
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
    } else if (mode === 'aspect') {
      if (elev <= 0 || state.isLake[i] === 1) {
        rgb = [0.07, 0.16, 0.30];
      } else {
        rgb = sampleRamp(ASPECT_STOPS, state.solarAspect[i]);
      }
    } else if (mode === 'hydrology') {
      if (elev <= 0) {
        rgb = [0.05, 0.14, 0.28];
      } else if (state.isLake[i] === 1) {
        const dt = Math.min(1, state.waterDepthMeters[i] / 25);
        rgb = lerpRgb([0.20, 0.72, 0.96], [0.07, 0.38, 0.74], dt);
      } else {
        const wd = state.waterDepthMeters[i];
        const st = streamMask ? streamMask[i] : 0;
        if (wd > 0.08) {
          const dt = Math.min(1, wd / 10);
          rgb = lerpRgb([0.28, 0.80, 0.98], [0.08, 0.42, 0.84], dt);
        } else if (st > 0.05) {
          rgb = lerpRgb([0.18, 0.56, 0.74], [0.42, 0.88, 1.0], st);
        } else {
          const m = state.soilMoisture[i];
          rgb = lerpRgb([0.25, 0.22, 0.18], [0.18, 0.48, 0.50], m * 0.82);
        }
      }
    } else {
      // 'normal': Continuous 8-channel splatWeights multi-layer shading with visible cliff strata & depth-shaded water
      const baseOff = i * 8;
      const wBed = state.splatWeights[baseOff + SurfaceCoverId.Bedrock] / 255;
      const wTal = state.splatWeights[baseOff + SurfaceCoverId.Talus] / 255;
      const wGrv = state.splatWeights[baseOff + SurfaceCoverId.GravelSand] / 255;
      const wAll = state.splatWeights[baseOff + SurfaceCoverId.AlluvialSoil] / 255;
      const wGrs = state.splatWeights[baseOff + SurfaceCoverId.GrassSteppe] / 255;
      const wFor = state.splatWeights[baseOff + SurfaceCoverId.ForestFloor] / 255;
      const wSnw = state.splatWeights[baseOff + SurfaceCoverId.SnowIce] / 255;
      const wWat = state.splatWeights[baseOff + SurfaceCoverId.Water] / 255;

      const rockBase = rockRgb.get(state.rockType[i]) ?? [0.48, 0.46, 0.44];
      const biomeBase = biomeRgb.get(state.biomeId[i]) ?? [0.36, 0.52, 0.28];
      const sLayer = state.strataLayer[i];
      const bandShade = 0.76 + sLayer * 0.42;

      // Per-layer physically motivated satellite-like earthy colors (rock crags, dark shaded forest, warm alluvial plains)
      const sedTint = Math.min(1, state.sedimentMeters[i] / 18);
      const asp = state.solarAspect[i];
      const moist = state.soilMoisture[i];
      const drySun = Math.max(0, Math.min(1, (asp * 0.55 + 0.35) * (1 - moist * 0.72)));
      const shadeRich = Math.max(0, Math.min(1, -asp * 0.55 + moist * 0.45));
      const strataContrast = 0.88 + sLayer * 0.24;

      const bedCol: [number, number, number] = [
        Math.min(1, rockBase[0] * bandShade * 0.94),
        Math.min(1, rockBase[1] * bandShade * 0.91),
        Math.min(1, rockBase[2] * bandShade * 0.86),
      ];
      const talCol: [number, number, number] = [
        rockBase[0] * 0.76 + 0.14,
        rockBase[1] * 0.72 + 0.12,
        rockBase[2] * 0.66 + 0.08,
      ];
      const grvCol: [number, number, number] = [
        Math.min(1, (0.68 + sedTint * 0.08) * strataContrast),
        Math.min(1, (0.59 + sedTint * 0.07) * strataContrast),
        Math.min(1, (0.44 + sedTint * 0.05) * strataContrast),
      ];
      // Warm alluvial valley loam/plain color (contrasts vividly against dark mountain forests & grey rock ridges!)
      const allCol: [number, number, number] = lerpRgb(
        [0.44 + sedTint * 0.16, 0.46 + sedTint * 0.10, 0.29 + sedTint * 0.06],
        [0.64, 0.56, 0.38],
        drySun * 0.65,
      );
      const freshGrass = lerpRgb([0.40, 0.48, 0.24], biomeBase, 0.42);
      const grsCol = lerpRgb(freshGrass, [0.58, 0.50, 0.34], drySun * 0.75);
      const baseForest = lerpRgb([0.15, 0.29, 0.15], biomeBase, 0.30);
      const forCol = lerpRgb(baseForest, [0.10, 0.20, 0.11], shadeRich * 0.70);
      const snwCol: [number, number, number] = [0.94, 0.96, 0.99];

      // Depth-tinted riverbed/lakebed/seabed color underneath the specular water surface
      const depthT = Math.min(1, state.waterDepthMeters[i] / (elev <= 0 ? 1200 : 12));
      const watCol = lerpRgb([0.18, 0.56, 0.70], [0.05, 0.18, 0.38], Math.pow(depthT, 0.65));

      let r =
        bedCol[0] * wBed +
        talCol[0] * wTal +
        grvCol[0] * wGrv +
        allCol[0] * wAll +
        grsCol[0] * wGrs +
        forCol[0] * wFor +
        snwCol[0] * wSnw +
        watCol[0] * wWat;
      let g =
        bedCol[1] * wBed +
        talCol[1] * wTal +
        grvCol[1] * wGrv +
        allCol[1] * wAll +
        grsCol[1] * wGrs +
        forCol[1] * wFor +
        snwCol[1] * wSnw +
        watCol[1] * wWat;
      let b =
        bedCol[2] * wBed +
        talCol[2] * wTal +
        grvCol[2] * wGrv +
        allCol[2] * wAll +
        grsCol[2] * wGrs +
        forCol[2] * wFor +
        snwCol[2] * wSnw +
        watCol[2] * wWat;

      // Subtle solar-aspect hue nuance on dry land (sunlit slopes slightly warmer, shaded slightly cooler)
      if (elev > 0 && wWat < 0.5) {
        const asp = state.solarAspect[i];
        r = Math.min(1, Math.max(0, r * (1 + asp * 0.045)));
        b = Math.min(1, Math.max(0, b * (1 - asp * 0.04)));
      }

      // Highlight smaller tributary streams cleanly on terrain
      const st = streamMask ? streamMask[i] : 0;
      if (st > 0.1 && wWat < 0.45) {
        const mix = st * 0.65;
        r = r * (1 - mix) + 0.16 * mix;
        g = g * (1 - mix) + 0.56 * mix;
        b = b * (1 - mix) + 0.78 * mix;
      }

      rgb = [r, g, b];
    }

    out[i * 3] = rgb[0];
    out[i * 3 + 1] = rgb[1];
    out[i * 3 + 2] = rgb[2];
  }

  return out;
}
