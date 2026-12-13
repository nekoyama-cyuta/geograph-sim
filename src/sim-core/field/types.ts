export const WalkabilityClass = {
  Walkable: 0,
  SteepClimb: 1,
  CliffBlocked: 2,
  WaterBlocked: 3,
} as const;
export type WalkabilityClass = (typeof WalkabilityClass)[keyof typeof WalkabilityClass];

export const WALKABILITY_NAMES: Record<number, string> = {
  [WalkabilityClass.Walkable]: '歩行可能（通常移動）',
  [WalkabilityClass.SteepClimb]: '急斜面・浅瀬（登攀／渡渉）',
  [WalkabilityClass.CliffBlocked]: '急崖（進入不可）',
  [WalkabilityClass.WaterBlocked]: '深水・海・湖（遊泳／不可）',
};

export const ScatterKind = {
  ConiferTree: 0,
  BroadleafTree: 1,
  Shrub: 2,
  GrassTuft: 3,
  Boulder: 4,
  RiverCobble: 5,
  OutcropRock: 6,
} as const;
export type ScatterKind = (typeof ScatterKind)[keyof typeof ScatterKind];

export const SCATTER_KIND_NAMES: Record<number, string> = {
  [ScatterKind.ConiferTree]: '針葉樹',
  [ScatterKind.BroadleafTree]: '広葉樹',
  [ScatterKind.Shrub]: '低木',
  [ScatterKind.GrassTuft]: '草群',
  [ScatterKind.Boulder]: '崖錐岩塊（ボルダー）',
  [ScatterKind.RiverCobble]: '河原の転石',
  [ScatterKind.OutcropRock]: '露頭岩',
};

export interface FieldScatterBuffers {
  readonly count: number;
  readonly xMeters: Float32Array;
  readonly yMeters: Float32Array;
  readonly zMeters: Float32Array;
  readonly kind: Uint8Array;
  readonly scale: Float32Array;
  readonly colorRgb: Uint8Array; // 3 * count, 0..255
}

export interface FieldRequest {
  readonly centerCol: number;
  readonly centerRow: number;
  readonly spanKm: number; // Default: 1.0 (1000m x 1000m)
  readonly resolution: number; // 512 (~1.95m/px) or 1024 (~0.98m/px)
  readonly haloCells: number; // Default: 64
  readonly seed: string; // Parent planet seed
}

export interface FieldDiagnostics {
  readonly landRatio: number;
  readonly minElevationM: number;
  readonly maxElevationM: number;
  readonly meanElevationM: number;
  readonly reliefStdM: number;
  readonly meanSlopeDeg: number;
  readonly walkableRatio: number;
  readonly steepRatio: number;
  readonly cliffRatio: number;
  readonly waterRatio: number;
  readonly maxWaterDepthM: number;
  readonly maxFlowVelocityMs: number;
  readonly vegetationCount: number;
  readonly rockScatterCount: number;
  readonly l2Correlation: number;
  readonly warnings: string[];
}

export interface FieldGridState {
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
  readonly tempC: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly flowAccum: Float32Array;
  readonly waterSurfaceMeters: Float32Array;
  readonly waterDepthMeters: Float32Array;
  readonly isLake: Uint8Array;
  readonly soilMoisture: Float32Array;
  readonly slopeRad: Float32Array;
  readonly solarAspect: Float32Array;
  readonly biomeId: Uint8Array;
  readonly surfaceCover: Uint8Array;
  readonly splatWeights: Uint8Array; // 8 * cellCount, normalized 0..255 summing to 255 per cell
  readonly flowVelocityMs: Float32Array;
  readonly flowDirX: Float32Array;
  readonly flowDirZ: Float32Array;
  readonly waterfallDropMeters: Float32Array;
  readonly rapidFoam: Float32Array;
  readonly wetnessMask: Float32Array;
  readonly walkability: Uint8Array;
  readonly moveCost: Float32Array;
  scatter: FieldScatterBuffers;
  diagnostics: FieldDiagnostics | null;
}

