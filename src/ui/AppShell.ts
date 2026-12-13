import type * as THREE from 'three';
import type { BasinGridState, BasinRequest } from '../sim-core/basin/types';
import { getGeodesicGrid } from '../sim-core/math/geodesicGrid';
import type { RegionGridState, RegionRequest } from '../sim-core/region/types';
import { standardFantasyProfile } from '../sim-core/worldview/standardFantasy';
import type { GeodesicGrid, PlanetGridState } from '../sim-core/worldview/types';
import { BasinScene } from '../viewer/BasinScene';
import { PlanetScene } from '../viewer/PlanetScene';
import { RegionScene } from '../viewer/RegionScene';
import { buildRiverLinesGroup } from '../viewer/RiverLines';
import {
  BASIN_OVERLAY_LABELS,
  computeBasinOverlayColors,
  type BasinOverlayMode,
} from '../viewer/basinOverlays';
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
import { BasinDiagnosticsPanel } from './BasinDiagnosticsPanel';
import { BasinInspector } from './BasinInspector';
import { CellInspector } from './CellInspector';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { ParameterPanel } from './ParameterPanel';
import { RegionDiagnosticsPanel } from './RegionDiagnosticsPanel';
import { RegionInspector } from './RegionInspector';

type ViewMode = 'planet' | 'region' | 'basin';

const BASIN_SPAN_KM = 32;

export class AppShell {
  private root: HTMLElement;
  private planetScene = new PlanetScene();
  private regionScene = new RegionScene();
  private basinScene = new BasinScene();
  private worker = createSimWorkerClient();

  private inspector!: CellInspector;
  private regionInspector!: RegionInspector;
  private basinInspector!: BasinInspector;
  private parameterPanel!: ParameterPanel;
  private diagnosticsPanel!: DiagnosticsPanel;
  private regionDiagnosticsPanel!: RegionDiagnosticsPanel;
  private basinDiagnosticsPanel!: BasinDiagnosticsPanel;

  private viewMode: ViewMode = 'planet';
  private currentGrid: GeodesicGrid | null = null;
  private currentState: PlanetGridState | null = null;
  private currentPlanetLevel = 6;
  private selectedPlanetCell: number | null = null;

  private currentRegionState: RegionGridState | null = null;
  private regionResolution: 512 | 1024 = 512;
  private regionOverlayMode: RegionOverlayMode = 'normal';
  private selectedRegionCol: number | null = null;
  private selectedRegionRow: number | null = null;

  private currentBasinState: BasinGridState | null = null;
  private basinResolution: 512 | 1024 = 512;
  private basinOverlayMode: BasinOverlayMode = 'normal';

  private overlayMode: OverlayMode = 'normal';
  private seed = 'terra-42';
  private subdivisionLevel = 6;
  private activeGenId = 0;

  private planetViewportEl!: HTMLElement;
  private regionViewportEl!: HTMLElement;
  private basinViewportEl!: HTMLElement;
  private planetSidebarEl!: HTMLElement;
  private regionSidebarEl!: HTMLElement;
  private basinSidebarEl!: HTMLElement;

  private navPlanetBtn!: HTMLButtonElement;
  private navRegionBtn!: HTMLButtonElement;
  private navBasinBtn!: HTMLButtonElement;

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
  private basinDrillBtn!: HTMLButtonElement;
  private basinDrillInfoEl!: HTMLElement;

  private basinStatusEl!: HTMLElement;
  private basinProgressBarEl!: HTMLElement;
  private basinCancelBtn!: HTMLButtonElement;
  private basinGenerateBtn!: HTMLButtonElement;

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

    const basinOverlayButtons = BASIN_OVERLAY_LABELS.map(
      (item) =>
        `<button class="ts-overlay-btn ${item.id === this.basinOverlayMode ? 'active' : ''}" data-basin-overlay="${item.id}">${item.label}</button>`,
    ).join('');

