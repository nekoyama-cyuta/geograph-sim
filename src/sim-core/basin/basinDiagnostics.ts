import type { WorldviewProfile } from '../worldview/types';
import type { BasinDiagnostics, BasinGridState } from './types';

function computeCorrelation(a: Float32Array, b: Float32Array): number {
  const n = a.length;
  if (n < 2) return 1;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  const den = Math.sqrt(da * db);
  return den > 1e-6 ? num / den : 1;
}

export function computeBasinDiagnostics(
  state: BasinGridState,
  croppedBaselineL1Elev: Float32Array,
  _profile: WorldviewProfile,
): BasinDiagnostics {
  const n = state.cellCount;
  const elev = new Float32Array(n);

  let landCount = 0;
  let lakeCount = 0;
  let riverCount = 0;
  let minE = Infinity;
  let maxE = -Infinity;
  let sumE = 0;
  let slopeSumLand = 0;
  let maxInlandWaterDepthM = 0;
  let maxAnyWaterDepthM = 0;
  const biomeCounts = new Map<number, number>();

  for (let i = 0; i < n; i++) {
    const e = state.bedrockMeters[i] + state.sedimentMeters[i];
    elev[i] = e;
    sumE += e;
    if (e < minE) minE = e;
    if (e > maxE) maxE = e;

    const wd = state.waterDepthMeters[i];
    if (wd > maxAnyWaterDepthM) maxAnyWaterDepthM = wd;

    if (e > 0) {
      landCount++;
      if (wd > maxInlandWaterDepthM) maxInlandWaterDepthM = wd;
      if (state.isLake[i] === 1) {
        lakeCount++;
      } else {
        slopeSumLand += (state.slopeRad[i] * 180) / Math.PI;
        if (wd > 0.08 || state.flowAccum[i] >= 180) {
          riverCount++;
        }
        const b = state.biomeId[i];
        biomeCounts.set(b, (biomeCounts.get(b) ?? 0) + 1);
      }
    }
  }

  const meanElevationM = n > 0 ? sumE / n : 0;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = elev[i] - meanElevationM;
    varSum += d * d;
  }
  const reliefStdM = n > 0 ? Math.sqrt(varSum / n) : 0;

  const landRatio = n > 0 ? landCount / n : 0;
  const nonLakeLand = Math.max(0, landCount - lakeCount);
  const meanSlopeDeg = nonLakeLand > 0 ? slopeSumLand / nonLakeLand : 0;
  const riverCellRatio = nonLakeLand > 0 ? riverCount / nonLakeLand : 0;
  const inlandLakeRatio = landCount > 0 ? lakeCount / landCount : 0;
  const maxWaterDepthM = landCount > 0 ? maxInlandWaterDepthM : maxAnyWaterDepthM;

  let biomeEntropy = 0;
  if (nonLakeLand > 0) {
    for (const cnt of biomeCounts.values()) {
      const p = cnt / nonLakeLand;
      if (p > 1e-9) biomeEntropy -= p * Math.log(p);
    }
  }

  const l1Correlation = computeCorrelation(elev, croppedBaselineL1Elev);

  const warnings: string[] = [];
  if (l1Correlation < 0.78) {
    warnings.push(`L1地方地形との空間相関が低めです (r=${l1Correlation.toFixed(2)})`);
  }
  if (nonLakeLand > 0 && reliefStdM < 12) {
    warnings.push(`盆地全体の起伏標準偏差が小さく平坦です (${reliefStdM.toFixed(1)}m)`);
  }
  if (maxE - minE > 8000) {
    warnings.push(`32km範囲内の標高差が極端に大きいです (${Math.round(maxE - minE)}m)`);
  }

  return {
    landRatio,
    minElevationM: Number.isFinite(minE) ? minE : 0,
    maxElevationM: Number.isFinite(maxE) ? maxE : 0,
    meanElevationM,
    reliefStdM,
    meanSlopeDeg,
    riverCellRatio,
    maxWaterDepthM,
    inlandLakeRatio,
    biomeEntropy,
    l1Correlation,
    warnings,
  };
}
