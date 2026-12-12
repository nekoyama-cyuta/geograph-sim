import { createSphericalNoise } from '../../math/sphericalNoise';
import {
  BoundaryTypeId,
  RockTypeId,
  type PlanetGridState,
  type SimulationStage,
} from '../../worldview/types';

export const lithologyStage: SimulationStage<PlanetGridState> = {
  id: 'geology.lithology',
  layer: 'geology',
  reads: ['plateId', 'boundaryType', 'bedrockMeters', 'upliftRate', 'volcanism'],
  writes: ['rockType', 'hardness'],
  run(state, ctx) {
    const { grid, profile, rng } = ctx;
    const { cellCount, nx, ny, nz } = grid;
    const noise = createSphericalNoise(`${rng.seedKey}:lithology`);

    const hardnessByRock = new Float32Array(8).fill(0.5);
    for (const def of profile.lithology) {
      hardnessByRock[def.id] = def.baseHardness;
    }

    for (let i = 0; i < cellCount; i++) {
      const plate = state.plates[state.plateId[i]];
      const isCont = plate ? plate.isContinental : state.bedrockMeters[i] > -500;
      const elev = state.bedrockMeters[i];
      const volc = state.volcanism[i];
      const uplift = state.upliftRate[i];
      const bType = state.boundaryType[i];
      const n = noise.fbm(nx[i], ny[i], nz[i], 3, 4.8, 0.5, 2.0);

      let rock: RockTypeId;
      let hardness: number;

      if (volc >= 0.34) {
        // Volcanic arc, hotspot shield, or flood basalt
        rock = RockTypeId.Basalt;
        const base = hardnessByRock[rock] || 0.72;
        hardness = base + n * 0.08;
      } else if (!isCont) {
        // Oceanic crust is predominantly basaltic; shallow shelves accumulate limestone/sediment
        if (elev > -350 && n > 0.05) {
          rock = RockTypeId.Limestone;
          const base = hardnessByRock[rock] || 0.45;
          hardness = base + n * 0.08;
        } else {
          rock = RockTypeId.Basalt;
          const base = hardnessByRock[rock] || 0.72;
          hardness = base + n * 0.08;
        }
      } else if (
        elev > 1650 ||
        uplift > 95 ||
        (bType === BoundaryTypeId.Convergent && elev > 900)
      ) {
        // Orogenic mountain cores expose hard metamorphic rock and granitic batholiths
        rock = elev > 2600 || uplift > 165 ? RockTypeId.Metamorphic : RockTypeId.Granite;
        const base = hardnessByRock[rock] || (rock === RockTypeId.Metamorphic ? 0.9 : 0.85);
        hardness = base + n * 0.06;
      } else if (elev > 550 && n > 0.12) {
        // Exposed continental craton / ancient granite shield
        rock = RockTypeId.Granite;
        const base = hardnessByRock[rock] || 0.85;
        hardness = base - 0.04 + n * 0.07;
      } else if (elev > -250 && elev < 320 && n > 0.08) {
        // Former shallow marine carbonate / karst shelves
        rock = RockTypeId.Limestone;
        const base = hardnessByRock[rock] || 0.45;
        hardness = base + n * 0.08;
      } else {
        // Continental basins and lowland sedimentary cover
        rock = RockTypeId.Sedimentary;
        const base = hardnessByRock[rock] || 0.35;
        hardness = base + n * 0.1;
      }

      state.rockType[i] = rock;
      state.hardness[i] = Math.max(0.1, Math.min(1.0, hardness));
    }
  },
};
