import {
  BiomeId,
  type BiomeRuleDefinition,
  type WorldviewProfile,
} from '../worldview/types';
import type { RegionWorkGrid } from './types';

function matchesL1BiomeRule(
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

export function computeRegionClimateAndBiomes(
  work: RegionWorkGrid,
  profile: WorldviewProfile,
): void {
  const N = work.paddedSize;
  const {
    cellCount,
    bedrockMeters,
    sedimentMeters,
    baselineL0Elev,
    baselineL0TempC,
    baselineL0Precip,
    tempC,
    precipMmYr,
    windEast,
    windNorth,
    soilMoisture,
    flowAccum,
    slopeRad,
    isLake,
    biomeId,
    cellSizeKm,
  } = work;

  const lapse = profile.planetPhysics.lapseRateCPerKm;
  const elev = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    elev[i] = bedrockMeters[i] + sedimentMeters[i];
  }

  // 1. Local elevation lapse temperature & directional windward/leeward orographic precipitation modulation
  const sampleDistCells = Math.max(3, Math.round(10 / Math.max(0.25, cellSizeKm)));

  for (let r = 0; r < N; r++) {
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const h = elev[idx];
      const hPos = h > 0 ? h : 0;
      const basePos = baselineL0Elev[idx] > 0 ? baselineL0Elev[idx] : 0;
      tempC[idx] = baselineL0TempC[idx] - ((hPos - basePos) / 1000) * lapse;

      // Local orographic precipitation modulation along prevailing wind vector
      const we = windEast[idx];
      const wn = windNorth[idx];
      const wLen = Math.hypot(we, wn);
      let mod = 1.0;

      if (h > 0 && wLen > 0.05) {
        // Row increases southward (-north), col increases eastward (+east)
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

        if (climb > 40) {
          // Windward slope ascent -> enhanced local orographic precipitation
          mod = 1.0 + Math.min(0.45, (climb / 900) * 0.45);
        } else if (upwindMax > hPos + 150) {
          // Leeward rain shadow behind local ridge
          mod = 1.0 - Math.min(0.42, ((upwindMax - hPos) / 1200) * 0.42);
        }
      }

      const p = baselineL0Precip[idx] * mod;
      precipMmYr[idx] = Number.isFinite(p) ? Math.max(0, Math.min(6000, p)) : 0;
    }
  }

  // 2. Scale-normalized 17-biome classification (preserves unmodified physical slopeRad on state)
  const rules = profile.biomes;
  const glacierTemp = profile.erosion.glacierTempThresholdC;
  const fallbackLand =
    rules.find((r) => r.id === BiomeId.TemperateGrassland)?.id ??
    rules.find((r) => !r.requiresOcean && !r.requiresLake)?.id ??
    BiomeId.TemperateGrassland;

  // L0 rules were calibrated at ~60km spacing; at L1 (0.5-1km), physical slopes are ~4.2x steeper
  const slopeScaleFactor = cellSizeKm < 10 ? 4.2 : 1.0;
  // Allow regional tributary basins (~3,500 km^2) as well as major continental rivers to form local wetlands
  const flowRuleBoost = cellSizeKm < 10 ? 4.0 : 1.0;

  for (let r = 0; r < N; r++) {
    const rowOff = r * N;
    for (let c = 0; c < N; c++) {
      const idx = rowOff + c;
      const h = elev[idx];
      const isOcean = h <= 0;
      const lake = !isOcean && isLake[idx] === 1;

      let isCoastal = false;
      if (!isOcean && !lake) {
        if (
          (r > 0 && elev[idx - N] <= 0) ||
          (r < N - 1 && elev[idx + N] <= 0) ||
          (c > 0 && elev[idx - 1] <= 0) ||
          (c < N - 1 && elev[idx + 1] <= 0)
        ) {
          isCoastal = true;
        }
      }

      const effSlope = slopeRad[idx] / slopeScaleFactor;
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
          matchesL1BiomeRule(
            rules[k],
            h,
            isOcean,
            lake,
            isCoastal,
            tempC[idx],
            precipMmYr[idx],
            soilMoisture[idx],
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
    }
  }
}
