import {
  collectHistoryTransferables,
  type RegionTimeHistory,
} from '../geology/nestingLbc';

export interface BasinEpochPreviewFrame {
  readonly timeMyr: number;
  readonly previewSize: number;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly waterDepthMeters: Float32Array;
  readonly cumulativeErosionMeters: Float32Array;
}

export interface BasinTimeHistory {
  readonly previewSize: number;
  readonly frames: BasinEpochPreviewFrame[];
}

export interface BasinEvolutionCheckpoint {
  readonly paddedSize: number;
  readonly haloCells: number;
  readonly timeMyr: number;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly cumulativeUpliftMeters: Float32Array;
  readonly cumulativeErosionMeters: Float32Array;
  readonly parentTimeHistory?: RegionTimeHistory;
}

export const WaterBodyKind = {
  None: 0,
  Ocean: 1,
  Lake: 2,
  River: 3,
  Waterfall: 4,
} as const;
export type WaterBodyKind = (typeof WaterBodyKind)[keyof typeof WaterBodyKind];

export const WATER_BODY_NAMES: Record<number, string> = {
  [WaterBodyKind.None]: '陸地（乾燥）',
  [WaterBodyKind.Ocean]: '海（海面 0.0 m）',
  [WaterBodyKind.Lake]: '内陸湖',
  [WaterBodyKind.River]: '河川・渓流',
  [WaterBodyKind.Waterfall]: '滝・急瀑',
};

export const SurfaceCoverId = {
  Bedrock: 0,
  Talus: 1,
  GravelSand: 2,
  AlluvialSoil: 3,
  GrassSteppe: 4,
  ForestFloor: 5,
  SnowIce: 6,
  Water: 7,
} as const;
export type SurfaceCoverId = (typeof SurfaceCoverId)[keyof typeof SurfaceCoverId];

export const SURFACE_COVER_NAMES: Record<number, string> = {
  [SurfaceCoverId.Bedrock]: '岩盤露出',
  [SurfaceCoverId.Talus]: '崖錐（タラス）',
  [SurfaceCoverId.GravelSand]: '砂礫・河原・砂浜',
  [SurfaceCoverId.AlluvialSoil]: '沖積土・湿原',
  [SurfaceCoverId.GrassSteppe]: '草地・ステップ',
  [SurfaceCoverId.ForestFloor]: '森林地表',
  [SurfaceCoverId.SnowIce]: '雪氷・万年雪',
  [SurfaceCoverId.Water]: '水面（海・湖・河川）',
};

export interface BasinRequest {
  readonly centerCol: number;
  readonly centerRow: number;
  readonly spanKm: number; // Default: 32
  readonly resolution: number; // 512 (62.5m/px) or 1024 (31.25m/px)
  readonly haloCells: number; // Default: 64
  readonly seed: string; // Parent planet seed
}

export interface BasinDiagnostics {
  readonly landRatio: number;
  readonly minElevationM: number;
  readonly maxElevationM: number;
  readonly meanElevationM: number;
  readonly reliefStdM: number;
  readonly meanSlopeDeg: number;
  readonly riverCellRatio: number;
  readonly maxWaterDepthM: number;
  readonly inlandLakeRatio: number;
  readonly biomeEntropy: number;
  readonly l1Correlation: number;
  readonly warnings: string[];
}

export interface BasinGridState {
  readonly width: number;
  readonly height: number;
  readonly cellCount: number;
  readonly spanKm: number;
  readonly cellSizeKm: number;
  readonly centerCol: number;
  readonly centerRow: number;
  readonly centerLat: number;
  readonly centerLon: number;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly rockType: Uint8Array;
  readonly hardness: Float32Array;
  readonly strataLayer: Float32Array;
  readonly volcanism: Float32Array;
  readonly upliftRate: Float32Array;
  readonly tempC: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  readonly flowAccum: Float32Array;
  readonly waterSurfaceMeters: Float32Array;
  readonly waterDepthMeters: Float32Array;
  readonly isLake: Uint8Array;
  readonly flowDirX: Float32Array;
  readonly flowDirZ: Float32Array;
  readonly waterfallDropMeters: Float32Array;
  readonly soilMoisture: Float32Array;
  readonly slopeRad: Float32Array;
  readonly solarAspect: Float32Array;
  readonly biomeId: Uint8Array;
  readonly surfaceCover: Uint8Array;
  readonly splatWeights: Uint8Array; // 8 * cellCount, normalized 0..255 summing to 255 per cell
  readonly cumulativeUpliftMeters: Float32Array;
  readonly cumulativeErosionMeters: Float32Array;
  timeMyr: number;
  timeHistory?: BasinTimeHistory;
  checkpoint?: BasinEvolutionCheckpoint;
  diagnostics: BasinDiagnostics | null;
}

