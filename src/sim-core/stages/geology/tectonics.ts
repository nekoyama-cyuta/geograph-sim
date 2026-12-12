import { createSphericalNoise } from '../../math/sphericalNoise';
import {
  BoundaryTypeId,
  type PlateInfo,
  type PlanetGridState,
  type SimulationStage,
} from '../../worldview/types';

function plateVelocityAt(
  plate: PlateInfo,
  px: number,
  py: number,
  pz: number,
): [number, number, number] {
  const [ex, ey, ez] = plate.eulerPole;
  const w = plate.angularVelocity;
  // v = w * (eulerPole × p)
  return [
    w * (ey * pz - ez * py),
    w * (ez * px - ex * pz),
    w * (ex * py - ey * px),
  ];
}

export const tectonicsStressStage: SimulationStage<PlanetGridState> = {
  id: 'geology.tectonics',
  layer: 'geology',
  reads: ['plateId', 'bedrockMeters'],
  writes: ['boundaryType', 'upliftRate', 'volcanism', 'bedrockMeters'],
  run(state, ctx) {
    const { grid, profile, rng } = ctx;
    const { cellCount, nx, ny, nz, neighborOffsets, neighborIndices, edgeLengthsKm } = grid;
    const phys = profile.planetPhysics;
    const activity = Math.max(0, phys.tectonicActivity);
    const volcRate = Math.max(0, phys.volcanismRate);

    // Assign random Euler poles and angular velocities to each plate
    const updatedPlates: PlateInfo[] = state.plates.map((plate) => {
      const z = rng.nextRange(-1, 1);
      const theta = rng.nextRange(0, Math.PI * 2);
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const sign = rng.nextFloat() < 0.5 ? -1 : 1;
      const omega = sign * rng.nextRange(0.42, 1.15);
      return {
        ...plate,
        eulerPole: [r * Math.cos(theta), z, r * Math.sin(theta)],
        angularVelocity: omega,
      };
    });
    state.plates = updatedPlates;

    state.boundaryType.fill(BoundaryTypeId.Interior);
    state.upliftRate.fill(0);
    state.volcanism.fill(0);

    // Classify boundary cells and store boundary edge stress characteristics
    // pairKind: 0=none, 1=C-C, 2=O-C (this cell is continental), 3=O-C (this cell is oceanic), 4=O-O (overriding), 5=O-O (subducting)
    const seedBoundaryKind = new Uint8Array(cellCount);
    const seedPairKind = new Uint8Array(cellCount);
    const seedStressMag = new Float32Array(cellCount);
    const distKm = new Float32Array(cellCount).fill(1e9);

    const queue = new Int32Array(cellCount * 2);
    let qHead = 0;
    let qTail = 0;

    for (let i = 0; i < cellCount; i++) {
      const pA = updatedPlates[state.plateId[i]];
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];

      let maxAbsNorm = -1;
      let bestConv = 0;
      let bestShear = 0;
      let otherPlate: PlateInfo | null = null;

      for (let e = start; e < end; e++) {
        const j = neighborIndices[e];
        if (state.plateId[j] === pA.id) continue;

        const pB = updatedPlates[state.plateId[j]];
        const vA = plateVelocityAt(pA, nx[i], ny[i], nz[i]);
        const vB = plateVelocityAt(pB, nx[i], ny[i], nz[i]);
        const dvx = vA[0] - vB[0];
        const dvy = vA[1] - vB[1];
        const dvz = vA[2] - vB[2];

        // Direction from i toward j projected onto tangent plane at i
        let dx = nx[j] - nx[i];
        let dy = ny[j] - ny[i];
        let dz = nz[j] - nz[i];
        const radDot = dx * nx[i] + dy * ny[i] + dz * nz[i];
        dx -= radDot * nx[i];
        dy -= radDot * ny[i];
        dz -= radDot * nz[i];
        const dLen = Math.hypot(dx, dy, dz) || 1;
        dx /= dLen;
        dy /= dLen;
        dz /= dLen;

        // Positive conv means plate A moves toward plate B (converging)
        const conv = dvx * dx + dvy * dy + dvz * dz;
        const sx = dvx - conv * dx;
        const sy = dvy - conv * dy;
        const sz = dvz - conv * dz;
        const shear = Math.hypot(sx, sy, sz);

        if (Math.abs(conv) + shear * 0.3 > maxAbsNorm) {
          maxAbsNorm = Math.abs(conv) + shear * 0.3;
          bestConv = conv;
          bestShear = shear;
          otherPlate = pB;
        }
      }

      if (!otherPlate) continue;

      let bType: BoundaryTypeId;
      let stressMag: number;
      if (bestConv > 0.14 && bestConv >= 0.4 * bestShear) {
        bType = BoundaryTypeId.Convergent;
        stressMag = Math.min(2.2, bestConv);
      } else if (bestConv < -0.14 && -bestConv >= 0.4 * bestShear) {
        bType = BoundaryTypeId.Divergent;
        stressMag = Math.min(2.2, -bestConv);
      } else {
        bType = BoundaryTypeId.Transform;
        stressMag = Math.min(2.0, bestShear);
      }

      state.boundaryType[i] = bType;
      seedBoundaryKind[i] = bType;
      seedStressMag[i] = stressMag;

      if (pA.isContinental && otherPlate.isContinental) {
        seedPairKind[i] = 1; // C-C
      } else if (pA.isContinental && !otherPlate.isContinental) {
        seedPairKind[i] = 2; // O-C (continental overriding)
      } else if (!pA.isContinental && otherPlate.isContinental) {
        seedPairKind[i] = 3; // O-C (oceanic subducting)
      } else {
        // O-O: lower baseElevationM (older, denser crust) subducts beneath younger
        seedPairKind[i] = pA.baseElevationM >= otherPlate.baseElevationM ? 4 : 5;
      }

      distKm[i] = 0;
      queue[qTail++] = i;
    }

    // Multi-source BFS propagating boundary influence inward within each plate
    const maxReachKm = Math.max(950, grid.avgEdgeKm * 10);
    const sourceCell = new Int32Array(cellCount).fill(-1);
    for (let k = 0; k < qTail; k++) {
      sourceCell[queue[k]] = queue[k];
    }

    while (qHead < qTail) {
      const u = queue[qHead++];
      const du = distKm[u];
      if (du >= maxReachKm) continue;
      const plateU = state.plateId[u];
      const srcU = sourceCell[u];

      const start = neighborOffsets[u];
      const end = neighborOffsets[u + 1];
      for (let e = start; e < end; e++) {
        const v = neighborIndices[e];
        if (state.plateId[v] !== plateU) continue;
        const nd = du + edgeLengthsKm[e];
        if (nd < distKm[v] && nd <= maxReachKm) {
          distKm[v] = nd;
          sourceCell[v] = srcU;
          if (qTail < queue.length) {
            queue[qTail++] = v;
          }
        }
      }
    }

    // Apply boundary stress relief, upliftRate, and volcanism modulated by coherent mountain ridge noise
    const ridgeNoise = createSphericalNoise(`${rng.seedKey}:orogen`);
    const volcNoise = createSphericalNoise(`${rng.seedKey}:volc`);

    for (let i = 0; i < cellCount; i++) {
      const src = sourceCell[i];
      if (src < 0 || activity <= 0) continue;

      const d = distKm[i];
      const bType = seedBoundaryKind[src];
      const pair = seedPairKind[src];
      const stress = seedStressMag[src];
      const x = nx[i], y = ny[i], z = nz[i];
      // Ridged noise (0.65..1.35) creates jagged peaks & passes along mountain chains
      const ridge = 0.65 + 0.7 * (1 - Math.abs(ridgeNoise.fbm(x, y, z, 4, 5.2, 0.52, 2.05)));
      const vVar = 0.5 + 0.5 * volcNoise.fbm(x, y, z, 3, 7.5, 0.5, 2.0);

      let deltaElev = 0;
      let uplift = 0;
      let volc = 0;

      if (bType === BoundaryTypeId.Convergent) {
        if (pair === 1) {
          // Continent-Continent: broad Himalayan orogen + high plateau
          const w = Math.exp(-((d / 520) ** 2));
          deltaElev = 3600 * stress * activity * w * ridge;
          uplift = 260 * stress * activity * w * ridge;
          volc = 0.08 * w * volcRate;
        } else if (pair === 2) {
          // Ocean-Continent (continental side): Andean volcanic arc
          const peakOffset = 150;
          const w = Math.exp(-(((d - peakOffset) / 260) ** 2));
          deltaElev = 3200 * stress * activity * w * ridge;
          uplift = 230 * stress * activity * w * ridge;
          volc = Math.min(1, 0.82 * stress * volcRate * Math.exp(-(((d - 160) / 140) ** 2)) * (0.6 + 0.6 * vVar));
        } else if (pair === 3) {
          // Ocean-Continent (oceanic side): deep subduction trench
          const w = Math.exp(-((d / 135) ** 2));
          deltaElev = -3400 * stress * activity * w;
          uplift = -90 * stress * activity * w;
        } else if (pair === 4) {
          // Ocean-Ocean (overriding): volcanic island arc rising toward/above sea level
          const w = Math.exp(-(((d - 130) / 150) ** 2));
          deltaElev = 3900 * stress * activity * w * ridge;
          uplift = 190 * stress * activity * w * ridge;
          volc = Math.min(1, 0.92 * stress * volcRate * w * (0.65 + 0.55 * vVar));
        } else if (pair === 5) {
          // Ocean-Ocean (subducting): deep oceanic trench
          const w = Math.exp(-((d / 130) ** 2));
          deltaElev = -3600 * stress * activity * w;
          uplift = -95 * stress * activity * w;
        }
      } else if (bType === BoundaryTypeId.Divergent) {
        if (pair === 1) {
          // Continental rift valley + uplifted rift shoulders
          const axis = Math.exp(-((d / 115) ** 2));
          const shoulder = Math.exp(-(((d - 220) / 140) ** 2));
          deltaElev = (-1350 * axis + 750 * shoulder) * stress * activity;
          uplift = (-70 * axis + 45 * shoulder) * stress * activity;
          volc = Math.min(1, 0.62 * stress * volcRate * axis * (0.7 + 0.5 * vVar));
        } else {
          // Mid-ocean ridge
          const w = Math.exp(-((d / 340) ** 2));
          deltaElev = 1650 * stress * activity * w * (0.8 + 0.4 * ridge);
          uplift = 55 * stress * activity * w;
          volc = Math.min(1, 0.45 * stress * volcRate * Math.exp(-((d / 120) ** 2)));
        }
      } else if (bType === BoundaryTypeId.Transform) {
        const w = Math.exp(-((d / 140) ** 2));
        deltaElev = 420 * (ridge - 0.95) * stress * activity * w;
        uplift = 35 * (ridge - 0.95) * stress * activity * w;
      }

      state.bedrockMeters[i] += deltaElev;
      state.upliftRate[i] += uplift;
      if (volc > state.volcanism[i]) {
        state.volcanism[i] = volc;
      }
    }

    // Mantle Plume Hotspots + volcanic island/caldera trails along plate motion direction
    const hotspotCount = volcRate <= 0 ? 0 : Math.max(2, Math.min(14, Math.round(rng.nextRange(5, 9) * volcRate)));
    const hotspotPts: Array<{ x: number; y: number; z: number; strength: number; radiusRad: number }> = [];

    for (let h = 0; h < hotspotCount; h++) {
      const z = rng.nextRange(-0.92, 0.92);
      const theta = rng.nextRange(0, Math.PI * 2);
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      let px = r * Math.cos(theta);
      let py = z;
      let pz = r * Math.sin(theta);

      // Find nearest cell to determine local plate motion
      let nearestCell = 0;
      let bestDot = -2;
      for (let i = 0; i < cellCount; i += Math.max(1, Math.floor(cellCount / 2000))) {
        const d = px * nx[i] + py * ny[i] + pz * nz[i];
        if (d > bestDot) {
          bestDot = d;
          nearestCell = i;
        }
      }
      const plate = updatedPlates[state.plateId[nearestCell]];
      const vel = plateVelocityAt(plate, px, py, pz);
      const vLen = Math.hypot(vel[0], vel[1], vel[2]) || 1;
      const stepRad = 0.045; // ~285 km between volcanic chain edifices
      const chainLen = rng.nextInt(5, 9);

      for (let step = 0; step < chainLen; step++) {
        const ageDecay = Math.exp(-step * 0.32);
        hotspotPts.push({
          x: px,
          y: py,
          z: pz,
          strength: ageDecay * volcRate,
          radiusRad: (0.038 + 0.01 * ageDecay) * (6371 / Math.max(1000, phys.radiusKm)),
        });
        // Advance plume trail along plate motion vector (older islands drift away)
        px += (vel[0] / vLen) * stepRad;
        py += (vel[1] / vLen) * stepRad;
        pz += (vel[2] / vLen) * stepRad;
        const len = Math.hypot(px, py, pz) || 1;
        px /= len;
        py /= len;
        pz /= len;
      }
    }

    if (hotspotPts.length > 0) {
      for (let i = 0; i < cellCount; i++) {
        const x = nx[i], y = ny[i], z = nz[i];
        const isCont = updatedPlates[state.plateId[i]].isContinental;
        for (let h = 0; h < hotspotPts.length; h++) {
          const hp = hotspotPts[h];
          const dot = x * hp.x + y * hp.y + z * hp.z;
          // Fast cosine reject (~0.97 corresponds to ~14 degrees)
          if (dot < 0.96) continue;
          const ang = Math.acos(Math.min(1, dot));
          const ratio = ang / hp.radiusRad;
          if (ratio < 2.6) {
            const cone = Math.exp(-(ratio * ratio));
            const peakHeight = isCont ? 1750 : 4100;
            state.bedrockMeters[i] += peakHeight * hp.strength * cone * Math.max(0.4, activity);
            state.upliftRate[i] += 65 * hp.strength * cone * activity;
            const v = Math.min(1, hp.strength * cone);
            if (v > state.volcanism[i]) state.volcanism[i] = v;
          }
        }
      }
    }
  },
};