    this.root.innerHTML = `
      <div class="ts-layout">
        <aside class="ts-sidebar">
          <div class="ts-header">
            <h1>TerraSim</h1>
            <span class="ts-badge" id="ts-mode-badge">Phase 2B · L0 惑星</span>
          </div>

          <nav class="ts-breadcrumb" aria-label="階層ナビゲーション">
            <button id="ts-nav-planet" class="ts-crumb-btn active">L0 惑星</button>
            <span class="ts-crumb-sep">&gt;</span>
            <button id="ts-nav-region" class="ts-crumb-btn" disabled>L1 地方</button>
            <span class="ts-crumb-sep">&gt;</span>
            <button id="ts-nav-basin" class="ts-crumb-btn" disabled>L2 盆地</button>
          </nav>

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
              <div class="ts-section-title">L2 盆地・渓谷ドリルダウン（32 km 四方）</div>
              <div id="ts-basin-drill-info" class="ts-status">L1 地形上の任意地点をクリックして選択してください</div>
              <button id="ts-basin-drill-btn" class="ts-btn ts-btn-primary" disabled>この盆地・渓谷を詳細生成（L2 · 32km）</button>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L1 レイヤーオーバーレイ</div>
              <div class="ts-overlay-grid" id="ts-reg-overlay-grid">
                ${regionOverlayButtons}
              </div>
            </section>
            <div id="ts-reg-extra-panels" style="display:flex;flex-direction:column;gap:12px;"></div>
          </div>

          <div id="ts-basin-sidebar" style="display:none;flex-direction:column;gap:12px;">
            <section class="ts-section">
              <div class="ts-section-title">L2 盆地・渓谷コントロール</div>
              <label class="ts-label">解像度（32 km × 32 km）</label>
              <select id="ts-basin-res" class="ts-select">
                <option value="512" selected>標準 (512×512 · 62.5 m/頂点)</option>
                <option value="1024">高精細 (1024×1024 · 31.25 m/頂点)</option>
              </select>
              <label class="ts-label">標高誇張: <span id="ts-basin-exag-val">1.5x</span></label>
              <input id="ts-basin-exag" type="range" min="1" max="5" step="0.5" value="1.5" />
              <div class="ts-row">
                <button id="ts-cam-overhead" class="ts-btn ts-btn-secondary" style="flex:1;">俯瞰ビュー</button>
                <button id="ts-cam-valley" class="ts-btn ts-btn-secondary" style="flex:1;">渓谷低空ビュー</button>
              </div>
              <div class="ts-row ts-actions">
                <button id="ts-basin-generate" class="ts-btn ts-btn-primary">L2 再生成</button>
                <button id="ts-basin-cancel" class="ts-btn ts-btn-danger" disabled>中断</button>
              </div>
              <div class="ts-progress-wrap">
                <div id="ts-basin-progress-bar" class="ts-progress-bar"></div>
              </div>
              <div id="ts-basin-status" class="ts-status">待機中</div>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L2 レイヤーオーバーレイ</div>
              <div class="ts-overlay-grid" id="ts-basin-overlay-grid">
                ${basinOverlayButtons}
              </div>
            </section>
            <div id="ts-basin-extra-panels" style="display:flex;flex-direction:column;gap:12px;"></div>
          </div>
        </aside>

        <main class="ts-viewport">
          <div id="ts-planet-viewport" style="width:100%;height:100%;position:relative;"></div>
          <div id="ts-region-viewport" style="width:100%;height:100%;position:relative;display:none;"></div>
          <div id="ts-basin-viewport" style="width:100%;height:100%;position:relative;display:none;"></div>
        </main>
      </div>
    `;

    this.planetSidebarEl = this.root.querySelector('#ts-planet-sidebar') as HTMLElement;
    this.regionSidebarEl = this.root.querySelector('#ts-region-sidebar') as HTMLElement;
    this.basinSidebarEl = this.root.querySelector('#ts-basin-sidebar') as HTMLElement;
    this.planetViewportEl = this.root.querySelector('#ts-planet-viewport') as HTMLElement;
    this.regionViewportEl = this.root.querySelector('#ts-region-viewport') as HTMLElement;
    this.basinViewportEl = this.root.querySelector('#ts-basin-viewport') as HTMLElement;

