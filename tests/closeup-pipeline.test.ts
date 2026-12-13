import { describe, it, expect } from 'vitest';
import { SurfaceCoverId } from '../src/sim-core/basin/types';
import { createEmptyFieldState, ScatterKind, WalkabilityClass } from '../src/sim-core/field/types';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { runCloseupPipeline } from '../src/sim-core/closeup/closeupPipeline';

function makeRealisticField(resolution = 128) {
  const field = createEmptyFieldState(
    { centerCol: 64, centerRow: 64, spanKm: 1.0, resolution, haloCells: 16, seed: 'l4-test' },
    0.58,
    0.42,
  );
  const W = field.width;
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      const idx = r * W + c;
      const xFrac = (c - W * 0.5) / (W * 0.5);
      const yFrac = (r - W * 0.5) / (W * 0.5);
      // Dissected mountain valley with stream along center column and rocky ridge to the east
      const valley = Math.abs(xFrac) * 95 + (xFrac > 0.15 ? (xFrac - 0.15) * 140 : 0);
      const elev = 420 - yFrac * 35 + valley;
      field.bedrockMeters[idx] = elev;
      field.sedimentMeters[idx] = Math.abs(xFrac) < 0.12 ? 3.2 : 1.4;
      field.rockType[idx] = xFrac > 0.2 ? RockTypeId.Granite : RockTypeId.Sedimentary;
      field.hardness[idx] = xFrac > 0.2 ? 0.78 : 0.45;
      field.strataLayer[idx] = 0.5;
      field.tempC[idx] = 11.0 - elev * 0.0065;
      field.precipMmYr[idx] = 1180;
      if (Math.abs(c - (W >> 1)) <= 1) {
        field.flowAccum[idx] = 650 + r * 12;
        field.waterDepthMeters[idx] = 1.1;
        field.waterSurfaceMeters[idx] = elev + 1.1;
      }
    }
  }
  return field;
}

function assertCloseupSanity(state: ReturnType<typeof runCloseupPipeline>): void {
  const n = state.cellCount;
  for (let i = 0; i < n; i++) {
    const bed = state.bedrockMeters[i];
    const sed = state.sedimentMeters[i];
    const wd = state.waterDepthMeters[i];
    const v = state.flowVelocityMs[i];
    const wm = state.wetnessMask[i];
    const mc = state.moveCost[i];
    if (
      !Number.isFinite(bed) ||
      !Number.isFinite(sed) ||
      !Number.isFinite(wd) ||
      !Number.isFinite(v) ||
      !Number.isFinite(wm) ||
      !Number.isFinite(mc)
    ) {
      throw new Error(`Non-finite L4 value at cell ${i}`);
    }
    if (sed < 0 || wd < 0 || v < 0) throw new Error(`Negative L4 metric at cell ${i}`);
    if (wm < -1e-4 || wm > 1.0001) throw new Error(`L4 wetnessMask out of range at cell ${i}`);
    if (state.walkability[i] > WalkabilityClass.WaterBlocked) {
      throw new Error(`Invalid L4 walkability at cell ${i}`);
    }
    const base = i * 8;
    let sum = 0;
    let maxW = -1;
    for (let ch = 0; ch < 8; ch++) {
      const w = state.splatWeights[base + ch];
      sum += w;
      if (w > maxW) maxW = w;
    }
    if (sum !== 255) throw new Error(`L4 splatWeights sum !== 255 at cell ${i}: ${sum}`);
    if (state.surfaceCover[i] > SurfaceCoverId.Water || state.splatWeights[base + state.surfaceCover[i]] !== maxW) {
      throw new Error(`L4 surfaceCover mismatch at cell ${i}`);
    }
  }

  const sc = state.scatter;
  const W = state.width;
  const spanM = state.spanKm * 1000;
  const halfSpanM = spanM * 0.5;
  for (let k = 0; k < sc.count; k++) {
    const kind = sc.kind[k];
    const col = Math.max(0, Math.min(W - 1, Math.round(((sc.xMeters[k] + halfSpanM) / spanM) * (W - 1))));
    const row = Math.max(0, Math.min(W - 1, Math.round(((sc.zMeters[k] + halfSpanM) / spanM) * (W - 1))));
    const idx = row * W + col;
    if (kind === ScatterKind.ConiferTree || kind === ScatterKind.BroadleafTree) {
      if (state.waterDepthMeters[idx] > 0.08) {
        throw new Error(`L4 tree placed underwater at (${col},${row})`);
      }
      if (state.slopeRad[idx] > 0.65) {
        throw new Error(`L4 tree placed on steep cliff at (${col},${row})`);
      }
    }
  }
}

