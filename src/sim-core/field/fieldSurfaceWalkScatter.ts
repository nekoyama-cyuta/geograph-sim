import { SurfaceCoverId } from '../basin/types';
import { createRng } from '../math/prng';
import { createSphericalNoise } from '../math/sphericalNoise';
import {
  BiomeId,
  type BiomeRuleDefinition,
  type WorldviewProfile,
} from '../worldview/types';
import {
  ScatterKind,
  WalkabilityClass,
  type FieldGridState,
  type FieldScatterBuffers,
  type FieldWorkGrid,
} from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hexToRgb255(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function matchesL3BiomeRule(
  rule: BiomeRuleDefinition,
  elev: number,
  isOcean: boolean,
  isLake: boolean,
  isCoastal: boolean,
  tempC: number,
  precipMmYr: number,
  soilMoisture: number,
  effectiveFlow: number,
  effectiveSlopeRad: number,
  glacierTempC: number,
): boolean {
  if (rule.requiresOcean) {
    if (!isOcean) return false;
  } else if (isOcean) {
    return false;
  }
  if (rule.requiresLake) {
    if (!isLake) return false;
  } else if (isLake) {
    return false;
  }
  if (rule.requiresCoastal && !isCoastal) return false;

  const maxTemp = rule.id === BiomeId.Glacier ? glacierTempC : rule.maxTempC;
  if (rule.minTempC !== undefined && tempC < rule.minTempC) return false;
  if (maxTemp !== undefined && tempC > maxTemp) return false;
  if (rule.minPrecipMmYr !== undefined && precipMmYr < rule.minPrecipMmYr) return false;
  if (rule.maxPrecipMmYr !== undefined && precipMmYr > rule.maxPrecipMmYr) return false;
  if (rule.minElevM !== undefined && elev < rule.minElevM) return false;
  if (rule.maxElevM !== undefined && elev > rule.maxElevM) return false;
  if (rule.minSoilMoisture !== undefined && soilMoisture < rule.minSoilMoisture) return false;
  if (rule.minFlowAccum !== undefined && effectiveFlow < rule.minFlowAccum) return false;
  if (rule.minSlopeRad !== undefined && effectiveSlopeRad < rule.minSlopeRad) return false;
  if (rule.maxSlopeRad !== undefined && effectiveSlopeRad > rule.maxSlopeRad) return false;
  return true;
}

export function computeFieldSurfaceAndWalkability(
  work: FieldWorkGrid,
  profile: WorldviewProfile,
): void {
  const N = work.paddedSize;
  const {
    cellCount,
    bedrockMeters,
    sedimentMeters,
    baselineL2Elev,
    baselineL2TempC,
    baselineL2Precip,
    tempC,
    precipMmYr,
    soilMoisture,
    flowAccum,
    waterDepthMeters,
    wetnessMask,
    slopeRad,
    solarAspect,
    isLake,
    hardness,
    biomeId,
    surfaceCover,
    splatWeights,
    walkability,
    moveCost,
    cellSizeKm,
    centerLat,
  } = work;

  const cellSizeM = Math.max(0.05, cellSizeKm * 1000);
  const inv2d = 1 / (2 * cellSizeM);
  const lapse = profile.planetPhysics.lapseRateCPerKm;
  const hemiSign = centerLat >= 0 ? 1 : -1;
  const latWeight = Math.min(1, Math.abs(centerLat) / 0.22);

  const elev = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    elev[i] = bedrockMeters[i] + sedimentMeters[i];
  }

  const rules = profile.biomes;
  const glacierTemp = profile.erosion.glacierTempThresholdC;
  const fallbackLand =
    rules.find((r) => r.id === BiomeId.TemperateGrassland)?.id ??
    rules.find((r) => !r.requiresOcean && !r.requiresLake)?.id ??
    BiomeId.TemperateGrassland;

  const slopeScaleFactor = 7.5;
  const flowRuleBoost = 16.0;
  const DEG_25 = (25 * Math.PI) / 180;
  const DEG_42 = (42 * Math.PI) / 180;

  const rawW = new Float32Array(8);
  const quantW = new Int32Array(8);
  const fracRem = new Float32Array(8);

  const r3Max = N - 1;
  for (let r = 0; r < N; r++) {
    const rUp = r > 0 ? r - 1 : 0;
    const rDn = r < N - 1 ? r + 1 : N - 1;
    const rUp3 = r >= 3 ? r - 3 : 0;
    const rDn3 = r + 3 <= r3Max ? r + 3 : r3Max;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const cLt = c > 0 ? c - 1 : 0;
      const cRt = c < N - 1 ? c + 1 : N - 1;
      const cLt3 = c >= 3 ? c - 3 : 0;
      const cRt3 = c + 3 <= r3Max ? c + 3 : r3Max;

      const h = elev[idx];
      const isOcean = h <= 0;
      const lake = !isOcean && isLake[idx] === 1;
      const wDepth = waterDepthMeters[idx];
      const isRiverWater = !isOcean && !lake && wDepth > 0.05;

      const dzdx = (elev[rowOff + cRt] - elev[rowOff + cLt]) * inv2d;
      const dzdy = (elev[rDn * N + c] - elev[rUp * N + c]) * inv2d;
      const norm = Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      const nSouth = -dzdy / norm;
      const asp = !isOcean && !lake ? clamp(nSouth * hemiSign * latWeight * 2.5, -1, 1) : 0;
      solarAspect[idx] = asp;

      // Multi-scale Laplacian curvature: >0 = concave moisture-collecting gully, <0 = convex wind-scoured dry spur
      const avg1 = (elev[rUp * N + c] + elev[rDn * N + c] + elev[rowOff + cLt] + elev[rowOff + cRt]) * 0.25;
      const avg3 = (elev[rUp3 * N + c] + elev[rDn3 * N + c] + elev[rowOff + cLt3] + elev[rowOff + cRt3]) * 0.25;
      const curv = !isOcean && !lake ? clamp(((avg1 * 0.4 + avg3 * 0.6) - h) / (cellSizeM * 0.42), -1, 1) : 0;

      const hPos = h > 0 ? h : 0;
      const basePos = baselineL2Elev[idx] > 0 ? baselineL2Elev[idx] : 0;
      const t = baselineL2TempC[idx] - ((hPos - basePos) / 1000) * lapse + asp * 2.4;
      tempC[idx] = t;

      const p = clamp(baselineL2Precip[idx] * (1 - asp * 0.12 + curv * 0.08) + wetnessMask[idx] * 95, 0, 6000);
      precipMmYr[idx] = p;

      const isCoastal =
        !isOcean &&
        !lake &&
        (elev[rUp * N + c] <= 0 ||
          elev[rDn * N + c] <= 0 ||
          elev[rowOff + cLt] <= 0 ||
          elev[rowOff + cRt] <= 0);

      const slope = slopeRad[idx];
      // Couple curvature + solar-aspect desiccation directly into soilMoisture (sunlit convex spurs dry out; shaded gullies stay lush)
      const moist =
        isOcean || lake || isRiverWater
          ? 1.0
          : clamp01(soilMoisture[idx] + curv * 0.22 - asp * 0.16);
      soilMoisture[idx] = moist;
      const sed = sedimentMeters[idx];
      const hard = clamp01(hardness[idx] || 0.5);
      const wet = wetnessMask[idx];

      let assigned: BiomeId = isOcean
        ? h < -200
          ? BiomeId.DeepOcean
          : BiomeId.ShallowOcean
        : lake
          ? BiomeId.InlandLake
          : fallbackLand;

      const effSlope = slope / slopeScaleFactor;
      const effFlow = flowAccum[idx] * flowRuleBoost;
      for (let k = 0; k < rules.length; k++) {
        if (
          matchesL3BiomeRule(
            rules[k],
            h,
            isOcean,
            lake,
            isCoastal,
            t,
            p,
            moist,
            effFlow,
            effSlope,
            glacierTemp,
          )
        ) {
          assigned = rules[k].id;
          break;
        }
      }
      biomeId[idx] = assigned;

      // 1. Walkability classification & finite gameplay movement cost (1.0 .. 100.0)
      if (isOcean || lake || wDepth >= 0.75) {
        walkability[idx] = WalkabilityClass.WaterBlocked;
        moveCost[idx] = 100.0;
      } else if (slope > DEG_42) {
        walkability[idx] = WalkabilityClass.CliffBlocked;
        moveCost[idx] = 100.0;
      } else if (slope >= DEG_25 || wDepth >= 0.35 || assigned === BiomeId.Wetland) {
        walkability[idx] = WalkabilityClass.SteepClimb;
        const slopePen = Math.max(0, (slope - DEG_25) / (DEG_42 - DEG_25)) * 4.5;
        const wadePen = wDepth >= 0.35 ? 2.5 + wDepth * 2.0 : 0;
        const bogPen = assigned === BiomeId.Wetland ? 1.8 : 0;
        moveCost[idx] = clamp(2.4 + slopePen + wadePen + bogPen, 2.0, 12.0);
      } else {
        walkability[idx] = WalkabilityClass.Walkable;
        moveCost[idx] = clamp(1.0 + (slope / DEG_25) * 0.9 + wDepth * 1.6, 1.0, 2.5);
      }

      // 2. 8-channel normalized splatWeights (sum === 255) & dominant surfaceCover
      rawW.fill(0);
      if (isOcean || lake) {
        rawW[SurfaceCoverId.Water] = 1.0;
      } else if (isRiverWater) {
        const deepBlend = smoothstep(0.05, 0.6, wDepth);
        rawW[SurfaceCoverId.Water] = 0.65 + 0.35 * deepBlend;
        rawW[SurfaceCoverId.GravelSand] = (1 - deepBlend) * 0.26;
        rawW[SurfaceCoverId.AlluvialSoil] = (1 - deepBlend) * 0.09;
      } else {
        const cliffFactor = smoothstep(0.36, 0.72, slope);
        const thinSoil = 1 - smoothstep(0.15, 1.8, sed);
        const convexRidge = clamp01((-curv - 0.10) / 0.55);
        const concaveGully = clamp01((curv - 0.08) / 0.55);
        const sunlitDry = clamp01((asp - 0.12) / 0.65);
        const shadedCool = clamp01((-asp - 0.10) / 0.65);

        rawW[SurfaceCoverId.Bedrock] =
          clamp01(
            cliffFactor * (0.68 + 0.52 * hard) +
              thinSoil * smoothstep(0.22, 0.54, slope) * 0.48 +
              convexRidge * smoothstep(0.16, 0.45, slope) * (0.28 + 0.28 * hard),
          ) * 1.45;

        const talusSlope = smoothstep(0.22, 0.42, slope) * (1 - smoothstep(0.66, 0.88, slope));
        const hasDebris = smoothstep(0.1, 2.5, sed);
        const alpineBoost = assigned === BiomeId.AlpineMeadow ? 0.34 : 0;
        const screeChute = convexRidge * smoothstep(0.18, 0.48, slope) * (0.26 + 0.24 * sunlitDry);
        rawW[SurfaceCoverId.Talus] = clamp01(
          talusSlope * (0.45 + 0.75 * hasDebris) + alpineBoost * smoothstep(0.16, 0.4, slope) + screeChute,
        );

        const isDesert = assigned === BiomeId.Desert || assigned === BiomeId.ColdDesert;
        const beachWeight = assigned === BiomeId.CoastalBeach || (isCoastal && slope < 0.25) ? 0.95 : 0;
        const riverBankWeight = wet > 0.25 ? wet * 0.72 : 0;
        const desertWeight = isDesert ? 0.85 * (1 - cliffFactor * 0.6) : 0;
        const sunlitBareSoil = sunlitDry * convexRidge * smoothstep(0.45, 0.18, moist) * 0.52;
        rawW[SurfaceCoverId.GravelSand] = clamp01(Math.max(beachWeight, riverBankWeight, desertWeight, sunlitBareSoil));

        const flatMask = 1 - smoothstep(0.08, 0.28, slope);
        const thickAlluvium = smoothstep(0.75, 4.5, sed);
        const wetlandBoost = assigned === BiomeId.Wetland ? 1.1 : 0;
        rawW[SurfaceCoverId.AlluvialSoil] = clamp01(
          wetlandBoost +
            flatMask * thickAlluvium * smoothstep(0.30, 0.72, moist) * 0.95 +
            concaveGully * smoothstep(0.28, 0.68, moist) * 0.42,
        );

        const snowTempThresh = 1.2 - asp * 2.0;
        const snowProb =
          assigned === BiomeId.Glacier
            ? 1.35
            : smoothstep(snowTempThresh + 2.0, snowTempThresh - 2.8, t) *
              smoothstep(180, 500, p) *
              (1 - smoothstep(0.55, 0.88, slope) * 0.65);
        rawW[SurfaceCoverId.SnowIce] = clamp01(snowProb) * 1.3;

        const vegAllow = clamp01(
          (1 - cliffFactor * 0.88) *
            (1 - clamp01(snowProb) * 0.85) *
            (isDesert ? 0.15 : 1.0) *
            (beachWeight > 0.5 ? 0.2 : 1.0),
        );

        const isForestBiome =
          assigned === BiomeId.TropicalRainforest ||
          assigned === BiomeId.TemperateForest ||
          assigned === BiomeId.Taiga;
        const isGrassBiome =
          assigned === BiomeId.Savanna ||
          assigned === BiomeId.TemperateGrassland ||
          assigned === BiomeId.Steppe ||
          assigned === BiomeId.Tundra ||
          assigned === BiomeId.AlpineMeadow;

        // Sharp Google-Earth-style aspect & ravine contrast: shaded flanks & concave ravines hold dense dark forest;
        // sunlit convex ridges dry out into open dry grass / exposed soil.
        const shelterBoost = 1 + concaveGully * 0.55 + shadedCool * 0.48 - convexRidge * 0.45 - sunlitDry * 0.42;
        const forestSuit = clamp01(
          (isForestBiome ? 0.95 : 0.24 + concaveGully * 0.34 + shadedCool * 0.26) *
            smoothstep(260, 880, p) *
            smoothstep(-4, 5, t) *
            clamp(shelterBoost, 0.22, 1.75),
        );
        const grassSuit = clamp01(
          (isGrassBiome ? 0.92 : isForestBiome ? 0.26 + sunlitDry * 0.32 + convexRidge * 0.22 : 0.46) *
            smoothstep(110, 480, p) *
            smoothstep(-7, 2, t) *
            (1 + sunlitDry * 0.25 - concaveGully * 0.18),
        );

        rawW[SurfaceCoverId.ForestFloor] = vegAllow * forestSuit;
        rawW[SurfaceCoverId.GrassSteppe] = vegAllow * grassSuit;
      }

      let wSum = 0;
      for (let ch = 0; ch < 8; ch++) wSum += rawW[ch];
      if (wSum <= 1e-6) {
        rawW[SurfaceCoverId.Bedrock] = 1;
        wSum = 1;
      }

      let intSum = 0;
      const invSum = 255 / wSum;
      for (let ch = 0; ch < 8; ch++) {
        const scaled = rawW[ch] * invSum;
        const floored = Math.floor(scaled);
        quantW[ch] = floored;
        fracRem[ch] = scaled - floored;
        intSum += floored;
      }

      let deficit = 255 - intSum;
      while (deficit > 0) {
        let bestCh = 0;
        let bestFrac = -1;
        for (let ch = 0; ch < 8; ch++) {
          if (fracRem[ch] > bestFrac) {
            bestFrac = fracRem[ch];
            bestCh = ch;
          }
        }
        quantW[bestCh]++;
        fracRem[bestCh] = -1;
        deficit--;
      }

      const base = idx * 8;
      let maxW = -1;
      let dominantCh = 0;
      for (let ch = 0; ch < 8; ch++) {
        const val = quantW[ch];
        splatWeights[base + ch] = val;
        if (val > maxW) {
          maxW = val;
          dominantCh = ch;
        }
      }
      surfaceCover[idx] = dominantCh;
    }
  }
}

