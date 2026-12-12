import type { GeodesicGrid, PlanetGridState, WorldviewProfile } from '../../worldview/types';
import type { PriorityFloodResult } from './priorityFlood';

export function applyErosionDepositionStep(
  grid: GeodesicGrid,
  state: PlanetGridState,
  hydro: PriorityFloodResult,
  profile: WorldviewProfile,
  dt = 1.0,
): void {
  const { cellCount, neighborOffsets, neighborIndices, edgeLengthsKm } = grid;
  const { receiver, topoOrder } = hydro;
  const erosionCfg = profile.erosion;

  const elev = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    elev[i] = state.bedrockMeters[i] + state.sedimentMeters[i];
  }

  // Build receiver edge length lookup quickly during topo sweep
  const sedimentLoad = new Float32Array(cellCount);
  const deltaBedrock = new Float32Array(cellCount);
  const deltaSediment = new Float32Array(cellCount);

  const kBase = Math.max(0, erosionCfg.streamPowerK) * dt;
  const glacierThresh = erosionCfg.glacierTempThresholdC;

  // 1. Stream-Power incision and fluvial sediment transport (upstream -> downstream)
  for (let k = 0; k < topoOrder.length; k++) {
    const u = topoOrder[k];
    const r = receiver[u];
    const hU = elev[u];
    if (hU <= 0 || r < 0 || state.isLake[u] === 1) continue;

    const hR = elev[r];
    const dropM = Math.max(0, hU - hR);

    // Find distance to receiver r
    let distM = grid.avgEdgeKm * 1000;
    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      if (neighborIndices[e] === r) {
        distM = Math.max(100, edgeLengthsKm[e] * 1000);
        break;
      }
    }

    const slope = dropM / distM;
    const discharge = Math.max(0, state.flowAccum[u]);
    const hard = Math.max(0.1, Math.min(1.0, state.hardness[u] || 0.5));

    // Differential erodibility: softer rock erodes substantially faster than hard granite/metamorphic rock
    const rockFactor = Math.pow(1.15 - hard, 1.35);
    const glacierBoost = state.tempC[u] <= glacierThresh && hU > 900 ? 1.25 : 1.0;

    // Stream-power law: dz ~ K * Q^m * S^n
    const rawIncision =
      kBase * 3400 * rockFactor * glacierBoost * Math.pow(discharge, 0.36) * Math.pow(slope, 1.05);
    const maxSafeIncision = Math.min(260 * dt, dropM * 0.42);
    const incision = Math.max(0, Math.min(maxSafeIncision, rawIncision));

    let incomingLoad = sedimentLoad[u];
    if (incision > 0) {
      // Strip soft sediment cover first, then incise bedrock
      const curSed = Math.max(0, state.sedimentMeters[u] + deltaSediment[u]);
      const fromSed = Math.min(curSed, incision * 1.35);
      const remIncision = Math.max(0, incision - fromSed * 0.74);
      deltaSediment[u] -= fromSed;
      deltaBedrock[u] -= remIncision;
      incomingLoad += (fromSed + remIncision) * 0.72;
    }

    // Deposition on gentle foothills, plains, floodplains, and river deltas/lakes
    const isTerminal = hR <= 0 || state.isLake[r] === 1;
    const lowSlopeDeposit = slope < 0.008 ? (1 - slope / 0.008) * 0.42 : 0.04;
    const depositFrac = isTerminal ? 0.52 : lowSlopeDeposit;
    const maxDepHeight = isTerminal ? 45 * dt : Math.min(40 * dt, Math.max(0, 1400 - hU) * 0.04 + 12 * dt);
    const deposited = Math.min(maxDepHeight, incomingLoad * depositFrac);

    if (deposited > 0) {
      deltaSediment[u] += deposited;
      incomingLoad -= deposited;
    }

    if (incomingLoad > 0) {
      sedimentLoad[r] += incomingLoad * 0.88;
    }
  }

  for (let i = 0; i < cellCount; i++) {
    state.bedrockMeters[i] += deltaBedrock[i];
    state.sedimentMeters[i] = Math.max(0, state.sedimentMeters[i] + deltaSediment[i]);
    elev[i] = state.bedrockMeters[i] + state.sedimentMeters[i];
  }

  // 2. Thermal diffusion / hillslope talus creep
  const diffCoeff = Math.max(0, Math.min(0.45, erosionCfg.thermalDiffusion)) * dt * 0.35;
  if (diffCoeff > 1e-5) {
    const diffDelta = new Float32Array(cellCount);
    for (let i = 0; i < cellCount; i++) {
      if (elev[i] <= 0 || state.isLake[i] === 1) continue;
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];
      const deg = end - start;
      if (deg === 0) continue;

      let neighborMean = 0;
      for (let e = start; e < end; e++) {
        neighborMean += elev[neighborIndices[e]];
      }
      neighborMean /= deg;
      const hard = Math.max(0.1, Math.min(1.0, state.hardness[i] || 0.5));
      const creep = (neighborMean - elev[i]) * diffCoeff * (1.15 - 0.55 * hard);
      diffDelta[i] = creep;
    }

    for (let i = 0; i < cellCount; i++) {
      const d = diffDelta[i];
      if (d > 0) {
        // Talus / colluvium accumulates as sediment
        state.sedimentMeters[i] += d;
      } else if (d < 0) {
        const loss = -d;
        const fromSed = Math.min(state.sedimentMeters[i], loss);
        state.sedimentMeters[i] = Math.max(0, state.sedimentMeters[i] - fromSed);
        state.bedrockMeters[i] -= loss - fromSed;
      }
    }
  }
}
