import { createSphericalNoise } from '../math/sphericalNoise';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';
import type { BasinWorkGrid } from './types';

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
    tempC,
    precipMmYr,
    riverCorridorMask,
    inletMask,
    radiusKm,
  } = work;

  // All 3D noises are strictly keyed to planetSeed on global 3D unit-sphere coordinates
  // so 512x512 (62.5m/px) and 1024x1024 (31.25m/px) generate identical macro strata & landforms.
  const foldNoise = createSphericalNoise(`${planetSeed}:l2-strata-fold`);
  const bedNoise = createSphericalNoise(`${planetSeed}:l2-strata-bed`);
  const warpNoise = createSphericalNoise(`${planetSeed}:l2-warp`);
  const ridgeNoise = createSphericalNoise(`${planetSeed}:l2-ridge`);
  const detailNoise = createSphericalNoise(`${planetSeed}:l2-detail`);
  const karstNoise = createSphericalNoise(`${planetSeed}:l2-karst`);
  const volcNoise = createSphericalNoise(`${planetSeed}:l2-volc`);

  const scaleFactor = Math.max(0.25, radiusKm / 6371);
  const fDip = 140 * scaleFactor;
  const fFold = 420 * scaleFactor;
  const fWarp = 380 * scaleFactor;
  const fRidge1 = 680 * scaleFactor;
  const fRidge2 = 1520 * scaleFactor;
  const fDetail1 = 2700 * scaleFactor;
  const fDetail2 = 5200 * scaleFactor;
  const fKarst1 = 1150 * scaleFactor;
  const fKarst2 = 2400 * scaleFactor;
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
    const rain = precipMmYr[i];
    const temp = tempC[i];
    const corridor = riverCorridorMask[i];

    // 1. Aperiodic 3D tilted & folded geological strata -> modulates HARDNESS for true differential erosion
    // (NEVER adds a periodic sin(z) height wave to elevation, preventing contour-line washboards!)
    const dip = foldNoise.sample3D(x * fDip, y * fDip, z * fDip) * 260;
    const fold = foldNoise.sample3D(x * fFold + 13.7, y * fFold - 9.2, z * fFold + 27.4) * 115;
    const strataElev = baseElev + dip + fold;

    let bedScale = 160;
    let strataHardAmp = 0.10;
    if (rock === RockTypeId.Sedimentary) {
      bedScale = 130;
      strataHardAmp = 0.28;
    } else if (rock === RockTypeId.Limestone) {
      bedScale = 115;
      strataHardAmp = 0.26;
    } else if (rock === RockTypeId.Metamorphic) {
      bedScale = 150;
      strataHardAmp = 0.20;
    } else if (rock === RockTypeId.Basalt) {
      bedScale = 175;
      strataHardAmp = 0.15;
    } else {
      bedScale = 220;
      strataHardAmp = 0.08;
    }

    // Irregular aperiodic bedding sequence (3D noise indexed by folded vertical stratigraphy + slow lateral drift)
    const zBed = strataElev / bedScale;
    const b1 = bedNoise.sample3D(zBed * 1.25, x * 24 * scaleFactor, y * 24 * scaleFactor);
    const b2 = bedNoise.sample3D(zBed * 2.75 + 7.3, z * 24 * scaleFactor, x * 24 * scaleFactor);
    const sLayer = clamp01(0.5 + 0.78 * b1 + 0.42 * b2);
    strataLayer[i] = sLayer;

    const effHard = clamp(baseHard + (sLayer - 0.5) * 2.0 * strataHardAmp, 0.1, 1.0);
    hardness[i] = effHard;

    // 2. 3D domain-warped structural base signals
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

    const shelfT = clamp01((baseElev + 260) / 120);
    const shelfBlend = shelfT * shelfT * (3 - 2 * shelfT);
    const subseaDelta = detail * 20 + ridged * 16;
    let landDelta = 0;

    if (shelfBlend > 0) {
      const aridity = smoothstep(520, 180, rain); // 1 = arid desert/steppe, 0 = humid
      const humidity = 1 - aridity;
      const alpineCold = smoothstep(4.0, -3.5, temp) * smoothstep(1000, 2200, baseElev);

      // Archetype A: Humid Limestone Karst (sinkhole dolines + steep rounded karst mogotes)
      if (rock === RockTypeId.Limestone && humidity > 0.25 && baseElev > 20) {
        const k1 = karstNoise.sample3D(px * fKarst1, py * fKarst1, pz * fKarst1);
        const k2 = karstNoise.sample3D(px * fKarst2 + 5.1, py * fKarst2 - 8.4, pz * fKarst2 + 3.2);
        // Deep concave doline depressions where k1 < -0.25 + domed limestone towers where k1 > 0.25
        const doline = -Math.pow(clamp01((-k1 - 0.18) / 0.65), 1.7) * 145;
        const mogote = Math.pow(clamp01((k1 - 0.15) / 0.7), 1.3) * 110;
        const karstDelta = (doline + mogote + k2 * 24) * humidity;
        const baseHills = (ridged * 35 + detail * 28) * (0.4 + 0.5 * orogenWeight);
        landDelta += karstDelta + baseHills * 0.65;
      }
      // Archetype B: Arid Sedimentary / Basalt Plateaus (flat-topped mesas & buttes — non-periodic!)
      else if (
        aridity > 0.3 &&
        (rock === RockTypeId.Sedimentary || rock === RockTypeId.Limestone || rock === RockTypeId.Basalt)
      ) {
        // Nonlinear plateau shaping: broad flat-topped mesas separated by crisp canyon breaks
        const rawMesa = detailNoise.sample3D(px * fRidge1 * 0.85, py * fRidge1 * 0.85, pz * fRidge1 * 0.85);
        // Sigmoid flat-top shaping: flat mesa top (+1) and flat valley floor (-1), steep rim in between
        const mesaPlate = Math.tanh(rawMesa * 3.1);
        const mesaAmp = (55 + 95 * orogenWeight) * aridity;
        const rimDetail = ridged * (22 + 55 * orogenWeight);
        landDelta += mesaPlate * mesaAmp + rimDetail * (1 - 0.55 * Math.abs(mesaPlate)) + detail * 14;
      }
      // Archetype C: Granite / Metamorphic & Glaciated Alpine Ranges (sharp arêtes, horns & cirques)
      else if (rock === RockTypeId.Granite || rock === RockTypeId.Metamorphic || alpineCold > 0.35) {
        const sharpRidge = Math.pow(r1, 2.3) * 0.72 + Math.pow(r2, 2.0) * 0.28 - 0.34;
        const cragAmp = (48 + 168 * orogenWeight * (0.55 + 0.65 * hardFactor)) * Math.min(1.5, activity);
        landDelta += sharpRidge * cragAmp + detail * (16 + 44 * orogenWeight);

        // Glacial cirque bowls scooped into cold alpine ridges
        if (alpineCold > 0.2) {
          const cRaw = karstNoise.sample3D(px * fKarst1 * 0.75 + 19.2, py * fKarst1 * 0.75, pz * fKarst1 * 0.75 - 11.4);
          const cirque = -Math.pow(clamp01((-cRaw - 0.22) / 0.62), 1.6) * 155 * alpineCold;
          landDelta += cirque;
        }
      }
      // Archetype D: Humid Soil-Mantled Sedimentary/Basalt Hills (smooth convex crests prepared for V-valley erosion)
      else {
        // Broad smooth convex domes (no sharp artificial creases or contour ripples!)
        const smoothHills = detailNoise.sample3D(px * fRidge1 * 0.9, py * fRidge1 * 0.9, pz * fRidge1 * 0.9);
        const convexCrest = 1 - Math.abs(smoothHills) * 0.65;
        const hillAmp = (32 + 95 * orogenWeight) * Math.min(1.4, activity);
        landDelta += (convexCrest - 0.68) * hillAmp + detail * (16 + 34 * orogenWeight) + ridged * (14 + 38 * orogenWeight);
      }

      // Coastal sea cliffs (hard rock) & gentle sandbars/dunes (soft rock) near sea level
      if (baseElev > -120 && baseElev < 110) {
        const coastBell = Math.exp(-(((baseElev + 4) / 58) ** 2));
        if (effHard > 0.58) {
          landDelta += (ridged * 32 + detail * 16) * coastBell;
        } else {
          landDelta += detail * 14 * coastBell;
        }
      }

      // Archetype E: Active Volcanic Cones, Calderas & Lava Ribs
      if (volc > 0.35 && volcRate > 0 && baseElev > -40) {
        const vRaw = 1 - Math.abs(volcNoise.sample3D(x * fVolc, y * fVolc, z * fVolc));
        const vPeak = vRaw * vRaw;
        if (vPeak > 0.62) {
          const coneT = (vPeak - 0.62) / 0.38;
          const vScale = clamp01((volc - 0.35) / 0.6) * Math.min(1.5, volcRate);
          let coneH = Math.pow(coneT, 1.45) * 260 * vScale;
          if (coneT > 0.85) {
            const rimT = (coneT - 0.85) / 0.15;
            coneH -= rimT * rimT * 78 * vScale;
          }
          landDelta += coneH;
        }
      }
    }

    let delta = subseaDelta * (1 - shelfBlend) + landDelta * shelfBlend;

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
