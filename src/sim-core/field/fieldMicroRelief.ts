import { createSphericalNoise } from '../math/sphericalNoise';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';
import type { FieldWorkGrid } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const TWO_PI = Math.PI * 2;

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
    riverCorridorMask,
    inheritedWaterDepth,
    inletMask,
    radiusKm,
  } = work;

  // Global 3D unit-sphere noises keyed to planetSeed -> 512x512 (2m) & 1024x1024 (1m) share exact micro-landforms
  const microFold = createSphericalNoise(`${planetSeed}:l3-micro-fold`);
  const ridgeNoise = createSphericalNoise(`${planetSeed}:l3-micro-ridge`);
  const detailNoise = createSphericalNoise(`${planetSeed}:l3-micro-detail`);

  const sf = Math.max(0.25, radiusKm / 6371);
  // Wavelengths tuned for 1 km field (Earth circumference ~40,030 km -> freq 40,000 ~ 1 km)
  const fFold = 18000 * sf;
  const fRidge1 = 26000 * sf;
  const fRidge2 = 64000 * sf;
  const fDetail1 = 115000 * sf;
  const fDetail2 = 240000 * sf;

  const activity = Math.max(0.3, Math.min(1.5, profile.planetPhysics.tectonicActivity));

  for (let i = 0; i < cellCount; i++) {
    const x = nx[i];
    const y = ny[i];
    const z = nz[i];
    const baseElev = bedrockMeters[i] + sedimentMeters[i];
    const baseHard = clamp(hardness[i] || 0.5, 0.1, 1.0);
    const rock = rockType[i];
    const corridor = riverCorridorMask[i];
    const inhWater = inheritedWaterDepth[i];

    // 1. Nested micro-bedding strata (6m..18m beds layered inside L2 macro strata)
    const foldOff = microFold.sample3D(x * fFold, y * fFold, z * fFold) * 14.0;
    const microBedThick =
      rock === RockTypeId.Limestone
        ? 7.5
        : rock === RockTypeId.Sedimentary
          ? 9.0
          : rock === RockTypeId.Metamorphic
            ? 12.0
            : rock === RockTypeId.Basalt
              ? 11.0
              : 18.0;

    const microPhase = ((baseElev + foldOff) / microBedThick) * TWO_PI;
    const microWave = 0.5 + 0.5 * (0.74 * Math.sin(microPhase) + 0.26 * Math.sin(microPhase * 2.0 + 0.7));
    // Blend 65% L2 macro strata + 35% L3 fine bedding planes so cliff faces show crisp meter-scale bands
    const blendedStrata = clamp01(strataLayer[i] * 0.65 + microWave * 0.35);
    strataLayer[i] = blendedStrata;

    const hardAmp =
      rock === RockTypeId.Sedimentary || rock === RockTypeId.Limestone
        ? 0.16
        : rock === RockTypeId.Metamorphic
          ? 0.12
          : 0.06;
    const effHard = clamp(baseHard + (microWave - 0.5) * 2.0 * hardAmp, 0.1, 1.0);
    hardness[i] = effHard;

    // 2. Meter-scale structural micro-relief (rock ledges, crevices, talus hummocks, riverbank undulations)
    const r1 = 1 - Math.abs(ridgeNoise.sample3D(x * fRidge1, y * fRidge1, z * fRidge1));
    const r2 = 1 - Math.abs(ridgeNoise.sample3D(x * fRidge2, y * fRidge2, z * fRidge2));
    const ridged = r1 * r1 * 0.65 + r2 * r2 * 0.35 - 0.48;

    const d1 = detailNoise.sample3D(x * fDetail1, y * fDetail1, z * fDetail1);
    const d2 = detailNoise.sample3D(x * fDetail2, y * fDetail2, z * fDetail2);
    const detail = d1 * 0.68 + d2 * 0.32;

    const shelfT = clamp01((baseElev + 30) / 35);
    const landWeight = shelfT * shelfT * (3 - 2 * shelfT);
    const hardFactor = clamp01((effHard - 0.2) / 0.75);
    const elevBoost = clamp01(Math.max(0, baseElev) / 1400);

    let landDelta = 0;
    if (landWeight > 0) {
      // Crags, outcrops & rolling hummocks (~1m..6m amplitude: dramatic at 1.7m eye height while keeping L2 correlation > 0.85)
      const cragAmp = (1.3 + 4.8 * hardFactor * (0.4 + 0.6 * elevBoost)) * activity;
      const soilAmp = 0.65 + 1.6 * (1 - hardFactor * 0.4);
      landDelta += ridged * cragAmp + detail * soilAmp;

      // Crisp micro-strata ledges on sedimentary/limestone/basalt hillsides
      if (rock === RockTypeId.Sedimentary || rock === RockTypeId.Limestone || rock === RockTypeId.Basalt) {
        const ledgeAmp = rock === RockTypeId.Limestone ? 1.9 : 1.5;
        landDelta += (microWave - 0.5) * 2.0 * ledgeAmp * clamp01((baseElev - 2) / 25);
      }

      // Volcanic lava-flow ropey ridges / scoria mounds
      if (volcanism[i] > 0.35) {
        landDelta += ridged * 3.0 * clamp01((volcanism[i] - 0.35) / 0.55);
      }
    }

    const subseaDelta = detail * 1.4 + ridged * 1.1;
    let delta = subseaDelta * (1 - landWeight) + landDelta * landWeight;

    // Suppress obstructions inside inherited L2 river channels (skip lakes, C2) & protect >0.12m sea-level floor (I3)
    if (work.inheritedIsLake[i] === 0 && (corridor > 0.02 || inhWater > 0.1) && baseElev > 0) {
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
