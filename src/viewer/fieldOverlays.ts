import { SurfaceCoverId } from '../sim-core/basin/types';
import { WalkabilityClass, type FieldGridState } from '../sim-core/field/types';
import type { WorldviewProfile } from '../sim-core/worldview/types';

export type FieldOverlayMode =
  | 'normal'
  | 'walkability'
  | 'elevation'
  | 'strata'
  | 'velocity'
  | 'wetness'
  | 'slope'
  | 'aspect'
  | 'cover';

export const FIELD_OVERLAY_LABELS: ReadonlyArray<{ id: FieldOverlayMode; label: string }> = [
  { id: 'normal', label: '通常（多層 PBR 質感）' },
  { id: 'walkability', label: '歩行可能性（Walkability）' },
  { id: 'elevation', label: '標高（ヒプソメトリ）' },
  { id: 'strata', label: '微細地層・岩質＆硬さ' },
  { id: 'velocity', label: '河川流速・瀬と淵' },
  { id: 'wetness', label: '水際湿潤・土壌水分' },
  { id: 'slope', label: '傾斜角（崖・段差）' },
  { id: 'aspect', label: '斜面日射（Solar Aspect）' },
  { id: 'cover', label: '地表被覆（8ch 優勢）' },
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

const SLOPE_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [0, [0.16, 0.34, 0.26]],
  [12, [0.36, 0.62, 0.32]],
  [25, [0.88, 0.78, 0.28]],
  [38, [0.92, 0.42, 0.16]],
  [52, [0.82, 0.12, 0.16]],
];

const ASPECT_STOPS: ReadonlyArray<[number, [number, number, number]]> = [
  [-1.0, [0.14, 0.32, 0.72]],
  [-0.4, [0.30, 0.58, 0.86]],
  [0.0, [0.46, 0.50, 0.54]],
  [0.4, [0.90, 0.72, 0.32]],
  [1.0, [0.96, 0.42, 0.16]],
];

const COVER_PALETTE: Record<number, [number, number, number]> = {
  [SurfaceCoverId.Bedrock]: [0.48, 0.46, 0.45],
  [SurfaceCoverId.Talus]: [0.60, 0.54, 0.46],
  [SurfaceCoverId.GravelSand]: [0.80, 0.72, 0.52],
  [SurfaceCoverId.AlluvialSoil]: [0.32, 0.46, 0.28],
  [SurfaceCoverId.GrassSteppe]: [0.54, 0.68, 0.30],
  [SurfaceCoverId.ForestFloor]: [0.18, 0.40, 0.20],
  [SurfaceCoverId.SnowIce]: [0.93, 0.96, 0.99],
  [SurfaceCoverId.Water]: [0.15, 0.54, 0.82],
};

