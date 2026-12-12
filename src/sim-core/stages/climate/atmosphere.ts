import { getLocalTangentBasis } from '../../math/geodesicGrid';
import type { GeodesicGrid, PlanetGridState, SimulationStage, WorldviewProfile } from '../../worldview/types';
import { computeTemperatureField } from './temperature';

function computeWindField(grid: GeodesicGrid, state: PlanetGridState): void {
  const { cellCount, lat, nx, ny, nz, neighborOffsets, neighborIndices, edgeLengthsKm } = grid;

  for (let i = 0; i < cellCount; i++) {
    const latRad = lat[i];
    const latDeg = (latRad * 180) / Math.PI;
    const absLat = Math.abs(latDeg);
    const hemi = latDeg >= 0 ? 1 : -1;

    let east = 0;
    let north = 0;

    if (absLat <= 30) {
      // Hadley cell: Trade winds blow East -> West (-east) and toward equator
      const t = absLat / 30;
      east = -(0.35 + 0.65 * Math.cos(t * Math.PI * 0.5));
      north = -hemi * 0.32 * Math.sin(t * Math.PI);
    } else if (absLat <= 60) {
      // Ferrel cell: Westerlies blow West -> East (+east) and poleward
      const t = (absLat - 30) / 30;
      east = 0.2 + 0.85 * Math.sin(t * Math.PI);
      north = hemi * 0.25 * Math.sin(t * Math.PI);
    } else {
      // Polar cell: Polar easterlies blow East -> West (-east) and equatorward
      const t = (absLat - 60) / 30;
      east = -0.65 * Math.sin(t * Math.PI);
      north = -hemi * 0.22 * Math.sin(t * Math.PI);
    }

    // Subtle topographic deflection around major mountain barriers
    const elevI = Math.max(0, state.bedrockMeters[i] + state.sedimentMeters[i]);
    if (elevI > 800) {
      const { east: eVec, north: nVec } = getLocalTangentBasis(nx[i], ny[i], nz[i]);
      let gradE = 0;
      let gradN = 0;
      let wSum = 0;
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];
      for (let e = start; e < end; e++) {
        const j = neighborIndices[e];
        const elevJ = Math.max(0, state.bedrockMeters[j] + state.sedimentMeters[j]);
        const dz = elevJ - elevI;
        const dx = nx[j] - nx[i];
        const dy = ny[j] - ny[i];
        const dz3 = nz[j] - nz[i];
        const lenKm = Math.max(1, edgeLengthsKm[e]);
        const dE = dx * eVec[0] + dy * eVec[1] + dz3 * eVec[2];
        const dN = dx * nVec[0] + dy * nVec[1] + dz3 * nVec[2];
        const dLen = Math.hypot(dE, dN) || 1;
        gradE += (dz / lenKm) * (dE / dLen);
        gradN += (dz / lenKm) * (dN / dLen);
        wSum++;
      }
      if (wSum > 0) {
        gradE /= wSum;
        gradN /= wSum;
        // Deflect slightly along contour (perpendicular to gradient)
        const deflect = Math.min(0.35, Math.hypot(gradE, gradN) / 25);
        const perpE = -gradN;
        const perpN = gradE;
        const pLen = Math.hypot(perpE, perpN) || 1;
        const sign = east * perpE + north * perpN >= 0 ? 1 : -1;
        east = east * (1 - deflect * 0.4) + (sign * perpE / pLen) * deflect;
        north = north * (1 - deflect * 0.4) + (sign * perpN / pLen) * deflect;
      }
    }

    state.windEast[i] = east;
    state.windNorth[i] = north;
  }
}