describe('L4 Close-Up Play-Area Pipeline (128 m x 128 m)', () => {
  it('is bit-deterministic, enforces all physical & scatter invariants, and clamps L3 corners safely', () => {
    const field = makeRealisticField(128);
    const req = {
      centerCol: 64,
      centerRow: 64,
      spanKm: 0.128,
      resolution: 64,
      haloCells: 8,
      seed: 'l4-test',
    };
    const a = runCloseupPipeline(field, standardFantasyProfile, req, 6371);
    const b = runCloseupPipeline(field, standardFantasyProfile, req, 6371);

    expect(a.spanKm).toBeCloseTo(0.128, 6);
    expect(a.cellSizeKm * 1000).toBeCloseTo(2.0, 2); // 128m / 64 = 2m in unit test
    assertCloseupSanity(a);
    expect(a.diagnostics).not.toBeNull();
    expect(a.diagnostics!.l2Correlation).toBeGreaterThan(0.85);
    expect(a.scatter.count).toBeGreaterThan(25);

    for (let i = 0; i < a.cellCount; i++) {
      if (
        a.bedrockMeters[i] !== b.bedrockMeters[i] ||
        a.waterDepthMeters[i] !== b.waterDepthMeters[i] ||
        a.walkability[i] !== b.walkability[i] ||
        a.surfaceCover[i] !== b.surfaceCover[i]
      ) {
        throw new Error(`L4 grid determinism mismatch at ${i}`);
      }
    }
    expect(a.scatter.count).toBe(b.scatter.count);

    // L3 corner clamping safety
    const tl = runCloseupPipeline(field, standardFantasyProfile, { ...req, centerCol: 0, centerRow: 0 }, 6371);
    const br = runCloseupPipeline(
      field,
      standardFantasyProfile,
      { ...req, centerCol: field.width - 1, centerRow: field.height - 1 },
      6371,
    );
    assertCloseupSanity(tl);
    assertCloseupSanity(br);
  });

  it('produces zero contour washboard ripples on a steep sedimentary hillside', () => {
    const field = createEmptyFieldState(
      { centerCol: 32, centerRow: 32, spanKm: 1.0, resolution: 64, haloCells: 8, seed: 'l4-washboard' },
      0.45,
      0.3,
    );
    const W = field.width;
    for (let r = 0; r < W; r++) {
      for (let c = 0; c < W; c++) {
        const idx = r * W + c;
        field.bedrockMeters[idx] = 1200 - r * 8.0; // steady ~27° sedimentary hillside
        field.sedimentMeters[idx] = 0.6;
        field.rockType[idx] = RockTypeId.Sedimentary;
        field.hardness[idx] = 0.45;
        field.strataLayer[idx] = 0.5;
        field.tempC[idx] = 8.0;
        field.precipMmYr[idx] = 850;
      }
    }

    const out = runCloseupPipeline(
      field,
      standardFantasyProfile,
      { centerCol: 32, centerRow: 32, spanKm: 0.128, resolution: 128, haloCells: 16, seed: 'l4-washboard' },
      6371,
    );

    const midC = out.width >> 1;
    let reversals = 0;
    const total = out.height - 5;
    for (let r = 2; r < out.height - 3; r++) {
      const eCur = out.bedrockMeters[r * out.width + midC] + out.sedimentMeters[r * out.width + midC];
      const eNext = out.bedrockMeters[(r + 1) * out.width + midC] + out.sedimentMeters[(r + 1) * out.width + midC];
      if (eNext > eCur) reversals++;
    }
    expect(reversals / total).toBeLessThan(0.06);
  });

  it('completes full standard 512x512 (25 cm/vertex, 640x640 padded) L4 pipeline within 4000ms budget', () => {
    const field = makeRealisticField(128);
    const t0 = performance.now();
    const state = runCloseupPipeline(
      field,
      standardFantasyProfile,
      {
        centerCol: 64,
        centerRow: 64,
        spanKm: 0.128,
        resolution: 512,
        haloCells: 64,
        seed: 'l4-perf-512',
      },
      6371,
    );
    const elapsedMs = performance.now() - t0;

    expect(state.width).toBe(512);
    expect(state.height).toBe(512);
    expect(state.cellSizeKm * 1000).toBeCloseTo(0.25, 3);
    assertCloseupSanity(state);
    expect(state.diagnostics!.l2Correlation).toBeGreaterThan(0.85);
    expect(state.scatter.count).toBeGreaterThan(400);
    expect(elapsedMs).toBeLessThan(4000);
  });
});
