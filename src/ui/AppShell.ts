import type * as THREE from 'three';
import { getGeodesicGrid } from '../sim-core/math/geodesicGrid';
import type { RegionGridState, RegionRequest } from '../sim-core/region/types';
import { standardFantasyProfile } from '../sim-core/worldview/standardFantasy';
import type { GeodesicGrid, PlanetGridState } from '../sim-core/worldview/types';
import { PlanetScene } from '../viewer/PlanetScene';
import { RegionScene } from '../viewer/RegionScene';
import { buildRiverLinesGroup } from '../viewer/RiverLines';
import {
  buildPlateMotionArrows,
  buildWindArrows,
  computeOverlayColors,
  OVERLAY_LABELS,
  type OverlayMode,
} from '../viewer/overlays';
import {
  computeRegionOverlayColors,
  REGION_OVERLAY_LABELS,
  type RegionOverlayMode,
} from '../viewer/regionOverlays';
import { createSimWorkerClient } from '../worker/workerClient';
import { CellInspector } from './CellInspector';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { ParameterPanel } from './ParameterPanel';
import { RegionDiagnosticsPanel } from './RegionDiagnosticsPanel';
import { RegionInspector } from './RegionInspector';

type ViewMode = 'planet' | 'region';

export class AppShell {
  private root: HTMLElement;
  private planetScene = new PlanetScene();
  private regionScene = new RegionScene();
  private worker = createSimWorkerClient();

  private inspector!: CellInspector;
  private regionInspector!: RegionInspector;
  private parameterPanel!: ParameterPanel;
  private diagnosticsPanel!: DiagnosticsPanel;
  private regionDiagnosticsPanel!: RegionDiagnosticsPanel;

  private viewMode: ViewMode = 'planet';
  private currentGrid: GeodesicGrid | null = null;
  private currentState: PlanetGridState | null = null;
  private currentPlanetLevel = 6;
  private selectedPlanetCell: number | null = null;

  private currentRegionState: RegionGridState | null = null;
  private regionResolution: 512 | 1024 = 512;
  private regionOverlayMode: RegionOverlayMode = 'normal';

  private overlayMode: OverlayMode = 'normal';
  private seed = 'terra-42';
  private subdivisionLevel = 6;
  private activeGenId = 0;

  private planetViewportEl!: HTMLElement;
  private regionViewportEl!: HTMLElement;
  private planetSidebarEl!: HTMLElement;
  private regionSidebarEl!: HTMLElement;

  private statusEl!: HTMLElement;
  private progressBarEl!: HTMLElement;
  private cancelBtn!: HTMLButtonElement;
  private generateBtn!: HTMLButtonElement;
  private drillBtn!: HTMLButtonElement;
  private drillInfoEl!: HTMLElement;

