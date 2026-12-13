import type { WorldviewProfile } from '../worldview/types';
import {
  ScatterKind,
  WalkabilityClass,
  type FieldDiagnostics,
  type FieldGridState,
} from './types';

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

export function computeFieldDiagnostics(
  state: FieldGridState,
  croppedBaselineL2Elev: Float32Array,
  _profile: WorldviewProfile,
): FieldDiagnostics {
  const n = state.cellCount;
  const elev = new Float32Array(n);

  let landCount = 0;
  let lakeCount = 0;
  let walkableCount = 0;
  let steepCount = 0;
  let cliffCount = 0;
  let waterBlockedCount = 0;
  let minE = Infinity;
  let maxE = -Infinity;
  let sumE = 0;
  let slopeSumLand = 0;
  let maxInlandDepth = 0;
  let maxAnyDepth = 0;
  let maxVel = 0;

  for (let i = 0; i < n; i++) {
    const e = state.bedrockMeters[i] + state.sedimentMeters[i];
    elev[i] = e;
    sumE += e;
    if (e < minE) minE = e;
    if (e > maxE) maxE = e;

    const wd = state.waterDepthMeters[i];
    if (wd > maxAnyDepth) maxAnyDepth = wd;
    if (state.flowVelocityMs[i] > maxVel) maxVel = state.flowVelocityMs[i];

    if (e > 0) {
      landCount++;
      if (wd > maxInlandDepth) maxInlandDepth = wd;
      if (state.isLake[i] === 1) {
        lakeCount++;
      } else {
        slopeSumLand += (state.slopeRad[i] * 180) / Math.PI;
      }
    }

    const wk = state.walkability[i];
    if (wk === WalkabilityClass.Walkable) walkableCount++;
    else if (wk === WalkabilityClass.SteepClimb) steepCount++;
    else if (wk === WalkabilityClass.CliffBlocked) cliffCount++;
    else waterBlockedCount++;
  }

  const meanElevationM = n > 0 ? sumE / n : 0;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = elev[i] - meanElevationM;
    varSum += d * d;
  }
  const reliefStdM = n > 0 ? Math.sqrt(varSum / n) : 0;

  let vegetationCount = 0;
  let rockScatterCount = 0;
  for (let k = 0; k < state.scatter.count; k++) {
    const kind = state.scatter.kind[k];
    if (
      kind === ScatterKind.ConiferTree ||
      kind === ScatterKind.BroadleafTree ||
      kind === ScatterKind.Shrub ||
      kind === ScatterKind.GrassTuft
    ) {
      vegetationCount++;
    } else {
      rockScatterCount++;
    }
  }

  const l2Correlation = computeCorrelation(elev, croppedBaselineL2Elev);
  const walkableRatio = n > 0 ? walkableCount / n : 0;
  const steepRatio = n > 0 ? steepCount / n : 0;
  const cliffRatio = n > 0 ? cliffCount / n : 0;
  const waterRatio = n > 0 ? waterBlockedCount / n : 0;

  const warnings: string[] = [];
  if (l2Correlation < 0.82) {
    warnings.push(`L2 盆地地形との空間相関が低めです (r=${l2Correlation.toFixed(2)})`);
  }
  if (landCount > 0 && walkableRatio < 0.05) {
    warnings.push(`歩行可能領域が極端に少ない地形です (${(walkableRatio * 100).toFixed(1)}%)`);
  }

  const nonLakeLand = Math.max(0, landCount - lakeCount);
  return {
    landRatio: n > 0 ? landCount / n : 0,
    minElevationM: Number.isFinite(minE) ? minE : 0,
    maxElevationM: Number.isFinite(maxE) ? maxE : 0,
    meanElevationM,
    reliefStdM,
    meanSlopeDeg: nonLakeLand > 0 ? slopeSumLand / nonLakeLand : 0,
    walkableRatio,
    steepRatio,
    cliffRatio,
    waterRatio,
    maxWaterDepthM: landCount > 0 ? maxInlandDepth : maxAnyDepth,
    maxFlowVelocityMs: maxVel,
    vegetationCount,
    rockScatterCount,
    l2Correlation,
    warnings,
  };
}
