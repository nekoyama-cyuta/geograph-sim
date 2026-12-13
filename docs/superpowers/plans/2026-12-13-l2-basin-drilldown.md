# TerraSim Phase 2B (L2 Basin / Valley Drill-Down) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (chosen by user) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Phase 2B of TerraSim — seamless drill-down from any point on the L1 regional terrain into a physics-based `32 km × 32 km` L2 basin/valley terrain (`512×512` at 62.5 m/px or `1024×1024` at 31.25 m/px with 64-cell halo), featuring 3D tilted/folded rock strata, real-width river channels & floodplains, solar aspect microclimate, 8-channel Unity-ready `splatWeights`, and a Three.js 3D viewer with overhead/low-fly cameras and `L0 > L1 > L2` breadcrumb navigation.

**Architecture:** Extend pure TypeScript `src/sim-core/basin/` (zero DOM/Three.js imports) taking L1 `RegionGridState` as input, performing Catmull-Rom bicubic projection with clamped coordinates, global 3D unit-sphere strata & structural relief, Euclidean meandering Priority-Flood + Kahn D8 hydrology with hydraulic-geometry real-width river carving, strata-coupled droplet hydraulic erosion + thermal talus diffusion, solar aspect microclimate, and 17-biome + 8-channel continuous `splatWeights` classification. Integrate `runBasin` into the existing Web Worker and add `BasinScene` + L1 terrain-conforming selection footprint + 3-tier breadcrumb UI.

