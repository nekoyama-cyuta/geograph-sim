import type {
  GeodesicGrid,
  PlanetDiagnostics,
  PlanetGridState,
  WorldviewProfile,
} from '../../worldview/types';

export function computePlanetDiagnostics(
  grid: GeodesicGrid,
  state: PlanetGridState,
  _profile: WorldviewProfile,
): PlanetDiagnostics {
  const { cellCount, cellAreasKm2 } = grid;

  let totalArea = 0;
  let landArea = 0;
  let lakeArea = 0;
  let lowlandArea = 0;
  let hillsArea = 0;
  let mountainsArea = 0;
  let highMountainsArea = 0;

  let minElevationM = Infinity;
  let maxElevationM = -Infinity;

  const landBiomeArea = new Map<number, number>();
  let maxFlow = 0;

  for (let i = 0; i < cellCount; i++) {
    const area = cellAreasKm2[i];
    totalArea += area;
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    if (elev < minElevationM) minElevationM = elev;
    if (elev > maxElevationM) maxElevationM = elev;

    if (elev > 0) {
      landArea += area;
      if (state.isLake[i] === 1) {
        lakeArea += area;
      } else {
        if (elev < 300) lowlandArea += area;
        else if (elev < 1000) hillsArea += area;
        else if (elev < 2500) mountainsArea += area;
        else highMountainsArea += area;

        const bId = state.biomeId[i];
        landBiomeArea.set(bId, (landBiomeArea.get(bId) ?? 0) + area);
      }
      if (state.flowAccum[i] > maxFlow) {
        maxFlow = state.flowAccum[i];
      }
    }
  }

  const landRatio = totalArea > 0 ? landArea / totalArea : 0;
  const nonLakeLand = Math.max(0, landArea - lakeArea);
  const lowlandPct = nonLakeLand > 0 ? lowlandArea / nonLakeLand : 0;
  const hillsPct = nonLakeLand > 0 ? hillsArea / nonLakeLand : 0;
  const mountainsPct = nonLakeLand > 0 ? mountainsArea / nonLakeLand : 0;
  const highMountainsPct = nonLakeLand > 0 ? highMountainsArea / nonLakeLand : 0;
  const inlandLakeRatio = landArea > 0 ? lakeArea / landArea : 0;

  // Shannon diversity entropy across terrestrial biomes
  let biomeEntropy = 0;
  if (nonLakeLand > 0) {
    for (const area of landBiomeArea.values()) {
      const p = area / nonLakeLand;
      if (p > 1e-9) {
        biomeEntropy -= p * Math.log(p);
      }
    }
  }

  // Approximate max watershed area from peak flowAccum / mean land runoff (~0.85 m/yr)
  let landPrecipSum = 0;
  let landCellCount = 0;
  for (let i = 0; i < cellCount; i++) {
    if (state.bedrockMeters[i] + state.sedimentMeters[i] > 0) {
      landPrecipSum += state.precipMmYr[i];
      landCellCount++;
    }
  }
  const meanRunoffM = landCellCount > 0 ? Math.max(0.25, landPrecipSum / landCellCount / 1000) : 0.85;
  const maxWatershedKm2 = maxFlow / meanRunoffM;

  const warnings: string[] = [];
  if (landRatio < 0.25 || landRatio > 0.50) {
    warnings.push(
      `海陸比が標準健全域（25%〜50%）外です: 陸地 ${(landRatio * 100).toFixed(1)}% (land ratio out of range)`,
    );
  }
  if (nonLakeLand > 0 && lowlandPct >= 0.90) {
    warnings.push(
      `陸地の ${(lowlandPct * 100).toFixed(1)}% が低地(<300m)で平坦すぎます (flat terrain warning)`,
    );
  }
  if (nonLakeLand > 0 && highMountainsPct < 0.008) {
    warnings.push(
      `高山脈(>2500m)の割合が極めて少なく起伏に乏しいです (${(highMountainsPct * 100).toFixed(2)}%)`,
    );
  }
  if (nonLakeLand > 0 && biomeEntropy < 1.2) {
    warnings.push(
      `バイオーム多様性エントロピーが低すぎます (${biomeEntropy.toFixed(2)} < 1.20)`,
    );
  }

  return {
    landRatio,
    lowlandPct,
    hillsPct,
    mountainsPct,
    highMountainsPct,
    minElevationM: Number.isFinite(minElevationM) ? minElevationM : 0,
    maxElevationM: Number.isFinite(maxElevationM) ? maxElevationM : 0,
    biomeEntropy,
    majorRiverCount: state.rivers.length,
    maxWatershedKm2,
    inlandLakeRatio,
    warnings,
  };
}
