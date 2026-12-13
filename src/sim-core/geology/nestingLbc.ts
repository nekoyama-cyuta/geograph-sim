export interface TectonicHistoryFrame {
  readonly timeMyr: number;
  readonly bedrockMeters: Float32Array;
  readonly sedimentMeters: Float32Array;
  readonly flowAccum: Float32Array;
}

export interface ParentHistoryStaticFields {
  readonly centerLat: number;
  readonly centerLon: number;
  readonly radiusKm: number;
  readonly seed: string;
  readonly rockType: Uint8Array;
  readonly baseHardness: Float32Array;
  readonly volcanism: Float32Array;
  readonly baseUpliftRate: Float32Array;
  readonly precipMmYr: Float32Array;
  readonly tempC: Float32Array;
  readonly boundaryInflow: Float32Array;
  readonly inletMask: Uint8Array;
}

export interface RegionTimeHistory {
  readonly historySize: number;
  readonly paddedSpanKm: number;
  readonly totalTimeMyr: number;
  readonly upliftScale: number;
  readonly frames: TectonicHistoryFrame[];
  readonly staticFields?: ParentHistoryStaticFields;
}

export function cloneRegionTimeHistory(src: RegionTimeHistory): RegionTimeHistory {
  return {
    historySize: src.historySize,
    paddedSpanKm: src.paddedSpanKm,
    totalTimeMyr: src.totalTimeMyr,
    upliftScale: src.upliftScale,
    frames: src.frames.map((f) => ({
      timeMyr: f.timeMyr,
      bedrockMeters: new Float32Array(f.bedrockMeters),
      sedimentMeters: new Float32Array(f.sedimentMeters),
      flowAccum: new Float32Array(f.flowAccum),
    })),
    staticFields: src.staticFields
      ? {
          centerLat: src.staticFields.centerLat,
          centerLon: src.staticFields.centerLon,
          radiusKm: src.staticFields.radiusKm,
          seed: src.staticFields.seed,
          rockType: new Uint8Array(src.staticFields.rockType),
          baseHardness: new Float32Array(src.staticFields.baseHardness),
          volcanism: new Float32Array(src.staticFields.volcanism),
          baseUpliftRate: new Float32Array(src.staticFields.baseUpliftRate),
          precipMmYr: new Float32Array(src.staticFields.precipMmYr),
          tempC: new Float32Array(src.staticFields.tempC),
          boundaryInflow: new Float32Array(src.staticFields.boundaryInflow),
          inletMask: new Uint8Array(src.staticFields.inletMask),
        }
      : undefined,
  };
}

export function collectHistoryTransferables(
  history: RegionTimeHistory | undefined,
  seen: Set<ArrayBuffer>,
): void {
  if (!history) return;
  const add = (arr: ArrayBufferView) => {
    if (arr.buffer instanceof ArrayBuffer) seen.add(arr.buffer);
  };
  for (const f of history.frames) {
    add(f.bedrockMeters);
    add(f.sedimentMeters);
    add(f.flowAccum);
  }
  if (history.staticFields) {
    add(history.staticFields.rockType);
    add(history.staticFields.baseHardness);
    add(history.staticFields.volcanism);
    add(history.staticFields.baseUpliftRate);
    add(history.staticFields.precipMmYr);
    add(history.staticFields.tempC);
    add(history.staticFields.boundaryInflow);
    add(history.staticFields.inletMask);
  }
}

export interface ParentHistorySample {
  readonly bedrock: number;
  readonly sediment: number;
  readonly flowAccum: number;
}

function clampIdx(v: number, maxExclusive: number): number {
  return v < 0 ? 0 : v >= maxExclusive ? maxExclusive - 1 : v;
}

function sampleBilinear(field: Float32Array, size: number, u: number, v: number): number {
  const maxC = size - 1;
  const cu = u < 0 ? 0 : u > maxC ? maxC : u;
  const cv = v < 0 ? 0 : v > maxC ? maxC : v;
  const x0 = Math.floor(cu);
  const y0 = Math.floor(cv);
  const x1 = x0 < maxC ? x0 + 1 : maxC;
  const y1 = y0 < maxC ? y0 + 1 : maxC;
  const fx = cu - x0;
  const fy = cv - y0;
  const ifx = 1 - fx;
  const ify = 1 - fy;
  const r0 = y0 * size;
  const r1 = y1 * size;
  return (
    field[r0 + x0] * ifx * ify +
    field[r0 + x1] * fx * ify +
    field[r1 + x0] * ifx * fy +
    field[r1 + x1] * fx * fy
  );
}