**Tech Stack:** TypeScript, Vite, Three.js (`OrbitControls`), Web Workers (`Transferable`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-l2-basin-drilldown-design.md`

## Global Constraints

- `src/sim-core/basin/` MUST remain pure TypeScript with zero `three` or DOM imports.
- All L2 calculations MUST be deterministic from `(worldviewId, planetSeed, RegionGridState, BasinRequest)` yielding bit-identical TypedArrays.
- Elevations & water depth remain real-world meters (`0.0m` sea level, `sedimentMeters >= 0`, `waterDepthMeters >= 0`), `flowAccum` retains `(m/yr)·km²`, and `slopeRad` stores unmodified physical radians.
- `BasinGridState` stores both `surfaceCover: Uint8Array` (`0..7`) and `splatWeights: Uint8Array` (`8 * cellCount`, `0..255` normalized summing to `255` per cell).
- Default basin: `spanKm = 32`, `resolution = 512 | 1024`, `haloCells = 64` (padded `640×640` / `1152×1152` cropped to center).
- Global 3D unit-sphere coordinates keyed to `planetSeed` ensure `512×512` ↔ `1024×1024` macro consistency (`r > 0.88`).
- Performance target: Standard `512×512` (padded `640×640`) full L2 pipeline `<= 4000 ms`; Web Worker non-blocking.
- Phase 2B non-goals: L3 walking scale, first-person WASD walking, Unity file export (`TerraSimImporter.cs`), Layer 4 civilization.

## Review Focus

1. **L1 edge selection (`centerCol = 0` or `511`, `centerRow = 0` or `511`)** — Catmull-Rom bicubic projection must clamp sample coordinates safely with zero out-of-bounds reads or `NaN`s (while UI footprint clamps interactive centers inside `[halfSpanCells, W - 1 - halfSpanCells]`). *(Pinned in Task 1 & Task 5.)*
2. **Real-width river carving vs Kahn flow conservation** — Multi-cell riverbed widening must never break `sedimentMeters >= 0`, `waterDepthMeters >= 0`, or create artificial rim leaks; final `waterSurfaceMeters` must stay physically consistent. *(Pinned in Task 3.)*
3. **Southern vs Northern hemisphere `solarAspect`** — In the Northern hemisphere (`centerLat > 0`) south-facing slopes receive higher `solarAspect` (`> 0`) and warmer `tempC`; in the Southern hemisphere (`centerLat < 0`) north-facing slopes are warmer. *(Pinned in Task 5.)*
4. **8-channel `splatWeights` normalization** — Every cell's 8 weights must be valid `Uint8` values summing to exactly `255`, with `surfaceCover[i]` matching the dominant channel. *(Pinned in Task 5.)*
5. **3-tier `L0 ↔ L1 ↔ L2` navigation & Worker cancellation** — Navigating back from L2 to L1 or L0 (or cancelling mid-L2 run) must discard stale Worker outputs via `activeGenId` and preserve both L0 and L1 intact without recomputation. *(Pinned in Task 6.)*

---

## File Structure

| Path | Responsibility |
|---|---|
| `src/sim-core/basin/types.ts` | `SurfaceCoverId`, `BasinRequest`, `BasinDiagnostics`, `BasinGridState`, `BasinWorkGrid`, `createEmptyBasinState`, `collectBasinTransferableBuffers` |
| `src/sim-core/basin/basinProjection.ts` | L1→L2 Catmull-Rom bicubic interpolation (edge-clamped), global 3D sphere coords, climate/rock domain warp + smoothing, L1 river `boundaryInflow` & `riverCorridorMask` |
| `src/sim-core/basin/basinStrataRelief.ts` | 3D tilted/folded rock strata (`strataLayer` + `effectiveHardness`) and lithology-aware L2 micro-relief |
| `src/sim-core/basin/basinHydrology.ts` | 2D 8-neighbor Euclidean meandering Priority-Flood + Kahn `topoOrder` + inland lakes + hydraulic-geometry real-width river carving & `waterDepthMeters` |
| `src/sim-core/basin/basinErosion.ts` | Strata-coupled deterministic droplet hydraulic erosion, D8 Stream-Power valley carving, and rock-repose-angle thermal talus diffusion |
| `src/sim-core/basin/basinClimateSurface.ts` | Hemisphere-aware `solarAspect`, local microclimate, scale-normalized 17-biome classification, and 8ch `splatWeights` + `surfaceCover` |
| `src/sim-core/basin/basinDiagnostics.ts` | L2 quality diagnostics (L1 correlation `r`, land/water ratios, relief, slope, river coverage, biome entropy, warnings) |
| `src/sim-core/basin/basinPipeline.ts` | Full L2 orchestrator (padded work grid → projection → strata/relief → droplet & fluvial erosion → real-width rivers → aspect/biome/splat → crop → diagnostics) |
| `src/worker/sim.worker.ts`, `src/worker/workerClient.ts` | Extend Worker protocol with `runBasin` + `collectBasinTransferableBuffers` |
| `src/viewer/RegionScene.ts` | Add terrain-conforming `32 km × 32 km` L2 selection footprint |
| `src/viewer/basinOverlays.ts`, `src/viewer/BasinScene.ts` | 8 L2 overlays (multi-layer splat normal, elevation, strata, temp, precip, hydrology/depth, slope, solar aspect), strata skirt, water surface, overhead/low-fly cameras, fast heightfield picker |
| `src/ui/BasinInspector.ts`, `src/ui/BasinDiagnosticsPanel.ts`, `src/ui/AppShell.ts` | 3-tier breadcrumb (`L0 > L1 > L2`), L2 controls, L2 cell inspector & diagnostics |
| `tests/basin-*.test.ts` | Unit, physics, strata, river width, solar aspect, 8ch splat, edge clamping, determinism, and `512×512` performance tests |

---

## Tasks (M2B-1 through M2B-3)

### Task 1: `BasinGridState` Types, Catmull-Rom L1→L2 Projection & L1 River Inheritance
- **Files:** `src/sim-core/basin/types.ts`, `src/sim-core/basin/basinProjection.ts`, `tests/basin-projection.test.ts`
- **Produces:** `SurfaceCoverId`, `BasinRequest`, `BasinDiagnostics`, `BasinGridState`, `BasinWorkGrid`, `createEmptyBasinState`, `collectBasinTransferableBuffers`, `projectRegionToBasinWorkGrid(region, req, radiusKm)`
- [ ] Write failing test `tests/basin-projection.test.ts` (Catmull-Rom accuracy, L1 edge clamping at `centerCol=0` & `511`, L1 river `boundaryInflow` snapped to halo rim + `riverCorridorMask`).
- [ ] Verify RED, implement `types.ts` & `basinProjection.ts`, verify GREEN + typecheck, commit.

### Task 2: 3D Tilted/Folded Rock Strata & Lithology-Aware Micro-Relief
- **Files:** `src/sim-core/basin/basinStrataRelief.ts`, `tests/basin-strata.test.ts`
- **Produces:** `applyBasinStrataAndRelief(work, profile, planetSeed)`
- [ ] Write failing test `tests/basin-strata.test.ts` (`512↔1024` correlation `r > 0.90`, alternating hard/soft `strataLayer` & `hardness` on sedimentary slope, granite crag vs plain roughness).
- [ ] Verify RED, implement `basinStrataRelief.ts`, verify GREEN + typecheck, commit.

### Task 3: 2D Meandering Priority-Flood, Kahn D8 Flow & Real-Width River Channel Carving
- **Files:** `src/sim-core/basin/basinHydrology.ts`, `tests/basin-hydrology.test.ts`
- **Produces:** `computeBasinHydrology(work, profile, computeExtras?)`, `applyRealWidthRiverChannels(work, hydro)`
- [ ] Write failing test `tests/basin-hydrology.test.ts` (strict Kahn `topoOrder` & mass conservation, real-width multi-cell `waterDepthMeters > 0` for inherited large river, all-ocean & all-land safety).
- [ ] Verify RED, implement `basinHydrology.ts`, verify GREEN + typecheck, commit.

### Task 4: Strata-Coupled Particle Droplet Erosion, Stream-Power & Thermal Talus Diffusion
- **Files:** `src/sim-core/basin/basinErosion.ts`, `tests/basin-erosion.test.ts`
- **Produces:** `applyBasinDropletErosion(work, profile, seed, dropletCount)`, `applyBasinFluvialAndTalusErosion(work, profile, seed)`
- [ ] Write failing test `tests/basin-erosion.test.ts` (hard stratum band erodes strictly less than soft stratum band, `sedimentMeters >= 0`, bit-determinism).
- [ ] Verify RED, implement `basinErosion.ts`, verify GREEN + typecheck, commit.

### Task 5: Solar Aspect, 17-Biome & 8ch `splatWeights`, Halo Crop, Diagnostics & Full L2 Pipeline
- **Files:** `src/sim-core/basin/basinClimateSurface.ts`, `src/sim-core/basin/basinDiagnostics.ts`, `src/sim-core/basin/basinPipeline.ts`, `tests/basin-integration.test.ts`
- **Produces:** `computeBasinClimateAndSurface(work, profile)`, `computeBasinDiagnostics(state, croppedBaseline, profile)`, `runBasinPipeline(region, profile, req, radiusKm, options?)`
- [ ] Write failing test `tests/basin-integration.test.ts` (determinism, numerical sanity, L1 edge clamping `0`/`511`, L1-L2 correlation `r > 0.78`, N/S hemisphere solar aspect temperature asymmetry, `splatWeights` sum === 255 & matches `surfaceCover`, `512×512` performance `< 4000 ms`).
- [ ] Verify RED, implement `basinClimateSurface.ts`, `basinDiagnostics.ts`, `basinPipeline.ts`, verify GREEN + typecheck, commit.

### Task 6: Worker `runBasin`, L1 Selection Footprint, `BasinScene` 3D Viewer & 3-Tier UI
- **Files:** `src/worker/sim.worker.ts`, `src/worker/workerClient.ts`, `src/viewer/RegionScene.ts`, `src/viewer/basinOverlays.ts`, `src/viewer/BasinScene.ts`, `src/ui/BasinInspector.ts`, `src/ui/BasinDiagnosticsPanel.ts`, `src/ui/AppShell.ts`, `tests/worker-client.test.ts`
- [ ] Add failing `runBasin` gating/cancellation test to `tests/worker-client.test.ts`.
- [ ] Verify RED, implement Worker `runBasin`, L1 footprint, `BasinScene` (8 overlays, strata skirt, water surface, overhead/low-fly cameras, fast heightfield picker), `BasinInspector`, `BasinDiagnosticsPanel`, and `L0 > L1 > L2` UI in `AppShell`.
- [ ] Verify full Vitest suite + `npm run build` + live browser `L0 → L1 → L2` visual check + fresh Senior Code Review + fix pass.
