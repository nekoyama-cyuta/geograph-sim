import { createSphericalNoise } from '../math/sphericalNoise';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';
import type { FieldWorkGrid } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

export function applyFieldMicroStrataAndRelief(
  work: FieldWorkGrid,
  profile: WorldviewProfile,
  planetSeed: string,
): void {
  const {
    cellCount,
    nx,
    ny,
    nz,
    bedrockMeters,
    sedimentMeters,
    rockType,
    hardness,
    strataLayer,
    volcanism,
    precipMmYr,
    tempC,
    riverCorridorMask,
    inheritedWaterDepth,
    inheritedIsLake,
    inletMask,
    radiusKm,
  } = work;

  // Global 3D unit-sphere noises keyed to planetSeed -> 512x512 (2m) & 1024x1024 (1m) share exact micro-landforms
  const bedNoise = createSphericalNoise(`${planetSeed}:l3-micro-bed`);
  const ridgeNoise = createSphericalNoise(`${planetSeed}:l3-micro-ridge`);
  const detailNoise = createSphericalNoise(`${planetSeed}:l3-micro-detail`);
  const karstNoise = createSphericalNoise(`${planetSeed}:l3-micro-karst`);

  const sf = Math.max(0.25, radiusKm / 6371);
  const fRidge1 = 22000 * sf;
  const fRidge2 = 54000 * sf;
  const fDetail1 = 96000 * sf;
  const fDetail2 = 210000 * sf;
  const fKarst = 34000 * sf;

  const activity = Math.max(0.3, Math.min(1.5, profile.planetPhysics.tectonicActivity));

  for (let i = 0; i < cellCount; i++) {
    const x = nx[i];
    const y = ny[i];
    const z = nz[i];
    const baseElev = bedrockMeters[i] + sedimentMeters[i];
    const baseHard = clamp(hardness[i] || 0.5, 0.1, 1.0);
    const rock = rockType[i];
    const rain = precipMmYr[i];
    const temp = tempC[i];
    const corridor = riverCorridorMask[i];
    const inhWater = inheritedWaterDepth[i];

    // 1. Aperiodic micro-mineral/bedding variation -> modulates HARDNESS ONLY for differential erosion!
    // (Zero periodic sin(z) height waves added to elevation -> completely eliminates slope washboards!)
    const bedVar = bedNoise.sample3D(
      (baseElev / 32.0) + x * 400 * sf,
      y * 12000 * sf,
      z * 12000 * sf,
    );
    const blendedStrata = clamp01(strataLayer[i] * 0.78 + (0.5 + 0.5 * bedVar) * 0.22);
    strataLayer[i] = blendedStrata;

    const hardAmp =
      rock === RockTypeId.Sedimentary || rock === RockTypeId.Limestone
        ? 0.15
        : rock === RockTypeId.Metamorphic
          ? 0.11
          : 0.06;
    const effHard = clamp(baseHard + bedVar * hardAmp, 0.1, 1.0);
    hardness[i] = effHard;

    // 2. Archetype-driven meter-scale micro-relief (never creates contour-parallel ripples)
    const r1 = 1 - Math.abs(ridgeNoise.sample3D(x * fRidge1, y * fRidge1, z * fRidge1));
    const r2 = 1 - Math.abs(ridgeNoise.sample3D(x * fRidge2, y * fRidge2, z * fRidge2));
    const ridged = r1 * r1 * 0.65 + r2 * r2 * 0.35 - 0.48;

    const d1 = detailNoise.sample3D(x * fDetail1, y * fDetail1, z * fDetail1);
    const d2 = detailNoise.sample3D(x * fDetail2, y * fDetail2, z * fDetail2);
    const detail = d1 * 0.70 + d2 * 0.30;

    const shelfT = clamp01((baseElev + 30) / 35);
    const landWeight = shelfT * shelfT * (3 - 2 * shelfT);
    const hardFactor = clamp01((effHard - 0.2) / 0.75);
    const elevBoost = clamp01(Math.max(0, baseElev) / 1600);
    const aridity = smoothstep(500, 180, rain);
    const alpineCold = smoothstep(3.0, -4.0, temp) * smoothstep(1100, 2400, baseElev);

    let landDelta = 0;
    if (landWeight > 0) {
      // Limestone Karst micro-dolines & solution pockets
      if (rock === RockTypeId.Limestone && aridity < 0.7 && baseElev > 10) {
        const k = karstNoise.sample3D(x * fKarst, y * fKarst, z * fKarst);
        const sink = -Math.pow(clamp01((-k - 0.24) / 0.6), 1.6) * 5.2 * (1 - aridity);
        landDelta += sink + detail * 1.4 + ridged * 1.5;
      }
      // Granite / Metamorphic / High Alpine: crisp rocky spurs, fractures & boulder hummocks
      else if (rock === RockTypeId.Granite || rock === RockTypeId.Metamorphic || alpineCold > 0.35) {
        const sharpCrag = Math.pow(r1, 2.2) * 0.7 + Math.pow(r2, 1.9) * 0.3 - 0.35;
        const cragAmp = (1.6 + 5.2 * hardFactor * (0.45 + 0.55 * elevBoost)) * activity;
        landDelta += sharpCrag * cragAmp + detail * 1.35;
      }
      // Arid Sedimentary/Basalt: angular mesa-rim boulders & flat-topped benches (non-periodic!)
      else if (aridity > 0.35) {
        const rawBlock = detailNoise.sample3D(x * fRidge1 * 0.85, y * fRidge1 * 0.85, z * fRidge1 * 0.85);
        const mesaStep = Math.tanh(rawBlock * 2.4) * (1.8 + 2.2 * hardFactor) * aridity;
        landDelta += mesaStep + detail * 0.95 + ridged * 1.2;
      }
      // Humid Soil-Mantled Hills & Valleys: smooth natural hummocks (leaves gully carving to hydraulic erosion!)
      else {
        landDelta += detail * (1.1 + 1.4 * (1 - hardFactor * 0.3)) + ridged * (0.7 + 1.6 * hardFactor);
      }

      // Volcanic lava-flow ropey lobes & scoria mounds
      if (volcanism[i] > 0.35) {
        landDelta += ridged * 3.2 * clamp01((volcanism[i] - 0.35) / 0.55);
      }
    }

    const subseaDelta = detail * 1.2 + ridged * 0.9;
    let delta = subseaDelta * (1 - landWeight) + landDelta * landWeight;

    // Suppress obstructions inside inherited L2 river channels (skip lakes, C2) & protect >0.12m sea-level floor (I3)
    if (inheritedIsLake[i] === 0 && (corridor > 0.02 || inhWater > 0.1) && baseElev > 0) {
      const mask = Math.max(corridor, clamp01(inhWater / 2.0));
      if (delta > 0) {
        delta *= 1 - 0.85 * mask;
      } else if (inletMask[i] === 1) {
        delta *= 0.25;
      }
      const coastTaper = Math.min(1, baseElev / 15);
      delta -= mask * 1.8 * coastTaper;
      if (baseElev > 0.12 && baseElev + delta < 0.12) {
        delta = 0.12 - baseElev;
      }
    }

    bedrockMeters[i] += delta;
    if (sedimentMeters[i] < 0) sedimentMeters[i] = 0;
  }
}