function sampleCatmullRom(field: Float32Array, size: number, u: number, v: number): number {
  const maxC = size - 1;
  const cu = u < 0 ? 0 : u > maxC ? maxC : u;
  const cv = v < 0 ? 0 : v > maxC ? maxC : v;
  const ix = Math.floor(cu);
  const iy = Math.floor(cv);
  const fx = cu - ix;
  const fy = cv - iy;
  const fx2 = fx * fx;
  const fx3 = fx2 * fx;
  const fy2 = fy * fy;
  const fy3 = fy2 * fy;

  const wx0 = 0.5 * (-fx + 2 * fx2 - fx3);
  const wx1 = 0.5 * (2 - 5 * fx2 + 3 * fx3);
  const wx2 = 0.5 * (fx + 4 * fx2 - 3 * fx3);
  const wx3 = 0.5 * (-fx2 + fx3);
  const wy0 = 0.5 * (-fy + 2 * fy2 - fy3);
  const wy1 = 0.5 * (2 - 5 * fy2 + 3 * fy3);
  const wy2 = 0.5 * (fy + 4 * fy2 - 3 * fy3);
  const wy3 = 0.5 * (-fy2 + fy3);

  const x0 = clampIdx(ix - 1, size);
  const x1 = clampIdx(ix, size);
  const x2 = clampIdx(ix + 1, size);
  const x3 = clampIdx(ix + 2, size);
  const y0 = clampIdx(iy - 1, size) * size;
  const y1 = clampIdx(iy, size) * size;
  const y2 = clampIdx(iy + 1, size) * size;
  const y3 = clampIdx(iy + 2, size) * size;

  const r0 = field[y0 + x0] * wx0 + field[y0 + x1] * wx1 + field[y0 + x2] * wx2 + field[y0 + x3] * wx3;
  const r1 = field[y1 + x0] * wx0 + field[y1 + x1] * wx1 + field[y1 + x2] * wx2 + field[y1 + x3] * wx3;
  const r2 = field[y2 + x0] * wx0 + field[y2 + x1] * wx1 + field[y2 + x2] * wx2 + field[y2 + x3] * wx3;
  const r3 = field[y3 + x0] * wx0 + field[y3 + x1] * wx1 + field[y3 + x2] * wx2 + field[y3 + x3] * wx3;
  return r0 * wy0 + r1 * wy1 + r2 * wy2 + r3 * wy3;
}

/**
 * Samples a parent L1 RegionTimeHistory at arbitrary continuous time t [Myr]
 * and continuous parent history grid coordinates (u, v) in [0, historySize - 1].
 */
export function sampleParentHistoryField(
  history: RegionTimeHistory,
  timeMyr: number,
  u: number,
  v: number,
): ParentHistorySample {
  const frames = history.frames;
  const n = frames.length;
  const H = history.historySize;
  if (n === 0) {
    return { bedrock: 0, sediment: 0, flowAccum: 0 };
  }
  if (n === 1 || timeMyr <= frames[0].timeMyr) {
    const f = frames[0];
    return {
      bedrock: sampleCatmullRom(f.bedrockMeters, H, u, v),
      sediment: Math.max(0, sampleBilinear(f.sedimentMeters, H, u, v)),
      flowAccum: Math.max(0, sampleBilinear(f.flowAccum, H, u, v)),
    };
  }
  if (timeMyr >= frames[n - 1].timeMyr) {
    const f = frames[n - 1];
    return {
      bedrock: sampleCatmullRom(f.bedrockMeters, H, u, v),
      sediment: Math.max(0, sampleBilinear(f.sedimentMeters, H, u, v)),
      flowAccum: Math.max(0, sampleBilinear(f.flowAccum, H, u, v)),
    };
  }

  let hi = 1;
  while (hi < n - 1 && frames[hi].timeMyr < timeMyr) hi++;
  const f0 = frames[hi - 1];
  const f1 = frames[hi];
  const span = Math.max(1e-6, f1.timeMyr - f0.timeMyr);
  const t = Math.max(0, Math.min(1, (timeMyr - f0.timeMyr) / span));
  const it = 1 - t;

  const b0 = sampleCatmullRom(f0.bedrockMeters, H, u, v);
  const b1 = sampleCatmullRom(f1.bedrockMeters, H, u, v);
  const s0 = Math.max(0, sampleBilinear(f0.sedimentMeters, H, u, v));
  const s1 = Math.max(0, sampleBilinear(f1.sedimentMeters, H, u, v));
  const q0 = Math.max(0, sampleBilinear(f0.flowAccum, H, u, v));
  const q1 = Math.max(0, sampleBilinear(f1.flowAccum, H, u, v));

  return {
    bedrock: b0 * it + b1 * t,
    sediment: Math.max(0, s0 * it + s1 * t),
    flowAccum: Math.max(0, q0 * it + q1 * t),
  };
}