export interface FieldWorkGrid {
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
  readonly baselineL2Elev: Float32Array;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly rockType: Uint8Array;
  readonly hardness: Float32Array;
  readonly strataLayer: Float32Array;
  readonly volcanism: Float32Array;
  readonly tempC: Float32Array;
  readonly baselineL2TempC: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly baselineL2Precip: Float32Array;
  readonly boundaryInflow: Float32Array;
  readonly inletMask: Uint8Array;
  readonly riverCorridorMask: Float32Array;
  readonly inheritedWaterDepth: Float32Array;
  readonly inheritedWaterSurf: Float32Array;
  readonly inheritedIsLake: Uint8Array;
  readonly flowAccum: Float32Array;
  readonly waterSurfaceMeters: Float32Array;
  readonly waterDepthMeters: Float32Array;
  readonly isLake: Uint8Array;
  readonly soilMoisture: Float32Array;
  readonly slopeRad: Float32Array;
  readonly solarAspect: Float32Array;
  readonly biomeId: Uint8Array;
  readonly surfaceCover: Uint8Array;
  readonly splatWeights: Uint8Array;
  readonly flowVelocityMs: Float32Array;
  readonly flowDirX: Float32Array;
  readonly flowDirZ: Float32Array;
  readonly waterfallDropMeters: Float32Array;
  readonly rapidFoam: Float32Array;
  readonly wetnessMask: Float32Array;
  readonly walkability: Uint8Array;
  readonly moveCost: Float32Array;
}

export function createEmptyScatterBuffers(count = 0): FieldScatterBuffers {
  return {
    count,
    xMeters: new Float32Array(count),
    yMeters: new Float32Array(count),
    zMeters: new Float32Array(count),
    kind: new Uint8Array(count),
    scale: new Float32Array(count),
    colorRgb: new Uint8Array(count * 3),
  };
}

export function createEmptyFieldState(
  req: FieldRequest,
  centerLat: number,
  centerLon: number,
): FieldGridState {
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
    tempC: new Float32Array(cellCount),
    precipMmYr: new Float32Array(cellCount),
    flowAccum: new Float32Array(cellCount),
    waterSurfaceMeters: new Float32Array(cellCount),
    waterDepthMeters: new Float32Array(cellCount),
    isLake: new Uint8Array(cellCount),
    soilMoisture: new Float32Array(cellCount),
    slopeRad: new Float32Array(cellCount),
    solarAspect: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    surfaceCover: new Uint8Array(cellCount),
    splatWeights: new Uint8Array(cellCount * 8),
    flowVelocityMs: new Float32Array(cellCount),
    flowDirX: new Float32Array(cellCount),
    flowDirZ: new Float32Array(cellCount),
    waterfallDropMeters: new Float32Array(cellCount),
    rapidFoam: new Float32Array(cellCount),
    wetnessMask: new Float32Array(cellCount),
    walkability: new Uint8Array(cellCount),
    moveCost: new Float32Array(cellCount),
    scatter: createEmptyScatterBuffers(0),
    diagnostics: null,
  };
}

export function collectFieldTransferableBuffers(state: FieldGridState): ArrayBuffer[] {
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
  add(state.tempC);
  add(state.precipMmYr);
  add(state.flowAccum);
  add(state.waterSurfaceMeters);
  add(state.waterDepthMeters);
  add(state.isLake);
  add(state.soilMoisture);
  add(state.slopeRad);
  add(state.solarAspect);
  add(state.biomeId);
  add(state.surfaceCover);
  add(state.splatWeights);
  add(state.flowVelocityMs);
  add(state.flowDirX);
  add(state.flowDirZ);
  add(state.waterfallDropMeters);
  add(state.rapidFoam);
  add(state.wetnessMask);
  add(state.walkability);
  add(state.moveCost);
  add(state.scatter.xMeters);
  add(state.scatter.yMeters);
  add(state.scatter.zMeters);
  add(state.scatter.kind);
  add(state.scatter.scale);
  add(state.scatter.colorRgb);
  return Array.from(seen);
}