/**
 * Generates deterministic, physically constrained vegetation points & boulder/cobble/outcrop scatter
 * directly on the cropped L3 FieldGridState (ready for Three.js Points/InstancedMesh and Unity export).
 */
export function generateFieldScatter(
  state: FieldGridState,
  profile: WorldviewProfile,
  seed: string,
): FieldScatterBuffers {
  const W = state.width;
  const H = state.height;
  const spanM = state.spanKm * 1000;
  const halfSpanM = spanM * 0.5;
  const invW1 = W > 1 ? 1 / (W - 1) : 1;
  const invH1 = H > 1 ? 1 / (H - 1) : 1;
  // I5 fix: stride ceil(W / 134) + MAX_ITEMS 24000 prevents southern row cutoff even at 1024x1024 dense forest
  const MAX_ITEMS = 24000;

  const rng = createRng(`${seed}:l3-scatter:${state.centerCol}:${state.centerRow}:${W}`);
  const groveNoise = createSphericalNoise(`${seed}:l3-veg-groves`);

  const rockRgbMap = new Map<number, [number, number, number]>();
  for (const r of profile.lithology) rockRgbMap.set(r.id, hexToRgb255(r.colorHex));

  const stride = Math.max(1, Math.ceil(W / 134));
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const kinds: number[] = [];
  const scales: number[] = [];
  const rgbs: number[] = [];

  // Bilinear elevation at exact jittered (cf, rf) so scatter sits flush on steep slopes (Minor #1)
  const sampleBilinearElev = (cf: number, rf: number): number => {
    const c0 = Math.max(0, Math.min(W - 1, Math.floor(cf)));
    const r0 = Math.max(0, Math.min(H - 1, Math.floor(rf)));
    const c1 = Math.min(W - 1, c0 + 1);
    const r1 = Math.min(H - 1, r0 + 1);
    const fx = cf - c0;
    const fy = rf - r0;
    const e00 = state.bedrockMeters[r0 * W + c0] + state.sedimentMeters[r0 * W + c0];
    const e10 = state.bedrockMeters[r0 * W + c1] + state.sedimentMeters[r0 * W + c1];
    const e01 = state.bedrockMeters[r1 * W + c0] + state.sedimentMeters[r1 * W + c0];
    const e11 = state.bedrockMeters[r1 * W + c1] + state.sedimentMeters[r1 * W + c1];
    return e00 * (1 - fx) * (1 - fy) + e10 * fx * (1 - fy) + e01 * (1 - fx) * fy + e11 * fx * fy;
  };

  const pushItem = (
    xM: number,
    yM: number,
    zM: number,
    kind: ScatterKind,
    scale: number,
    r: number,
    g: number,
    b: number,
  ) => {
    xs.push(xM);
    ys.push(yM);
    zs.push(zM);
    kinds.push(kind);
    scales.push(scale);
    rgbs.push(
      Math.max(0, Math.min(255, Math.round(r))),
      Math.max(0, Math.min(255, Math.round(g))),
      Math.max(0, Math.min(255, Math.round(b))),
    );
  };

  for (let row = 0; row < H && xs.length < MAX_ITEMS; row += stride) {
    for (let col = 0; col < W && xs.length < MAX_ITEMS; col += stride) {
      // Deterministic jitter inside the stride cell
      const jc = Math.min(W - 1, col + Math.floor(rng.nextFloat() * stride));
      const jr = Math.min(H - 1, row + Math.floor(rng.nextFloat() * stride));
      const idx = jr * W + jc;

      const elev = state.bedrockMeters[idx] + state.sedimentMeters[idx];
      if (elev <= 0.05 || state.isLake[idx] === 1) continue;

      const wd = state.waterDepthMeters[idx];
      const slope = state.slopeRad[idx];
      const wet = state.wetnessMask[idx];
      const asp = state.solarAspect[idx];
      const temp = state.tempC[idx];
      const biome = state.biomeId[idx];
      const sOff = idx * 8;
      const wBed = state.splatWeights[sOff + SurfaceCoverId.Bedrock] / 255;
      const wTal = state.splatWeights[sOff + SurfaceCoverId.Talus] / 255;
      const wGrv = state.splatWeights[sOff + SurfaceCoverId.GravelSand] / 255;
      const wAll = state.splatWeights[sOff + SurfaceCoverId.AlluvialSoil] / 255;
      const wGrs = state.splatWeights[sOff + SurfaceCoverId.GrassSteppe] / 255;
      const wFor = state.splatWeights[sOff + SurfaceCoverId.ForestFloor] / 255;
      const wSnw = state.splatWeights[sOff + SurfaceCoverId.SnowIce] / 255;

      const cf = Math.max(0, Math.min(W - 1, jc + (rng.nextFloat() - 0.5) * 0.7));
      const rf = Math.max(0, Math.min(H - 1, jr + (rng.nextFloat() - 0.5) * 0.7));
      const jIdx = Math.round(rf) * W + Math.round(cf);
      const xM = cf * invW1 * spanM - halfSpanM;
      const zM = rf * invH1 * spanM - halfSpanM;
      const exactElev = sampleBilinearElev(cf, rf);
      const roll = rng.nextFloat();

      // 1. River cobbles on wet banks, gravel bars, and shallow rapids (< 0.55 m deep)
      if ((wd > 0.05 && wd < 0.55) || (wd <= 0.05 && wet > 0.35 && wGrv > 0.18)) {
        if (roll < 0.42) {
          const rockRgb = rockRgbMap.get(state.rockType[idx]) ?? [135, 132, 126];
          const shade = 0.72 + rng.nextFloat() * 0.25;
          pushItem(
            xM,
            exactElev,
            zM,
            ScatterKind.RiverCobble,
            0.55 + rng.nextFloat() * 1.4,
            rockRgb[0] * shade,
            rockRgb[1] * shade,
            rockRgb[2] * shade,
          );
          continue;
        }
      }

      // Skip deeper water for terrestrial scatter (check both source cell & jittered landing cell!)
      if (wd > 0.05 || state.waterDepthMeters[jIdx] > 0.05 || state.isLake[jIdx] === 1) continue;

      // 2. Boulders on talus scree slopes & cliff aprons
      if (wTal > 0.22 && slope > 0.24 && slope < 0.85 && roll < wTal * 0.55) {
        const rockRgb = rockRgbMap.get(state.rockType[idx]) ?? [128, 124, 118];
        const shade = 0.78 + rng.nextFloat() * 0.3;
        pushItem(
          xM,
          exactElev,
          zM,
          ScatterKind.Boulder,
          1.1 + rng.nextFloat() * 3.0,
          rockRgb[0] * shade,
          rockRgb[1] * shade,
          rockRgb[2] * shade,
        );
        continue;
      }

      // 3. Exposed bedrock outcrops on rocky ridges
      if (wBed > 0.45 && slope > 0.34 && roll < wBed * 0.32) {
        const rockRgb = rockRgbMap.get(state.rockType[idx]) ?? [115, 112, 108];
        pushItem(
          xM,
          exactElev,
          zM,
          ScatterKind.OutcropRock,
          1.4 + rng.nextFloat() * 2.8,
          rockRgb[0] * 0.9,
          rockRgb[1] * 0.9,
          rockRgb[2] * 0.9,
        );
        continue;
      }

      // 4. Vegetation (strictly excluded from steep cliffs > 34 deg ~ 0.59 rad & heavy snowpack)
      if (slope > 0.59 || wSnw > 0.55) continue;

      // Local concavity check: concave ravines & shaded flanks host dense dark conifer/shrub belts;
      // exposed sunlit convex spurs thin out into sparse dry grass/scree.
      const rM = Math.max(0, jr - 2);
      const rP = Math.min(H - 1, jr + 2);
      const cM = Math.max(0, jc - 2);
      const cP = Math.min(W - 1, jc + 2);
      const avgNbE =
        (state.bedrockMeters[rM * W + jc] + state.sedimentMeters[rM * W + jc] +
          state.bedrockMeters[rP * W + jc] + state.sedimentMeters[rP * W + jc] +
          state.bedrockMeters[jr * W + cM] + state.sedimentMeters[jr * W + cM] +
          state.bedrockMeters[jr * W + cP] + state.sedimentMeters[jr * W + cP]) * 0.25;
      const cellM = Math.max(0.1, state.cellSizeKm * 1000);
      const localCurv = clamp((avgNbE - elev) / (cellM * 0.8), -1, 1);
      const shelterFactor = clamp(1.0 + localCurv * 0.65 - asp * 0.45, 0.22, 1.85);

      // Coherent ecological grove clustering (adapts smoothly to both 1km L3 and 128m L4 play-area scale!)
      const isCloseup = spanM < 300;
      const fG1 = isCloseup ? 0.045 : 0.015;
      const fG2 = isCloseup ? 0.018 : 0.006;
      const grove =
        0.5 +
        0.34 * groveNoise.sample3D(xM * fG1, zM * fG1, exactElev * 0.012) +
        0.22 * groveNoise.sample3D(xM * fG2 + 11.4, zM * fG2 - 7.1, 3.2);
      const groveCluster = smoothstep(0.26, 0.72, grove);
      // Alpine treeline & soil depth gating: trees thrive in warm/moist soil, fade smoothly near timberline (< 1.5 C)
      const treelineFactor = smoothstep(-0.5, 3.2, temp);
      const soilSupport = smoothstep(0.05, 0.85, state.sedimentMeters[idx] + wFor * 0.8 + wAll * 1.0);

      // Trees: clustered groves on ForestFloor, moist alluvial/riparian margins, and shaded/concave gullies
      const riparianBoost = wet > 0.18 ? 0.34 : 0;
      const ravineTreeBoost = localCurv > 0.12 && state.soilMoisture[idx] > 0.32 ? 0.22 * localCurv : 0;
      // On 128m close-up, fewer huge tree canopies per grid stride so individual trees & understory shrubs shine
      const treeDensityScale = isCloseup ? 0.38 : 1.0;
      const treeChance =
        (wFor * 0.88 + wAll * 0.30 + riparianBoost + ravineTreeBoost) *
        (1 - slope / 0.65) *
        (0.22 + 0.96 * groveCluster) *
        treelineFactor *
        (0.35 + 0.65 * soilSupport) *
        shelterFactor *
        treeDensityScale;
      if (treeChance > 0.09 && roll < treeChance) {
        const coniferBias =
          biome === BiomeId.Taiga || temp < 8.5 || (asp < -0.15 && temp < 14) || localCurv > 0.15 ? 0.88 : 0.24;
        const isConifer = rng.nextFloat() < coniferBias;
        const vJitter = 0.85 + rng.nextFloat() * 0.3;
        if (isConifer) {
          pushItem(
            xM,
            exactElev,
            zM,
            ScatterKind.ConiferTree,
            (isCloseup ? 5.5 : 7.0) + rng.nextFloat() * 8.0,
            22 * vJitter,
            60 * vJitter,
            34 * vJitter,
          );
        } else {
          const lush = biome === BiomeId.TropicalRainforest ? 1.1 : 1.0;
          pushItem(
            xM,
            exactElev,
            zM,
            ScatterKind.BroadleafTree,
            (isCloseup ? 5.0 : 6.5) + rng.nextFloat() * 7.5,
            46 * vJitter * lush,
            102 * vJitter * lush,
            38 * vJitter,
          );
        }
        continue;
      }

      // Shrubs & grass tufts clustered in sheltered meadows, forest margins, and subalpine hollows
      const openVeg =
        (wGrs * 0.68 + wFor * 0.28 + wAll * 0.38) *
        (0.25 + 0.90 * groveCluster) *
        smoothstep(-4.0, 1.5, temp) *
        (isCloseup ? 1.25 : 1.0);
      if (openVeg > 0.14 && roll < openVeg * 0.74) {
        const isShrub = rng.nextFloat() < (temp < 3.0 || asp < -0.1 ? 0.46 : 0.34);
        const vJitter = 0.85 + rng.nextFloat() * 0.28;
        if (isShrub) {
          pushItem(
            xM,
            exactElev,
            zM,
            ScatterKind.Shrub,
            (isCloseup ? 0.9 : 1.6) + rng.nextFloat() * (isCloseup ? 1.4 : 2.2),
            56 * vJitter,
            82 * vJitter,
            36 * vJitter,
          );
        } else {
          const dryTint = clamp01((asp + 0.2) * 0.7);
          pushItem(
            xM,
            exactElev,
            zM,
            ScatterKind.GrassTuft,
            (isCloseup ? 0.42 : 0.7) + rng.nextFloat() * (isCloseup ? 0.65 : 1.0),
            (118 + 38 * dryTint) * vJitter,
            (132 - 6 * dryTint) * vJitter,
            (58 - 8 * dryTint) * vJitter,
          );
        }
      }
    }
  }

  return {
    count: xs.length,
    xMeters: new Float32Array(xs),
    yMeters: new Float32Array(ys),
    zMeters: new Float32Array(zs),
    kind: new Uint8Array(kinds),
    scale: new Float32Array(scales),
    colorRgb: new Uint8Array(rgbs),
  };
}
