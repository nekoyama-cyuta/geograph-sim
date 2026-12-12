import { createSphericalNoise } from '../math/sphericalNoise';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';
import type { RegionWorkGrid } from './types';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function applyRegionStructuralRelief(
  work: RegionWorkGrid,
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
    volcanism,
    upliftRate,
    riverCorridorMask,
    radiusKm,
  } = work;

  // All noises are keyed strictly to planetSeed and sampled on global 3D unit-sphere coordinates
  // so 512x512 and 1024x1024 reproduce the same macro ridges, valleys, and volcanoes.
  const warpNoise = createSphericalNoise(`${planetSeed}:l1-warp`);
  const ridgeNoise = createSphericalNoise(`${planetSeed}:l1-ridge`);
  const detailNoise = createSphericalNoise(`${planetSeed}:l1-detail`);
  const volcNoise = createSphericalNoise(`${planetSeed}:l1-volcano`);

  const scaleFactor = Math.max(0.25, radiusKm / 6371);
  const fWarp = 58 * scaleFactor;
  const fRidge1 = 92 * scaleFactor;
  const fRidge2 = 215 * scaleFactor;
  const fDetail1 = 440 * scaleFactor;
  const fDetail2 = 960 * scaleFactor;
  const fVolc = 135 * scaleFactor;

  const activity = Math.max(0.25, profile.planetPhysics.tectonicActivity);
  const volcRate = Math.max(0, profile.planetPhysics.volcanismRate);

  for (let i = 0; i < cellCount; i++) {
    const x = nx[i];
    const y = ny[i];
    const z = nz[i];
    const baseElev = bedrockMeters[i] + sedimentMeters[i];
    const hard = clamp01(hardness[i] || 0.5);
    const uplift = upliftRate[i];
    const volc = volcanism[i];
    const rock = rockType[i];
    const corridor = riverCorridorMask[i];

    // Lightweight 3D domain warp for curved fold belts & tectonic ridges
    const wx = warpNoise.sample3D(x * fWarp, y * fWarp, z * fWarp) * 0.0085;
    const wy = warpNoise.sample3D(x * fWarp + 19.3, y * fWarp - 7.1, z * fWarp + 31.7) * 0.0085;
    const wz = warpNoise.sample3D(x * fWarp - 13.7, y * fWarp + 23.9, z * fWarp - 11.3) * 0.0085;
    const px = x + wx;
    const py = y + wy;
    const pz = z + wz;

    // Multi-frequency ridged + smooth spherical signals (zero-centered around ~0)
    const r1 = 1 - Math.abs(ridgeNoise.sample3D(px * fRidge1, py * fRidge1, pz * fRidge1));
    const r2 = 1 - Math.abs(ridgeNoise.sample3D(px * fRidge2, py * fRidge2, pz * fRidge2));
    const ridged = r1 * r1 * 0.68 + r2 * r2 * 0.32 - 0.52; // roughly [-0.52, +0.48]

    const d1 = detailNoise.sample3D(px * fDetail1, py * fDetail1, pz * fDetail1);
    const d2 = detailNoise.sample3D(px * fDetail2, py * fDetail2, pz * fDetail2);
    const smoothDetail = d1 * 0.68 + d2 * 0.32;

    // 1. Orogenic / mountain range tectonic relief (strongest on hard uplifted ranges)
    const elevFactor = clamp01((baseElev - 120) / 2200);
    const upliftFactor = clamp01(Math.max(0, uplift) / 200);
    const hardFactor = clamp01((hard - 0.25) / 0.7);
    const orogenWeight = clamp01(elevFactor * 0.55 + upliftFactor * 0.45 + hardFactor * 0.25);

    let delta = 0;

    if (baseElev > -450) {
      // Alpine fold ridges and spurs
      const alpineAmp = (110 + 590 * orogenWeight * (0.55 + 0.65 * hardFactor)) * Math.min(1.6, activity);
      delta += ridged * alpineAmp + smoothDetail * (45 + 165 * orogenWeight);

      // Sedimentary / limestone gentle terraces & karst hills in lowlands
      if (
        baseElev > 20 &&
        baseElev < 900 &&
        (rock === RockTypeId.Sedimentary || rock === RockTypeId.Limestone)
      ) {
        const plainMask = clamp01(1 - (baseElev - 20) / 880);
        const rawTerrace = smoothDetail * 85;
        // Subtle step-terrace shaping for sedimentary strata & limestone karst
        const stepSize = rock === RockTypeId.Limestone ? 42 : 55;
        const terraced = Math.round(rawTerrace / stepSize) * stepSize * 0.35 + rawTerrace * 0.65;
        delta = delta * (1 - 0.55 * plainMask) + terraced * plainMask;
      }

      // Coastal ria / peninsula / archipelago indentation near sea level
      if (baseElev > -380 && baseElev < 260) {
        const coastBell = Math.exp(-(((baseElev + 20) / 170) ** 2));
        delta += (smoothDetail * 135 + ridged * 75) * coastBell;
      }

      // Volcanic stratocones and calderas in active volcanic arcs & hotspots
      if (volc > 0.32 && volcRate > 0) {
        const vRaw = 1 - Math.abs(volcNoise.sample3D(x * fVolc, y * fVolc, z * fVolc));
        const vPeaks = vRaw * vRaw;
        if (vPeaks > 0.58) {
          const coneT = (vPeaks - 0.58) / 0.42; // 0..1
          const volcScale = clamp01((volc - 0.32) / 0.65) * Math.min(1.6, volcRate);
          // Sharp stratovolcano cone with summit caldera bowl when coneT > 0.88
          let coneHeight = Math.pow(coneT, 1.45) * 980 * volcScale;
          if (coneT > 0.88) {
            const calderaT = (coneT - 0.88) / 0.12;
            coneHeight -= calderaT * calderaT * 260 * volcScale;
          }
          delta += coneHeight;
        }
      }
    } else {
      // Deep seafloor abyssal hills & fracture zones (subdued amplitude)
      delta += smoothDetail * 110 + ridged * 80;
    }

    // Gentle L0 river valley guidance: suppress positive ridge spikes across L0 major river axis
    // and carve a soft broad valley trough (tapered near sea level to preserve coastal river mouths).
    if (corridor > 0.01 && baseElev > 0) {
      if (delta > 0) {
        delta *= 1 - 0.85 * corridor;
      } else if (work.inletMask[i] === 1) {
        delta *= 0.2;
      }
      const coastTaper = Math.min(1, baseElev / 220);
      const valleyDepth = corridor * (110 + 180 * orogenWeight) * coastTaper;
      delta -= valleyDepth;
    }

    // Apply relief to bedrock (preserving non-negative sediment)
    bedrockMeters[i] += delta;
    if (sedimentMeters[i] < 0) sedimentMeters[i] = 0;
  }
}