export function computeFieldOverlayColors(
  state: FieldGridState,
  profile: WorldviewProfile,
  mode: FieldOverlayMode,
): Float32Array {
  const n = state.cellCount;
  const out = new Float32Array(n * 3);

  const rockRgb = new Map<number, [number, number, number]>();
  for (const r of profile.lithology) rockRgb.set(r.id, hexToRgb01(r.colorHex));
  const biomeRgb = new Map<number, [number, number, number]>();
  for (const b of profile.biomes) biomeRgb.set(b.id, hexToRgb01(b.colorHex));

  // Local elevation normalization for crisp L3 hypsometry over 1km relief range
  const minE = state.diagnostics?.minElevationM ?? 0;
  const maxE = Math.max(minE + 10, state.diagnostics?.maxElevationM ?? 100);
  const invSpan = 1 / (maxE - minE);

  for (let i = 0; i < n; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    let rgb: [number, number, number];

    if (mode === 'walkability') {
      const wk = state.walkability[i];
      if (wk === WalkabilityClass.Walkable) {
        const t = Math.min(1, Math.max(0, (state.moveCost[i] - 1.0) / 1.5));
        rgb = lerpRgb([0.18, 0.76, 0.48], [0.55, 0.84, 0.36], t);
      } else if (wk === WalkabilityClass.SteepClimb) {
        rgb = [0.94, 0.66, 0.16];
      } else if (wk === WalkabilityClass.CliffBlocked) {
        rgb = [0.86, 0.20, 0.22];
      } else {
        rgb = [0.14, 0.44, 0.88];
      }
    } else if (mode === 'elevation') {
      if (elev <= 0) {
        rgb = [0.10, 0.32, 0.56];
      } else {
        const t = Math.max(0, Math.min(1, (elev - minE) * invSpan));
        if (t < 0.35) rgb = lerpRgb([0.18, 0.50, 0.28], [0.54, 0.72, 0.32], t / 0.35);
        else if (t < 0.7) rgb = lerpRgb([0.54, 0.72, 0.32], [0.78, 0.62, 0.34], (t - 0.35) / 0.35);
        else rgb = lerpRgb([0.78, 0.62, 0.34], [0.92, 0.94, 0.98], (t - 0.7) / 0.3);
      }
    } else if (mode === 'strata') {
      const base = rockRgb.get(state.rockType[i]) ?? [0.5, 0.5, 0.5];
      const s = state.strataLayer[i];
      const h = state.hardness[i];
      const shade = (0.68 + h * 0.40) * (0.52 + s * 0.64);
      rgb = [Math.min(1, base[0] * shade), Math.min(1, base[1] * shade), Math.min(1, base[2] * shade)];
    } else if (mode === 'velocity') {
      const wd = state.waterDepthMeters[i];
      if (wd <= 0.05) {
        rgb = [0.18, 0.20, 0.24];
      } else {
        const v = state.flowVelocityMs[i];
        const foam = state.rapidFoam[i];
        const baseW = lerpRgb([0.08, 0.32, 0.68], [0.18, 0.82, 0.94], Math.min(1, v / 3.5));
        rgb = lerpRgb(baseW, [0.96, 0.99, 1.0], foam);
      }
    } else if (mode === 'wetness') {
      const w = state.wetnessMask[i];
      const m = state.soilMoisture[i];
      rgb = w > 0.05 ? lerpRgb([0.20, 0.52, 0.62], [0.16, 0.82, 0.96], w) : lerpRgb([0.48, 0.42, 0.32], [0.22, 0.46, 0.34], m);
    } else if (mode === 'slope') {
      rgb = elev <= 0 ? [0.08, 0.18, 0.32] : sampleRamp(SLOPE_STOPS, (state.slopeRad[i] * 180) / Math.PI);
    } else if (mode === 'aspect') {
      rgb = elev <= 0 || state.isLake[i] === 1 ? [0.08, 0.18, 0.32] : sampleRamp(ASPECT_STOPS, state.solarAspect[i]);
    } else if (mode === 'cover') {
      rgb = COVER_PALETTE[state.surfaceCover[i]] ?? [0.5, 0.5, 0.5];
    } else {
      // 'normal': Realistic earthy mountain/forest albedo passed into GPU multi-layer PBR shader
      const rockBase = rockRgb.get(state.rockType[i]) ?? [0.48, 0.46, 0.44];
      const biomeBase = biomeRgb.get(state.biomeId[i]) ?? [0.34, 0.46, 0.24];
      const sOff = i * 8;
      const wBed = state.splatWeights[sOff + SurfaceCoverId.Bedrock] / 255;
      const wTal = state.splatWeights[sOff + SurfaceCoverId.Talus] / 255;
      const wGrv = state.splatWeights[sOff + SurfaceCoverId.GravelSand] / 255;
      const wAll = state.splatWeights[sOff + SurfaceCoverId.AlluvialSoil] / 255;
      const wGrs = state.splatWeights[sOff + SurfaceCoverId.GrassSteppe] / 255;
      const wFor = state.splatWeights[sOff + SurfaceCoverId.ForestFloor] / 255;
      const wSnw = state.splatWeights[sOff + SurfaceCoverId.SnowIce] / 255;
      const wWat = state.splatWeights[sOff + SurfaceCoverId.Water] / 255;

      // Dry sunlit slopes bleach toward natural ochre/tan; shaded moist ravines deepen into dark conifer forest
      const asp = state.solarAspect[i];
      const moist = state.soilMoisture[i];
      const drySun = Math.max(0, Math.min(1, (asp * 0.55 + 0.35) * (1 - moist * 0.72)));
      const shadeRich = Math.max(0, Math.min(1, -asp * 0.55 + moist * 0.45));

      const freshGrass = lerpRgb([0.42, 0.50, 0.25], biomeBase, 0.48);
      const dryGrass: [number, number, number] = [0.60, 0.52, 0.36];
      const grsCol = lerpRgb(freshGrass, dryGrass, drySun * 0.78);

      const darkForest: [number, number, number] = [0.12, 0.24, 0.13];
      const baseForest = lerpRgb([0.16, 0.32, 0.16], biomeBase, 0.35);
      const forCol = lerpRgb(baseForest, darkForest, shadeRich * 0.65);

      const talusCol = lerpRgb(rockBase, [0.58, 0.52, 0.44], 0.35);
      const watCol = lerpRgb([0.16, 0.48, 0.62], [0.05, 0.18, 0.36], Math.min(1, state.waterDepthMeters[i] / 8));

      rgb = [
        rockBase[0] * wBed + talusCol[0] * wTal + 0.68 * wGrv + 0.32 * wAll + grsCol[0] * wGrs + forCol[0] * wFor + 0.94 * wSnw + watCol[0] * wWat,
        rockBase[1] * wBed + talusCol[1] * wTal + 0.61 * wGrv + 0.38 * wAll + grsCol[1] * wGrs + forCol[1] * wFor + 0.96 * wSnw + watCol[1] * wWat,
        rockBase[2] * wBed + talusCol[2] * wTal + 0.46 * wGrv + 0.24 * wAll + grsCol[2] * wGrs + forCol[2] * wFor + 0.99 * wSnw + watCol[2] * wWat,
      ];
    }

    out[i * 3] = rgb[0];
    out[i * 3 + 1] = rgb[1];
    out[i * 3 + 2] = rgb[2];
  }

  return out;
}
