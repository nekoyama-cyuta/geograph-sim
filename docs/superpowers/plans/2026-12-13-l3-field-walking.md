# TerraSim Phase 2C (L3 Field / Walking Scale) Implementation Plan

**Goal:** Build Phase 2C of TerraSim — seamless drill-down from L2 (`32 km`) into a `1 km × 1 km` L3 field/walking terrain (`512×512` at 1.95 m/px or `1024×1024` at 0.98 m/px, `haloCells = 64`), featuring micro-strata/rill/talus physics, Manning river flow velocity & whitewater foam, shoreline wetness mask, walkability classification, deterministic vegetation & boulder/cobble scatter, a Three.js multi-layer PBR + Triplanar cliff texture shader, first-person 1.7 m WASD ground walk mode, and 4-tier `L0 > L1 > L2 > L3` breadcrumb UI.

**Spec:** `docs/superpowers/specs/2026-12-13-l3-field-walking-design.md`

## Global Constraints
- `src/sim-core/field/` MUST remain pure TypeScript with zero `three` or DOM imports.
- 100% deterministic from `(worldviewId, planetSeed, BasinGridState, FieldRequest)` across grids and scatter buffers.
- Physical units preserved (`meters`, `(m/yr)·km²`, `m/s`, radians, `splatWeights` sum `=== 255`, finite `moveCost`).
- Standard `512×512` (padded `640×640`) full pipeline `<= 4000 ms`.

## Review Focus
1. **L2 edge clamping (`centerCol = 0` / `W-1`)** — Zero OOB/NaN in Catmull-Rom projection; UI clamps interactive 1 km selection inside L2 bounds.
2. **Inland river sea-level floor & lake spill rim preservation** — Carry forward Phase 2B invariants into L3 hydrology & Manning velocity/foam computation.
3. **Physical scatter placement constraints** — Zero trees underwater or on >34° cliffs; boulders concentrate on talus/cliff bases; cobbles concentrate on wet riverbanks/gravel; deterministic bit-exact buffers.
4. **PBR Multi-Layer Shader & WebGL lifecycle** — `onBeforeCompile` compiles cleanly on WebGL2/SwiftShader, properly disposes `DataTexture`s/`InstancedMesh`/`Points`, pauses RAF when hidden.
5. **First-person WASD ground walk & 4-tier navigation** — Smooth 1.7 m ground following, safe keyboard focus guard (never hijack typing in `<input>`), and clean Worker cancellation/state reset across all 4 tiers.

## Tasks
1. **Task 1 (`src/sim-core/field/types.ts`, `fieldProjection.ts`, `tests/field-projection.test.ts`)**: L3 types (`WalkabilityClass`, `ScatterKind`, `FieldScatterBuffers`, `FieldGridState`, `collectFieldTransferableBuffers`) + L2→L3 clamped Catmull-Rom projection, global 3D sphere normals, and L2 river inheritance.
2. **Task 2 (`src/sim-core/field/fieldMicroRelief.ts`, `fieldHydrologyErosion.ts`, `tests/field-hydrology-erosion.test.ts`)**: Micro-strata relief, inlined L3 droplet/fluvial/talus erosion, meandering Priority-Flood + Kahn D8 flow, L3 real-width channel & sandbars, Manning velocity `flowVelocityMs` + `rapidFoam` + shoreline `wetnessMask`.
3. **Task 3 (`src/sim-core/field/fieldSurfaceWalkScatter.ts`, `fieldDiagnostics.ts`, `fieldPipeline.ts`, `tests/field-integration.test.ts`)**: Hemisphere-aware solar aspect, 17-biome + 8ch `splatWeights`, `walkability`/`moveCost`, deterministic physical scatter (trees/shrubs/grass/boulders/cobbles/outcrops), halo crop, diagnostics, and full pipeline (`512×512 <= 4000 ms`).
4. **Task 4 (`src/worker/sim.worker.ts`, `src/worker/workerClient.ts`, `src/viewer/BasinScene.ts`, `tests/worker-client.test.ts`)**: Worker `runField` + `collectFieldTransferableBuffers` + `BasinScene` terrain-conforming `1 km` cyan footprint.
5. **Task 5 (`src/viewer/fieldOverlays.ts`, `src/viewer/FieldScene.ts`)**: 9 L3 overlays, `MeshStandardMaterial.onBeforeCompile` 8ch PBR + Triplanar cliff + wetness shader, whitewater foam water mesh, vegetation `Points` + boulder/cobble `InstancedMesh`, and Orbit + 1.7 m WASD ground walk mode.
6. **Task 6 (`src/ui/FieldInspector.ts`, `src/ui/FieldDiagnosticsPanel.ts`, `src/ui/AppShell.ts`)**: 4-tier `L0 > L1 > L2 > L3` breadcrumb UI, L2→L3 drill-down card, L3 controls/walk HUD/scatter toggles, live browser visual verification, Senior Code Review & fix pass.