export function computeAtmosphereMoisture(
  grid: GeodesicGrid,
  state: PlanetGridState,
  profile: WorldviewProfile,
): void {
  const { cellCount, lat, nx, ny, nz, neighborOffsets, neighborIndices } = grid;
  const moistureScale = Math.max(0.05, profile.planetPhysics.atmosphereMoisture);

  computeWindField(grid, state);

  // Convert local tangent winds to 3D tangent wind vectors once
  const wx = new Float32Array(cellCount);
  const wy = new Float32Array(cellCount);
  const wz = new Float32Array(cellCount);
  for (let i = 0; i < cellCount; i++) {
    const { east, north } = getLocalTangentBasis(nx[i], ny[i], nz[i]);
    const we = state.windEast[i];
    const wn = state.windNorth[i];
    wx[i] = east[0] * we + north[0] * wn;
    wy[i] = east[1] * we + north[1] * wn;
    wz[i] = east[2] * we + north[2] * wn;
  }

  // Precompute normalized upwind weights for each directed CSR edge (j -> i)
  const totalEdges = neighborIndices.length;
  const upwindW = new Float32Array(totalEdges);
  const hasUpwind = new Uint8Array(cellCount);

  for (let i = 0; i < cellCount; i++) {
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let sum = 0;
    for (let e = start; e < end; e++) {
      const j = neighborIndices[e];
      // Vector pointing from neighbor j to cell i (direction air travels if j is upwind of i)
      const dx = nx[i] - nx[j];
      const dy = ny[i] - ny[j];
      const dz = nz[i] - nz[j];
      const dLen = Math.hypot(dx, dy, dz) || 1;
      // Average wind along edge (j -> i)
      const avgWx = 0.65 * wx[j] + 0.35 * wx[i];
      const avgWy = 0.65 * wy[j] + 0.35 * wy[i];
      const avgWz = 0.65 * wz[j] + 0.35 * wz[i];
      const align = (avgWx * dx + avgWy * dy + avgWz * dz) / dLen;
      if (align > 0.01) {
        upwindW[e] = align;
        sum += align;
      }
    }
    if (sum > 1e-6) {
      hasUpwind[i] = 1;
      const inv = 1 / sum;
      for (let e = start; e < end; e++) {
        upwindW[e] *= inv;
      }
    }
  }

  // Precompute cell elevation, water flags, evaporation capacity, and latitude convergence factor
  const elev = new Float32Array(cellCount);
  const isWater = new Uint8Array(cellCount);
  const satCap = new Float32Array(cellCount);
  const baseRainFrac = new Float32Array(cellCount);

  for (let i = 0; i < cellCount; i++) {
    const h = state.bedrockMeters[i] + state.sedimentMeters[i];
    elev[i] = h;
    const water = h <= 0 || state.isLake[i] === 1;
    isWater[i] = water ? 1 : 0;

    // Clausius-Clapeyron inspired saturation scaling with temperature & altitude
    const clampedTemp = Math.max(-25, Math.min(40, state.tempC[i]));
    const tempCap = Math.exp(0.052 * (clampedTemp - 14));
    const altDecay = h > 0 ? Math.exp(-h / 2450) : 1.0;
    satCap[i] = moistureScale * tempCap * altDecay;

    const absLatDeg = Math.abs((lat[i] * 180) / Math.PI);
    // High convective rain at ITCZ (0 deg) & subpolar storm track (~52 deg); suppressed in subtropical high (~26 deg)
    const itcz = 0.13 * Math.exp(-((absLatDeg / 13) ** 2));
    const stormTrack = 0.065 * Math.exp(-(((absLatDeg - 52) / 14) ** 2));
    const subtropDry = 0.045 * Math.exp(-(((absLatDeg - 26) / 9) ** 2));
    baseRainFrac[i] = Math.max(0.025, 0.055 + itcz + stormTrack - subtropDry);
  }

  // Iterative upwind moisture advection (32 sweeps converges continent-scale transport cleanly)
  let moisture = new Float32Array(cellCount);
  let nextMoisture = new Float32Array(cellCount);
  const rainFlux = new Float32Array(cellCount);

  for (let i = 0; i < cellCount; i++) {
    moisture[i] = isWater[i] === 1 ? satCap[i] : satCap[i] * 0.25;
  }

  const iterations = Math.max(24, Math.min(44, Math.round(28 * Math.sqrt(grid.cellCount / 10000))));
  for (let iter = 0; iter < iterations; iter++) {
    const recordRain = iter >= iterations - 4;
    for (let i = 0; i < cellCount; i++) {
      let incoming = moisture[i];
      let upwindElev = Math.max(0, elev[i]);

      if (hasUpwind[i] === 1) {
        let mIn = 0;
        let eIn = 0;
        const start = neighborOffsets[i];
        const end = neighborOffsets[i + 1];
        for (let e = start; e < end; e++) {
          const w = upwindW[e];
          if (w > 0) {
            const j = neighborIndices[e];
            mIn += w * moisture[j];
            eIn += w * Math.max(0, elev[j]);
          }
        }
        incoming = mIn;
        upwindElev = eIn;
      }

      if (isWater[i] === 1) {
        // Evaporation recharge over ocean and inland lakes
        const recharge = state.isLake[i] === 1 ? 0.42 : 0.65;
        const target = satCap[i];
        const outM = incoming + (target - incoming) * recharge;
        nextMoisture[i] = Math.max(0, outM);
        if (recordRain) {
          rainFlux[i] += incoming * baseRainFrac[i];
        }
      } else {
        // Land cell: check adiabatic orographic condensation on windward climb + saturation cap
        const climbMeters = Math.max(0, elev[i] - upwindElev);
        // Stronger condensation when moist air ascends mountains
        const orographicFrac = Math.min(0.82, (climbMeters / 950) * 0.62);
        const cap = satCap[i];
        const superSat = Math.max(0, incoming - cap);
        const remainingAfterCap = incoming - superSat;
        const condFrac = Math.min(0.92, baseRainFrac[i] + orographicFrac * (1 - baseRainFrac[i]));
        const rain = superSat + remainingAfterCap * condFrac;

        // Mild evapotranspiration recycling over vegetated lowlands, none over dry deserts
        const evapRecycle = Math.min(cap * 0.08, rain * 0.14);
        nextMoisture[i] = Math.max(0, incoming - rain + evapRecycle);

        if (recordRain) {
          rainFlux[i] += rain;
        }
      }
    }

    const swap = moisture;
    moisture = nextMoisture;
    nextMoisture = swap;
  }

  // Convert steady-state rain flux (averaged over last 4 sweeps) to annual mm/yr
  const avgDiv = 4;
  // Scale factor calibrated so wet tropics reach ~2200-3500 mm/yr, temperate ~700-1400, rain shadows <220
  const fluxToMmYr = 8400;
  for (let i = 0; i < cellCount; i++) {
    const mm = (rainFlux[i] / avgDiv) * fluxToMmYr;
    state.precipMmYr[i] = Number.isFinite(mm) ? Math.max(0, Math.min(6000, mm)) : 0;
  }
}

export function computeClimateFields(
  grid: GeodesicGrid,
  state: PlanetGridState,
  profile: WorldviewProfile,
): void {
  computeTemperatureField(grid, state, profile);
  computeAtmosphereMoisture(grid, state, profile);
}

export const atmosphereStage: SimulationStage<PlanetGridState> = {
  id: 'climate.atmosphere',
  layer: 'climate_hydrology',
  reads: ['bedrockMeters', 'sedimentMeters', 'isLake', 'tempC'],
  writes: ['windEast', 'windNorth', 'precipMmYr'],
  run(state, ctx) {
    computeAtmosphereMoisture(ctx.grid, state, ctx.profile);
  },
};
