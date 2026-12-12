import type { GeodesicGrid, PlanetGridState, SimulationStage, WorldviewProfile } from '../../worldview/types';

export function computeTemperatureField(
  grid: GeodesicGrid,
  state: PlanetGridState,
  profile: WorldviewProfile,
): void {
  const { cellCount, lat, neighborOffsets, neighborIndices, edgeLengthsKm } = grid;
  const phys = profile.planetPhysics;

  // Multi-source BFS from ocean and inland lakes to measure distance inland (continentality)
  const distCoastKm = new Float32Array(cellCount).fill(1e9);
  const queue = new Int32Array(cellCount);
  let qHead = 0;
  let qTail = 0;

  for (let i = 0; i < cellCount; i++) {
    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    if (elev <= 0 || state.isLake[i] === 1) {
      distCoastKm[i] = 0;
      queue[qTail++] = i;
    }
  }

  const maxContinentalityKm = 2400;
  while (qHead < qTail) {
    const u = queue[qHead++];
    const du = distCoastKm[u];
    if (du >= maxContinentalityKm) continue;
    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighborIndices[e];
      const nd = du + edgeLengthsKm[e];
      if (nd < distCoastKm[v] && nd <= maxContinentalityKm) {
        distCoastKm[v] = nd;
        queue[qTail++] = v;
      }
    }
  }

  // Higher axial tilt slightly moderates pole-to-equator annual gradient
  const tiltFactor = 1.0 - Math.max(-0.2, Math.min(0.25, (phys.axialTiltDeg - 23.5) / 140));
  const poleTempDrop = 50.0 * tiltFactor;

  for (let i = 0; i < cellCount; i++) {
    const sinLat = Math.sin(lat[i]);
    const absLat = Math.abs(lat[i]);
    // Smooth latitude insolation curve: warm equatorial band, cooler mid-latitudes, frigid poles
    const latTemp = phys.baseSeaLevelTempC - poleTempDrop * Math.pow(Math.abs(sinLat), 1.55);

    const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
    const elevKm = elev > 0 ? elev / 1000 : 0;
    const lapseDrop = elevKm * phys.lapseRateCPerKm;

    // Continentality: deep mid/high-latitude interiors cool slightly in annual mean, tropical interiors warm slightly
    let contAdj = 0;
    if (elev > 0 && distCoastKm[i] < 1e8) {
      const contNorm = Math.min(1, distCoastKm[i] / maxContinentalityKm);
      const latSign = absLat < 0.45 ? 1.0 : -1.0; // < ~26 deg slightly warmer, > ~26 deg cooler
      contAdj = latSign * contNorm * (absLat < 0.45 ? 2.2 : 4.2);
    }

    state.tempC[i] = latTemp - lapseDrop + contAdj;
  }
}

export const temperatureStage: SimulationStage<PlanetGridState> = {
  id: 'climate.temperature',
  layer: 'climate_hydrology',
  reads: ['bedrockMeters', 'sedimentMeters', 'isLake'],
  writes: ['tempC'],
  run(state, ctx) {
    computeTemperatureField(ctx.grid, state, ctx.profile);
  },
};
