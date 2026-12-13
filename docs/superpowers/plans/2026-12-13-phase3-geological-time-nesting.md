# TerraSim Phase 3: Geological Time-Evolution & JMA-Style Multi-Scale Nesting Implementation Plan

> **For agentic workers:** Executing natively task-by-task using TDD (RED → GREEN → VERIFY → COMMIT) per user preference.

**Goal:** Replace 2-pass explicit erosion in L1 (`512 km`) and L2 (`32 km`) with a coupled millions-of-years Implicit FastScape + SPACE Sediment-Flux geological time-evolution engine nested via JMA-style One-Way Davies Sponge Lateral Boundary Conditions, plus live epoch visualization, timeline scrubbing, `+1.0 Myr` nested forward extension, and a true cumulative geological budget overlay.

**Architecture:** Both L1 and L2 evaluate a single shared continuous spherical tectonic/lithology forcing (`src/sim-core/geology/tectonicForcing.ts`) and run the same O(N) Implicit FastScape + SPACE solver (`src/sim-core/geology/landscapeEvolution.ts`) across a coarse-to-fine multigrid schedule (`160 → 320 → 640`). L1 records a compact `RegionTimeHistory` (`160×160 × 9` keyframes), which feeds time-matched Davies sponge halo relaxation, base-level pinning, and river inflow into L2 (`src/sim-core/geology/nestingLbc.ts`), and continues seamlessly during `+1.0 Myr` extensions via a stateless transferable `BasinEvolutionCheckpoint`.

**Tech Stack:** Pure TypeScript (`src/sim-core`), Three.js (`BasinScene`), Web Worker (`sim.worker.ts`), Vitest (`tests/`).

**Spec:** `docs/superpowers/specs/2026-12-13-geological-time-nesting-design.md`

## Global Constraints
- `src/sim-core/` has zero `three` or DOM imports.
- 100% bit-exact determinism for identical seed and parameters.
- Zero periodic `sin(z)` elevation washboard artifacts (`reversals / total < 0.06`).
- All physical grids strictly finite; `sedimentMeters >= 0`, `waterDepthMeters >= 0`, `splatWeights` sum === 255.
- Standard `512×512` runtime budgets: L1 `<= 4500 ms`, L2 `<= 6000 ms`, `+1.0 Myr` extension `<= 2000 ms`.
- Existing L0–L4 unit tests and synthetic `RegionGridState` without `timeHistory` remain backward-compatible.

## Review Focus
1. **L2 $t=0$ double-application trap**: When `region.timeHistory` exists, L2 MUST initialize from `frames[0]` ($t=0$), never from `region.bedrockMeters` ($t=4.0\text{ Myr}$); when `timeHistory` is absent (synthetic tests), fall back cleanly to static LBC.
2. **Boundary continuity under `+1.0 Myr` extension**: Extending L2 beyond `4.0 Myr` MUST first step the private cloned `160×160` L1 parent frame by `+1.0 Myr` under the same tectonic regime (`upliftActive`), without mutating `region.timeHistory`.
3. **Worker cancellation & transfer detachment safety**: `BasinEvolutionCheckpoint` and `BasinTimeHistory` buffers must be cleanly transferable or safely cloned so cancelling/respawning the worker never leaves corrupted state.
4. **Inland sea-level protection & spillway lake drainage**: Spillway incision must drain shallow noise depressions without carving inland rivers below sea level (`> 0.15 m` inland floor).
5. **Multigrid prolongation continuity**: Upsampling `(bedrock, sediment, cumulativeUplift, cumulativeErosion)` across `160 → 320 → 640` must preserve non-negativity and avoid stair-step grid seams.

---

### Task 1: Shared Continuous Tectonic & 3D Lithology Forcing
**Files:**
- Create: `src/sim-core/geology/tectonicForcing.ts`
- Test: `tests/tectonic-forcing.test.ts`

**Interfaces:**
- Produces:
  - `createTectonicForcingSampler(planetSeed: string, radiusKm: number, profile: WorldviewProfile): TectonicForcingSampler`
  - `TectonicForcingSampler.sampleUpliftMPerMyr(nx, ny, nz, baseL0Uplift, baseElevM): number`
  - `TectonicForcingSampler.sampleStrataHardness(nx, ny, nz, elevM, rockType, baseHardness): { hardness: number; strataLayer: number }`
  - `TectonicForcingSampler.sampleVolcanicGrowthMPerMyr(nx, ny, nz, volcanism, baseElevM): number`
  - `TectonicForcingSampler.sampleInitialMicroSeedM(nx, ny, nz, baseElevM): number`

