# TerraSim Phase 2A (L1 Region Drill-Down) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (chosen by user) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Phase 2A of TerraSim — seamless drill-down from any clicked point on the L0 planet globe into a physics-based `512 km × 512 km` L1 regional terrain (`512×512` at 1 km/px or `1024×1024` at 500 m/px with 64-cell halo) rendered in a Three.js 3D regional viewer.

**Architecture:** Extend pure TypeScript `src/sim-core/region/` (zero DOM/Three.js imports) with a cube-face L0 spatial triangle index, spherical-to-tangent barycentric projection, global-3D-sphere lithology-aware structural relief, precipitation-weighted deterministic droplet hydraulic erosion, 2D 8-neighbor Priority-Flood + D8 flow accumulation inheriting L0 `boundaryInflow`, Stream-Power carving + thermal diffusion, and scale-aware 17-biome reclassification. Execute L1 generation inside the existing Web Worker with Transferable buffers, and present it via a new Three.js `RegionScene` paired with L0 selection footprint and seamless L0↔L1 UI switching.

**Tech Stack:** TypeScript, Vite, Three.js (`OrbitControls`), Web Workers (`Transferable`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-l1-region-drilldown-design.md`

## Global Constraints

- `src/sim-core/region/` MUST remain pure TypeScript with zero `three` or DOM imports.
- All L1 calculations MUST be deterministic from `(worldviewId, planetSeed, RegionRequest)` yielding bit-identical TypedArrays.
- Elevations remain real-world meters (`0.0m` sea level, `sedimentMeters >= 0`), and `flowAccum` retains Phase 1 units `(m/yr)·km²`.
- Default region: `spanKm = 512`, `resolution = 512 | 1024`, `haloCells = 64` (padded `640×640` / `1152×1152` cropped back to center).
- Structural relief MUST sample global 3D unit-sphere coordinates keyed to planet seed so `512×512` ↔ `1024×1024` reproduces the same macro ridges, valleys, and volcanoes at 2× detail.
- Performance target: `512×512` (padded `640×640`) full L1 pipeline `<= 4000 ms`; Web Worker never blocks UI.
- Phase 2A non-goals: Unity export, L2/L3 drill-down, first-person walking camera, Layer 4 civilization.

## Review Focus

1. **Polar and antimeridian region centers (`centerLat ≈ ±88°` or `centerLon ≈ ±180°`)** — Cube-face spatial index and `getLocalTangentBasis` inverse projection must interpolate L0 triangles cleanly with zero `NaN`s or seam cracks. *(Pinned in Task 1.)*
2. **All-ocean or all-land clicked regions** — Drilling into mid-ocean or deep continental interiors must never divide by zero, hang Priority-Flood, or emit `NaN` diagnostics. *(Pinned in Task 3 & Task 5.)*
3. **Halo perimeter river inlet vs exit handling** — Injected L0 `boundaryInflow` cells on the halo rim must drain inward along the L0 valley rather than immediately escaping back out the outer halo edge. *(Pinned in Task 3.)*
4. **Resolution switch `512×512` ↔ `1024×1024` continuity** — Macro topography must remain strongly correlated (`r > 0.85`) when toggling resolution for the same L0 region. *(Pinned in Task 2 & Task 5.)*
5. **Rapid L0↔L1 switching or cancel during L1 Worker run** — Stale L1 worker results must be discarded via `activeGenId` and `requestId` gating, and returning to L0 must preserve the intact L0 globe state without re-running L0. *(Pinned in Task 6.)*

---

## File Structure

| Path | Responsibility |
|---|---|
| `src/sim-core/region/types.ts` | `RegionRequest`, `RegionDiagnostics`, `RegionGridState`, `RegionWorkGrid`, `createEmptyRegionState`, `collectRegionTransferableBuffers` |
| `src/sim-core/region/regionProjection.ts` | L0 cube-face spatial triangle index, spherical inverse projection, barycentric interpolation, L0 river corridor mask & halo `boundaryInflow` |
| `src/sim-core/region/regionRelief.ts` | Global-3D-sphere lithology/tectonics/volcanism-aware multi-frequency structural relief & gentle L0 valley guidance |
| `src/sim-core/region/regionHydrology.ts` | 2D 8-neighbor Barnes Priority-Flood, endorheic inland lakes, D8 flow accumulation (`(m/yr)·km²`) with `boundaryInflow`, physical `slopeRad` & `soilMoisture` |
| `src/sim-core/region/regionErosion.ts` | Deterministic droplet hydraulic erosion, D8 Stream-Power river carving, alluvial deposition, and rock-repose-angle thermal diffusion |
| `src/sim-core/region/regionClimateBiome.ts` | L1 elevation lapse temperature, directional local orographic precipitation/rain shadow, scale-normalized 17-biome reclassification |
| `src/sim-core/region/regionDiagnostics.ts` | L1 quality diagnostics (land ratio, hypsometry, relief std, slope stats, river coverage, biome entropy, L0-L1 correlation, warnings) |
| `src/sim-core/region/regionPipeline.ts` | Full L1 orchestrator (padded work grid → projection → relief → erosion/hydrology → climate/biome → central crop → diagnostics) |
| `src/worker/sim.worker.ts`, `src/worker/workerClient.ts` | Extend Worker protocol with `runRegion` request/response + Transferable region buffers |
| `src/viewer/PlanetScene.ts` | Add 3D spherical square Selection Footprint wireframe for pinned L0 cell |
| `src/viewer/RegionScene.ts`, `src/viewer/regionOverlays.ts` | Three.js 3D regional terrain mesh, geological skirt, specular sea plane, 7 L1 overlays, raycast picking |
| `src/ui/RegionInspector.ts`, `src/ui/RegionDiagnosticsPanel.ts`, `src/ui/AppShell.ts` | Seamless L0↔L1 mode switching, L1 controls, L1 cell inspector, L1 diagnostics |
| `tests/region-*.test.ts` | Projection, relief, hydrology, erosion, and end-to-end L1 verification tests |

---

## Milestone M2A-1: L0→L1 Projection & Structural Relief

### Task 1: `RegionGridState` Types, L0 Cube-Face Spatial Index & Barycentric Projection

**Files:**
- Create: `src/sim-core/region/types.ts`
- Create: `src/sim-core/region/regionProjection.ts`
- Test: `tests/region-projection.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `getLocalTangentBasis`, `PlanetGridState`, `WorldviewProfile`
- Produces:
  - `RegionRequest`, `RegionDiagnostics`, `RegionGridState`, `RegionWorkGrid`, `createEmptyRegionState`, `collectRegionTransferableBuffers`
  - `projectPlanetToRegionWorkGrid(grid: GeodesicGrid, planet: PlanetGridState, req: RegionRequest): RegionWorkGrid`
  - `regionPointToSphereNormal(centerLat: number, centerLon: number, dxKm: number, dyKm: number, radiusKm: number): [number, number, number]`

- [ ] **Step 1: Write failing test `tests/region-projection.test.ts`** — verifies barycentric interpolation reproduces L0 elevation smoothly (`r > 0.98`), handles polar center (`lat = 89°`, Review Focus #1) with zero NaNs, and extracts `boundaryInflow` + `riverCorridorMask` from a synthetic L0 river crossing the region.
- [ ] **Step 2: Run test to verify RED** — `npx vitest run tests/region-projection.test.ts` fails with module not found.
- [ ] **Step 3: Implement `types.ts` and `regionProjection.ts`** — build `6 × 16 × 16` cube-face triangle index cached per `GeodesicGrid`, exact azimuthal-equidistant inverse projection from `(centerLat, centerLon)` tangent basis, barycentric interpolation for all scalar/vector L0 fields, nearest-vertex `rockType`, and L0 river polyline projection for `boundaryInflow` and `riverCorridorMask`.
- [ ] **Step 4: Verify GREEN & commit** — `npx vitest run tests/region-projection.test.ts && npm run typecheck`.

---

### Task 2: Global-3D-Sphere Lithology & Tectonics Structural Relief

**Files:**
- Create: `src/sim-core/region/regionRelief.ts`
- Test: `tests/region-relief.test.ts`

**Interfaces:**
- Consumes: `RegionWorkGrid`, `createSphericalNoise`, `RockTypeId`, `WorldviewProfile`
- Produces: `applyRegionStructuralRelief(work: RegionWorkGrid, profile: WorldviewProfile, planetSeed: string): void`

- [ ] **Step 1: Write failing test `tests/region-relief.test.ts`** — verifies `512` vs `1024` (or `128` vs `256` fast test) spatial correlation `r > 0.90` (Review Focus #4), hard/high-uplift mountain relief has greater roughness/elevation gain than soft sedimentary lowland, and `riverCorridorMask` suppresses ridges along L0 river valleys.
- [ ] **Step 2: Run test to verify RED** — `npx vitest run tests/region-relief.test.ts`.
- [ ] **Step 3: Implement `regionRelief.ts`** — evaluate ridged multi-fractal orogen ridges, volcanic stratocone/caldera features, sedimentary terraces/karst, coastal ria modulation in global 3D unit-sphere coordinates `(nx, ny, nz)` stored on `work`, blended smoothly by L0 `hardness`, `upliftRate`, `volcanism`, and `riverCorridorMask`.
- [ ] **Step 4: Verify GREEN & commit** — `npx vitest run && npm run typecheck`.

---

## Milestone M2A-2: L1 Hydrology, Erosion, Local Climate/Biomes & Pipeline

### Task 3: 2D Priority-Flood (8-Neighbor), Inland Lakes & D8 Flow Accumulation

**Files:**
- Create: `src/sim-core/region/regionHydrology.ts`
- Test: `tests/region-hydrology.test.ts`

**Interfaces:**
- Consumes: `RegionWorkGrid`, `WorldviewProfile`
- Produces:
  - `RegionHydrologyResult`: `{ drainageElev: Float32Array; receiver: Int32Array; topoOrder: Int32Array }`
  - `computeRegionHydrology(work: RegionWorkGrid, profile: WorldviewProfile): RegionHydrologyResult`

- [ ] **Step 1: Write failing test `tests/region-hydrology.test.ts`** — verifies zero isolated interior micro-depressions, L0 `boundaryInflow` injected at a halo perimeter inlet propagates into a continuous high-`flowAccum` river flowing inward (Review Focus #3), large closed crater forms an inland lake, and all-ocean / all-land grids complete without NaNs (Review Focus #2).
- [ ] **Step 2: Run test to verify RED** — `npx vitest run tests/region-hydrology.test.ts`.
- [ ] **Step 3: Implement `regionHydrology.ts`** — flat binary min-heap 8-neighbor Priority-Flood seeded from ocean (`<= 0`) and non-inlet outer perimeter cells; steepest-descent D8 `receiver` (`1` vs `sqrt(2)` edge distances); reverse-pop `topoOrder`; connected-component inland lake detection; `(m/yr)·km²` `flowAccum` summing local runoff + `boundaryInflow`; physical `slopeRad` (central/max gradient) and `soilMoisture`.
- [ ] **Step 4: Verify GREEN & commit** — `npx vitest run && npm run typecheck`.

---

### Task 4: Deterministic Particle Droplet Hydraulic Erosion, Stream-Power & Thermal Diffusion

**Files:**
- Create: `src/sim-core/region/regionErosion.ts`
- Test: `tests/region-erosion.test.ts`

**Interfaces:**
- Consumes: `RegionWorkGrid`, `WorldviewProfile`, `createRng`, `computeRegionHydrology`
- Produces:
  - `applyDropletErosion(work: RegionWorkGrid, profile: WorldviewProfile, seed: string, dropletCount: number): void`
  - `applyRegionFluvialAndThermalErosion(work: RegionWorkGrid, profile: WorldviewProfile, seed: string): void`

- [ ] **Step 1: Write failing test `tests/region-erosion.test.ts`** — verifies differential erosion (soft rock `hardness=0.25` erodes strictly more than hard rock `hardness=0.90` under identical slope & precip), `sedimentMeters >= 0` everywhere, zero `NaN`/`Infinity`, and bit-determinism for identical seed.
- [ ] **Step 2: Run test to verify RED** — `npx vitest run tests/region-erosion.test.ts`.
- [ ] **Step 3: Implement `regionErosion.ts`** — fast deterministic bilinear droplet hydraulic erosion (inertia, capacity, hardness-weighted incision, 3×3 weighted brush erosion/deposition, `sedimentMeters >= 0`) followed by 3 passes of `computeRegionHydrology` + D8 Stream-Power river valley carving + repose-angle thermal diffusion.
- [ ] **Step 4: Verify GREEN & commit** — `npx vitest run && npm run typecheck`.

---

### Task 5: Local Climate, Scale-Aware 17-Biome Classifier, Halo Crop, Diagnostics & Full L1 Integration

**Files:**
- Create: `src/sim-core/region/regionClimateBiome.ts`
- Create: `src/sim-core/region/regionDiagnostics.ts`
- Create: `src/sim-core/region/regionPipeline.ts`
- Test: `tests/region-integration.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `PlanetGridState`, `WorldviewProfile`, `RegionRequest`, `projectPlanetToRegionWorkGrid`, `applyRegionStructuralRelief`, `applyRegionFluvialAndThermalErosion`, `computeRegionHydrology`
- Produces:
  - `runRegionPipeline(grid: GeodesicGrid, planet: PlanetGridState, profile: WorldviewProfile, req: RegionRequest, options?: RegionPipelineOptions): RegionGridState`
  - `computeRegionDiagnostics(state: RegionGridState, baselineL0Elev: Float32Array, profile: WorldviewProfile): RegionDiagnostics`

- [ ] **Step 1: Write failing integration test `tests/region-integration.test.ts`** — covers all 6 Spec §6 requirements: bit-determinism, numerical sanity, L0–L1 spatial correlation `r > 0.75`, halo edge integrity, regional diversity (orogen vs lowland vs coast), all-ocean edge case (Review Focus #2), and `512×512` performance `< 4000 ms`.
- [ ] **Step 2: Run test to verify RED** — `npx vitest run tests/region-integration.test.ts`.
- [ ] **Step 3: Implement `regionClimateBiome.ts`, `regionDiagnostics.ts`, and `regionPipeline.ts`** — local lapse temperature, directional windward/leeward precipitation modulation, scale-aware slope normalization for 17-biome classification (preserving physical `slopeRad`), central halo cropping into `RegionGridState`, and diagnostics computation.
- [ ] **Step 4: Verify GREEN & commit** — `npx vitest run && npm run typecheck`.

---

## Milestone M2A-3: Web Worker Extension, 3D Regional Viewer & Seamless L0↔L1 UI

### Task 6: Worker `runRegion` Protocol, L0 Selection Footprint, `RegionScene` 3D Viewer & Seamless L0↔L1 UI

**Files:**
- Modify: `src/worker/sim.worker.ts`, `src/worker/workerClient.ts`
- Modify: `src/viewer/PlanetScene.ts`
- Create: `src/viewer/regionOverlays.ts`, `src/viewer/RegionScene.ts`
- Create: `src/ui/RegionInspector.ts`, `src/ui/RegionDiagnosticsPanel.ts`
- Modify: `src/ui/AppShell.ts`, `src/styles.css`
- Modify: `tests/worker-client.test.ts`

**Interfaces:**
- Consumes: `runRegionPipeline`, `collectRegionTransferableBuffers`, `RegionRequest`, `RegionGridState`, `regionPointToSphereNormal`
- Produces:
  - `SimWorkerClient.runRegion(...)` with request-ID gating & cancellation
  - `PlanetScene.setSelectionFootprint(centerLat, centerLon, spanKm, radiusKm, exaggeration | null)`
  - `RegionScene` (`mount`, `updateRegion`, `updateVertexColors`, `setExaggeration`, `setOceanVisible`, `onCellPick`, `dispose`)
  - Seamless L0 ↔ L1 UI workflow in `AppShell`

- [ ] **Step 1: Add failing `runRegion` cancellation/gating test to `tests/worker-client.test.ts` (Review Focus #5)**
- [ ] **Step 2: Run test to verify RED** — `npx vitest run tests/worker-client.test.ts`.
- [ ] **Step 3: Implement Worker `runRegion`, L0 Selection Footprint, `RegionScene`, `regionOverlays`, `RegionInspector`, `RegionDiagnosticsPanel`, and L0↔L1 switching in `AppShell`**
- [ ] **Step 4: Verify GREEN, production build & live browser visual check** — `npx vitest run && npm run build`, then verify in live browser: click globe → see selection footprint → drill into L1 3D terrain → inspect overlays/cell inspector/diagnostics → return cleanly to L0 with zero console errors.
- [ ] **Step 5: Commit & run final whole-branch Senior Code Review.**