    this.navPlanetBtn = this.root.querySelector('#ts-nav-planet') as HTMLButtonElement;
    this.navRegionBtn = this.root.querySelector('#ts-nav-region') as HTMLButtonElement;
    this.navBasinBtn = this.root.querySelector('#ts-nav-basin') as HTMLButtonElement;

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
      if (isClick && cellIdx !== null && this.currentRegionState) {
        const row = Math.floor(cellIdx / this.currentRegionState.width);
        const col = cellIdx - row * this.currentRegionState.width;
        this.selectRegionPoint(col, row);
      }
    });

    this.basinScene.mount(this.basinViewportEl);
    this.basinInspector = new BasinInspector(this.basinViewportEl);
    this.basinScene.onCellPick((cellIdx, isClick) => {
      this.basinInspector.update(this.currentBasinState, standardFantasyProfile, cellIdx, isClick);
    });

    const extraPanels = this.root.querySelector('#ts-extra-panels') as HTMLElement;
    this.parameterPanel = new ParameterPanel(extraPanels);
    this.diagnosticsPanel = new DiagnosticsPanel(extraPanels);

    const regExtraPanels = this.root.querySelector('#ts-reg-extra-panels') as HTMLElement;
    this.regionDiagnosticsPanel = new RegionDiagnosticsPanel(regExtraPanels);

    const basinExtraPanels = this.root.querySelector('#ts-basin-extra-panels') as HTMLElement;
    this.basinDiagnosticsPanel = new BasinDiagnosticsPanel(basinExtraPanels);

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
    this.basinDrillBtn = this.root.querySelector('#ts-basin-drill-btn') as HTMLButtonElement;
    this.basinDrillInfoEl = this.root.querySelector('#ts-basin-drill-info') as HTMLElement;

    this.basinStatusEl = this.root.querySelector('#ts-basin-status') as HTMLElement;
    this.basinProgressBarEl = this.root.querySelector('#ts-basin-progress-bar') as HTMLElement;
    this.basinCancelBtn = this.root.querySelector('#ts-basin-cancel') as HTMLButtonElement;
    this.basinGenerateBtn = this.root.querySelector('#ts-basin-generate') as HTMLButtonElement;

    // Breadcrumb 3-tier navigation (cancels any in-flight job cleanly, preserves generated tiers intact)
    this.navPlanetBtn.addEventListener('click', () => {
      if (this.viewMode === 'planet') return;
      this.abortInFlightAndResetButtons();
      this.setViewMode('planet');
    });
    this.navRegionBtn.addEventListener('click', () => {
      if (this.viewMode === 'region' || !this.currentRegionState) return;
      this.abortInFlightAndResetButtons();
      this.setViewMode('region');
    });
    this.navBasinBtn.addEventListener('click', () => {
      if (this.viewMode === 'basin' || !this.currentBasinState) return;
      this.abortInFlightAndResetButtons();
      this.setViewMode('basin');
    });

    // L0 controls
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
      this.progressBarEl.style.width = '0%';
      this.statusEl.textContent = 'キャンセルしました';
      this.cancelBtn.disabled = true;
      this.generateBtn.disabled = false;
      this.drillBtn.disabled = !(this.currentState && this.selectedPlanetCell !== null);
    });

    this.drillBtn.addEventListener('click', () => {
      if (this.selectedPlanetCell === null) return;
      this.setViewMode('region');
      void this.generateRegion();
    });

    // L1 controls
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
      this.regionProgressBarEl.style.width = '0%';
      this.regionStatusEl.textContent = 'キャンセルしました';
      this.regionCancelBtn.disabled = true;
      this.regionGenerateBtn.disabled = false;
      this.basinDrillBtn.disabled = !(
        this.currentRegionState &&
        this.selectedRegionCol !== null &&
        this.selectedRegionRow !== null
      );
    });

    this.basinDrillBtn.addEventListener('click', () => {
      if (this.selectedRegionCol === null || this.selectedRegionRow === null) return;
      this.setViewMode('basin');
      void this.generateBasin();
    });

    // L2 controls
    const basinResSelect = this.root.querySelector('#ts-basin-res') as HTMLSelectElement;
    basinResSelect.addEventListener('change', () => {
      this.basinResolution = Number(basinResSelect.value) === 1024 ? 1024 : 512;
    });

    const basinExagInput = this.root.querySelector('#ts-basin-exag') as HTMLInputElement;
    const basinExagVal = this.root.querySelector('#ts-basin-exag-val') as HTMLElement;
    basinExagInput.addEventListener('input', () => {
      const v = Number(basinExagInput.value);
      basinExagVal.textContent = `${v.toFixed(1)}x`;
      this.basinScene.setExaggeration(v);
    });

    (this.root.querySelector('#ts-cam-overhead') as HTMLButtonElement).addEventListener('click', () => {
      this.basinScene.setCameraPreset('overhead');
    });

    (this.root.querySelector('#ts-cam-valley') as HTMLButtonElement).addEventListener('click', () => {
      this.basinScene.setCameraPreset('valley');
    });

    this.basinGenerateBtn.addEventListener('click', () => {
      void this.generateBasin();
    });

    this.basinCancelBtn.addEventListener('click', () => {
      this.activeGenId++;
      this.worker.cancel();
      this.basinProgressBarEl.style.width = '0%';
      this.basinStatusEl.textContent = 'キャンセルしました';
      this.basinCancelBtn.disabled = true;
      this.basinGenerateBtn.disabled = false;
    });

    // Overlay button grids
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

    const basinOverlayGrid = this.root.querySelector('#ts-basin-overlay-grid') as HTMLElement;
    basinOverlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-basin-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.basinOverlayMode = btn.dataset.basinOverlay as BasinOverlayMode;
      basinOverlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => {
        el.classList.toggle('active', el === btn);
      });
      this.refreshBasinOverlay();
    });
  }

  private abortInFlightAndResetButtons(): void {
    this.activeGenId++;
    this.worker.cancel();
    this.cancelBtn.disabled = true;
    this.generateBtn.disabled = false;
    this.drillBtn.disabled = !(this.currentState && this.selectedPlanetCell !== null);
    this.regionCancelBtn.disabled = true;
    this.regionGenerateBtn.disabled = false;
    this.basinDrillBtn.disabled = !(
      this.currentRegionState &&
      this.selectedRegionCol !== null &&
      this.selectedRegionRow !== null
    );
    this.basinCancelBtn.disabled = true;
    this.basinGenerateBtn.disabled = false;
  }

  private updateBreadcrumbs(): void {
    this.navPlanetBtn.classList.toggle('active', this.viewMode === 'planet');
    this.navRegionBtn.classList.toggle('active', this.viewMode === 'region');
    this.navBasinBtn.classList.toggle('active', this.viewMode === 'basin');

    this.navRegionBtn.disabled = !this.currentRegionState && this.viewMode !== 'region';
    this.navBasinBtn.disabled = !this.currentBasinState && this.viewMode !== 'basin';
  }

  private setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    const badge = this.root.querySelector('#ts-mode-badge') as HTMLElement;

    this.planetSidebarEl.style.display = mode === 'planet' ? 'flex' : 'none';
    this.regionSidebarEl.style.display = mode === 'region' ? 'flex' : 'none';
    this.basinSidebarEl.style.display = mode === 'basin' ? 'flex' : 'none';

    this.planetViewportEl.style.display = mode === 'planet' ? 'block' : 'none';
    this.regionViewportEl.style.display = mode === 'region' ? 'block' : 'none';
    this.basinViewportEl.style.display = mode === 'basin' ? 'block' : 'none';

    // Pause hidden WebGL render loops to eliminate wasted GPU work (Important #6)
    this.planetScene.setActive(mode === 'planet');
    this.regionScene.setActive(mode === 'region');
    this.basinScene.setActive(mode === 'basin');

    if (mode === 'planet') {
      badge.textContent = 'Phase 2B · L0 惑星';
    } else if (mode === 'region') {
      badge.textContent = 'Phase 2B · L1 地方 (512km)';
    } else {
      badge.textContent = 'Phase 2B · L2 盆地 (32km)';
    }
    this.updateBreadcrumbs();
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

  private selectRegionPoint(rawCol: number, rawRow: number): void {
    const region = this.currentRegionState;
    if (!region) return;

    // Clamp interactive selection center so the entire 32 km L2 box fits cleanly inside L1
    const halfSpanCells = Math.ceil((BASIN_SPAN_KM * 0.5) / Math.max(0.05, region.cellSizeKm));
    const col = Math.max(halfSpanCells, Math.min(region.width - 1 - halfSpanCells, rawCol));
    const row = Math.max(halfSpanCells, Math.min(region.height - 1 - halfSpanCells, rawRow));
    this.selectedRegionCol = col;
    this.selectedRegionRow = row;

    const idx = row * region.width + col;
    const elev = Math.round(region.bedrockMeters[idx] + region.sedimentMeters[idx]);
    const flow = Math.round(region.flowAccum[idx]);
    this.basinDrillInfoEl.textContent = `選択中: (${col}, ${row}) · 標高 ${elev}m · 流量 ${flow.toLocaleString()}`;
    this.basinDrillBtn.disabled = false;
    this.regionScene.setSelectionFootprint(col, row, BASIN_SPAN_KM);
  }

  private pickDefaultScenicCell(grid: GeodesicGrid, state: PlanetGridState): number {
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

  private pickDefaultScenicRegionPoint(region: RegionGridState): [number, number] {
    const W = region.width;
    const H = region.height;
    const margin = Math.max(4, Math.ceil((BASIN_SPAN_KM * 0.5) / Math.max(0.05, region.cellSizeKm)) + 4);
    const reliefSpan = Math.max(4, Math.round(12 / Math.max(0.25, region.cellSizeKm)));
    let bestC = W >> 1;
    let bestR = H >> 1;
    let bestScore = -1e9;

    const stride = Math.max(2, Math.floor(W / 80));
    for (let r = margin; r < H - margin; r += stride) {
      for (let c = margin; c < W - margin; c += stride) {
        const idx = r * W + c;
        const e = region.bedrockMeters[idx] + region.sedimentMeters[idx];
        if (e > 60 && e < 2400 && region.isLake[idx] === 0) {
          // Measure local 24km relief amplitude around candidate so we showcase dramatic valleys & ridges
          const eN = region.bedrockMeters[Math.max(0, r - reliefSpan) * W + c];
          const eS = region.bedrockMeters[Math.min(H - 1, r + reliefSpan) * W + c];
          const eW = region.bedrockMeters[r * W + Math.max(0, c - reliefSpan)];
          const eE = region.bedrockMeters[r * W + Math.min(W - 1, c + reliefSpan)];
          const localRelief = Math.max(e, eN, eS, eW, eE) - Math.min(e, eN, eS, eW, eE);
          const reliefScore = Math.min(620, localRelief * 0.72);
          const slopeScore = Math.min(360, ((region.slopeRad[idx] * 180) / Math.PI) * 55);
          // Capped river flow bonus so scenic mountain/valley rivers beat flat desert megaflows
          const flowScore = Math.min(340, Math.log10(1 + region.flowAccum[idx]) * 85);
          // Favor vegetated/varied climate over barren flat desert when available
          const climateScore = Math.min(240, region.precipMmYr[idx] * 0.28);
          const score = reliefScore + slopeScore + flowScore + climateScore;
          if (score > bestScore) {
            bestScore = score;
            bestC = c;
            bestR = r;
          }
        }
      }
    }
    return [bestC, bestR];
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

  private refreshBasinOverlay(): void {
    if (!this.currentBasinState) return;
    const colors = computeBasinOverlayColors(
      this.currentBasinState,
      standardFantasyProfile,
      this.basinOverlayMode,
    );
    this.basinScene.updateVertexColors(colors);
    this.basinScene.setWaterVisible(
      this.basinOverlayMode === 'normal' ||
        this.basinOverlayMode === 'elevation' ||
        this.basinOverlayMode === 'hydrology',
    );
  }

  private bindWorkerProgress(): void {
    this.worker.onProgress((p) => {
      const pct = Math.round(p.progress01 * 100);
      if (this.viewMode === 'basin') {
        this.basinProgressBarEl.style.width = `${pct}%`;
        this.basinStatusEl.textContent = `L2 計算中: ${p.stageId} (${pct}%)`;
      } else if (this.viewMode === 'region') {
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
      // Clear downstream L1/L2 cached tiers & 3D meshes/panels when a brand-new L0 planet is generated (Important #5)
      this.currentRegionState = null;
      this.currentBasinState = null;
      this.selectedRegionCol = null;
      this.selectedRegionRow = null;
      this.regionScene.clear();
      this.regionInspector.clear();
      this.regionDiagnosticsPanel.update(null);
      this.basinScene.clear();
      this.basinInspector.clear();
      this.basinDiagnosticsPanel.update(null);
      this.updateBreadcrumbs();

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
        this.drillBtn.disabled = !(this.currentState && this.selectedPlanetCell !== null);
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
    this.basinDrillBtn.disabled = true;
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
      this.currentBasinState = null;
      this.basinScene.clear();
      this.basinInspector.clear();
      this.basinDiagnosticsPanel.update(null);
      this.updateBreadcrumbs();

      this.regionInspector.setPinned(null);
      this.regionDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeRegionOverlayColors(
        this.currentRegionState,
        standardFantasyProfile,
        this.regionOverlayMode,
      );
      this.regionScene.updateRegion(this.currentRegionState, colors);
      this.refreshRegionOverlay();

      const [scenicC, scenicR] = this.pickDefaultScenicRegionPoint(this.currentRegionState);
      this.selectRegionPoint(scenicC, scenicR);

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
        this.basinDrillBtn.disabled = !(
          this.currentRegionState &&
          this.selectedRegionCol !== null &&
          this.selectedRegionRow !== null
        );
      }
    }
  }

  async generateBasin(): Promise<void> {
    if (
      !this.currentRegionState ||
      this.selectedRegionCol === null ||
      this.selectedRegionRow === null
    ) {
      return;
    }
    const genId = ++this.activeGenId;
    const resChoice = this.basinResolution;
    const centerCol = this.selectedRegionCol;
    const centerRow = this.selectedRegionRow;

    this.basinCancelBtn.disabled = false;
    this.basinGenerateBtn.disabled = true;
    this.basinProgressBarEl.style.width = '6%';
    this.basinStatusEl.textContent = 'L2 盆地・渓谷地形を生成中...';

    const req: BasinRequest = {
      centerCol,
      centerRow,
      spanKm: BASIN_SPAN_KM,
      resolution: resChoice,
      haloCells: 64,
      seed: this.seed,
    };

    try {
      const overrides = this.parameterPanel.getOverrides();
      const res = await this.worker.runBasin({
        region: this.currentRegionState,
        worldviewId: overrides.worldviewId,
        physicsOverrides: overrides.physicsOverrides,
        erosionOverrides: overrides.erosionOverrides,
        basinRequest: req,
      });
      if (genId !== this.activeGenId) return;

      this.currentBasinState = res.state;
      this.updateBreadcrumbs();

      this.basinInspector.setPinned(null);
      this.basinDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeBasinOverlayColors(
        this.currentBasinState,
        standardFantasyProfile,
        this.basinOverlayMode,
      );
      this.basinScene.updateBasin(this.currentBasinState, colors);
      this.refreshBasinOverlay();

      const cellM = (res.state.cellSizeKm * 1000).toFixed(1);
      this.basinProgressBarEl.style.width = '100%';
      this.basinStatusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${resChoice}×${resChoice} · ${cellM} m/頂点)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.basinStatusEl.textContent = msg;
    } finally {
      if (genId === this.activeGenId) {
        this.basinCancelBtn.disabled = true;
        this.basinGenerateBtn.disabled = false;
      }
    }
  }
}
