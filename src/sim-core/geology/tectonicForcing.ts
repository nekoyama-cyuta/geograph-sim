import { createSphericalNoise } from '../math/sphericalNoise';
import { RockTypeId, type WorldviewProfile } from '../worldview/types';

export interface StrataHardnessSample {
  readonly hardness: number;
  readonly strataLayer: number;
}

export interface TectonicForcingSampler {
  sampleUpliftMPerMyr(
    nx: number,
    ny: number,
    nz: number,
    baseL0Uplift: number,
    baseElevM: number,
  ): number;
  sampleStrataHardness(
    nx: number,
    ny: number,
    nz: number,
    elevM: number,
    rockType: number,
    baseHardness: number,
  ): StrataHardnessSample;
  sampleVolcanicGrowthMPerMyr(
    nx: number,
    ny: number,
    nz: number,
    volcanism: number,
    baseElevM: number,
  ): number;
  sampleInitialMicroSeedM(
    nx: number,
    ny: number,
    nz: number,
    baseElevM: number,
  ): number;
}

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

/**
 * Shared continuous global-sphere tectonic & 3D stratigraphic forcing evaluated identically
 * by both L1 (512 km parent) and L2 (32 km nested child) so mountain-front faults,
 * subsiding alluvial basins, and resistant rock ribs align seamlessly across nested scales.
 */
