import {
  BiomeId,
  type BiomeRuleDefinition,
  type PlanetGridState,
  type SimulationStage,
} from '../../worldview/types';
import { computePlanetDiagnostics } from './diagnostics';

function matchesRule(
  rule: BiomeRuleDefinition,
  elev: number,
  isOcean: boolean,
  isLake: boolean,
  isCoastal: boolean,
  tempC: number,
  precipMmYr: number,
  soilMoisture: number,
  flowAccum: number,
  slopeRad: number,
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
  if (rule.minFlowAccum !== undefined && flowAccum < rule.minFlowAccum) return false;
  if (rule.minSlopeRad !== undefined && slopeRad < rule.minSlopeRad) return false;
  if (rule.maxSlopeRad !== undefined && slopeRad > rule.maxSlopeRad) return false;

  return true;
}

export const biomeStage: SimulationStage<PlanetGridState> = {
  id: 'biome.classify',
  layer: 'biome_surface',
  reads: [
    'bedrockMeters',
    'sedimentMeters',
    'tempC',
    'precipMmYr',
    'soilMoisture',
    'slopeRad',
    'isLake',
  ],
  writes: ['biomeId'],
  run(state, ctx) {
    const { grid, profile } = ctx;
    const { cellCount, neighborOffsets, neighborIndices } = grid;
    const rules = profile.biomes;
    const glacierTemp = profile.erosion.glacierTempThresholdC;

    const fallbackLandBiome =
      rules.find((r) => r.id === BiomeId.TemperateGrassland)?.id ??
      rules.find((r) => !r.requiresOcean && !r.requiresLake)?.id ??
      BiomeId.TemperateGrassland;

    for (let i = 0; i < cellCount; i++) {
      const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
      const isOcean = elev <= 0;
      const isLake = !isOcean && state.isLake[i] === 1;

      let isCoastal = false;
      if (!isOcean && !isLake) {
        const start = neighborOffsets[i];
        const end = neighborOffsets[i + 1];
        for (let e = start; e < end; e++) {
          const j = neighborIndices[e];
          if (state.bedrockMeters[j] + state.sedimentMeters[j] <= 0) {
            isCoastal = true;
            break;
          }
        }
      }

      const tempC = state.tempC[i];
      const precip = state.precipMmYr[i];
      const moisture = state.soilMoisture[i];
      const flow = state.flowAccum[i];
      const slope = state.slopeRad[i];

      let assigned: BiomeId = isOcean
        ? elev < -200
          ? BiomeId.DeepOcean
          : BiomeId.ShallowOcean
        : isLake
          ? BiomeId.InlandLake
          : fallbackLandBiome;

      for (let r = 0; r < rules.length; r++) {
        const rule = rules[r];
        if (
          matchesRule(
            rule,
            elev,
            isOcean,
            isLake,
            isCoastal,
            tempC,
            precip,
            moisture,
            flow,
            slope,
            glacierTemp,
          )
        ) {
          assigned = rule.id;
          break;
        }
      }

      state.biomeId[i] = assigned;
    }

    state.diagnostics = computePlanetDiagnostics(grid, state, profile);
  },
};