- [ ] **Step 1**: Write failing `tests/tectonic-forcing.test.ts` checking determinism, horst/graben uplift divergence (`> 250 m/Myr` range across 32 km fault zones), aperiodic depth-dependent strata hardness without `sin(z)` periodicity, and small micro-seed amplitude (`|delta| < 30 m`).
- [ ] **Step 2**: Run `npx vitest run tests/tectonic-forcing.test.ts` → verify RED.
- [ ] **Step 3**: Implement `src/sim-core/geology/tectonicForcing.ts`.
- [ ] **Step 4**: Run `npx vitest run tests/tectonic-forcing.test.ts` → verify GREEN.
- [ ] **Step 5**: Commit Task 1.

---

### Task 2: Implicit FastScape + SPACE Solver & Davies Sponge Nesting
**Files:**
- Create: `src/sim-core/geology/nestingLbc.ts`
- Create: `src/sim-core/geology/landscapeEvolution.ts`
- Test: `tests/landscape-evolution.test.ts`

**Interfaces:**
- Produces (`nestingLbc.ts`):
  - `TectonicHistoryFrame`, `RegionTimeHistory`
  - `sampleParentHistoryAtTime(history, timeMyr, uL1, vL1)` / `applyDaviesSpongeRelaxation(grid, parentBed, parentSed, haloCells, lambda)`
- Produces (`landscapeEvolution.ts`):
  - `EvolutionGrid` (mutable padded grid state: `size`, `haloCells`, `cellSizeKm`, `spanKm`, `nx/ny/nz`, `bedrockMeters`, `sedimentMeters`, `rockType`, `baseHardness`, `hardness`, `strataLayer`, `volcanism`, `upliftRate`, `precipMmYr`, `tempC`, `boundaryInflow`, `inletMask`, `flowAccum`, `cumulativeUpliftMeters`, `cumulativeErosionMeters`, `waterDepthMeters`)
  - `stepGeologicalEpoch(grid, scratch, sampler, profile, dtMyr, upliftActive, lbcTarget?)`
  - `prolongEvolutionGrid(coarse, targetSize, targetHalo, targetSpanKm, fillStaticFields)`
  - `downsampleEvolutionSnapshot(grid, targetSize, timeMyr): TectonicHistoryFrame`

- [ ] **Step 1**: Write failing `tests/landscape-evolution.test.ts` testing:
  - Coexistence of steep dissected mountains (`slope > 16°`) AND flat alluvial plains (`slope < 3.5°`, `sedimentMeters > 4 m`) emerging purely from fault-block uplift + time evolution.
  - Spillway drainage reducing artificial closed-depression lakes from `t = 0` to `t = 4.0 Myr`.
  - Differential rock erosion (hard rock remains higher than soft rock over 4 Myr).
  - Davies sponge nesting reducing L1–L2 perimeter RMSE dramatically compared to unnested evolution.
  - Zero `sin(z)` washboards (`reversals / total < 0.06`) and bit-exact determinism.
- [ ] **Step 2**: Run `npx vitest run tests/landscape-evolution.test.ts` → verify RED.
- [ ] **Step 3**: Implement `nestingLbc.ts` and `landscapeEvolution.ts` with preallocated scratch arrays (`FlatMinHeap`, `drainageElev`, `receiver`, `topoOrder`, `sedLoad`).
- [ ] **Step 4**: Run `npx vitest run tests/landscape-evolution.test.ts` → verify GREEN.
- [ ] **Step 5**: Commit Task 2.

---

### Task 3: Integrate Geological Time Evolution into L1 & L2 Pipelines + Surface/Overlay Upgrades
**Files:**
- Modify: `src/sim-core/region/types.ts` (add optional `timeHistory?: RegionTimeHistory` & transferables)
- Modify: `src/sim-core/region/regionPipeline.ts` (30-epoch multigrid `160→320→640`, `0→4.0 Myr`, records `RegionTimeHistory`)
- Modify: `src/sim-core/basin/types.ts` (add `BasinEpochPreviewFrame`, `BasinTimeHistory`, `BasinEvolutionCheckpoint`, `cumulativeUpliftMeters`, `cumulativeErosionMeters`, `timeMyr` & transferables)
- Modify: `src/sim-core/basin/basinProjection.ts` (initialize $t=0$ from `region.timeHistory.frames[0]` when present; keep `baselineL1Elev` as $t=4.0\text{ Myr}$ reference)
- Modify: `src/sim-core/basin/basinPipeline.ts` (nested 32-epoch multigrid `160→320→640`, live `onEpochPreview`, `extendBasinEvolution(...)`, `finalizeBasinEpoch(...)`)
- Modify: `src/sim-core/basin/basinClimateSurface.ts` & `src/viewer/basinOverlays.ts` (curvature + thick alluvial plain vs exposed rocky spur contrast + `'geological_budget'` overlay)
- Test: `tests/basin-time-nesting.test.ts`, update budget in `tests/basin-integration.test.ts` if needed (`<= 6000 ms`)

