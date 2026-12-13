import { describe, it, expect } from 'vitest';
import { createEmptyBasinState, SurfaceCoverId } from '../src/sim-core/basin/types';
import { RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { ScatterKind, WalkabilityClass } from '../src/sim-core/field/types';
import { runFieldPipeline } from '../src/sim-core/field/fieldPipeline';

function makeRealisticBasin(resolution = 64) {
  const basin = createEmptyBasinState(
    { centerCol: 32, centerRow: 32, spanKm: 32, resolution, haloCells: 8, seed: 'fld-int' },
    0.55,
    0.35,
  );
  const W = basin.width;
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      const idx = r * W + c;
      const dx = (c - W * 0.5) / (W * 0.5);
      // Dramatic forested valley: steep rocky eastern cliff, gentle forested western slope, flowing river in center
      const cliff = dx > 0 ? dx * 1200 : 0;
      const westSlope = dx < 0 ? -dx * 420 : 0;
      const elev = 320 - r * 3.2 + cliff + westSlope;
      basin.bedrockMeters[idx] = elev;
      basin.sedimentMeters[idx] = dx > 0.15 ? 2.5 : 4.5;
      basin.rockType[idx] = dx > 0.15 ? RockTypeId.Granite : RockTypeId.Sedimentary;
      basin.hardness[idx] = dx > 0.15 ? 0.8 : 0.45;
      basin.strataLayer[idx] = 0.5 + 0.4 * Math.sin(elev * 0.04);
      basin.tempC[idx] = 12 - elev * 0.0065;
      basin.precipMmYr[idx] = 1350;
      if (c === (W >> 1)) {
        basin.flowAccum[idx] = 9000 + r * 120;
        basin.waterDepthMeters[idx] = 2.4;
        basin.waterSurfaceMeters[idx] = elev + 2.4;
      }
    }
  }
  return basin;
}

function assertFieldSanity(state: ReturnType<typeof runFieldPipeline>): void {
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
      throw new Error(`Non-finite L3 value at cell ${i}`);
    }
    if (sed < 0 || wd < 0 || v < 0) throw new Error(`Negative physical metric at cell ${i}`);
    if (wm < -1e-4 || wm > 1.0001) throw new Error(`wetnessMask out of range at cell ${i}`);
    if (state.walkability[i] > WalkabilityClass.WaterBlocked) {
      throw new Error(`Invalid walkability class at cell ${i}`);
    }

    const base = i * 8;
    let sum = 0;
    let maxW = -1;
    for (let ch = 0; ch < 8; ch++) {
      const w = state.splatWeights[base + ch];
      sum += w;
      if (w > maxW) maxW = w;
    }
    if (sum !== 255) throw new Error(`L3 splatWeights sum !== 255 at cell ${i}: ${sum}`);
    if (state.surfaceCover[i] > SurfaceCoverId.Water || state.splatWeights[base + state.surfaceCover[i]] !== maxW) {
      throw new Error(`L3 surfaceCover mismatch at cell ${i}`);
    }
  }

  // Verify scatter placement physical constraints (Review Focus #3)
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
        throw new Error(`Tree placed underwater at (${col},${row}), depth=${state.waterDepthMeters[idx]}`);
      }
      if (state.slopeRad[idx] > 0.65) {
        throw new Error(`Tree placed on steep cliff at (${col},${row}), slope=${state.slopeRad[idx]}`);
      }
    }
  }
}

describe('L3 Field Surface, Walkability, Physical Scatter & Full Pipeline Integration', () => {
  it('is bit-deterministic across grids and scatter, enforces walkability/scatter constraints, and safely clamps L2 corners', () => {
    const basin = makeRealisticBasin(128);
    const req = {
      centerCol: 64,
      centerRow: 64,
      spanKm: 1.0,
      resolution: 64,
      haloCells: 8,
      seed: 'fld-int',
    };
    const a = runFieldPipeline(basin, standardFantasyProfile, req, 6371);
    const b = runFieldPipeline(basin, standardFantasyProfile, req, 6371);

    assertFieldSanity(a);
    expect(a.diagnostics).not.toBeNull();
    expect(a.diagnostics!.l2Correlation).toBeGreaterThan(0.82);
    expect(a.diagnostics!.walkableRatio).toBeGreaterThan(0.15);
    expect(a.scatter.count).toBeGreaterThan(20);
    expect(a.diagnostics!.vegetationCount).toBeGreaterThan(10);

    // Bit-identical determinism across grids and scatter buffers
    for (let i = 0; i < a.cellCount; i++) {
      if (
        a.bedrockMeters[i] !== b.bedrockMeters[i] ||
        a.waterDepthMeters[i] !== b.waterDepthMeters[i] ||
        a.flowVelocityMs[i] !== b.flowVelocityMs[i] ||
        a.walkability[i] !== b.walkability[i] ||
        a.surfaceCover[i] !== b.surfaceCover[i]
      ) {
        throw new Error(`Grid determinism mismatch at ${i}`);
      }
    }
    expect(a.scatter.count).toBe(b.scatter.count);
    for (let k = 0; k < a.scatter.count; k++) {
      if (
        a.scatter.xMeters[k] !== b.scatter.xMeters[k] ||
        a.scatter.yMeters[k] !== b.scatter.yMeters[k] ||
        a.scatter.kind[k] !== b.scatter.kind[k]
      ) {
        throw new Error(`Scatter determinism mismatch at ${k}`);
      }
    }

    // L2 corner edge clamping safety
    const edgeTL = runFieldPipeline(basin, standardFantasyProfile, { ...req, centerCol: 0, centerRow: 0 }, 6371);
    const edgeBR = runFieldPipeline(
      basin,
      standardFantasyProfile,
      { ...req, centerCol: basin.width - 1, centerRow: basin.height - 1 },
      6371,
    );
    assertFieldSanity(edgeTL);
    assertFieldSanity(edgeBR);
  });

  it('completes full standard 512x512 (640x640 padded) L3 pipeline + scatter within 4000ms budget', () => {
    const basin = makeRealisticBasin(128);
    const t0 = performance.now();
    const state = runFieldPipeline(
      basin,
      standardFantasyProfile,
      {
        centerCol: 64,
        centerRow: 64,
        spanKm: 1.0,
        resolution: 512,
        haloCells: 64,
        seed: 'fld-perf-512',
      },
      6371,
    );
    const elapsedMs = performance.now() - t0;

    expect(state.width).toBe(512);
    expect(state.height).toBe(512);
    assertFieldSanity(state);
    expect(state.diagnostics!.l2Correlation).toBeGreaterThan(0.82);
    expect(state.scatter.count).toBeGreaterThan(500);
    expect(elapsedMs).toBeLessThan(4000);
  });
});