  private regionStatusEl!: HTMLElement;
  private regionProgressBarEl!: HTMLElement;
  private regionCancelBtn!: HTMLButtonElement;
  private regionGenerateBtn!: HTMLButtonElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.renderLayout();
    this.bindWorkerProgress();
    void this.generate();
  }

  private renderLayout(): void {
    const overlayButtons = OVERLAY_LABELS.map(
      (item) =>
        `<button class="ts-overlay-btn ${item.id === this.overlayMode ? 'active' : ''}" data-overlay="${item.id}">${item.label}</button>`,
    ).join('');

    const regionOverlayButtons = REGION_OVERLAY_LABELS.map(
      (item) =>
        `<button class="ts-overlay-btn ${item.id === this.regionOverlayMode ? 'active' : ''}" data-reg-overlay="${item.id}">${item.label}</button>`,
    ).join('');

    this.root.innerHTML = `
      <div class="ts-layout">
        <aside class="ts-sidebar">
          <div class="ts-header">
            <h1>TerraSim</h1>
            <span class="ts-badge" id="ts-mode-badge">Phase 2A · L0 惑星</span>
          </div>

          <div id="ts-planet-sidebar" style="display:flex;flex-direction:column;gap:12px;">
            <section class="ts-section">
              <div class="ts-section-title">惑星生成コントロール（L0）</div>
              <label class="ts-label">シード</label>
              <div class="ts-row">
                <input id="ts-seed" class="ts-input" type="text" value="${this.seed}" />
                <button id="ts-rand-seed" class="ts-btn ts-btn-secondary" title="ランダムシード">🎲</button>
              </div>
              <label class="ts-label">解像度</label>
              <select id="ts-res" class="ts-select">
                <option value="6" selected>標準 (L6 · 40,962 セル)</option>
                <option value="7">高精細 (L7 · 163,842 セル)</option>
              </select>
              <label class="ts-label">標高誇張: <span id="ts-exag-val">10x</span></label>
              <input id="ts-exag" type="range" min="1" max="30" step="1" value="10" />
              <div class="ts-row ts-actions">
                <button id="ts-generate" class="ts-btn ts-btn-primary">生成</button>
                <button id="ts-cancel" class="ts-btn ts-btn-danger" disabled>中断</button>
              </div>
              <div class="ts-progress-wrap">
                <div id="ts-progress-bar" class="ts-progress-bar"></div>
              </div>
              <div id="ts-status" class="ts-status">待機中</div>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L1 地方ドリルダウン（512 km 四方）</div>
              <div id="ts-drill-info" class="ts-status">惑星上の任意地点をクリックして選択してください</div>
              <button id="ts-drill-btn" class="ts-btn ts-btn-primary" disabled>この地方を詳細生成（L1）</button>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">レイヤーオーバーレイ</div>
              <div class="ts-overlay-grid" id="ts-overlay-grid">
                ${overlayButtons}
              </div>
            </section>
            <div id="ts-extra-panels" style="display:flex;flex-direction:column;gap:12px;"></div>
          </div>

          <div id="ts-region-sidebar" style="display:none;flex-direction:column;gap:12px;">
            <button id="ts-back-planet" class="ts-btn ts-btn-secondary">← 惑星（L0）へ戻る</button>
            <section class="ts-section">
              <div class="ts-section-title">L1 地方地形コントロール</div>
              <label class="ts-label">解像度（512 km × 512 km）</label>
              <select id="ts-reg-res" class="ts-select">
                <option value="512" selected>標準 (512×512 · 1 km/頂点)</option>
                <option value="1024">高精細 (1024×1024 · 500 m/頂点)</option>
              </select>
              <label class="ts-label">標高誇張: <span id="ts-reg-exag-val">4x</span></label>
              <input id="ts-reg-exag" type="range" min="1" max="10" step="1" value="4" />
              <div class="ts-row ts-actions">
                <button id="ts-reg-generate" class="ts-btn ts-btn-primary">L1 再生成</button>
                <button id="ts-reg-cancel" class="ts-btn ts-btn-danger" disabled>中断</button>
              </div>
              <div class="ts-progress-wrap">
                <div id="ts-reg-progress-bar" class="ts-progress-bar"></div>
              </div>
              <div id="ts-reg-status" class="ts-status">待機中</div>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L1 レイヤーオーバーレイ</div>
              <div class="ts-overlay-grid" id="ts-reg-overlay-grid">
                ${regionOverlayButtons}
              </div>
            </section>
            <div id="ts-reg-extra-panels" style="display:flex;flex-direction:column;gap:12px;"></div>
          </div>
        </aside>

        <main class="ts-viewport">
          <div id="ts-planet-viewport" style="width:100%;height:100%;position:relative;"></div>
          <div id="ts-region-viewport" style="width:100%;height:100%;position:relative;display:none;"></div>
        </main>
      </div>
    `;

    this.planetSidebarEl = this.root.querySelector('#ts-planet-sidebar') as HTMLElement;
    this.regionSidebarEl = this.root.querySelector('#ts-region-sidebar') as HTMLElement;
    this.planetViewportEl = this.root.querySelector('#ts-planet-viewport') as HTMLElement;
    this.regionViewportEl = this.root.querySelector('#ts-region-viewport') as HTMLElement;

    this.planetScene.mount(this.planetViewportEl);
    this.inspector = new CellInspector(this.planetViewportEl);
    this.planetScene.onCellPick((cellIdx, isClick) => {
      this.inspector.update(this.currentGrid, this.currentState, standardFantasyProfile, cellIdx, isClick);
      if (isClick && cellIdx !== null && this.currentGrid && this.currentState) {
        this.selectPlanetCell(cellIdx);
      }
    });

    this.regionScene.mount(this.regionViewportEl);
    this.regionInspector = new RegionInspector(this.regionViewportEl);
    this.regionScene.onCellPick((cellIdx, isClick) => {
      this.regionInspector.update(this.currentRegionState, standardFantasyProfile, cellIdx, isClick);
    });

    const extraPanels = this.root.querySelector('#ts-extra-panels') as HTMLElement;
    this.parameterPanel = new ParameterPanel(extraPanels);
    this.diagnosticsPanel = new DiagnosticsPanel(extraPanels);

    const regExtraPanels = this.root.querySelector('#ts-reg-extra-panels') as HTMLElement;
    this.regionDiagnosticsPanel = new RegionDiagnosticsPanel(regExtraPanels);

    this.statusEl = this.root.querySelector('#ts-status') as HTMLElement;
    this.progressBarEl = this.root.querySelector('#ts-progress-bar') as HTMLElement;
    this.cancelBtn = this.root.querySelector('#ts-cancel') as HTMLButtonElement;
    this.generateBtn = this.root.querySelector('#ts-generate') as HTMLButtonElement;
    this.drillBtn = this.root.querySelector('#ts-drill-btn') as HTMLButtonElement;
    this.drillInfoEl = this.root.querySelector('#ts-drill-info') as HTMLElement;

    this.regionStatusEl = this.root.querySelector('#ts-reg-status') as HTMLElement;
    this.regionProgressBarEl = this.root.querySelector('#ts-reg-progress-bar') as HTMLElement;
    this.regionCancelBtn = this.root.querySelector('#ts-reg-cancel') as HTMLButtonElement;
    this.regionGenerateBtn = this.root.querySelector('#ts-reg-generate') as HTMLButtonElement;

    const seedInput = this.root.querySelector('#ts-seed') as HTMLInputElement;
    seedInput.addEventListener('change', () => {
      this.seed = seedInput.value.trim() || 'terra-42';
    });

    (this.root.querySelector('#ts-rand-seed') as HTMLButtonElement).addEventListener('click', () => {
      this.seed = `world-${Math.floor(Math.random() * 1_000_000)}`;
      seedInput.value = this.seed;
      void this.generate();
    });

    const resSelect = this.root.querySelector('#ts-res') as HTMLSelectElement;
    resSelect.addEventListener('change', () => {
      this.subdivisionLevel = Number(resSelect.value);
    });

    const exagInput = this.root.querySelector('#ts-exag') as HTMLInputElement;
    const exagVal = this.root.querySelector('#ts-exag-val') as HTMLElement;
    exagInput.addEventListener('input', () => {
      const v = Number(exagInput.value);
      exagVal.textContent = `${v}x`;
      this.planetScene.setExaggeration(v);
      this.refreshOverlay();
      if (this.selectedPlanetCell !== null && this.currentGrid) {
        this.planetScene.setSelectionFootprint(
          this.currentGrid.lat[this.selectedPlanetCell],
          this.currentGrid.lon[this.selectedPlanetCell],
          512,
          this.currentGrid.radiusKm,
        );
      }
    });

    this.generateBtn.addEventListener('click', () => {
      this.seed = seedInput.value.trim() || 'terra-42';
      void this.generate();
    });

    this.cancelBtn.addEventListener('click', () => {
      this.activeGenId++;
      this.worker.cancel();
      this.statusEl.textContent = 'キャンセルしました';
      this.cancelBtn.disabled = true;
      this.generateBtn.disabled = false;
    });

    this.drillBtn.addEventListener('click', () => {
      if (this.selectedPlanetCell === null) return;
      this.setViewMode('region');
      void this.generateRegion();
    });

    (this.root.querySelector('#ts-back-planet') as HTMLButtonElement).addEventListener('click', () => {
      this.activeGenId++;
      this.worker.cancel();
      this.regionCancelBtn.disabled = true;
      this.regionGenerateBtn.disabled = false;
      this.setViewMode('planet');
    });

    const regResSelect = this.root.querySelector('#ts-reg-res') as HTMLSelectElement;
    regResSelect.addEventListener('change', () => {
      this.regionResolution = Number(regResSelect.value) === 1024 ? 1024 : 512;
    });

    const regExagInput = this.root.querySelector('#ts-reg-exag') as HTMLInputElement;
    const regExagVal = this.root.querySelector('#ts-reg-exag-val') as HTMLElement;
    regExagInput.addEventListener('input', () => {
      const v = Number(regExagInput.value);
      regExagVal.textContent = `${v}x`;
      this.regionScene.setExaggeration(v);
    });

    this.regionGenerateBtn.addEventListener('click', () => {
      void this.generateRegion();
    });

    this.regionCancelBtn.addEventListener('click', () => {
      this.activeGenId++;
      this.worker.cancel();
      this.regionStatusEl.textContent = 'キャンセルしました';
      this.regionCancelBtn.disabled = true;
      this.regionGenerateBtn.disabled = false;
    });

    const overlayGrid = this.root.querySelector('#ts-overlay-grid') as HTMLElement;
    overlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.overlayMode = btn.dataset.overlay as OverlayMode;
      overlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => {
        el.classList.toggle('active', el === btn);
      });
      this.refreshOverlay();
    });

    const regOverlayGrid = this.root.querySelector('#ts-reg-overlay-grid') as HTMLElement;
    regOverlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-reg-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.regionOverlayMode = btn.dataset.regOverlay as RegionOverlayMode;
      regOverlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => {
        el.classList.toggle('active', el === btn);
      });
      this.refreshRegionOverlay();
    });
  }

  private setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    const badge = this.root.querySelector('#ts-mode-badge') as HTMLElement;
    if (mode === 'planet') {
      badge.textContent = 'Phase 2A · L0 惑星';
      this.planetSidebarEl.style.display = 'flex';
      this.regionSidebarEl.style.display = 'none';
      this.planetViewportEl.style.display = 'block';
      this.regionViewportEl.style.display = 'none';
    } else {
      badge.textContent = 'Phase 2A · L1 地方 (512km)';
      this.planetSidebarEl.style.display = 'none';
      this.regionSidebarEl.style.display = 'flex';
      this.planetViewportEl.style.display = 'none';
      this.regionViewportEl.style.display = 'block';
    }
  }

  private selectPlanetCell(cellIdx: number): void {
    if (!this.currentGrid || !this.currentState) return;
    this.selectedPlanetCell = cellIdx;
    const latDeg = ((this.currentGrid.lat[cellIdx] * 180) / Math.PI).toFixed(1);
    const lonDeg = ((this.currentGrid.lon[cellIdx] * 180) / Math.PI).toFixed(1);
    const elev = Math.round(
      this.currentState.bedrockMeters[cellIdx] + this.currentState.sedimentMeters[cellIdx],
    );
    this.drillInfoEl.textContent = `選択中: セル #${cellIdx} (${latDeg}°, ${lonDeg}° · 標高 ${elev}m)`;
    this.drillBtn.disabled = false;
    this.planetScene.setSelectionFootprint(
      this.currentGrid.lat[cellIdx],
      this.currentGrid.lon[cellIdx],
      512,
      this.currentGrid.radiusKm,
    );
  }

  private pickDefaultScenicCell(grid: GeodesicGrid, state: PlanetGridState): number {
    // Choose a scenic continental coastal/mountainous cell with rivers so L1 drill-down is 1 click away
    let best = 0;
    let bestScore = -1e9;
    for (let i = 0; i < grid.cellCount; i++) {
      const e = state.bedrockMeters[i] + state.sedimentMeters[i];
      if (e > 80 && e < 1400) {
        const flowBonus = Math.log10(1 + state.flowAccum[i]) * 220;
        const elevScore = 400 - Math.abs(e - 550);
        const score = flowBonus + elevScore;
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      }
    }
    return best;
  }

  private refreshOverlay(): void {
    if (!this.currentGrid || !this.currentState) return;
    const colors = computeOverlayColors(
      this.currentGrid,
      this.currentState,
      standardFantasyProfile,
      this.overlayMode,
    );
    this.planetScene.updateVertexColors(colors);
    this.planetScene.setOceanVisible(this.overlayMode === 'normal' || this.overlayMode === 'elevation');

    const extras: THREE.Object3D[] = [];
    const exag = this.planetScene.getExaggeration();
    if (this.overlayMode === 'plates') {
      extras.push(buildPlateMotionArrows(this.currentGrid, this.currentState, exag));
    } else if (this.overlayMode === 'precipitation') {
      extras.push(buildWindArrows(this.currentGrid, this.currentState, exag));
    } else if (this.overlayMode === 'normal' || this.overlayMode === 'hydrology') {
      extras.push(buildRiverLinesGroup(this.currentGrid, this.currentState, exag));
    }
    this.planetScene.setExtraObjects(extras);
  }

  private refreshRegionOverlay(): void {
    if (!this.currentRegionState) return;
    const colors = computeRegionOverlayColors(
      this.currentRegionState,
      standardFantasyProfile,
      this.regionOverlayMode,
    );
    this.regionScene.updateVertexColors(colors);
    this.regionScene.setOceanVisible(
      this.regionOverlayMode === 'normal' || this.regionOverlayMode === 'elevation',
    );
  }

  private bindWorkerProgress(): void {
    this.worker.onProgress((p) => {
      const pct = Math.round(p.progress01 * 100);
      if (this.viewMode === 'region') {
        this.regionProgressBarEl.style.width = `${pct}%`;
        this.regionStatusEl.textContent = `L1 計算中: ${p.stageId} (${pct}%)`;
      } else {
        this.progressBarEl.style.width = `${pct}%`;
        this.statusEl.textContent = `計算中: ${p.stageId} (${pct}%)`;
      }
    });
  }

  async generate(): Promise<void> {
    const genId = ++this.activeGenId;
    const level = this.subdivisionLevel;
    const seed = this.seed;

    this.cancelBtn.disabled = false;
    this.generateBtn.disabled = true;
    this.drillBtn.disabled = true;
    this.progressBarEl.style.width = '5%';
    this.statusEl.textContent = 'シミュレーション起動中...';

    try {
      const overrides = this.parameterPanel.getOverrides();
      const res = await this.worker.run({
        params: { seed, subdivisionLevel: level },
        worldviewId: overrides.worldviewId,
        physicsOverrides: overrides.physicsOverrides,
        erosionOverrides: overrides.erosionOverrides,
      });
      if (genId !== this.activeGenId) return;

      this.currentGrid = getGeodesicGrid(
        level,
        standardFantasyProfile.planetPhysics.radiusKm,
      );
      this.currentPlanetLevel = level;
      this.currentState = res.state;
      this.inspector.setPinned(null);
      this.diagnosticsPanel.update(res.state.diagnostics);
      const colors = computeOverlayColors(
        this.currentGrid,
        this.currentState,
        standardFantasyProfile,
        this.overlayMode,
      );
      this.planetScene.updatePlanet(this.currentGrid, this.currentState, colors);
      this.refreshOverlay();

      const scenic = this.pickDefaultScenicCell(this.currentGrid, this.currentState);
      this.selectPlanetCell(scenic);

      this.progressBarEl.style.width = '100%';
      this.statusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${this.currentGrid.cellCount.toLocaleString()}セル)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = msg;
    } finally {
      if (genId === this.activeGenId) {
        this.cancelBtn.disabled = true;
        this.generateBtn.disabled = false;
      }
    }
  }

  async generateRegion(): Promise<void> {
    if (!this.currentGrid || !this.currentState || this.selectedPlanetCell === null) return;
    const genId = ++this.activeGenId;
    const resChoice = this.regionResolution;
    const cell = this.selectedPlanetCell;

    this.regionCancelBtn.disabled = false;
    this.regionGenerateBtn.disabled = true;
    this.regionProgressBarEl.style.width = '6%';
    this.regionStatusEl.textContent = 'L1 地方地形を生成中...';

    const req: RegionRequest = {
      centerCellIndex: cell,
      centerLat: this.currentGrid.lat[cell],
      centerLon: this.currentGrid.lon[cell],
      spanKm: 512,
      resolution: resChoice,
      haloCells: 64,
      seed: this.seed,
    };

    try {
      const overrides = this.parameterPanel.getOverrides();
      const res = await this.worker.runRegion({
        planet: this.currentState,
        planetSubdivisionLevel: this.currentPlanetLevel,
        worldviewId: overrides.worldviewId,
        physicsOverrides: overrides.physicsOverrides,
        erosionOverrides: overrides.erosionOverrides,
        regionRequest: req,
      });
      if (genId !== this.activeGenId) return;

      this.currentRegionState = res.state;
      this.regionInspector.setPinned(null);
      this.regionDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeRegionOverlayColors(
        this.currentRegionState,
        standardFantasyProfile,
        this.regionOverlayMode,
      );
      this.regionScene.updateRegion(this.currentRegionState, colors);
      this.refreshRegionOverlay();
      this.regionProgressBarEl.style.width = '100%';
      this.regionStatusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${resChoice}×${resChoice} · ${res.state.cellSizeKm.toFixed(1)} km/頂点)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.regionStatusEl.textContent = msg;
    } finally {
      if (genId === this.activeGenId) {
        this.regionCancelBtn.disabled = true;
        this.regionGenerateBtn.disabled = false;
      }
    }
  }
}
