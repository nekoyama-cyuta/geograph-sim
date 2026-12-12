import type {
  GeodesicGrid,
  PlanetGridState,
  RiverPolyline,
  SimulationStage,
  WorldviewProfile,
} from '../../worldview/types';
import { runPriorityFlood, type PriorityFloodResult } from './priorityFlood';

export function extractMajorRivers(
  grid: GeodesicGrid,
  state: PlanetGridState,
  receiver: Int32Array,
  minFlow?: number,
): RiverPolyline[] {
  const { cellCount } = grid;
  // Find land flow scale so river threshold adapts cleanly to resolution & climate
  let maxFlow = 0;
  for (let i = 0; i < cellCount; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    if (elev > 0 && state.flowAccum[i] > maxFlow) {
      maxFlow = state.flowAccum[i];
    }
  }
  if (maxFlow <= 0) return [];

  const flowThreshold = minFlow ?? Math.max(maxFlow * 0.035, 35000);

  // Count how many high-flow upstream tributaries enter each cell
  const inDegree = new Uint8Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    if (elev <= 0 || state.flowAccum[i] < flowThreshold) continue;
    const r = receiver[i];
    if (r >= 0) inDegree[r]++;
  }

  // Start river polylines from headwater cells of the major-river network (inDegree === 0)
  const visitedEdge = new Uint8Array(cellCount);
  const rivers: RiverPolyline[] = [];

  for (let i = 0; i < cellCount; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    if (elev <= 0 || state.flowAccum[i] < flowThreshold || inDegree[i] !== 0) continue;

    const path: number[] = [i];
    let cur = i;
    let peakFlow = state.flowAccum[i];
    let guard = 0;

    while (guard++ < 600) {
      if (visitedEdge[cur] === 1) break;
      visitedEdge[cur] = 1;
      const next = receiver[cur];
      if (next < 0) break;
      path.push(next);
      if (state.flowAccum[next] > peakFlow) peakFlow = state.flowAccum[next];
      const nextElev = state.bedrockMeters[next] + state.sedimentMeters[next];
      if (nextElev <= 0 || state.isLake[next] === 1) break;
      cur = next;
    }

    if (path.length >= 3) {
      rivers.push({
        cells: Uint32Array.from(path),
        maxFlow: peakFlow,
      });
    }
  }

  rivers.sort((a, b) => b.maxFlow - a.maxFlow);
  return rivers.slice(0, 140);
}

export function computeHydrology(
  grid: GeodesicGrid,
  state: PlanetGridState,
  _profile: WorldviewProfile,
  extractRivers = true,
): PriorityFloodResult {
  const { cellCount, neighborOffsets, neighborIndices, edgeLengthsKm, cellAreasKm2 } = grid;
  const pf = runPriorityFlood(grid, state);
  const { receiver, topoOrder } = pf;

  // Initialize local runoff (m/yr * km^2 -> scaled discharge index)
  state.flowAccum.fill(0);
  for (let i = 0; i < cellCount; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    if (elev > 0) {
      const runoff = (Math.max(0, state.precipMmYr[i]) / 1000) * cellAreasKm2[i];
      state.flowAccum[i] = runoff;
    }
  }

  // Accumulate downstream in topological order
  for (let k = 0; k < topoOrder.length; k++) {
    const u = topoOrder[k];
    const r = receiver[u];
    if (r >= 0) {
      state.flowAccum[r] += state.flowAccum[u];
    }
  }

  // Compute representative slope angle (rad) and soil moisture (0..1)
  for (let i = 0; i < cellCount; i++) {
    const elevI = state.bedrockMeters[i] + state.sedimentMeters[i];
    let maxGrad = 0;
    let nearWater = false;

    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    for (let e = start; e < end; e++) {
      const j = neighborIndices[e];
      const elevJ = state.bedrockMeters[j] + state.sedimentMeters[j];
      const dz = Math.abs(elevI - elevJ);
      const distM = Math.max(100, edgeLengthsKm[e] * 1000);
      const g = dz / distM;
      if (g > maxGrad) maxGrad = g;
      if (elevJ <= 0 || state.isLake[j] === 1) nearWater = true;
    }

    state.slopeRad[i] = Math.atan(maxGrad);

    if (elevI <= 0 || state.isLake[i] === 1) {
      state.soilMoisture[i] = 1.0;
    } else {
      const precipTerm = Math.min(1, state.precipMmYr[i] / 2100);
      const flowTerm = Math.min(1, Math.log10(1 + state.flowAccum[i]) / 5.4);
      const flatBonus = Math.max(0, 1 - state.slopeRad[i] / 0.03) * 0.18;
      const waterBonus = nearWater ? 0.12 : 0;
      const moisture = precipTerm * 0.58 + flowTerm * 0.34 + flatBonus * Math.min(1, flowTerm + precipTerm) + waterBonus;
      state.soilMoisture[i] = Math.max(0, Math.min(1, moisture));
    }
  }

  if (extractRivers) {
    state.rivers = extractMajorRivers(grid, state, receiver);
  }
  return pf;
}

export const hydrologyStage: SimulationStage<PlanetGridState> = {
  id: 'hydrology.network',
  layer: 'climate_hydrology',
  reads: ['bedrockMeters', 'sedimentMeters', 'precipMmYr'],
  writes: ['flowAccum', 'waterSurfaceMeters', 'isLake', 'soilMoisture', 'slopeRad'],
  run(state, ctx) {
    computeHydrology(ctx.grid, state, ctx.profile);
  },
};