/**
 * Populates a child grid's parent-target (bedrock, sediment) buffers at timeMyr by
 * projecting from the parent RegionTimeHistory into the child's padded grid coordinates.
 */
export function fillChildParentTargetAtTime(
  history: RegionTimeHistory,
  timeMyr: number,
  childSize: number,
  childCellKm: number,
  childCenterDxFromParentKm: number,
  childCenterDyFromParentKm: number,
  outBedrock: Float32Array,
  outSediment: Float32Array,
): void {
  const H = history.historySize;
  const parentCellKm = history.paddedSpanKm / Math.max(1, H - 1);
  const halfP = (H - 1) * 0.5;
  const halfC = (childSize - 1) * 0.5;

  for (let r = 0; r < childSize; r++) {
    const dyKm = childCenterDyFromParentKm - (r - halfC) * childCellKm;
    const v = halfP - dyKm / parentCellKm;
    const rowOff = r * childSize;
    for (let c = 0; c < childSize; c++) {
      const dxKm = childCenterDxFromParentKm + (c - halfC) * childCellKm;
      const u = halfP + dxKm / parentCellKm;
      const s = sampleParentHistoryField(history, timeMyr, u, v);
      const idx = rowOff + c;
      outBedrock[idx] = s.bedrock;
      outSediment[idx] = s.sediment;
    }
  }
}

/**
 * Davies (1976) One-Way Lateral Boundary Sponge Relaxation (analogous to JMA MSM -> LFM nesting).
 * Relaxes outer halo cells smoothly toward the time-matched parent L1 field using a cos^2 ramp:
 *   - d = 0 (outermost 1-cell rim): hard Dirichlet base-level pin (weight = 1.0)
 *   - 0 < d < haloCells: gentle relaxation weight = lambda * cos^2(pi/2 * d / haloCells)
 *   - d >= haloCells (32 km interior core): weight === 0 (100% unconstrained physical evolution!)
 */
export function applyDaviesSpongeRelaxation(
  bedrockMeters: Float32Array,
  sedimentMeters: Float32Array,
  parentBedrock: Float32Array,
  parentSediment: Float32Array,
  size: number,
  haloCells: number,
  lambda = 0.38,
): void {
  if (haloCells <= 0) return;
  const halfPiOverH = (Math.PI * 0.5) / haloCells;
  const maxIdx = size - 1;

  for (let r = 0; r < size; r++) {
    const dr = r < maxIdx - r ? r : maxIdx - r;
    const rowOff = r * size;
    for (let c = 0; c < size; c++) {
      const dc = c < maxIdx - c ? c : maxIdx - c;
      const d = dr < dc ? dr : dc;
      if (d >= haloCells) continue;

      const idx = rowOff + c;
      if (d === 0) {
        bedrockMeters[idx] = parentBedrock[idx];
        sedimentMeters[idx] = Math.max(0, parentSediment[idx]);
      } else {
        const cosVal = Math.cos(d * halfPiOverH);
        const w = lambda * cosVal * cosVal;
        const iw = 1 - w;
        bedrockMeters[idx] = bedrockMeters[idx] * iw + parentBedrock[idx] * w;
        sedimentMeters[idx] = Math.max(0, sedimentMeters[idx] * iw + parentSediment[idx] * w);
      }
    }
  }
}
