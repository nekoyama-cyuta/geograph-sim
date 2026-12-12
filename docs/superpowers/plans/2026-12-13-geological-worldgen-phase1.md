# TerraSim Phase 1 (Geological Planet Worldgen L0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Phase 1 of TerraSim — a deterministic, physics-based L0 planetary geological world generator (geology/tectonics, climate/hydrology, biome/surface) with a pluggable `WorldviewProfile` engine and an interactive Three.js 3D planet viewer with 8 layer overlays, cell inspector, and quality diagnostics.

**Architecture:** Strictly separate pure TypeScript simulation logic (`src/sim-core`, zero DOM/Three.js imports) from background execution (`src/worker`, Transferable TypedArray buffers with progress and cancellation) and presentation (`src/viewer` Three.js 3D globe + `src/ui` controls/inspector/diagnostics). All cell data lives in Structure-of-Arrays (SoA) TypedArrays on a subdivided icosahedron geodesic mesh using real-world meters (sea level `0.0m`) and a seeded `xoshiro128**` PRNG.

**Tech Stack:** TypeScript, Vite, Three.js (`OrbitControls`), Web Workers (`Transferable`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-geological-worldgen-design.md`

## Global Constraints

- Target directory / active workspace: `GeographSim` (project layout matches spec §6.1: `src/sim-core`, `src/worker`, `src/viewer`, `src/ui`, `tests`).
- `src/sim-core/` MUST remain pure TypeScript with zero `three` or DOM dependencies.
- All randomness MUST use a seeded deterministic PRNG (`xoshiro128**`); identical `(worldviewId, seed, params)` MUST yield bit-identical TypedArrays.
- All elevations MUST be stored in real-world meters with sea level at `0.0m` (`elevation = bedrockMeters + sedimentMeters`, `sedimentMeters >= 0`).
- Geodesic grid defaults: Level 6 (`40,962` cells, ~60 km spacing) for Standard and Level 7 (`163,842` cells, ~30 km spacing) for High Resolution.
- `standard-fantasy` default physics constants: `radiusKm: 6371`, `gravityMs2: 9.81`, `axialTiltDeg: 23.5`, `targetLandRatio: 0.35`, `plateCount: [12, 20]`, `tectonicActivity: 1.15`, `volcanismRate: 1.0`, `baseSeaLevelTempC: 28`, `atmosphereMoisture: 1.05`, `lapseRateCPerKm: 6.5`.
- Performance targets: Level 6 full L0 pipeline `<= 5s` (target 3–5s), Level 7 `<= 20s` (target 15–20s), main thread never blocked (Web Worker), 3D viewer ~60 FPS.
- Anti-goals enforced by tests & diagnostics: no spikes/NaNs, no all-ocean/all-land collapse, no flat worlds (`>=90%` of land `<300m`), no single-pattern seeds, and physics-first generation without arbitrary cosmetic overrides.
- Phase 1 non-goals (do NOT implement): L1–L3 drilldown, Unity export / `TerraSimImporter.cs`, Layer 4 civilization/magic simulation (only `extensionStages` hook and public channels), additional worldview presets beyond `standard-fantasy` (only test fixtures).

## Review Focus

1. **Extreme UI slider inputs (`targetLandRatio` near `0.05` or `0.95`, `tectonicActivity: 0`, `erosion.epochs: 0`)** — Pipeline must complete without `NaN`, division-by-zero, or empty-land-set crashes; diagnostics must flag out-of-range warnings cleanly. *(Pinned in Task 7 & Task 9.)*
2. **Rapid re-generation or cancellation during a Worker run (especially Level 7 ~160k cells)** — Starting a new run or clicking Cancel must discard stale worker messages by request ID and never apply detached or out-of-order buffers. *(Pinned in Task 3.)*
3. **Polar vertices (`lat = ±90°`) and antimeridian (`lon = ±180°`)** — Local east/north tangent basis at `(0, ±1, 0)` must never produce `NaN`, and moisture advection across the antimeridian must have zero seam discontinuity. *(Pinned in Task 2 & Task 6.)*
4. **Degree-5 pentagon vertices (the 12 icosahedron corners) vs degree-6 hexagon vertices** — Every neighbor loop (BFS stress, advection, Priority-Flood, diffusion, slope) must use dynamic CSR bounds `neighborOffsets[i]..neighborOffsets[i+1]`, never a hardcoded count of 6. *(Pinned in Task 2 & Task 7.)*
5. **Invalid `stageOverrides` target IDs or custom Layer-4 extension channels** — Pipeline must throw a clear error if an override references an unknown stage ID, and must preserve `state.extensions` channels populated by `extensionStages`. *(Pinned in Task 3 & Task 10.)*

---

## File Structure

| Path | Responsibility |
|---|---|
| `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `index.html` | Project build, TypeScript strict config, Vite worker bundling, Vitest test runner |
| `src/sim-core/math/prng.ts` | Seeded `xoshiro128**` PRNG (`createRng`, string/number hashing, range/normal helpers) |
| `src/sim-core/worldview/types.ts` | `WorldviewProfile`, `SimulationStage`, `StageOverride`, `PlanetGridState`, `PlanetRunParams`, `PlanetDiagnostics`, enum IDs |
| `src/sim-core/worldview/standardFantasy.ts` | `standardFantasyProfile` preset (physics, 5 rock types, erosion defaults, 17 biome rules) |
| `src/sim-core/math/geodesicGrid.ts` | Subdivided icosahedron topology, CSR 5/6 adjacency, dual cell areas, edge lengths, normals, lat/lon, tangent basis |
| `src/sim-core/math/sphericalNoise.ts` | Deterministic 3D gradient / fBm noise sampled directly on unit sphere `(nx, ny, nz)` |
| `src/sim-core/pipeline/planetPipeline.ts` | L0 stage orchestrator supporting `stageOverrides`, `extensionStages`, progress events, cancellation, and Transferable packing |
| `src/sim-core/stages/geology/plates.ts` | Spherical Voronoi + warped plate partitioning, continent/ocean allocation, initial crustal elevation & shelf |
| `src/sim-core/stages/geology/tectonics.ts` | Euler-pole plate kinematics, boundary classification, geodesic distance stress propagation, trenches/orogens/rifts/island arcs, hotspot trails |
| `src/sim-core/stages/geology/lithology.ts` | Rock type (`0..4`) and erosion resistance (`hardness` `0.1..1.0`) assignment from tectonic context |
| `src/sim-core/stages/geology/isostasy.ts` | Airy-style buoyant crustal relaxation step and elevation spike guard |
| `src/sim-core/stages/climate/temperature.ts` | Latitude insolation (`axialTiltDeg`), elevation lapse rate, coast-distance continentality |
| `src/sim-core/stages/climate/atmosphere.ts` | 3-cell wind field with mountain deflection and iterative upwind moisture advection (orographic rain & rain shadow) |
| `src/sim-core/stages/hydrology/priorityFlood.ts` | Barnes et al. Priority-Flood depression filling on geodesic graph + large endorheic inland lake retention |
| `src/sim-core/stages/hydrology/rivers.ts` | Steepest-descent flow accumulation, slope angle, soil moisture, and major river polyline extraction |
| `src/sim-core/stages/hydrology/erosion.ts` | Stream-Power bedrock/sediment incision, glacial modulation, thermal diffusion, and lowland deposition |
| `src/sim-core/stages/geology/epochLoop.ts` | Coupled multi-epoch geological loop (uplift + isostasy + climate/hydrology + erosion/deposition + sea-level balance) |
| `src/sim-core/stages/biome/biomeClassifier.ts` | Data-driven biome classification from `WorldviewProfile.biomes` across 17 `standard-fantasy` biomes |
| `src/sim-core/stages/biome/diagnostics.ts` | Planet quality diagnostics (land ratio, hypsometry, biome entropy, river/lake stats, health warnings) |
| `src/worker/sim.worker.ts`, `src/worker/workerClient.ts` | Web Worker entry and typed client with request-ID gating, progress updates, cancellation, Transferable transfer |
| `src/viewer/PlanetScene.ts`, `src/viewer/overlays.ts`, `src/viewer/RiverLines.ts` | Three.js 3D displaced sphere, ocean shell, atmosphere halo, 8 overlays, wind/plate vector arrows, 3D river network, raycast picking |
| `src/ui/AppShell.ts`, `src/ui/ParameterPanel.ts`, `src/ui/CellInspector.ts`, `src/ui/DiagnosticsPanel.ts`, `src/main.ts`, `src/styles.css` | Overlay switcher, parameter controls, hover/click cell inspector, planet diagnostics display |
| `tests/*.test.ts` | Unit, physics verification, determinism, diversity, extensibility, and performance tests |

---

## Milestone 1: Foundation, Geodesic Grid & 3D Planet Viewer Shell

### Task 1: Project Scaffolding, Worldview Types & Deterministic PRNG

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `index.html`, `.gitignore`
- Create: `src/sim-core/math/prng.ts`
- Create: `src/sim-core/worldview/types.ts`
- Create: `src/sim-core/worldview/standardFantasy.ts`
- Test: `tests/prng-worldview.test.ts`

**Interfaces:**
- Consumes: none
- Produces:
  - `createRng(seed: string | number): SeededRng` with `nextFloat(): number` (`[0, 1)`), `nextInt(min: number, maxExclusive: number): number`, `nextRange(min: number, max: number): number`, `nextGaussian(): number`, `fork(salt: string): SeededRng`
  - Types in `src/sim-core/worldview/types.ts`: `SimulationLayer`, `SimulationStage<TState>`, `StageOverride`, `SimulationContext`, `RockTypeId` (`0..4`), `BoundaryTypeId` (`0..3`), `BiomeId` (`0..16`), `RockTypeDefinition`, `BiomeRuleDefinition`, `WorldviewProfile`, `PlateInfo`, `RiverPolyline`, `PlanetGridState`, `PlanetRunParams`, `PlanetDiagnostics`, `createEmptyPlanetState(cellCount: number): PlanetGridState`
  - `standardFantasyProfile: WorldviewProfile`

- [ ] **Step 1: Initialize git repo and scaffold Vite + TypeScript + Three.js + Vitest project**

Initialize git (`git init`), create `.gitignore` (`node_modules`, `dist`, `.superpowers`), `package.json` (`three`, `@types/three`, `typescript`, `vite`, `vitest`, scripts `dev`, `build`, `test`, `typecheck`), `tsconfig.json` (`strict: true`, `target: "ES2022"`, `moduleResolution: "bundler"`), `vite.config.ts`, `vitest.config.ts`, and `index.html`, then run `npm install`.

- [ ] **Step 2: Write the failing test in `tests/prng-worldview.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { createRng } from '../src/sim-core/math/prng';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';

describe('PRNG and Worldview schema', () => {
  it('produces bit-identical sequences for identical seeds and distinct sequences for forked salts', () => {
    const a = createRng('terra-42');
    const b = createRng('terra-42');
    const seqA = Array.from({ length: 16 }, () => a.nextFloat());
    const seqB = Array.from({ length: 16 }, () => b.nextFloat());
    expect(seqA).toEqual(seqB);
    expect(a.fork('plates').nextFloat()).not.toEqual(a.fork('climate').nextFloat());
  });

  it('defines standard-fantasy defaults matching the design spec', () => {
    expect(standardFantasyProfile.id).toBe('standard-fantasy');
    expect(standardFantasyProfile.planetPhysics.radiusKm).toBe(6371);
    expect(standardFantasyProfile.planetPhysics.targetLandRatio).toBe(0.35);
    expect(standardFantasyProfile.planetPhysics.plateCount).toEqual([12, 20]);
    expect(standardFantasyProfile.planetPhysics.lapseRateCPerKm).toBe(6.5);
    expect(standardFantasyProfile.lithology).toHaveLength(5);
    expect(standardFantasyProfile.biomes.length).toBeGreaterThanOrEqual(17);
  });

  it('allocates all 18 SoA TypedArray channels in PlanetGridState', () => {
    const state = createEmptyPlanetState(162);
    expect(state.bedrockMeters).toBeInstanceOf(Float32Array);
    expect(state.sedimentMeters).toBeInstanceOf(Float32Array);
    expect(state.windEast).toBeInstanceOf(Float32Array);
    expect(state.windNorth).toBeInstanceOf(Float32Array);
    expect(state.biomeId).toBeInstanceOf(Uint8Array);
    expect(state.bedrockMeters.length).toBe(162);
    expect(state.extensions).toEqual({});
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/prng-worldview.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 4: Implement `prng.ts`, `types.ts`, and `standardFantasy.ts`**

- `src/sim-core/math/prng.ts`: implement FNV-1a / SplitMix32 seed expansion into 4×`Uint32` state and `xoshiro128**` step, plus Box–Muller `nextGaussian()` and salted `fork(salt)`.
- `src/sim-core/worldview/types.ts`: define all interfaces from spec §4.1–§4.2 and all 18 TypedArray channels from spec §5.1 (`bedrockMeters`, `sedimentMeters`, `plateId`, `boundaryType`, `upliftRate`, `rockType`, `hardness`, `volcanism`, `tempC`, `precipMmYr`, `windEast`, `windNorth`, `flowAccum`, `waterSurfaceMeters`, `isLake`, `soilMoisture`, `slopeRad`, `biomeId`) plus `plates: PlateInfo[]`, `rivers: RiverPolyline[]`, `diagnostics: PlanetDiagnostics | null`, and `extensions: Record<string, Float32Array | Uint8Array>` for Layer 4.
- `src/sim-core/worldview/standardFantasy.ts`: populate `standardFantasyProfile` with spec §4.2 physics defaults, 5 rock types (granite, basalt, sedimentary, limestone, metamorphic) with hardness/repose angle/hex colors, erosion defaults (`epochs: 14`, `streamPowerK`, `thermalDiffusion`, `glacierTempThresholdC: -2`), and the 17 biome definitions from spec §5.4 with natural hex colors.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/prng-worldview.test.ts`
Expected: PASS (3/3).

- [ ] **Step 6: Commit**

```bash
git add .gitignore package.json package-lock.json tsconfig.json vite.config.ts vitest.config.ts index.html docs/superpowers/specs/2026-12-13-geological-worldgen-design.md src/sim-core/math/prng.ts src/sim-core/worldview/ tests/prng-worldview.test.ts
git commit -m "feat: scaffold TerraSim project, deterministic PRNG, and worldview types"
```

---

### Task 2: Geodesic Icosahedron Grid & Spherical Noise

**Files:**
- Create: `src/sim-core/math/geodesicGrid.ts`
- Create: `src/sim-core/math/sphericalNoise.ts`
- Test: `tests/geodesic-grid.test.ts`

**Interfaces:**
- Consumes: `createRng` (`src/sim-core/math/prng.ts`)
- Produces:
  - `GeodesicGrid` interface: `level: number`, `cellCount: number`, `radiusKm: number`, `nx/ny/nz: Float32Array`, `lat/lon: Float32Array`, `triangles: Uint32Array`, `neighborOffsets: Uint32Array`, `neighborIndices: Uint32Array`, `edgeLengthsKm: Float32Array`, `cellAreasKm2: Float32Array`, `avgEdgeKm: number`
  - `getGeodesicGrid(level: number, radiusKm?: number): GeodesicGrid` (cached by `(level, radiusKm)`)
  - `getLocalTangentBasis(nx: number, ny: number, nz: number): { east: [number, number, number]; north: [number, number, number] }` (pole-safe, zero NaNs at `(0, ±1, 0)`)
  - `createSphericalNoise(seed: string | number): { sample3D(x: number, y: number, z: number): number; fbm(x: number, y: number, z: number, octaves: number, baseFreq: number, persistence?: number, lacunarity?: number): number }`

- [ ] **Step 1: Write the failing test in `tests/geodesic-grid.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { getGeodesicGrid, getLocalTangentBasis } from '../src/sim-core/math/geodesicGrid';
import { createSphericalNoise } from '../src/sim-core/math/sphericalNoise';

describe('GeodesicGrid and SphericalNoise', () => {
  it('generates exact icosahedron subdivision counts and 5/6 neighbor topology', () => {
    const g2 = getGeodesicGrid(2, 6371);
    expect(g2.cellCount).toBe(162);
    const g4 = getGeodesicGrid(4, 6371);
    expect(g4.cellCount).toBe(2562);
    const g6 = getGeodesicGrid(6, 6371);
    expect(g6.cellCount).toBe(40962);

    let deg5 = 0;
    let deg6 = 0;
    for (let i = 0; i < g4.cellCount; i++) {
      const deg = g4.neighborOffsets[i + 1] - g4.neighborOffsets[i];
      if (deg === 5) deg5++;
      else if (deg === 6) deg6++;
      else throw new Error(`Unexpected vertex degree ${deg}`);
    }
    expect(deg5).toBe(12);
    expect(deg6).toBe(g4.cellCount - 12);
  });

  it('computes dual Voronoi cell areas summing to 4*pi*R^2 within 0.5% and symmetric edges', () => {
    const R = 6371;
    const g = getGeodesicGrid(4, R);
    let totalArea = 0;
    for (let i = 0; i < g.cellCount; i++) totalArea += g.cellAreasKm2[i];
    const sphereArea = 4 * Math.PI * R * R;
    expect(Math.abs(totalArea - sphereArea) / sphereArea).toBeLessThan(0.005);

    // Check adjacency symmetry for sample vertices including pentagon vertices 0..11
    for (let i = 0; i < 20; i++) {
      for (let e = g.neighborOffsets[i]; e < g.neighborOffsets[i + 1]; e++) {
        const j = g.neighborIndices[e];
        const jNeighbors = g.neighborIndices.subarray(g.neighborOffsets[j], g.neighborOffsets[j + 1]);
        expect(jNeighbors.includes(i)).toBe(true);
        expect(g.edgeLengthsKm[e]).toBeGreaterThan(0);
      }
    }
  });

  it('produces finite orthonormal tangent basis at the exact north and south poles (Review Focus #3)', () => {
    for (const ny of [1, -1]) {
      const { east, north } = getLocalTangentBasis(0, ny, 0);
      expect(east.every(Number.isFinite)).toBe(true);
      expect(north.every(Number.isFinite)).toBe(true);
      const eastLen = Math.hypot(...east);
      const northLen = Math.hypot(...north);
      expect(eastLen).toBeCloseTo(1, 5);
      expect(northLen).toBeCloseTo(1, 5);
    }
  });

  it('evaluates deterministic seamless spherical fBm noise', () => {
    const n1 = createSphericalNoise('seed-1');
    const n2 = createSphericalNoise('seed-1');
    expect(n1.fbm(0, 1, 0, 4, 2.0)).toBe(n2.fbm(0, 1, 0, 4, 2.0));
    // Continuous across antimeridian lon = ±pi
    const eps = 1e-4;
    const vPos = n1.fbm(-Math.cos(eps), 0, Math.sin(eps), 4, 2.0);
    const vNeg = n1.fbm(-Math.cos(eps), 0, -Math.sin(eps), 4, 2.0);
    expect(Math.abs(vPos - vNeg)).toBeLessThan(0.05);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/geodesic-grid.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `geodesicGrid.ts` and `sphericalNoise.ts`**

- `geodesicGrid.ts`: subdivide the 12-vertex/20-triangle icosahedron recursively by midpoint hashing `(min(a,b), max(a,b))` and normalizing to unit sphere. Build CSR adjacency sorted counter-clockwise around each vertex normal; compute great-circle `edgeLengthsKm = radiusKm * acos(clamp(dot(u, v), -1, 1))`; compute dual Voronoi `cellAreasKm2` as 1/3 of incident spherical triangle areas (exact partition of $4\pi R^2$); cache grids in a `Map<string, GeodesicGrid>`. In `getLocalTangentBasis`, fall back cleanly when `Math.hypot(nx, nz) < 1e-6`.
- `sphericalNoise.ts`: deterministic 3D Perlin/simplex gradient noise seeded from `createRng(seed)` permutation table so sampling on `(nx, ny, nz)` has zero pole pinching and zero antimeridian seam.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/geodesic-grid.test.ts`
Expected: PASS (4/4).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/math/geodesicGrid.ts src/sim-core/math/sphericalNoise.ts tests/geodesic-grid.test.ts
git commit -m "feat: add subdivided icosahedron geodesic grid and spherical fBm noise"
```

---

### Task 3: Pipeline Runner, Web Worker Bridge & Initial 3D Planet Viewer Shell

**Files:**
- Create: `src/sim-core/pipeline/planetPipeline.ts`
- Create: `src/worker/sim.worker.ts`
- Create: `src/worker/workerClient.ts`
- Create: `src/viewer/PlanetScene.ts`
- Create: `src/ui/AppShell.ts`
- Create: `src/main.ts`
- Create: `src/styles.css`
- Test: `tests/pipeline.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `getGeodesicGrid`, `WorldviewProfile`, `PlanetGridState`, `PlanetRunParams`, `SimulationStage`, `StageOverride`, `createEmptyPlanetState`, `createRng`
- Produces:
  - `runPlanetPipeline(grid: GeodesicGrid, profile: WorldviewProfile, params: PlanetRunParams, options?: PipelineRunOptions): PlanetGridState`
  - `buildDefaultStages(): SimulationStage<PlanetGridState>[]` (initially empty/placeholder registry expanded in M2–M4)
  - `collectTransferableBuffers(state: PlanetGridState): ArrayBuffer[]`
  - `createSimWorkerClient(): SimWorkerClient` with `run(params, profile): Promise<WorkerRunResult>`, `cancel()`, `onProgress(cb)`
  - `PlanetScene` class (`mount(container)`, `updatePlanet(grid, state, overlayId)`, `setExaggeration(factor)`, `onCellPick(cb)`, `dispose()`)

- [ ] **Step 1: Write the failing test in `tests/pipeline.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { runPlanetPipeline, collectTransferableBuffers } from '../src/sim-core/pipeline/planetPipeline';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import type { SimulationStage, PlanetGridState } from '../src/sim-core/worldview/types';

describe('Planet pipeline orchestration', () => {
  it('applies stageOverrides (replace) and appends worldview extensionStages', () => {
    const grid = getGeodesicGrid(2, 6371);
    const order: string[] = [];
    const baseStages: SimulationStage<PlanetGridState>[] = [
      { id: 's1', layer: 'geology', reads: [], writes: ['bedrockMeters'], run: (s) => { order.push('s1'); s.bedrockMeters.fill(100); } },
      { id: 's2', layer: 'climate_hydrology', reads: ['bedrockMeters'], writes: ['tempC'], run: (s) => { order.push('s2'); s.tempC.fill(15); } },
    ];
    const customProfile = {
      ...standardFantasyProfile,
      stageOverrides: [{
        targetStageId: 's1',
        mode: 'replace' as const,
        stage: { id: 's1-custom', layer: 'geology' as const, reads: [], writes: ['bedrockMeters'], run: (s: PlanetGridState) => { order.push('s1-custom'); s.bedrockMeters.fill(250); } },
      }],
      extensionStages: [{
        id: 'mana-ley',
        layer: 'worldview_extension' as const,
        reads: ['bedrockMeters'],
        writes: ['extensions.mana'],
        run: (s: PlanetGridState) => {
          order.push('mana-ley');
          const mana = new Float32Array(grid.cellCount).fill(0.8);
          s.extensions['mana'] = mana;
        },
      }],
    };
    const state = runPlanetPipeline(grid, customProfile, { seed: 'p1', subdivisionLevel: 2 }, { stages: baseStages });
    expect(order).toEqual(['s1-custom', 's2', 'mana-ley']);
    expect(state.bedrockMeters[0]).toBe(250);
    expect(state.extensions['mana']?.[0]).toBeCloseTo(0.8, 5);
    expect(collectTransferableBuffers(state).length).toBeGreaterThanOrEqual(19);
  });

  it('throws on unknown stageOverrides targetStageId (Review Focus #5)', () => {
    const grid = getGeodesicGrid(2, 6371);
    const badProfile = {
      ...standardFantasyProfile,
      stageOverrides: [{ targetStageId: 'nonexistent', mode: 'skip' as const }],
    };
    expect(() => runPlanetPipeline(grid, badProfile, { seed: 'p1', subdivisionLevel: 2 }, { stages: [] })).toThrow(/nonexistent/);
  });

  it('aborts cleanly between stages when cancellation token triggers (Review Focus #2)', () => {
    const grid = getGeodesicGrid(2, 6371);
    let cancelled = false;
    const stages: SimulationStage<PlanetGridState>[] = [
      { id: 's1', layer: 'geology', reads: [], writes: [], run: () => { cancelled = true; } },
      { id: 's2', layer: 'geology', reads: [], writes: ['bedrockMeters'], run: (s) => { s.bedrockMeters.fill(999); } },
    ];
    expect(() =>
      runPlanetPipeline(grid, standardFantasyProfile, { seed: 'p1', subdivisionLevel: 2 }, { stages, isCancelled: () => cancelled }),
    ).toThrow(/cancelled/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/pipeline.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `planetPipeline.ts`, Web Worker bridge, `PlanetScene.ts`, and initial `AppShell.ts`**

- `planetPipeline.ts`: apply `stageOverrides` (`replace`, `skip`, `before`, `after`) validating every `targetStageId` exists; append `profile.extensionStages`; execute sequentially with `isCancelled()` checks and `onProgress({ stageId, layer, index, total, progress01 })`; export `collectTransferableBuffers(state)` collecting all unique `ArrayBuffer`s across the 18 TypedArrays and `state.extensions`.
- `src/worker/sim.worker.ts` & `src/worker/workerClient.ts`: run `runPlanetPipeline` off-thread using `requestId` gating so cancelling or launching a newer run ignores stale messages and transfers buffers zero-copy.
- `src/viewer/PlanetScene.ts`: Three.js WebGLRenderer, PerspectiveCamera, OrbitControls, displaced geodesic BufferGeometry (`position`, `normal`, `color` attributes), semi-transparent ocean sphere at radius `1.0`, atmospheric rim glow shader sphere, directional sun + ambient light, raycaster hover/click mapping intersected triangle to nearest vertex cell index.
- `src/ui/AppShell.ts` & `src/main.ts`: clean dark-themed sidebar + full-viewport canvas, seed input + randomize, Standard (L6) / High (L7) selector, exaggeration slider (`1x..30x`), progress bar + cancel button.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/pipeline.test.ts && npm run typecheck`
Expected: PASS (3/3 tests, 0 TS errors).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/pipeline/ src/worker/ src/viewer/ src/ui/ src/main.ts src/styles.css tests/pipeline.test.ts
git commit -m "feat: add L0 pipeline runner, Web Worker bridge, and 3D planet viewer shell"
```

---

## Milestone 2: Layer 1 — Geology, Plate Tectonics, Volcanism & Lithology

### Task 4: Plate Partitioning, Kinematics & Boundary Stress / Volcanism

**Files:**
- Create: `src/sim-core/stages/geology/plates.ts`
- Create: `src/sim-core/stages/geology/tectonics.ts`
- Modify: `src/sim-core/pipeline/planetPipeline.ts` (register Layer 1 stages in `buildDefaultStages`)
- Test: `tests/geology-tectonics.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `getLocalTangentBasis`, `createSphericalNoise`, `WorldviewProfile`, `PlanetGridState`, `SimulationContext`
- Produces:
  - `platePartitionStage: SimulationStage<PlanetGridState>` (`id: 'geology.plates'`)
  - `tectonicsStressStage: SimulationStage<PlanetGridState>` (`id: 'geology.tectonics'`)

- [ ] **Step 1: Write the failing test in `tests/geology-tectonics.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState, BoundaryTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { createRng } from '../src/sim-core/math/prng';
import { platePartitionStage } from '../src/sim-core/stages/geology/plates';
import { tectonicsStressStage } from '../src/sim-core/stages/geology/tectonics';

describe('Layer 1 Plate Tectonics and Boundary Stress', () => {
  it('creates convergent mountain belts significantly higher than plate interiors (Spec §7.2 Orogeny)', () => {
    const grid = getGeodesicGrid(5, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    const ctx = { grid, profile: standardFantasyProfile, params: { seed: 'orogeny-1', subdivisionLevel: 5 }, rng: createRng('orogeny-1') };
    platePartitionStage.run(state, ctx);
    tectonicsStressStage.run(state, ctx);

    let convSum = 0, convCount = 0;
    let intSum = 0, intCount = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      if (state.plates[state.plateId[i]].isContinental) {
        if (state.boundaryType[i] === BoundaryTypeId.Convergent) {
          convSum += state.bedrockMeters[i];
          convCount++;
        } else if (state.boundaryType[i] === BoundaryTypeId.Interior) {
          intSum += state.bedrockMeters[i];
          intCount++;
        }
      }
    }
    expect(convCount).toBeGreaterThan(20);
    expect(convSum / convCount).toBeGreaterThan(intSum / intCount + 500);
  });

  it('generates oceanic trenches, hotspot volcanism, and keeps values finite when tectonicActivity=0', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    const ctx = { grid, profile: standardFantasyProfile, params: { seed: 'volcano-7', subdivisionLevel: 4 }, rng: createRng('volcano-7') };
    platePartitionStage.run(state, ctx);
    tectonicsStressStage.run(state, ctx);

    let minBedrock = Infinity, maxVolc = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      expect(Number.isFinite(state.bedrockMeters[i])).toBe(true);
      expect(Number.isFinite(state.upliftRate[i])).toBe(true);
      if (state.bedrockMeters[i] < minBedrock) minBedrock = state.bedrockMeters[i];
      if (state.volcanism[i] > maxVolc) maxVolc = state.volcanism[i];
    }
    expect(minBedrock).toBeLessThan(-4500);
    expect(maxVolc).toBeGreaterThan(0.3);

    // Zero tectonic activity edge case
    const calmProfile = { ...standardFantasyProfile, planetPhysics: { ...standardFantasyProfile.planetPhysics, tectonicActivity: 0 } };
    const calmState = createEmptyPlanetState(grid.cellCount);
    const calmCtx = { grid, profile: calmProfile, params: { seed: 'calm-1', subdivisionLevel: 4 }, rng: createRng('calm-1') };
    platePartitionStage.run(calmState, calmCtx);
    tectonicsStressStage.run(calmState, calmCtx);
    expect(calmState.bedrockMeters.every(Number.isFinite)).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/geology-tectonics.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `plates.ts` and `tectonics.ts`**

- `plates.ts`: sample `N` in `[plateCount[0], plateCount[1]]` via jittered Fibonacci sphere; warp each cell normal with 3D low-frequency spherical fBm (`warpAmp ~ 0.18`) and assign nearest seed (`plateId`); greedily assign continental flag to plates (with random ordering + small microcontinent/sub-plate shelf adjustment) until continental area matches `targetLandRatio`; initialize `bedrockMeters` to `+200..+600m` (continental + multi-scale intra-plate craton/basin relief) and `-4200..-3600m` (oceanic), smoothing continental margins across ~150–300 km to form continental shelves.
- `tectonics.ts`: give each plate a deterministic unit Euler pole and angular velocity `omega`; for each boundary edge `(i, j)` compute linear velocities `v = omega × p`, relative velocity `dv = v_i - v_j`, normal convergence `conv = dot(dv, dir_ij)`, and shear `shear = |dv - conv * dir_ij|`. Classify `boundaryType` (`Convergent`, `Divergent`, `Transform`). Run multi-source geodesic BFS up to ~900 km carrying decaying normal/shear stress and crust-pair type (`C-C`, `O-C`, `O-O`) to populate `upliftRate`, `volcanism`, and initial tectonic relief:
  - `C-C` convergent: broad Himalayan uplift & plateau (`+2000..+5500m`, high `upliftRate`).
  - `O-C` convergent: trench on oceanic side (down to `-8000m`), Andean volcanic cordillera on continental side (`volcanism` high).
  - `O-O` convergent: trench + volcanic island arc on overriding plate.
  - Divergent: mid-ocean ridge (`+1200..+2000m` above abyssal plain) or continental rift valley (`-800..-1800m`) + rift shoulders & basaltic volcanism.
  - Hotspots: place `4..8` mantle plumes scaled by `volcanismRate`, trace `5..9` age-decaying volcanic cones opposite the plate's motion vector.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/geology-tectonics.test.ts`
Expected: PASS (2/2).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/stages/geology/plates.ts src/sim-core/stages/geology/tectonics.ts src/sim-core/pipeline/planetPipeline.ts tests/geology-tectonics.test.ts
git commit -m "feat: implement spherical plate partitioning, kinematics, boundary stress, and hotspots"
```

---

### Task 5: Lithology, Hardness, Isostasy & Geology Overlays + Cell Inspector

**Files:**
- Create: `src/sim-core/stages/geology/lithology.ts`
- Create: `src/sim-core/stages/geology/isostasy.ts`
- Create: `src/viewer/overlays.ts`
- Create: `src/ui/CellInspector.ts`
- Modify: `src/sim-core/pipeline/planetPipeline.ts`
- Modify: `src/viewer/PlanetScene.ts`
- Modify: `src/ui/AppShell.ts`
- Test: `tests/geology-lithology.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `PlanetGridState`, `WorldviewProfile`, `RockTypeId`, `BoundaryTypeId`, `PlanetScene`
- Produces:
  - `lithologyStage: SimulationStage<PlanetGridState>` (`id: 'geology.lithology'`)
  - `isostasyStage: SimulationStage<PlanetGridState>` (`id: 'geology.isostasy'`)
  - `applyIsostasyStep(grid: GeodesicGrid, state: PlanetGridState, strength: number): void`
  - `OverlayMode`: `'normal' | 'elevation' | 'plates' | 'lithology' | 'temperature' | 'precipitation' | 'hydrology' | 'biome'`
  - `computeOverlayColors(grid: GeodesicGrid, state: PlanetGridState, profile: WorldviewProfile, mode: OverlayMode): Float32Array` (RGB per cell)
  - `CellInspector` UI component (`update(grid, state, profile, cellIndex | null)`)

- [ ] **Step 1: Write the failing test in `tests/geology-lithology.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState, RockTypeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { createRng } from '../src/sim-core/math/prng';
import { platePartitionStage } from '../src/sim-core/stages/geology/plates';
import { tectonicsStressStage } from '../src/sim-core/stages/geology/tectonics';
import { lithologyStage } from '../src/sim-core/stages/geology/lithology';
import { isostasyStage, applyIsostasyStep } from '../src/sim-core/stages/geology/isostasy';

describe('Lithology and Isostasy', () => {
  it('assigns valid rock types and hardness [0.1, 1.0] reflecting tectonic zones', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    const ctx = { grid, profile: standardFantasyProfile, params: { seed: 'litho-1', subdivisionLevel: 4 }, rng: createRng('litho-1') };
    platePartitionStage.run(state, ctx);
    tectonicsStressStage.run(state, ctx);
    lithologyStage.run(state, ctx);

    let orogenHardSum = 0, orogenCount = 0;
    let lowlandHardSum = 0, lowlandCount = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      expect(state.hardness[i]).toBeGreaterThanOrEqual(0.1);
      expect(state.hardness[i]).toBeLessThanOrEqual(1.0);
      if (state.bedrockMeters[i] > 2000 && state.volcanism[i] < 0.3) {
        expect([RockTypeId.Granite, RockTypeId.Metamorphic]).toContain(state.rockType[i]);
        orogenHardSum += state.hardness[i];
        orogenCount++;
      } else if (state.bedrockMeters[i] > 0 && state.bedrockMeters[i] < 400 && state.volcanism[i] < 0.2) {
        lowlandHardSum += state.hardness[i];
        lowlandCount++;
      }
    }
    if (orogenCount > 0 && lowlandCount > 0) {
      expect(orogenHardSum / orogenCount).toBeGreaterThan(lowlandHardSum / lowlandCount);
    }
  });

  it('smooths unphysical single-cell spikes via isostasy without collapsing mountain ranges', () => {
    const grid = getGeodesicGrid(3, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    state.bedrockMeters.fill(500);
    state.bedrockMeters[0] = 9500; // artificial single-cell needle
    applyIsostasyStep(grid, state, 0.35);
    expect(state.bedrockMeters[0]).toBeLessThan(8500);
    expect(state.bedrockMeters[0]).toBeGreaterThan(3000);

    const ctx = { grid, profile: standardFantasyProfile, params: { seed: 'iso-1', subdivisionLevel: 3 }, rng: createRng('iso-1') };
    isostasyStage.run(state, ctx);
    expect(state.bedrockMeters.every(Number.isFinite)).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/geology-lithology.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `lithology.ts`, `isostasy.ts`, `overlays.ts`, and `CellInspector.ts`**

- `lithology.ts`: assign `Metamorphic`/`Granite` (`0.75..0.95`) to high-uplift/convergent orogenic cores, `Basalt` (`0.65..0.80`) to oceanic crust and volcanic zones (`volcanism > 0.35`), and `Sedimentary`/`Limestone` (`0.25..0.55`) to continental lowlands, basins, and shallow shelves with subtle noise variation clamped to `[0.1, 1.0]`.
- `isostasy.ts`: compute buoyant lithospheric flexural relaxation (2–3 weighted Laplacian passes over neighbor elevation contrast + sediment load compensation $\Delta b = -(\rho_s / \rho_m)\Delta s$ with $\rho_s/\rho_m \approx 0.72$, clamping elevation within `[-11000, +10000]` m).
- `overlays.ts`: implement color mappers for `elevation` (hypsometric ramp from abyssal blue to alpine snow), `plates` (plate colors + convergent red / divergent cyan / transform amber boundaries), and `lithology` (rock colors modulated by `hardness`), plus stubs for remaining overlays.
- `PlanetScene.ts` & `CellInspector.ts`: add plate-velocity vector arrow overlay when `plates` mode is active, and mount the hover/click cell inspector showing lat/lon, elevation, sediment, plate ID/crust type, boundary, rock type, hardness, volcanism, and climate/hydrology/biome fields.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/geology-lithology.test.ts && npm run typecheck`
Expected: PASS (2/2 tests, 0 TS errors).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/stages/geology/lithology.ts src/sim-core/stages/geology/isostasy.ts src/sim-core/pipeline/planetPipeline.ts src/viewer/ src/ui/ tests/geology-lithology.test.ts
git commit -m "feat: add lithology, isostasy, geology overlays, and cell inspector"
```

---

## Milestone 3: Layer 2 — Climate, Rain Shadow, Hydrology & Coupled Erosion

### Task 6: Climate Model — Temperature, Atmospheric Circulation & Orographic Moisture Transport

**Files:**
- Create: `src/sim-core/stages/climate/temperature.ts`
- Create: `src/sim-core/stages/climate/atmosphere.ts`
- Modify: `src/sim-core/pipeline/planetPipeline.ts`
- Test: `tests/climate.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `getLocalTangentBasis`, `PlanetGridState`, `WorldviewProfile`
- Produces:
  - `temperatureStage: SimulationStage<PlanetGridState>` (`id: 'climate.temperature'`)
  - `atmosphereStage: SimulationStage<PlanetGridState>` (`id: 'climate.atmosphere'`)
  - `computeClimateFields(grid: GeodesicGrid, state: PlanetGridState, profile: WorldviewProfile): void` (reusable inside epoch loop)

- [ ] **Step 1: Write the failing test in `tests/climate.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { computeClimateFields } from '../src/sim-core/stages/climate/atmosphere';

describe('Layer 2 Climate and Orographic Rain Shadow', () => {
  it('produces significantly more rain on windward mountain slopes than leeward slopes (Spec §7.2 Rain Shadow)', () => {
    const grid = getGeodesicGrid(5, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    // Synthetic mid-latitude continent (35°N..55°N, lon -20°..+40°) with a tall N-S mountain ridge at lon 0°
    // Westerlies blow west -> east (+lon), so windward is west (-15°..-2°) and leeward is east (+3°..+25°)
    for (let i = 0; i < grid.cellCount; i++) {
      const latDeg = (grid.lat[i] * 180) / Math.PI;
      const lonDeg = (grid.lon[i] * 180) / Math.PI;
      if (latDeg >= 32 && latDeg <= 58 && lonDeg >= -18 && lonDeg <= 35) {
        const ridge = Math.exp(-((lonDeg / 4.5) ** 2)) * 3800;
        state.bedrockMeters[i] = 300 + ridge;
      } else {
        state.bedrockMeters[i] = -3500;
      }
    }

    computeClimateFields(grid, state, standardFantasyProfile);

    let windwardSum = 0, windwardN = 0;
    let leewardSum = 0, leewardN = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      const latDeg = (grid.lat[i] * 180) / Math.PI;
      const lonDeg = (grid.lon[i] * 180) / Math.PI;
      if (latDeg >= 38 && latDeg <= 52) {
        if (lonDeg >= -12 && lonDeg <= -1) { windwardSum += state.precipMmYr[i]; windwardN++; }
        if (lonDeg >= 4 && lonDeg <= 22) { leewardSum += state.precipMmYr[i]; leewardN++; }
      }
    }
    expect(windwardN).toBeGreaterThan(10);
    expect(leewardN).toBeGreaterThan(10);
    expect(windwardSum / windwardN).toBeGreaterThan((leewardSum / leewardN) * 1.6);
  });

  it('respects latitude & elevation temperature gradients and stays finite at poles and antimeridian (Review Focus #3)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    state.bedrockMeters.fill(200);
    computeClimateFields(grid, state, standardFantasyProfile);

    let eqSum = 0, eqN = 0, poleSum = 0, poleN = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      expect(Number.isFinite(state.tempC[i])).toBe(true);
      expect(Number.isFinite(state.precipMmYr[i])).toBe(true);
      expect(Number.isFinite(state.windEast[i])).toBe(true);
      expect(Number.isFinite(state.windNorth[i])).toBe(true);
      expect(state.precipMmYr[i]).toBeGreaterThanOrEqual(0);
      const absLat = Math.abs((grid.lat[i] * 180) / Math.PI);
      if (absLat < 10) { eqSum += state.tempC[i]; eqN++; }
      if (absLat > 75) { poleSum += state.tempC[i]; poleN++; }
    }
    expect(eqSum / eqN).toBeGreaterThan(poleSum / poleN + 25);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/climate.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `temperature.ts` and `atmosphere.ts`**

- `temperature.ts`: compute coast-distance via multi-source BFS from ocean/lake cells; compute `tempC` from latitude insolation (`baseSeaLevelTempC - tempSpan * sin(lat)^2`, modulated by `axialTiltDeg`), minus `max(0, elevKm) * lapseRateCPerKm`, minus mild continental cooling/extremity proportional to interior distance.
- `atmosphere.ts`: construct smooth 3-cell wind field (`windEast`, `windNorth`: trade winds `0..30°` westward + equatorward, westerlies `30..60°` eastward + poleward, polar easterlies `60..90°` westward), deflect wind slightly around steep topographic gradients (`>1500m`). Run `24..36` iterative upwind advection steps on the geodesic graph:
  - Gather incoming moisture from upwind neighbors weighted by positive dot product `dot(neighborWind, edgeDir)`.
  - Over ocean/lakes, replenish moisture toward Clausius–Clapeyron-like saturation capacity `sat(tempC) * atmosphereMoisture`.
  - Over land, compute saturation cap reduced by elevation cooling + upward slope adiabatic condensation (`max(0, elev_i - elev_upwind)`); precipitate excess moisture + baseline convective fraction into `precipMmYr`, carrying only remaining moisture leeward so mountain barriers naturally dry out downwind cells.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/climate.test.ts`
Expected: PASS (2/2).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/stages/climate/ src/sim-core/pipeline/planetPipeline.ts tests/climate.test.ts
git commit -m "feat: implement latitude/elevation temperature, 3-cell winds, and orographic moisture advection"
```

---

### Task 7: Hydrology — Priority-Flood, Inland Lakes & River Flow Accumulation

**Files:**
- Create: `src/sim-core/stages/hydrology/priorityFlood.ts`
- Create: `src/sim-core/stages/hydrology/rivers.ts`
- Modify: `src/sim-core/pipeline/planetPipeline.ts`
- Test: `tests/hydrology.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `PlanetGridState`, `WorldviewProfile`
- Produces:
  - `PriorityFloodResult`: `{ drainageElev: Float32Array; receiver: Int32Array; topoOrder: Int32Array }`
  - `runPriorityFlood(grid: GeodesicGrid, state: PlanetGridState, minLakeCells?: number): PriorityFloodResult`
  - `computeHydrology(grid: GeodesicGrid, state: PlanetGridState, profile: WorldviewProfile): PriorityFloodResult`
  - `extractMajorRivers(grid: GeodesicGrid, state: PlanetGridState, receiver: Int32Array, minFlow?: number): RiverPolyline[]`
  - `hydrologyStage: SimulationStage<PlanetGridState>` (`id: 'hydrology.network'`)

- [ ] **Step 1: Write the failing test in `tests/hydrology.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { runPriorityFlood } from '../src/sim-core/stages/hydrology/priorityFlood';
import { computeHydrology } from '../src/sim-core/stages/hydrology/rivers';

describe('Hydrology Priority-Flood and Flow Accumulation', () => {
  it('eliminates all non-lake isolated micro-depressions on land (Spec §7.2 Continuity)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    // Hemisphere continent with bumpy pits and a large endorheic basin
    for (let i = 0; i < grid.cellCount; i++) {
      if (grid.ny[i] > 0) {
        const pit = (i % 17 === 0) ? -120 : 0; // micro-depressions
        state.bedrockMeters[i] = 200 + grid.ny[i] * 2000 + pit;
      } else {
        state.bedrockMeters[i] = -2000;
      }
      state.precipMmYr[i] = 800;
    }

    const res = computeHydrology(grid, state, standardFantasyProfile);

    let isolatedPits = 0;
    for (let i = 0; i < grid.cellCount; i++) {
      const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
      if (elev > 0 && state.isLake[i] === 0) {
        if (res.receiver[i] < 0) isolatedPits++;
        else expect(res.drainageElev[res.receiver[i]]).toBeLessThan(res.drainageElev[i]);
      }
    }
    expect(isolatedPits).toBe(0);
  });

  it('retains a large deep inland basin as an inland lake and handles all-ocean/all-land grids (Review Focus #1 & #4)', () => {
    const grid = getGeodesicGrid(4, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    for (let i = 0; i < grid.cellCount; i++) {
      if (grid.ny[i] > 0.1) {
        // Large crater/basin centered at north pole (0, 1, 0) — includes degree-5 pentagon vertex
        const dist = Math.acos(Math.min(1, Math.max(-1, grid.ny[i])));
        state.bedrockMeters[i] = dist < 0.35 ? 300 : 1200;
      } else {
        state.bedrockMeters[i] = -2000;
      }
      state.precipMmYr[i] = 600;
    }
    computeHydrology(grid, state, standardFantasyProfile);
    let lakeCells = 0;
    for (let i = 0; i < grid.cellCount; i++) if (state.isLake[i] === 1) lakeCells++;
    expect(lakeCells).toBeGreaterThan(5);

    // All-ocean and all-land extreme edge cases must not hang or produce NaN
    for (const fillElev of [-3000, 500]) {
      const ext = createEmptyPlanetState(grid.cellCount);
      ext.bedrockMeters.fill(fillElev);
      ext.precipMmYr.fill(500);
      const r = runPriorityFlood(grid, ext);
      expect(r.drainageElev.every(Number.isFinite)).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/hydrology.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `priorityFlood.ts` and `rivers.ts`**

- `priorityFlood.ts`: implement a fast binary min-heap Priority-Flood (Barnes et al., 2014) over the CSR geodesic graph:
  - Seed heap with all ocean cells (`elev <= 0`), or the global lowest cell if all-land (`Review Focus #1`).
  - Pop lowest `(elev, cell)`, visit neighbors via `neighborOffsets[u]..neighborOffsets[u+1]`. If neighbor `v` has `rawElev <= curElev`, record depression depth `fillDepth = curElev - rawElev` and set `drainageElev[v] = curElev + eps` (`eps = 1e-3`) while pointing `receiver[v] = u`.
  - Group connected filled cells with depth `> 40m`; components with cell count `>= minLakeCells` (e.g., `8` at L6, scaled by level) and positive net runoff become inland lakes (`isLake = 1`, `waterSurfaceMeters = spillElev`); smaller pits are silently resolved by `drainageElev`.
  - Produce `topoOrder` (indices sorted by `drainageElev` descending) for iterative non-recursive accumulation.
- `rivers.ts`: iterate `topoOrder` to accumulate `flowAccum[u] += (precipMmYr[u] / 1000) * cellAreasKm2[u]` into `receiver[u]`; compute `slopeRad[u]` from max/receiver gradient `atan(|dz| / edgeMeters)`; compute `soilMoisture[u]` in `[0, 1]` from precipitation, normalized `log(1 + flowAccum)`, low slope, and lake/coast adjacency; extract top river polylines from headwaters above flow threshold down to ocean/lake.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/hydrology.test.ts`
Expected: PASS (2/2).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/stages/hydrology/priorityFlood.ts src/sim-core/stages/hydrology/rivers.ts src/sim-core/pipeline/planetPipeline.ts tests/hydrology.test.ts
git commit -m "feat: implement Priority-Flood depression resolution, inland lakes, and river flow accumulation"
```

---

### Task 8: Coupled Geological Epoch Loop (Stream-Power Erosion & Deposition) + Climate/Hydrology Overlays

**Files:**
- Create: `src/sim-core/stages/hydrology/erosion.ts`
- Create: `src/sim-core/stages/geology/epochLoop.ts`
- Create: `src/viewer/RiverLines.ts`
- Modify: `src/sim-core/pipeline/planetPipeline.ts`
- Modify: `src/viewer/overlays.ts`
- Modify: `src/viewer/PlanetScene.ts`
- Test: `tests/erosion-epochs.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `PlanetGridState`, `WorldviewProfile`, `applyIsostasyStep`, `computeClimateFields`, `computeHydrology`, `extractMajorRivers`, `PriorityFloodResult`
- Produces:
  - `applyErosionDepositionStep(grid: GeodesicGrid, state: PlanetGridState, hydro: PriorityFloodResult, profile: WorldviewProfile, dt?: number): void`
  - `geologicalEpochStage: SimulationStage<PlanetGridState>` (`id: 'geology.epochs'`)
  - `buildRiverLinesGroup(grid: GeodesicGrid, state: PlanetGridState, exaggeration: number): THREE.Group`

- [ ] **Step 1: Write the failing test in `tests/erosion-epochs.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { computeHydrology } from '../src/sim-core/stages/hydrology/rivers';
import { applyErosionDepositionStep } from '../src/sim-core/stages/hydrology/erosion';

describe('Stream-Power Differential Erosion and Deposition', () => {
  it('erodes soft rock strictly more than hard rock under identical slope and flow (Spec §7.2 Differential Erosion)', () => {
    const grid = getGeodesicGrid(3, 6371);

    const runWithHardness = (hardness: number) => {
      const state = createEmptyPlanetState(grid.cellCount);
      for (let i = 0; i < grid.cellCount; i++) {
        state.bedrockMeters[i] = grid.ny[i] > 0 ? 500 + grid.ny[i] * 2500 : -2000;
        state.hardness[i] = hardness;
        state.precipMmYr[i] = 1200;
        state.tempC[i] = 15;
      }
      const before = new Float32Array(state.bedrockMeters);
      const hydro = computeHydrology(grid, state, standardFantasyProfile);
      applyErosionDepositionStep(grid, state, hydro, standardFantasyProfile, 1.0);
      let totalIncision = 0;
      for (let i = 0; i < grid.cellCount; i++) {
        if (before[i] > 1000) totalIncision += Math.max(0, before[i] - state.bedrockMeters[i]);
        expect(state.sedimentMeters[i]).toBeGreaterThanOrEqual(0);
      }
      return totalIncision;
    };

    const softIncision = runWithHardness(0.25);
    const hardIncision = runWithHardness(0.9);
    expect(softIncision).toBeGreaterThan(hardIncision * 1.5);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/erosion-epochs.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `erosion.ts`, `epochLoop.ts`, `RiverLines.ts`, and climate/hydrology overlays**

- `erosion.ts`:
  - For each land non-lake cell `u` with downstream `receiver[u] = r`: compute slope `S = max(0, (elev[u] - elev[r]) / edgeMeters)`, discharge `Q = flowAccum[u]`, erodibility `K_eff = streamPowerK * (1.25 - hardness[u])` (boosted slightly in glacial zones `tempC <= glacierTempThresholdC` to carve U-valleys / cirques).
  - Incision `dz = min(maxIncisionPerStep, K_eff * Math.pow(Q, 0.45) * Math.pow(S, 1.1) * dt)` capped so `elev[u] - dz >= elev[r]`; remove from `sedimentMeters` first, then `bedrockMeters`.
  - Deposit a fraction of transported sediment load into gentler downstream cells (`S < depositSlopeThreshold`), coastal deltas, and basin floors (`sedimentMeters[v] += dep`, enforcing `sedimentMeters >= 0`).
  - Run thermal diffusion pass exchanging elevation between neighbors exceeding rock repose threshold (`thermalDiffusion`).
- `epochLoop.ts`: loop `e = 0 .. profile.erosion.epochs - 1`:
  1. Apply fractional tectonic uplift `bedrockMeters[i] += upliftRate[i] * dtUplift`.
  2. Recompute climate every few epochs (or epoch 0, midpoint, final) and hydrology each epoch.
  3. Apply `applyErosionDepositionStep` + `applyIsostasyStep`.
  4. On final epoch, apply a single uniform sea-level datum shift (only if land ratio drifted outside `[targetLandRatio - 0.08, targetLandRatio + 0.08]`) by shifting `bedrockMeters` uniformly so sea level `0.0m` matches `targetLandRatio` without distorting any physical relief, then run final climate + hydrology + `extractMajorRivers`.
  - If `profile.erosion.epochs === 0`, skip the loop cleanly and run climate + hydrology once (`Review Focus #1`).
- `overlays.ts` & `RiverLines.ts` & `PlanetScene.ts`: add `temperature` (isothermal blue→green→yellow→red), `precipitation` (dry tan→deep teal + wind vector arrows), and `hydrology` (watershed/soil moisture + lakes + 3D river lines scaled by `flowAccum`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/erosion-epochs.test.ts && npm run typecheck`
Expected: PASS (1/1 tests, 0 TS errors).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/stages/hydrology/erosion.ts src/sim-core/stages/geology/epochLoop.ts src/sim-core/pipeline/planetPipeline.ts src/viewer/ tests/erosion-epochs.test.ts
git commit -m "feat: add coupled geological epoch erosion/deposition loop and climate/hydrology overlays"
```

---

## Milestone 4: Layer 3 — Biomes, Normal Shading, Diagnostics & End-to-End Verification

### Task 9: Biome Classification, Normal Shading, Diagnostics Panel & Full Parameter Panel

**Files:**
- Create: `src/sim-core/stages/biome/biomeClassifier.ts`
- Create: `src/sim-core/stages/biome/diagnostics.ts`
- Create: `src/ui/DiagnosticsPanel.ts`
- Create: `src/ui/ParameterPanel.ts`
- Modify: `src/sim-core/pipeline/planetPipeline.ts`
- Modify: `src/viewer/overlays.ts`
- Modify: `src/viewer/PlanetScene.ts`
- Modify: `src/ui/AppShell.ts`
- Test: `tests/biome-diagnostics.test.ts`

**Interfaces:**
- Consumes: `GeodesicGrid`, `PlanetGridState`, `WorldviewProfile`, `BiomeId`, `PlanetDiagnostics`
- Produces:
  - `biomeStage: SimulationStage<PlanetGridState>` (`id: 'biome.classify'`)
  - `computePlanetDiagnostics(grid: GeodesicGrid, state: PlanetGridState, profile: WorldviewProfile): PlanetDiagnostics`
  - `DiagnosticsPanel` & `ParameterPanel` UI components

- [ ] **Step 1: Write the failing test in `tests/biome-diagnostics.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { getGeodesicGrid } from '../src/sim-core/math/geodesicGrid';
import { createEmptyPlanetState, BiomeId } from '../src/sim-core/worldview/types';
import { standardFantasyProfile } from '../src/sim-core/worldview/standardFantasy';
import { createRng } from '../src/sim-core/math/prng';
import { biomeStage } from '../src/sim-core/stages/biome/biomeClassifier';
import { computePlanetDiagnostics } from '../src/sim-core/stages/biome/diagnostics';

describe('Layer 3 Biome Classification and Planet Diagnostics', () => {
  it('classifies water, glacial, desert, rainforest, wetland, and coastal biomes from physical channels', () => {
    const grid = getGeodesicGrid(2, 6371);
    const state = createEmptyPlanetState(grid.cellCount);
    // Default shallow ocean
    state.bedrockMeters.fill(-150);
    // 0: deep ocean
    state.bedrockMeters[0] = -4000;
    // 1: glacier
    state.bedrockMeters[1] = 3500; state.tempC[1] = -8; state.precipMmYr[1] = 600;
    // 2: desert
    state.bedrockMeters[2] = 400; state.tempC[2] = 28; state.precipMmYr[2] = 80;
    // 3: tropical rainforest
    state.bedrockMeters[3] = 300; state.tempC[3] = 26; state.precipMmYr[3] = 2600; state.soilMoisture[3] = 0.8;
    // 4: inland lake
    state.bedrockMeters[4] = 500; state.isLake[4] = 1; state.waterSurfaceMeters[4] = 550;
    // 5: wetland (low slope, high moisture, inland-ish via neighbors or high moisture)
    state.bedrockMeters[5] = 80; state.tempC[5] = 14; state.precipMmYr[5] = 1400; state.soilMoisture[5] = 0.92; state.slopeRad[5] = 0.002; state.flowAccum[5] = 50000;

    const ctx = { grid, profile: standardFantasyProfile, params: { seed: 'b1', subdivisionLevel: 2 }, rng: createRng('b1') };
    biomeStage.run(state, ctx);

    expect(state.biomeId[0]).toBe(BiomeId.DeepOcean);
    expect(state.biomeId[1]).toBe(BiomeId.Glacier);
    expect(state.biomeId[2]).toBe(BiomeId.Desert);
    expect(state.biomeId[3]).toBe(BiomeId.TropicalRainforest);
    expect(state.biomeId[4]).toBe(BiomeId.InlandLake);
    expect(state.biomeId[5]).toBe(BiomeId.Wetland);
  });

  it('flags flat worlds and extreme land ratios in diagnostics without NaN (Review Focus #1)', () => {
    const grid = getGeodesicGrid(3, 6371);
    const flat = createEmptyPlanetState(grid.cellCount);
    for (let i = 0; i < grid.cellCount; i++) {
      flat.bedrockMeters[i] = i < grid.cellCount * 0.35 ? 100 : -2000; // all land < 300m
      flat.biomeId[i] = i < grid.cellCount * 0.35 ? BiomeId.TemperateGrassland : BiomeId.DeepOcean;
    }
    const diagFlat = computePlanetDiagnostics(grid, flat, standardFantasyProfile);
    expect(diagFlat.warnings.some((w) => /flat|平坦/i.test(w))).toBe(true);

    const allOcean = createEmptyPlanetState(grid.cellCount);
    allOcean.bedrockMeters.fill(-3000);
    allOcean.biomeId.fill(BiomeId.DeepOcean);
    const diagOcean = computePlanetDiagnostics(grid, allOcean, standardFantasyProfile);
    expect(Number.isFinite(diagOcean.biomeEntropy)).toBe(true);
    expect(diagOcean.warnings.some((w) => /land|海陸/i.test(w))).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/biome-diagnostics.test.ts`
Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `biomeClassifier.ts`, `diagnostics.ts`, normal & biome overlays, `DiagnosticsPanel.ts`, and `ParameterPanel.ts`**

- `biomeClassifier.ts`: evaluate `profile.biomes` rule definitions in priority order using `elevation`, `isLake`, coastal adjacency (`hasOceanNeighbor`), `slopeRad`, `tempC`, `precipMmYr`, `soilMoisture`, `flowAccum`, and `glacierTempThresholdC`, covering all 17 `standard-fantasy` biomes from spec §5.4. Run `computePlanetDiagnostics` and store on `state.diagnostics`.
- `diagnostics.ts`: compute area-weighted `landRatio`, land hypsometry percentages (`lowlandPct < 300m`, `hillsPct 300..1000m`, `mountainsPct 1000..2500m`, `highMountainsPct > 2500m`), Shannon `biomeEntropy` over land biomes, `majorRiverCount`, `maxWatershedKm2`, `inlandLakeRatio`, and structured `warnings[]` (land ratio outside `25%..50%`, `lowlandPct >= 90%`, `highMountainsPct < 1%`, `biomeEntropy < 1.2`).
- `overlays.ts`: complete `biome` (pure categorical colors) and `normal` (biome colors + bathymetric ocean depth shading + steep-slope rock cliff tint + glacier/snow highlight + river overlay visible).
- `ParameterPanel.ts` & `DiagnosticsPanel.ts` & `AppShell.ts`: expose all 8 overlay buttons (default `normal`), worldview selector (`standard-fantasy`), seed + random, resolution (`40k` / `160k`), physical parameter sliders (`plateCount`, `targetLandRatio`, `tectonicActivity`, `atmosphereMoisture`, `erosionEpochs`) + Reset button, and live diagnostics cards with amber warning badges when out of healthy bounds.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/biome-diagnostics.test.ts && npm run typecheck`
Expected: PASS (2/2 tests, 0 TS errors).

- [ ] **Step 5: Commit**

```bash
git add src/sim-core/stages/biome/ src/sim-core/pipeline/planetPipeline.ts src/viewer/ src/ui/ tests/biome-diagnostics.test.ts
git commit -m "feat: add Layer 3 biome classifier, normal shading, diagnostics panel, and parameter controls"
```

---

### Task 10: End-to-End Physics, Determinism, Diversity, Extensibility & Performance Verification

**Files:**
- Create: `tests/worldgen-integration.test.ts`

**Interfaces:**
- Consumes: `getGeodesicGrid`, `runPlanetPipeline`, `buildDefaultStages`, `standardFantasyProfile`, `PlanetGridState`, `WorldviewProfile`
- Produces: complete Spec §7.2 verification suite & performance gate

- [ ] **Step 1: Write the integration test suite in `tests/worldgen-integration.test.ts`**

Cover all 5 Spec §7.2 test categories plus performance:
1. **Determinism**: two runs of `runPlanetPipeline` at Level 5 with seed `'det-42'` produce bit-identical `Uint8Array` views for all 18 TypedArray channels.
2. **Numerical sanity**: zero `NaN`/`Infinity` across all 18 channels, `sedimentMeters >= 0`, `bedrockMeters + sedimentMeters` within `[-12000, +12000]`.
3. **Full-planet physics**: convergent continental mean elevation > interior continental mean elevation; zero isolated non-lake land micro-depressions after final hydrology; healthy diagnostics (land ratio in `0.22..0.55`, `lowlandPct < 0.85`, `highMountainsPct > 0.01`, `biomeEntropy > 1.3`, `majorRiverCount >= 5`).
4. **Seed diversity**: 5 distinct seeds (`'alpha'`, `'beta'`, `'gamma'`, `'delta'`, `'epsilon'`) at Level 5 — pairwise Pearson correlation of binary land masks `|r| < 0.45`, and zero seeds fail anti-goals (all-water, all-land, flat world).
5. **Worldview swap & Layer-4 extension (Review Focus #5)**: custom `arid-alien` profile (`targetLandRatio: 0.82`, `atmosphereMoisture: 0.25`, dummy Layer-4 `extensionStages` writing `extensions.leyline`) runs cleanly through `runPlanetPipeline` with zero core changes, produces higher land ratio and lower mean precipitation than `standard-fantasy`, and preserves `state.extensions.leyline`.
6. **Level 6 performance**: single full L0 run at Level 6 (`40,962` cells) completes in `< 5000 ms`.

- [ ] **Step 2: Run the full test suite and tune physics constants if any physical or performance check fails**

Run: `npx vitest run`
Expected: ALL tests PASS, Level 6 timing `< 5000 ms`.

If any physical test (e.g., land ratio drift, hypsometry balance, rain shadow contrast, seed correlation, or L6 runtime) fails, diagnose the physical cause in `src/sim-core/` and calibrate physical constants without faking relief, then re-run until green.

- [ ] **Step 3: Run production build and verify live 3D viewer**

Run: `npm run typecheck && npm run build`
Expected: clean production bundle in `dist/`, 0 TypeScript errors.
Start `npm run dev` and inspect the live Three.js planet viewer (all 8 overlays, OrbitControls, vertical exaggeration slider, cell inspector, diagnostics panel, seed regeneration) with zero browser console errors.

- [ ] **Step 4: Commit**

```bash
git add tests/worldgen-integration.test.ts
git commit -m "test: add end-to-end determinism, physics, diversity, extensibility, and L6 performance suite"
```