export interface BasinWorkGrid {
  readonly resolution: number;
  readonly haloCells: number;
  readonly paddedSize: number;
  readonly cellCount: number;
  readonly spanKm: number;
  readonly cellSizeKm: number;
  readonly radiusKm: number;
  readonly seed: string;
  readonly centerCol: number;
  readonly centerRow: number;
  readonly centerLat: number;
  readonly centerLon: number;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  readonly baselineL1Elev: Float32Array;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly rockType: Uint8Array;
  readonly hardness: Float32Array;
  readonly strataLayer: Float32Array;
  readonly volcanism: Float32Array;
  readonly upliftRate: Float32Array;
  readonly tempC: Float32Array;
  readonly baselineL1TempC: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly baselineL1Precip: Float32Array;
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  readonly boundaryInflow: Float32Array;
  readonly inletMask: Uint8Array;
  readonly riverCorridorMask: Float32Array;
  readonly flowAccum: Float32Array;
  readonly waterSurfaceMeters: Float32Array;
  readonly waterDepthMeters: Float32Array;
  readonly isLake: Uint8Array;
  readonly flowDirX: Float32Array;
  readonly flowDirZ: Float32Array;
  readonly waterfallDropMeters: Float32Array;
  readonly soilMoisture: Float32Array;
  readonly slopeRad: Float32Array;
  readonly solarAspect: Float32Array;
  readonly biomeId: Uint8Array;
  readonly surfaceCover: Uint8Array;
  readonly splatWeights: Uint8Array;
}

export function createEmptyBasinState(
  req: BasinRequest,
  centerLat: number,
  centerLon: number,
): BasinGridState {
  const width = req.resolution;
  const height = req.resolution;
  const cellCount = width * height;
  const cellSizeKm = req.spanKm / width;
  return {
    width,
    height,
    cellCount,
    spanKm: req.spanKm,
    cellSizeKm,
    centerCol: req.centerCol,
    centerRow: req.centerRow,
    centerLat,
    centerLon,
    bedrockMeters: new Float32Array(cellCount),
    sedimentMeters: new Float32Array(cellCount),
    rockType: new Uint8Array(cellCount),
    hardness: new Float32Array(cellCount),
    strataLayer: new Float32Array(cellCount),
    volcanism: new Float32Array(cellCount),
    upliftRate: new Float32Array(cellCount),
    tempC: new Float32Array(cellCount),
    precipMmYr: new Float32Array(cellCount),
    windEast: new Float32Array(cellCount),
    windNorth: new Float32Array(cellCount),
    flowAccum: new Float32Array(cellCount),
    waterSurfaceMeters: new Float32Array(cellCount),
    waterDepthMeters: new Float32Array(cellCount),
    isLake: new Uint8Array(cellCount),
    flowDirX: new Float32Array(cellCount),
    flowDirZ: new Float32Array(cellCount),
    waterfallDropMeters: new Float32Array(cellCount),
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    solarAspect: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    surfaceCover: new Uint8Array(cellCount),
    splatWeights: new Uint8Array(cellCount * 8),
    cumulativeUpliftMeters: new Float32Array(cellCount),
    cumulativeErosionMeters: new Float32Array(cellCount),
    timeMyr: 0,
    diagnostics: null,
  };
}

export function collectBasinTransferableBuffers(state: BasinGridState): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const add = (arr: ArrayBufferView): void => {
    if (arr.buffer instanceof ArrayBuffer) seen.add(arr.buffer);
  };
  add(state.bedrockMeters);
  add(state.sedimentMeters);
  add(state.rockType);
  add(state.hardness);
  add(state.strataLayer);
  add(state.volcanism);
  add(state.upliftRate);
  add(state.tempC);
  add(state.precipMmYr);
  add(state.windEast);
  add(state.windNorth);
  add(state.flowAccum);
  add(state.waterSurfaceMeters);
  add(state.waterDepthMeters);
  add(state.isLake);
  add(state.flowDirX);
  add(state.flowDirZ);
  add(state.waterfallDropMeters);
  add(state.soilMoisture);
  add(state.slopeRad);
  add(state.solarAspect);
  add(state.biomeId);
  add(state.surfaceCover);
  add(state.splatWeights);
  add(state.cumulativeUpliftMeters);
  add(state.cumulativeErosionMeters);
  if (state.timeHistory) {
    for (const f of state.timeHistory.frames) {
      add(f.bedrockMeters);
      add(f.sedimentMeters);
      add(f.waterDepthMeters);
      add(f.cumulativeErosionMeters);
    }
  }
  if (state.checkpoint) {
    add(state.checkpoint.bedrockMeters);
    add(state.checkpoint.sedimentMeters);
    add(state.checkpoint.cumulativeUpliftMeters);
    add(state.checkpoint.cumulativeErosionMeters);
    collectHistoryTransferables(state.checkpoint.parentTimeHistory, seen);
  }
  return Array.from(seen);
}
