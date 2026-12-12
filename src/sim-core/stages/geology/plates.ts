import { createSphericalNoise } from '../../math/sphericalNoise';
import {
  type PlateInfo,
  type PlanetGridState,
  type SimulationContext,
  type SimulationStage,
} from '../../worldview/types';

function randomUnitVector(rng: SimulationContext['rng']): [number, number, number] {
  const z = rng.nextRange(-1, 1);
  const theta = rng.nextRange(0, Math.PI * 2);
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return [r * Math.cos(theta), z, r * Math.sin(theta)];
}

export const platePartitionStage: SimulationStage<PlanetGridState> = {
  id: 'geology.plates',
  layer: 'geology',
  reads: [],
  writes: ['plateId', 'bedrockMeters'],
  run(state, ctx) {
    const { grid, profile, rng } = ctx;
    const { cellCount, nx, ny, nz, neighborOffsets, neighborIndices, edgeLengthsKm, cellAreasKm2 } = grid;
    const phys = profile.planetPhysics;

    const minP = Math.max(3, Math.floor(phys.plateCount[0]));
    const maxP = Math.max(minP, Math.floor(phys.plateCount[1]));
    const numPlates = Math.min(48, rng.nextInt(minP, maxP + 1));

    // Random 3D rotation matrix via Gram-Schmidt so Fibonacci seeds vary completely across seeds
    const ax = randomUnitVector(rng);
    const tmp = randomUnitVector(rng);
    let bx = ax[1] * tmp[2] - ax[2] * tmp[1];
    let by = ax[2] * tmp[0] - ax[0] * tmp[2];
    let bz = ax[0] * tmp[1] - ax[1] * tmp[0];
    const bLen = Math.hypot(bx, by, bz) || 1;
    bx /= bLen;
    by /= bLen;
    bz /= bLen;
    const cx = ax[1] * bz - ax[2] * by;
    const cy = ax[2] * bx - ax[0] * bz;
    const cz = ax[0] * by - ax[1] * bx;

    // Generate jittered Fibonacci plate centers on unit sphere
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const seedX = new Float32Array(numPlates);
    const seedY = new Float32Array(numPlates);
    const seedZ = new Float32Array(numPlates);

    for (let p = 0; p < numPlates; p++) {
      const y = 1 - ((p + 0.5) / numPlates) * 2;
      const rad = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * p;
      const lx = Math.cos(theta) * rad;
      const ly = y;
      const lz = Math.sin(theta) * rad;

      // Rotate into world frame + deterministic jitter
      let wx = lx * ax[0] + ly * bx + lz * cx + rng.nextRange(-0.22, 0.22);
      let wy = lx * ax[1] + ly * by + lz * cy + rng.nextRange(-0.22, 0.22);
      let wz = lx * ax[2] + ly * bz + lz * cz + rng.nextRange(-0.22, 0.22);
      const len = Math.hypot(wx, wy, wz) || 1;
      seedX[p] = wx / len;
      seedY[p] = wy / len;
      seedZ[p] = wz / len;
    }

    // Domain-warped spherical Voronoi assignment
    const warpX = createSphericalNoise(`${rng.seedKey}:warpX`);
    const warpY = createSphericalNoise(`${rng.seedKey}:warpY`);
    const warpZ = createSphericalNoise(`${rng.seedKey}:warpZ`);
    const reliefNoise = createSphericalNoise(`${rng.seedKey}:relief`);
    const detailNoise = createSphericalNoise(`${rng.seedKey}:detail`);

    const plateArea = new Float64Array(numPlates);
    const seedCells = new Int32Array(numPlates).fill(0);
    const seedBestDot = new Float32Array(numPlates).fill(-2);

    const warpAmp = 0.24;
    for (let i = 0; i < cellCount; i++) {
      const x = nx[i];
      const y = ny[i];
      const z = nz[i];

      const wx = x + warpX.fbm(x, y, z, 3, 1.85, 0.52, 2.0) * warpAmp;
      const wy = y + warpY.fbm(x, y, z, 3, 1.85, 0.52, 2.0) * warpAmp;
      const wz = z + warpZ.fbm(x, y, z, 3, 1.85, 0.52, 2.0) * warpAmp;
      const invLen = 1 / (Math.hypot(wx, wy, wz) || 1);
      const ux = wx * invLen;
      const uy = wy * invLen;
      const uz = wz * invLen;

      let bestPlate = 0;
      let bestDot = -2;
      for (let p = 0; p < numPlates; p++) {
        const d = ux * seedX[p] + uy * seedY[p] + uz * seedZ[p];
        if (d > bestDot) {
          bestDot = d;
          bestPlate = p;
        }
        const rawDot = x * seedX[p] + y * seedY[p] + z * seedZ[p];
        if (rawDot > seedBestDot[p]) {
          seedBestDot[p] = rawDot;
          seedCells[p] = i;
        }
      }

      state.plateId[i] = bestPlate;
      plateArea[bestPlate] += cellAreasKm2[i];
    }

    // Assign continental vs oceanic plates to match targetLandRatio
    const totalArea = plateArea.reduce((acc, v) => acc + v, 0) || 1;
    const targetLand = Math.max(0.02, Math.min(0.98, phys.targetLandRatio));
    const order = Array.from({ length: numPlates }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = rng.nextInt(0, i + 1);
      const tmpIdx = order[i];
      order[i] = order[j];
      order[j] = tmpIdx;
    }

    const isContinental = new Uint8Array(numPlates);
    let accumLand = 0;
    for (const p of order) {
      const frac = plateArea[p] / totalArea;
      const diffBefore = Math.abs(accumLand - targetLand);
      const diffAfter = Math.abs(accumLand + frac - targetLand);
      if (diffAfter < diffBefore) {
        isContinental[p] = 1;
        accumLand += frac;
      }
    }
    // Ensure at least one continental plate when targetLand > 0.02 (pick smallest plate to avoid overshoot)
    if (targetLand > 0.02 && isContinental.every((v) => v === 0)) {
      let smallest = 0;
      for (let p = 1; p < numPlates; p++) {
        if (plateArea[p] < plateArea[smallest]) smallest = p;
      }
      isContinental[smallest] = 1;
    }
    // Ensure at least one oceanic plate when targetLand < 0.98 (pick smallest plate)
    if (targetLand < 0.98 && isContinental.every((v) => v === 1)) {
      let smallest = 0;
      for (let p = 1; p < numPlates; p++) {
        if (plateArea[p] < plateArea[smallest]) smallest = p;
      }
      isContinental[smallest] = 0;
    }

    // Build PlateInfo table (Euler poles & angular velocities assigned in tectonics stage)
    const plates: PlateInfo[] = [];
    for (let p = 0; p < numPlates; p++) {
      const cont = isContinental[p] === 1;
      const baseElevationM = cont
        ? rng.nextRange(220, 560)
        : rng.nextRange(-4200, -3600);
      plates.push({
        id: p,
        isContinental: cont,
        seedCell: seedCells[p],
        seedNormal: [seedX[p], seedY[p], seedZ[p]],
        eulerPole: [0, 1, 0],
        angularVelocity: 0,
        baseElevationM,
      });
    }
    state.plates = plates;

    // Identify continental-oceanic margin cells for smooth continental shelf transition
    const distFromMarginKm = new Float32Array(cellCount).fill(1e9);
    const queue = new Int32Array(cellCount);
    let qHead = 0;
    let qTail = 0;

    for (let i = 0; i < cellCount; i++) {
      const contI = isContinental[state.plateId[i]];
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];
      for (let e = start; e < end; e++) {
        const j = neighborIndices[e];
        if (isContinental[state.plateId[j]] !== contI) {
          distFromMarginKm[i] = 0;
          queue[qTail++] = i;
          break;
        }
      }
    }

    const shelfWidthKm = Math.max(220, grid.avgEdgeKm * 4.5);
    while (qHead < qTail) {
      const u = queue[qHead++];
      const du = distFromMarginKm[u];
      if (du >= shelfWidthKm) continue;
      const start = neighborOffsets[u];
      const end = neighborOffsets[u + 1];
      for (let e = start; e < end; e++) {
        const v = neighborIndices[e];
        const nd = du + edgeLengthsKm[e];
        if (nd < distFromMarginKm[v] && nd <= shelfWidthKm) {
          distFromMarginKm[v] = nd;
          queue[qTail++] = v;
        }
      }
    }

    // Initialize crustal bedrockMeters with continental shelf taper and intra-plate relief
    for (let i = 0; i < cellCount; i++) {
      const plate = plates[state.plateId[i]];
      const x = nx[i];
      const y = ny[i];
      const z = nz[i];
      const macro = reliefNoise.fbm(x, y, z, 4, 2.3, 0.55, 2.05);
      const meso = detailNoise.fbm(x, y, z, 3, 6.2, 0.5, 2.1);

      let elev = plate.baseElevationM;
      if (plate.isContinental) {
        // Cratons, old eroded ranges, and shallow intracratonic basins/seas
        elev += macro * 720 + meso * 240;
        const d = distFromMarginKm[i];
        if (d < shelfWidthKm) {
          const t = d / shelfWidthKm; // 0 at margin -> 1 inland
          const smoothT = t * t * (3 - 2 * t);
          // Blend coastal edge smoothly down toward shallow shelf (-150m)
          elev = -160 * (1 - smoothT) + elev * smoothT;
        }
      } else {
        // Abyssal plains & oceanic swells
        elev += macro * 420 + meso * 160;
        const d = distFromMarginKm[i];
        if (d < shelfWidthKm) {
          const t = d / shelfWidthKm;
          const smoothT = t * t * (3 - 2 * t);
          // Continental slope rising from abyssal plain toward -220m shelf break
          elev = -260 * (1 - smoothT) + elev * smoothT;
        }
      }

      state.bedrockMeters[i] = elev;
      state.sedimentMeters[i] = 0;
    }
  },
};