export function createTectonicForcingSampler(
  planetSeed: string,
  radiusKm: number,
  profile: WorldviewProfile,
): TectonicForcingSampler {
  const faultWarp = createSphericalNoise(`${planetSeed}:p3-fault-warp`);
  const faultBlock = createSphericalNoise(`${planetSeed}:p3-fault-block`);
  const foldNoise = createSphericalNoise(`${planetSeed}:p3-strata-fold`);
  const bedNoise = createSphericalNoise(`${planetSeed}:p3-strata-bed`);
  const plutonNoise = createSphericalNoise(`${planetSeed}:p3-pluton`);
  const volcNoise = createSphericalNoise(`${planetSeed}:p3-volc-growth`);
  const seedNoise = createSphericalNoise(`${planetSeed}:p3-micro-seed`);

  const sf = Math.max(0.25, radiusKm / 6371);
  // Tectonic fault wavelengths: ~38 km primary blocks + ~14 km secondary thrust splays
  const fWarp = 95 * sf;
  const fBlock1 = 165 * sf;
  const fBlock2 = 430 * sf;
  const fDip = 140 * sf;
  const fFold = 420 * sf;
  const fPluton = 520 * sf;
  const fVolc = 220 * sf;
  const fSeed1 = 760 * sf;
  const fSeed2 = 1950 * sf;

  const activity = clamp(profile.planetPhysics.tectonicActivity, 0.25, 1.6);
  const volcRate = Math.max(0, Math.min(1.6, profile.planetPhysics.volcanismRate));

  return {
    sampleUpliftMPerMyr(nx, ny, nz, baseL0Uplift, baseElevM) {
      // Strongly damp subaerial mountain uplift in deep oceans so seafloor stays below sea level
      const landWeight = smoothstep(-320, 40, baseElevM);
      if (landWeight <= 1e-4) {
        return clamp(baseL0Uplift * 0.08, -30, 30);
      }

      // Domain-warped fault coordinates create curved thrust arcs & fault-bounded alluvial grabens
      const wx = faultWarp.sample3D(nx * fWarp, ny * fWarp, nz * fWarp) * 0.0042;
      const wy = faultWarp.sample3D(nx * fWarp + 17.3, ny * fWarp - 8.1, nz * fWarp + 23.7) * 0.0042;
      const wz = faultWarp.sample3D(nx * fWarp - 11.9, ny * fWarp + 19.4, nz * fWarp - 14.2) * 0.0042;
      const px = nx + wx;
      const py = ny + wy;
      const pz = nz + wz;

      // Primary horst/graben block signal passed through sharp fault-scarp tanh step (-1 basin .. +1 massif)
      const b1 = faultBlock.sample3D(px * fBlock1, py * fBlock1, pz * fBlock1);
      const b2 = faultBlock.sample3D(px * fBlock2 + 9.4, py * fBlock2 - 13.2, pz * fBlock2 + 5.7);
      const faultSharp = Math.tanh((b1 * 0.72 + b2 * 0.28) * 2.55); // [-1, +1] with crisp range-front transitions

      // Regional tectonic vigor from L0 plate stress + planetary activity
      const l0Boost = clamp01(Math.max(0, baseL0Uplift) / 220);
      const elevBoost = clamp01(Math.max(0, baseElevM) / 1400);
      const orogenVigor = (0.48 + 0.52 * Math.max(l0Boost, elevBoost * 0.75)) * activity;

      // Asymmetric horst/graben partitioning:
      // - Horst (faultSharp > 0): strong mountain uplift (+240 .. +860 m/Myr) -> dissected ranges & rock ridges
      // - Graben (faultSharp <= 0): gentle subsidence/calm (-85 .. +20 m/Myr) -> flat sediment-filled alluvial plains!
      let uBlock: number;
      if (faultSharp > 0) {
        // Secondary sub-range ridges inside the uplifted block
        const ridgeMod = 0.72 + 0.42 * (0.5 + 0.5 * b2);
        uBlock = Math.pow(faultSharp, 1.15) * (420 + 440 * orogenVigor) * ridgeMod;
      } else {
        const sub = -faultSharp;
        uBlock = -Math.pow(sub, 1.25) * (45 + 65 * orogenVigor) + baseL0Uplift * 0.08;
      }

      const regionalDrift = clamp(baseL0Uplift * 0.22, -40, 120);
      return (uBlock + regionalDrift) * landWeight;
    },

    sampleStrataHardness(nx, ny, nz, elevM, rockType, baseHardness) {
      const dip = foldNoise.sample3D(nx * fDip, ny * fDip, nz * fDip) * 260;
      const fold = foldNoise.sample3D(nx * fFold + 13.7, ny * fFold - 9.2, nz * fFold + 27.4) * 115;
      const strataElev = elevM + dip + fold;

      let bedScale = 160;
      let strataHardAmp = 0.14;
      if (rockType === RockTypeId.Sedimentary) {
        bedScale = 135;
        strataHardAmp = 0.30;
      } else if (rockType === RockTypeId.Limestone) {
        bedScale = 120;
        strataHardAmp = 0.28;
      } else if (rockType === RockTypeId.Metamorphic) {
        bedScale = 150;
        strataHardAmp = 0.24;
      } else if (rockType === RockTypeId.Basalt) {
        bedScale = 175;
        strataHardAmp = 0.18;
      } else {
        bedScale = 220;
        strataHardAmp = 0.12;
      }

      // Aperiodic 3D stratigraphic sequence (zero sin(z) contour washboard!)
      const zBed = strataElev / bedScale;
      const b1 = bedNoise.sample3D(zBed * 1.25, nx * 24 * sf, ny * 24 * sf);
      const b2 = bedNoise.sample3D(zBed * 2.75 + 7.3, nz * 24 * sf, nx * 24 * sf);
      const strataLayer = clamp01(0.5 + 0.78 * b1 + 0.42 * b2);

      // Localized hard pluton / quartzite dike intrusions that emerge as craggy rock outcrops during erosion
      const pRaw = plutonNoise.sample3D(nx * fPluton, ny * fPluton, nz * fPluton);
      const plutonHardBoost = pRaw > 0.34 ? smoothstep(0.34, 0.72, pRaw) * 0.28 : 0;

      const baseH = clamp(baseHardness || 0.5, 0.1, 1.0);
      const hardness = clamp(baseH + (strataLayer - 0.5) * 2.0 * strataHardAmp + plutonHardBoost, 0.1, 1.0);
      return { hardness, strataLayer };
    },

    sampleVolcanicGrowthMPerMyr(nx, ny, nz, volcanism, baseElevM) {
      if (volcanism <= 0.35 || volcRate <= 0 || baseElevM < -80) return 0;
      const vRaw = 1 - Math.abs(volcNoise.sample3D(nx * fVolc, ny * fVolc, nz * fVolc));
      const vPeak = vRaw * vRaw;
      if (vPeak <= 0.62) return 0;
      const coneT = (vPeak - 0.62) / 0.38;
      const vScale = clamp01((volcanism - 0.35) / 0.6) * volcRate;
      let rate = Math.pow(coneT, 1.45) * 240 * vScale;
      if (coneT > 0.86) {
        const calT = (coneT - 0.86) / 0.14;
        rate -= calT * calT * 75 * vScale;
      }
      return rate;
    },

    sampleInitialMicroSeedM(nx, ny, nz, baseElevM) {
      // Gentle symmetry-breaking seed (+/- 14m) so drainage organizes cleanly at t=0 without fake noise mountains
      const s1 = seedNoise.sample3D(nx * fSeed1, ny * fSeed1, nz * fSeed1);
      const s2 = seedNoise.sample3D(nx * fSeed2 + 4.3, ny * fSeed2 - 6.1, nz * fSeed2 + 8.9);
      const landW = smoothstep(-250, 20, baseElevM);
      return (s1 * 0.72 + s2 * 0.28) * (4 + 12 * landW);
    },
  };
}