- [ ] **Step 1**: Write failing `tests/basin-time-nesting.test.ts` testing full L0 → L1 (with `RegionTimeHistory`) → L2 nested evolution, live preview frame emission, `+1.0 Myr` extension (`隆起継続` & `隆起停止` preserving L1 boundary continuity without mutating `region.timeHistory`), past-epoch finalization for L3, and cumulative uplift/erosion tracking.
- [ ] **Step 2**: Run `npx vitest run tests/basin-time-nesting.test.ts` → verify RED.
- [ ] **Step 3**: Implement L1/L2 pipeline integration, surface realism, and `'geological_budget'` overlay.
- [ ] **Step 4**: Run `npx vitest run tests/basin-time-nesting.test.ts tests/region-integration.test.ts tests/basin-integration.test.ts` → verify GREEN.
- [ ] **Step 5**: Commit Task 3.

---

### Task 4: Worker Live Streaming & Nested Time Extension Protocol
**Files:**
- Modify: `src/worker/sim.worker.ts`
- Modify: `src/worker/workerClient.ts`
- Test: `tests/worker-client.test.ts`

**Interfaces:**
- Produces:
  - `WorkerBasinEpochMessage` (`type: 'basinEpoch'`, `frame: BasinEpochPreviewFrame`)
  - `WorkerExtendBasinTimeRequest` (`type: 'extendBasinTime'`)
  - `WorkerFinalizeBasinEpochRequest` (`type: 'finalizeBasinEpoch'`)
  - `SimWorkerClient.onBasinEpoch(cb)`, `SimWorkerClient.extendBasinTime(...)`, `SimWorkerClient.finalizeBasinEpoch(...)`

- [ ] **Step 1**: Add failing tests in `tests/worker-client.test.ts` for `onBasinEpoch` streaming, `extendBasinTime` gating/cancellation, and `finalizeBasinEpoch`.
- [ ] **Step 2**: Run `npx vitest run tests/worker-client.test.ts` → verify RED.
- [ ] **Step 3**: Implement in `sim.worker.ts` and `workerClient.ts`.
- [ ] **Step 4**: Run `npx vitest run tests/worker-client.test.ts` → verify GREEN.
- [ ] **Step 5**: Commit Task 4.

---

### Task 5: `BasinScene` Live Preview & L2 Geological Timeline Controls UI
**Files:**
- Modify: `src/viewer/BasinScene.ts` (`updateEpochPreview`, `restoreFullBasin` reusing mesh buffers smoothly)
- Modify: `src/ui/BasinInspector.ts` (show cumulative uplift/erosion/sediment on L2 hover)
- Modify: `src/ui/AppShell.ts` & `src/styles.css` (L2 「地質時間コントロール」 card: Play/Pause, Epoch Slider, `+1.0 Myr` button with `隆起継続` / `隆起停止` toggle, live epoch streaming while generating, past-epoch L3 drilldown, `'geological_budget'` overlay)

- [ ] **Step 1**: Implement `BasinScene.updateEpochPreview` + `BasinInspector` geological budget fields + `AppShell` timeline controls & live streaming wiring.
- [ ] **Step 2**: Run `npm run typecheck && npm run build` → verify zero errors.
- [ ] **Step 3**: Commit Task 5.

---

### Task 6: Full Test Suite, Build, & Live Browser Visual Verification
- [ ] **Step 1**: Run full Vitest suite (`npx vitest run --maxWorkers=2`), `npm run typecheck`, `npm run build`.
- [ ] **Step 2**: Verify live in browser (`http://localhost:5173/`): L0 → L1 → L2 (watch live evolution, inspect 32 km mountain/plain/rock diversity, test timeline scrubber & Play/Pause, test `+1.0 Myr 進める`, test `'geological_budget'` overlay, drill into L3 & L4 from L2, zero console/WebGL errors).
- [ ] **Step 3**: Visually inspect final screenshots with `read_file` and compare against the user's before-screenshots & Google Earth 32 km reference; fix any visual defect before reporting.
