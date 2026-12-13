import {
  collectHistoryTransferables,
  type RegionTimeHistory,
} from '../geology/nestingLbc';

export interface RegionRequest {
  readonly centerCellIndex: number;
  readonly centerLat: number; // [rad]
  readonly centerLon: number; // [rad]
  readonly spanKm: number; // Default: 512
  readonly resolution: number; // 512 (1km/px) or 1024 (0.5km/px)
  readonly haloCells: number; // Default: 64
  readonly seed: string; // Parent planet seed
}

export interface RegionDiagnostics {
  readonly landRatio: number;
  readonly minElevationM: number;
  readonly maxElevationM: number;
  readonly meanElevationM: number;
  readonly reliefStdM: number;
  readonly lowlandPct: number;
  readonly hillsPct: number;
  readonly mountainsPct: number;
  readonly highMountainsPct: number;
  readonly meanSlopeDeg: number;
  readonly riverCellRatio: number;
  readonly inlandLakeRatio: number;
  readonly biomeEntropy: number;
  readonly l0Correlation: number;
  readonly warnings: string[];
}

export interface RegionGridState {
  readonly width: number;
  readonly height: number;
  readonly cellCount: number;
  readonly spanKm: number;
  readonly cellSizeKm: number;
  readonly centerCellIndex: number;
  readonly centerLat: number;
  readonly centerLon: number;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly rockType: Uint8Array;
  readonly hardness: Float32Array;
  readonly volcanism: Float32Array;
  readonly upliftRate: Float32Array;
  readonly tempC: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  readonly flowAccum: Float32Array;
  readonly waterSurfaceMeters: Float32Array;
  readonly isLake: Uint8Array;
  readonly soilMoisture: Float32Array;
  readonly slopeRad: Float32Array;
  readonly biomeId: Uint8Array;
  timeHistory?: RegionTimeHistory;
  diagnostics: RegionDiagnostics | null;
}

export interface RegionWorkGrid {
  readonly resolution: number;
  readonly haloCells: number;
  readonly paddedSize: number;
  readonly cellCount: number;
  readonly spanKm: number;
  readonly cellSizeKm: number;
  readonly radiusKm: number;
  readonly seed: string;
  readonly centerCellIndex: number;
  readonly centerLat: number;
  readonly centerLon: number;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  readonly nz: Float32Array;
  readonly baselineL0Elev: Float32Array;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly rockType: Uint8Array;
  readonly hardness: Float32Array;
  readonly volcanism: Float32Array;
  readonly upliftRate: Float32Array;
  readonly tempC: Float32Array;
  readonly baselineL0TempC: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly baselineL0Precip: Float32Array;
  readonly windEast: Float32Array;
  readonly windNorth: Float32Array;
  readonly boundaryInflow: Float32Array;
  readonly inletMask: Uint8Array;
  readonly riverCorridorMask: Float32Array;
  readonly flowAccum: Float32Array;
  readonly waterSurfaceMeters: Float32Array;
  readonly isLake: Uint8Array;
  readonly soilMoisture: Float32Array;
  readonly slopeRad: Float32Array;
  readonly biomeId: Uint8Array;
}

export function createEmptyRegionState(req: RegionRequest): RegionGridState {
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
    centerCellIndex: req.centerCellIndex,
    centerLat: req.centerLat,
    centerLon: req.centerLon,
    bedrockMeters: new Float32Array(cellCount),
    sedimentMeters: new Float32Array(cellCount),
    rockType: new Uint8Array(cellCount),
    hardness: new Float32Array(cellCount),
    volcanism: new Float32Array(cellCount),
    upliftRate: new Float32Array(cellCount),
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
    diagnostics: null,
  };
}

export function collectRegionTransferableBuffers(state: RegionGridState): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const add = (arr: ArrayBufferView): void => {
    if (arr.buffer instanceof ArrayBuffer) seen.add(arr.buffer);
  };
  add(state.bedrockMeters);
  add(state.sedimentMeters);
  add(state.rockType);
  add(state.hardness);
  add(state.volcanism);
  add(state.upliftRate);
  add(state.tempC);
  add(state.precipMmYr);
  add(state.windEast);
  add(state.windNorth);
  add(state.flowAccum);
  add(state.waterSurfaceMeters);
  add(state.isLake);
  add(state.soilMoisture);
  add(state.slopeRad);
  add(state.biomeId);
  collectHistoryTransferables(state.timeHistory, seen);
  return Array.from(seen);
}
