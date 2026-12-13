import { createSphericalNoise } from '../math/sphericalNoise';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';
import type { BasinWorkGrid } from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const TWO_PI = Math.PI * 2;

export function applyBasinStrataAndRelief(
  work: BasinWorkGrid,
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
    upliftRate,
    riverCorridorMask,
    inletMask,
    radiusKm,
  } = work;

  // All 3D noises are strictly keyed to planetSeed on global 3D unit-sphere coordinates
  // so 512x512 (62.5m/px) and 1024x1024 (31.25m/px) generate identical macro strata & landforms.
  const foldNoise = createSphericalNoise(`${planetSeed}:l2-strata-fold`);
  const warpNoise = createSphericalNoise(`${planetSeed}:l2-warp`);
  const ridgeNoise = createSphericalNoise(`${planetSeed}:l2-ridge`);
  const detailNoise = createSphericalNoise(`${planetSeed}:l2-detail`);
  const volcNoise = createSphericalNoise(`${planetSeed}:l2-volc`);

  const scaleFactor = Math.max(0.25, radiusKm / 6371);
  // Wavelengths tuned for 32 km basin (Earth circumference ~40,030 km -> freq ~1250 = 32 km)
  const fDip = 140 * scaleFactor;
  const fFold = 420 * scaleFactor;
  const fWarp = 380 * scaleFactor;
  const fRidge1 = 680 * scaleFactor;
  const fRidge2 = 1520 * scaleFactor;
  const fDetail1 = 2900 * scaleFactor;
  const fDetail2 = 5400 * scaleFactor;
  const fVolc = 780 * scaleFactor;

  const activity = Math.max(0.25, profile.planetPhysics.tectonicActivity);
  const volcRate = Math.max(0, profile.planetPhysics.volcanismRate);

  for (let i = 0; i < cellCount; i++) {
    const x = nx[i];
    const y = ny[i];
    const z = nz[i];
    const baseElev = bedrockMeters[i] + sedimentMeters[i];
    const baseHard = clamp(hardness[i] || 0.5, 0.1, 1.0);
    const uplift = upliftRate[i];
    const volc = volcanism[i];
    const rock = rockType[i];
    const corridor = riverCorridorMask[i];

    // 1. 3D tilted & gently folded geological strata
    const dip = foldNoise.sample3D(x * fDip, y * fDip, z * fDip) * 260;
    const fold = foldNoise.sample3D(x * fFold + 13.7, y * fFold - 9.2, z * fFold + 27.4) * 115;
    const strataElev = baseElev + dip + fold;

    let bedThickness = 130;
    let strataHardAmp = 0.10;
    let strataBenchAmp = 0;

    if (rock === RockTypeId.Sedimentary) {
      bedThickness = 110;
      strataHardAmp = 0.26;
      strataBenchAmp = 24;
    } else if (rock === RockTypeId.Limestone) {
      bedThickness = 95;
      strataHardAmp = 0.25;
      strataBenchAmp = 28;
    } else if (rock === RockTypeId.Metamorphic) {
      bedThickness = 135;
      strataHardAmp = 0.18;
      strataBenchAmp = 14;
    } else if (rock === RockTypeId.Basalt) {
      // Layered flood-basalt traps
      bedThickness = 145;
      strataHardAmp = 0.14;
      strataBenchAmp = 16;
    } else {
      // Granite / OceanicBasalt: massive intrusive bodies with subtle foliation/jointing
      bedThickness = 190;
      strataHardAmp = 0.08;
      strataBenchAmp = 4;
    }

    const phase = (strataElev / bedThickness) * TWO_PI;
    // Asymmetric alternating thick/thin beds: values in [0, 1]
    const rawWave = 0.72 * Math.sin(phase) + 0.28 * Math.sin(phase * 2.0 + 0.9);
    const sLayer = clamp01(0.5 + 0.5 * rawWave);
    strataLayer[i] = sLayer;

    // Effective rock hardness modulated by hard caprock (sLayer -> 1) vs soft shale (sLayer -> 0)
    const effHard = clamp(baseHard + (sLayer - 0.5) * 2.0 * strataHardAmp, 0.1, 1.0);
    hardness[i] = effHard;

    // 2. 3D domain-warped micro-relief (curved ridges, spurs, gullies, coastal bluffs)
    const wx = warpNoise.sample3D(x * fWarp, y * fWarp, z * fWarp) * 0.0011;
    const wy = warpNoise.sample3D(x * fWarp + 17.1, y * fWarp - 8.3, z * fWarp + 29.7) * 0.0011;
    const wz = warpNoise.sample3D(x * fWarp - 11.9, y * fWarp + 21.4, z * fWarp - 15.2) * 0.0011;
    const px = x + wx;
    const py = y + wy;
    const pz = z + wz;

    const r1 = 1 - Math.abs(ridgeNoise.sample3D(px * fRidge1, py * fRidge1, pz * fRidge1));
    const r2 = 1 - Math.abs(ridgeNoise.sample3D(px * fRidge2, py * fRidge2, pz * fRidge2));
    const ridged = r1 * r1 * 0.65 + r2 * r2 * 0.35 - 0.50;

    const d1 = detailNoise.sample3D(px * fDetail1, py * fDetail1, pz * fDetail1);
    const d2 = detailNoise.sample3D(px * fDetail2, py * fDetail2, pz * fDetail2);
    const detail = d1 * 0.66 + d2 * 0.34;

    const elevFactor = clamp01((baseElev - 60) / 1800);
    const upliftFactor = clamp01(Math.max(0, uplift) / 200);
    const hardFactor = clamp01((effHard - 0.2) / 0.75);
    const orogenWeight = clamp01(elevFactor * 0.5 + upliftFactor * 0.35 + hardFactor * 0.25);

    let delta = 0;
    // Smooth blend between terrestrial/shelf relief and subdued abyssal seafloor across [-260, -140]m (Minor #12)
    const shelfT = clamp01((baseElev + 260) / 120);
    const shelfBlend = shelfT * shelfT * (3 - 2 * shelfT);

    const subseaDelta = detail * 22 + ridged * 18;
    let landDelta = 0;

    if (shelfBlend > 0) {
      // Base structural spurs & micro-ridges (proportional to rock hardness and uplift)
      const cragAmp = (34 + 148 * orogenWeight * (0.45 + 0.75 * hardFactor)) * Math.min(1.5, activity);
      const detailAmp = 14 + 50 * orogenWeight;
      landDelta += ridged * cragAmp + detail * detailAmp;

      // Strata benches / cuestas / mesas: hard caprock beds stand proud as crisp ledges on slopes & plateaus
      if (strataBenchAmp > 0 && baseElev > 10) {
        const landFade = clamp01((baseElev - 10) / 80);
        const bench = (sLayer - 0.5) * 2.0 * (strataBenchAmp * 1.35) * (0.65 + 0.45 * orogenWeight);
        landDelta += bench * landFade;
      }

      // Coastal sea cliffs (hard rock) & gentle sandbars/dunes (soft rock) near sea level
      if (baseElev > -120 && baseElev < 110) {
        const coastBell = Math.exp(-(((baseElev + 4) / 58) ** 2));
        if (effHard > 0.58) {
          landDelta += (ridged * 32 + detail * 18) * coastBell;
        } else {
          landDelta += detail * 15 * coastBell;
        }
      }

      // Secondary volcanic cones / lava ridges in active volcanic provinces
      if (volc > 0.35 && volcRate > 0 && baseElev > -40) {
        const vRaw = 1 - Math.abs(volcNoise.sample3D(x * fVolc, y * fVolc, z * fVolc));
        const vPeak = vRaw * vRaw;
        if (vPeak > 0.64) {
          const coneT = (vPeak - 0.64) / 0.36;
          const vScale = clamp01((volc - 0.35) / 0.6) * Math.min(1.5, volcRate);
          let coneH = Math.pow(coneT, 1.5) * 240 * vScale;
          if (coneT > 0.86) {
            const rimT = (coneT - 0.86) / 0.14;
            coneH -= rimT * rimT * 68 * vScale;
          }
          landDelta += coneH;
        }
      }
    }

    delta = subseaDelta * (1 - shelfBlend) + landDelta * shelfBlend;

    // L1 major river corridor guidance: keep inherited river channel unobstructed & gently incised
    if (corridor > 0.01 && baseElev > 0) {
      if (delta > 0) {
        delta *= 1 - 0.82 * corridor;
      } else if (inletMask[i] === 1) {
        delta *= 0.25;
      }
      const coastTaper = Math.min(1, baseElev / 120);
      const valleyIncision = corridor * (22 + 48 * orogenWeight) * coastTaper;
      delta -= valleyIncision;
    }

    bedrockMeters[i] += delta;
    if (sedimentMeters[i] < 0) sedimentMeters[i] = 0;
  }
}
