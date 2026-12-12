import type { SeededRng } from '../math/prng';

export type SimulationLayer =
  | 'geology'
  | 'climate_hydrology'
  | 'biome_surface'
  | 'worldview_extension';

export const BoundaryTypeId = {
  Interior: 0,
  Convergent: 1,
  Divergent: 2,
  Transform: 3,
} as const;
export type BoundaryTypeId = (typeof BoundaryTypeId)[keyof typeof BoundaryTypeId];

export const RockTypeId = {
  Granite: 0,
  Basalt: 1,
  Sedimentary: 2,
  Limestone: 3,
  Metamorphic: 4,
} as const;
export type RockTypeId = (typeof RockTypeId)[keyof typeof RockTypeId];

export const BiomeId = {
  DeepOcean: 0,
  ShallowOcean: 1,
  InlandLake: 2,
  CoastalBeach: 3,
  CoastalCliff: 4,
  TropicalRainforest: 5,
  TemperateForest: 6,
  Taiga: 7,
  Savanna: 8,
  TemperateGrassland: 9,
  Steppe: 10,
  Desert: 11,
  ColdDesert: 12,
  Wetland: 13,
  Tundra: 14,
  AlpineMeadow: 15,
  Glacier: 16,
} as const;
export type BiomeId = (typeof BiomeId)[keyof typeof BiomeId];

export interface GeodesicGrid {
  readonly level: number;
  readonly cellCount: number;
  readonly radiusKm: number;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  readonly lat: Float32Array;
  readonly lon: Float32Array;
  readonly triangles: Uint32Array;
  readonly neighborOffsets: Uint32Array;
  readonly neighborIndices: Uint32Array;
  readonly edgeLengthsKm: Float32Array;
  readonly cellAreasKm2: Float32Array;
  readonly avgEdgeKm: number;
}

export interface RockTypeDefinition {
  readonly id: RockTypeId;
  readonly key: string;
  readonly name: string;
  readonly baseHardness: number;
  readonly reposeAngleDeg: number;
  readonly colorHex: string;
}

export interface BiomeRuleDefinition {
  readonly id: BiomeId;
  readonly key: string;
  readonly name: string;
  readonly colorHex: string;
  readonly category: 'water' | 'coastal' | 'forest' | 'grassland_arid' | 'special_cold';
  readonly minTempC?: number;
  readonly maxTempC?: number;
  readonly minPrecipMmYr?: number;
  readonly maxPrecipMmYr?: number;
  readonly minElevM?: number;
  readonly maxElevM?: number;
  readonly minSoilMoisture?: number;
  readonly minFlowAccum?: number;
  readonly maxSlopeRad?: number;
  readonly minSlopeRad?: number;
  readonly requiresCoastal?: boolean;
  readonly requiresLake?: boolean;
  readonly requiresOcean?: boolean;
}

export interface StageOverride {
  readonly targetStageId: string;
  readonly mode: 'replace' | 'skip' | 'before' | 'after';
  readonly stage?: SimulationStage<PlanetGridState>;
}

export interface SimulationContext {
  readonly grid: GeodesicGrid;
  readonly profile: WorldviewProfile;
  readonly params: PlanetRunParams;
  readonly rng: SeededRng;
}

export interface SimulationStage<TState> {
  readonly id: string;
  readonly layer: SimulationLayer;
  readonly reads: ReadonlyArray<string>;
  readonly writes: ReadonlyArray<string>;
  run(state: TState, ctx: SimulationContext): void;
}

export interface PlanetPhysicsConfig {
  radiusKm: number;
  gravityMs2: number;
  axialTiltDeg: number;
  targetLandRatio: number;
  plateCount: [number, number];
  tectonicActivity: number;
  volcanismRate: number;
  baseSeaLevelTempC: number;
  atmosphereMoisture: number;
  lapseRateCPerKm: number;
}

export interface ErosionConfig {
  epochs: number;
  streamPowerK: number;
  thermalDiffusion: number;
  glacierTempThresholdC: number;
}

export interface WorldviewProfile {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly planetPhysics: PlanetPhysicsConfig;
  readonly lithology: ReadonlyArray<RockTypeDefinition>;
  readonly erosion: ErosionConfig;
  readonly biomes: ReadonlyArray<BiomeRuleDefinition>;
  readonly stageOverrides?: ReadonlyArray<StageOverride>;
  readonly extensionStages?: ReadonlyArray<SimulationStage<PlanetGridState>>;
}

export interface PlateInfo {
  readonly id: number;
  readonly isContinental: boolean;
  readonly seedCell: number;
  readonly seedNormal: [number, number, number];
  readonly eulerPole: [number, number, number];
  readonly angularVelocity: number;
  readonly baseElevationM: number;
}

export interface RiverPolyline {
  readonly cells: Uint32Array;
  readonly maxFlow: number;
}

export interface PlanetDiagnostics {
  readonly landRatio: number;
  readonly lowlandPct: number;
  readonly hillsPct: number;
  readonly mountainsPct: number;
  readonly highMountainsPct: number;
  readonly minElevationM: number;
  readonly maxElevationM: number;
  readonly biomeEntropy: number;
  readonly majorRiverCount: number;
  readonly maxWatershedKm2: number;
  readonly inlandLakeRatio: number;
  readonly warnings: string[];
}

export interface PlanetRunParams {
  readonly seed: string;
  readonly subdivisionLevel: number;
}

export interface PlanetGridState {
  readonly cellCount: number;
  // Layer 1: Geology
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly plateId: Uint8Array;
  readonly boundaryType: Uint8Array;
  readonly upliftRate: Float32Array;
  readonly rockType: Uint8Array;
  readonly hardness: Float32Array;
  readonly volcanism: Float32Array;
  // Layer 2: Climate & Hydrology
  readonly tempC: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  readonly flowAccum: Float32Array;
  readonly waterSurfaceMeters: Float32Array;
  readonly isLake: Uint8Array;
  readonly soilMoisture: Float32Array;
  // Layer 3: Biome & Surface
  readonly slopeRad: Float32Array;
  readonly biomeId: Uint8Array;
  // Auxiliary metadata & Layer 4 extension channels
  plates: PlateInfo[];
  rivers: RiverPolyline[];
  diagnostics: PlanetDiagnostics | null;
  readonly extensions: Record<string, Float32Array | Uint8Array>;
}

export function createEmptyPlanetState(cellCount: number): PlanetGridState {
  return {
    cellCount,
    bedrockMeters: new Float32Array(cellCount),
    sedimentMeters: new Float32Array(cellCount),
    plateId: new Uint8Array(cellCount),
    boundaryType: new Uint8Array(cellCount),
    upliftRate: new Float32Array(cellCount),
    rockType: new Uint8Array(cellCount),
    hardness: new Float32Array(cellCount),
    volcanism: new Float32Array(cellCount),
    tempC: new Float32Array(cellCount),
    precipMmYr: new Float32Array(cellCount),
    windEast: new Float32Array(cellCount),
    windNorth: new Float32Array(cellCount),
    flowAccum: new Float32Array(cellCount),
    waterSurfaceMeters: new Float32Array(cellCount),
    isLake: new Uint8Array(cellCount),
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    plates: [],
    rivers: [],
    diagnostics: null,
    extensions: {},
  };
}
