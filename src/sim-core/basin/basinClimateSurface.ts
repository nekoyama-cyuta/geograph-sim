import { createSphericalNoise } from '../math/sphericalNoise';
import {
  BiomeId,
  type BiomeRuleDefinition,
  type WorldviewProfile,
} from '../worldview/types';
import { SurfaceCoverId, type BasinWorkGrid } from './types';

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

function matchesL2BiomeRule(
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

export function computeBasinClimateAndSurface(
  work: BasinWorkGrid,
  profile: WorldviewProfile,
): void {
  const N = work.paddedSize;
  const {
    cellCount,
    bedrockMeters,
    sedimentMeters,
    baselineL1Elev,
    baselineL1TempC,
    baselineL1Precip,
    tempC,
    precipMmYr,
    windEast,
    windNorth,
    soilMoisture,
    flowAccum,
    waterDepthMeters,
    slopeRad,
    solarAspect,
    isLake,
    hardness,
    biomeId,
    surfaceCover,
    splatWeights,
    cellSizeKm,
    centerLat,
    nx,
    ny,
    nz,
  } = work;

  const cellSizeM = Math.max(5, cellSizeKm * 1000);
  const inv2d = 1 / (2 * cellSizeM);
  const lapse = profile.planetPhysics.lapseRateCPerKm;

  const elev = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    elev[i] = bedrockMeters[i] + sedimentMeters[i];
  }

  // Hemisphere sign: Northern hemisphere (lat >= 0) -> South-facing slopes receive maximum sun (+1)
  // Southern hemisphere (lat < 0) -> North-facing slopes receive maximum sun (+1)
  const hemiSign = centerLat >= 0 ? 1 : -1;
  const latWeight = Math.min(1, Math.abs(centerLat) / 0.22);

  // 1. Solar aspect + local lapse temperature + continuous orographic & aspect precipitation
  const sampleDistCells = Math.max(4, Math.min(28, Math.round(1.6 / Math.max(0.02, cellSizeKm))));
  const microNoise = createSphericalNoise(`${work.seed}:l2-microclimate`);
  const scaleFactor = Math.max(0.25, work.radiusKm / 6371);
  const fMicro1 = 920 * scaleFactor;
  const fMicro2 = 2400 * scaleFactor;

  for (let r = 0; r < N; r++) {
    const rUp = r > 0 ? r - 1 : 0;
    const rDn = r < N - 1 ? r + 1 : N - 1;
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const cLt = c > 0 ? c - 1 : 0;
      const cRt = c < N - 1 ? c + 1 : N - 1;

      const h = elev[idx];
      const dzdx = (elev[rowOff + cRt] - elev[rowOff + cLt]) * inv2d;
      const dzdy = (elev[rDn * N + c] - elev[rUp * N + c]) * inv2d;
      const norm = Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
      // Outward terrain normal pointing South: row increases southward, so south-facing slope has dzdy < 0 -> -dzdy > 0
      const nSouth = -dzdy / norm;
      const aspect = h > 0 && isLake[idx] === 0 ? clamp(nSouth * hemiSign * latWeight * 2.4, -1, 1) : 0;
      solarAspect[idx] = aspect;

      const hPos = h > 0 ? h : 0;
      const basePos = baselineL1Elev[idx] > 0 ? baselineL1Elev[idx] : 0;

      const micro =
        microNoise.sample3D(nx[idx] * fMicro1, ny[idx] * fMicro1, nz[idx] * fMicro1) * 0.65 +
        microNoise.sample3D(nx[idx] * fMicro2, ny[idx] * fMicro2, nz[idx] * fMicro2) * 0.35;

      // Solar aspect microclimate: sunlit equator-facing slopes are warmer (+1.8 C), shaded slopes cooler (-1.8 C)
      tempC[idx] =
        baselineL1TempC[idx] -
        ((hPos - basePos) / 1000) * lapse +
        aspect * 1.8 +
        micro * 0.65;

      // Local continuous orographic precipitation modulation along prevailing wind vector
      const we = windEast[idx];
      const wn = windNorth[idx];
      const wLen = Math.hypot(we, wn);
      let mod = 1.0;

      if (h > 0 && wLen > 0.05) {
        const stepC = -(we / wLen) * sampleDistCells;
        const stepR = (wn / wLen) * sampleDistCells;
        const upC1 = Math.max(0, Math.min(N - 1, Math.round(c + stepC * 0.5)));
        const upR1 = Math.max(0, Math.min(N - 1, Math.round(r + stepR * 0.5)));
        const upC2 = Math.max(0, Math.min(N - 1, Math.round(c + stepC)));
        const upR2 = Math.max(0, Math.min(N - 1, Math.round(r + stepR)));

        const upH1 = Math.max(0, elev[upR1 * N + upC1]);
        const upH2 = Math.max(0, elev[upR2 * N + upC2]);
        const upwindMax = Math.max(upH1, upH2);
        const climb = hPos - upH1;
        const leeDrop = Math.max(0, upwindMax - hPos);

        const windwardBoost = Math.tanh(Math.max(0, climb) / 240) * 0.32;
        const leewardDry = Math.tanh(leeDrop / 340) * 0.28;
        mod = Math.max(0.55, 1.0 + windwardBoost - leewardDry);
      }

      // Sunlit slopes evaporate slightly more; riparian zones and shaded slopes stay moister
      const aspectMoistMod = 1 - aspect * 0.08;
      const riparianBonus = h > 0 ? Math.max(0, soilMoisture[idx] - 0.45) * 165 : 0;
      const p = baselineL1Precip[idx] * mod * aspectMoistMod * (1 + micro * 0.18) + riparianBonus;
      precipMmYr[idx] = Number.isFinite(p) ? clamp(p, 0, 6000) : 0;
    }
  }

  // 2. Scale-normalized 17-biome classification & continuous 8-channel Unity-ready splatWeights
  const rules = profile.biomes;
  const glacierTemp = profile.erosion.glacierTempThresholdC;
  const fallbackLand =
    rules.find((r) => r.id === BiomeId.TemperateGrassland)?.id ??
    rules.find((r) => !r.requiresOcean && !r.requiresLake)?.id ??
    BiomeId.TemperateGrassland;

  // L2 cell size (31-62.5m) captures much steeper local slopes than L0 (60km)
  const slopeScaleFactor = cellSizeKm < 0.2 ? 6.5 : 4.2;
  const flowRuleBoost = cellSizeKm < 0.2 ? 12.0 : 4.0;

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
      const isRiverWater = !isOcean && !lake && wDepth > 0.08;

      const isCoastal =
        !isOcean &&
        !lake &&
        (elev[rUp * N + c] <= 0 ||
          elev[rDn * N + c] <= 0 ||
          elev[rowOff + cLt] <= 0 ||
          elev[rowOff + cRt] <= 0);

      const nearRiverOrLake =
        !isOcean &&
        !lake &&
        !isRiverWater &&
        (waterDepthMeters[rUp * N + c] > 0.08 ||
          waterDepthMeters[rDn * N + c] > 0.08 ||
          waterDepthMeters[rowOff + cLt] > 0.08 ||
          waterDepthMeters[rowOff + cRt] > 0.08);

      // Multi-scale Laplacian curvature (>0 concave moist gorge/valley, <0 convex exposed dry ridge)
      const avg1 = (elev[rUp * N + c] + elev[rDn * N + c] + elev[rowOff + cLt] + elev[rowOff + cRt]) * 0.25;
      const avg3 = (elev[rUp3 * N + c] + elev[rDn3 * N + c] + elev[rowOff + cLt3] + elev[rowOff + cRt3]) * 0.25;
      const curv = !isOcean && !lake ? clamp(((avg1 * 0.4 + avg3 * 0.6) - h) / (cellSizeM * 0.35), -1, 1) : 0;

      const t = tempC[idx];
      const p = precipMmYr[idx];
      const slope = slopeRad[idx];
      const sed = sedimentMeters[idx];
      const hard = clamp01(hardness[idx] || 0.5);
      const asp = solarAspect[idx];
      const moist =
        isOcean || lake || isRiverWater
          ? 1.0
          : clamp01(soilMoisture[idx] + curv * 0.22 - asp * 0.16);
      soilMoisture[idx] = moist;

      const effSlope = slope / slopeScaleFactor;
      const effFlow = flowAccum[idx] * flowRuleBoost;

      let assigned: BiomeId = isOcean
        ? h < -200
          ? BiomeId.DeepOcean
          : BiomeId.ShallowOcean
        : lake
          ? BiomeId.InlandLake
          : fallbackLand;

      for (let k = 0; k < rules.length; k++) {
        if (
          matchesL2BiomeRule(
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

      // Compute continuous 8-channel surface cover weights:
      // 0:Bedrock, 1:Talus, 2:GravelSand, 3:AlluvialSoil, 4:GrassSteppe, 5:ForestFloor, 6:SnowIce, 7:Water
      rawW.fill(0);

      if (isOcean || lake) {
        rawW[SurfaceCoverId.Water] = 1.0;
      } else if (isRiverWater) {
        const deepBlend = smoothstep(0.08, 0.75, wDepth);
        rawW[SurfaceCoverId.Water] = 0.62 + 0.38 * deepBlend;
        rawW[SurfaceCoverId.GravelSand] = (1 - deepBlend) * 0.28;
        rawW[SurfaceCoverId.AlluvialSoil] = (1 - deepBlend) * 0.10;
      } else {
        // Steep rock cliffs, exposed hard bedrock ridges & convex rock spurs
        const cliffFactor = smoothstep(0.28, 0.62, slope);
        const thinSoil = 1 - smoothstep(0.15, 2.0, sed);
        const convexRidge = clamp01((-curv - 0.08) / 0.55);
        const concaveValley = clamp01((curv - 0.08) / 0.55);
        const sunlitDry = clamp01((asp - 0.12) / 0.65);
        const shadedCool = clamp01((-asp - 0.10) / 0.65);

        const rockExposure = clamp01(
          cliffFactor * (0.68 + 0.55 * hard) +
            thinSoil * smoothstep(0.16, 0.44, slope) * 0.52 +
            convexRidge * smoothstep(0.14, 0.38, slope) * (0.34 + 0.30 * hard),
        );
        rawW[SurfaceCoverId.Bedrock] = rockExposure * 1.5;

        // Talus / scree aprons on moderately steep debris slopes & sunlit mountain spurs
        const talusSlope = smoothstep(0.18, 0.36, slope) * (1 - smoothstep(0.60, 0.84, slope));
        const hasDebris = smoothstep(0.12, 2.8, sed);
        const alpineBoost = assigned === BiomeId.AlpineMeadow ? 0.35 : 0;
        const screeChute = convexRidge * smoothstep(0.14, 0.42, slope) * (0.28 + 0.25 * sunlitDry);
        rawW[SurfaceCoverId.Talus] = clamp01(
          talusSlope * (0.45 + 0.72 * hasDebris) + alpineBoost * smoothstep(0.14, 0.38, slope) + screeChute,
        );

        // Gravel & sand: beaches, riverbanks, deserts, braided piedmont fans & dry sunlit ridge soil
        const isDesert = assigned === BiomeId.Desert || assigned === BiomeId.ColdDesert;
        const beachWeight = assigned === BiomeId.CoastalBeach || (isCoastal && slope < 0.25) ? 0.95 : 0;
        const riverBankWeight = nearRiverOrLake ? 0.55 : 0;
        const desertWeight = isDesert ? 0.85 * (1 - cliffFactor * 0.6) : 0;
        const piedmontFan = (1 - smoothstep(0.04, 0.14, slope)) * smoothstep(5.0, 22.0, sed) * (0.38 + 0.35 * sunlitDry);
        rawW[SurfaceCoverId.GravelSand] = clamp01(Math.max(beachWeight, riverBankWeight, desertWeight, piedmontFan));

        // Alluvial soil & wetlands: thick flat sediment plains & fertile valley bottoms
        const flatMask = 1 - smoothstep(0.05, 0.20, slope);
        const thickAlluvium = smoothstep(2.0, 10.0, sed);
        const wetlandBoost = assigned === BiomeId.Wetland ? 1.1 : 0;
        rawW[SurfaceCoverId.AlluvialSoil] = clamp01(
          wetlandBoost +
            flatMask * thickAlluvium * (0.45 + 0.55 * smoothstep(0.22, 0.68, moist)) * 1.15 +
            concaveValley * smoothstep(0.28, 0.65, moist) * 0.38,
        );

        // Snow & Ice: glaciers + high-elevation snowline (shaded slopes hold snow at warmer air temp)
        const snowTempThresh = 1.2 - asp * 1.8;
        const snowProb =
          assigned === BiomeId.Glacier
            ? 1.35
            : smoothstep(snowTempThresh + 2.2, snowTempThresh - 3.0, t) *
              smoothstep(180, 520, p) *
              (1 - smoothstep(0.55, 0.88, slope) * 0.65);
        rawW[SurfaceCoverId.SnowIce] = clamp01(snowProb) * 1.3;

        // Vegetation cover suppressed by steep cliffs, heavy snow, deserts, and coastal beaches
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

        const shelterBoost = 1 + concaveValley * 0.58 + shadedCool * 0.52 - convexRidge * 0.48 - sunlitDry * 0.42;
        const forestSuit = clamp01(
          (isForestBiome ? 0.92 : 0.24 + concaveValley * 0.34 + shadedCool * 0.28) *
            smoothstep(260, 880, p) *
            smoothstep(-4, 5, t) *
            clamp(shelterBoost, 0.20, 1.80),
        );
        const grassSuit = clamp01(
          (isGrassBiome ? 0.88 : isForestBiome ? 0.28 + sunlitDry * 0.30 + convexRidge * 0.22 : 0.46) *
            smoothstep(110, 480, p) *
            smoothstep(-7, 2, t) *
            (1 + sunlitDry * 0.22 - concaveValley * 0.16),
        );

        rawW[SurfaceCoverId.ForestFloor] = vegAllow * forestSuit;
        rawW[SurfaceCoverId.GrassSteppe] = vegAllow * grassSuit;
      }

      // Normalize strictly to integer weights summing to exactly 255 via largest-remainder method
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

      // Distribute remaining (255 - intSum) units to channels with largest fractional remainder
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
