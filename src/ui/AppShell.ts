import type * as THREE from 'three';
import type { BasinGridState, BasinRequest } from '../sim-core/basin/types';
import type { FieldGridState, FieldRequest } from '../sim-core/field/types';
import { getGeodesicGrid } from '../sim-core/math/geodesicGrid';
import type { RegionGridState, RegionRequest } from '../sim-core/region/types';
import { standardFantasyProfile } from '../sim-core/worldview/standardFantasy';
import type { GeodesicGrid, PlanetGridState } from '../sim-core/worldview/types';
import { BasinScene } from '../viewer/BasinScene';
import { FieldScene } from '../viewer/FieldScene';
import { PlanetScene } from '../viewer/PlanetScene';
import { RegionScene } from '../viewer/RegionScene';
import { buildRiverLinesGroup } from '../viewer/RiverLines';
import {
  BASIN_OVERLAY_LABELS,
  computeBasinOverlayColors,
  type BasinOverlayMode,
} from '../viewer/basinOverlays';
import {
  computeFieldOverlayColors,
  FIELD_OVERLAY_LABELS,
  type FieldOverlayMode,
} from '../viewer/fieldOverlays';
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
import { FieldDiagnosticsPanel } from './FieldDiagnosticsPanel';
import { FieldInspector } from './FieldInspector';
import { ParameterPanel } from './ParameterPanel';
import { RegionDiagnosticsPanel } from './RegionDiagnosticsPanel';
import { RegionInspector } from './RegionInspector';

type ViewMode = 'planet' | 'region' | 'basin' | 'field' | 'closeup';

const BASIN_SPAN_KM = 32;
const FIELD_SPAN_KM = 1.0;
const CLOSEUP_SPAN_KM = 0.128;

export class AppShell {
  private root: HTMLElement;
  private planetScene = new PlanetScene();
  private regionScene = new RegionScene();
  private basinScene = new BasinScene();
  private fieldScene = new FieldScene();
  private closeupScene = new FieldScene();
  private worker = createSimWorkerClient();

  private inspector!: CellInspector;
  private regionInspector!: RegionInspector;
  private basinInspector!: BasinInspector;
  private fieldInspector!: FieldInspector;
  private closeupInspector!: FieldInspector;
  private parameterPanel!: ParameterPanel;
  private diagnosticsPanel!: DiagnosticsPanel;
  private regionDiagnosticsPanel!: RegionDiagnosticsPanel;
  private basinDiagnosticsPanel!: BasinDiagnosticsPanel;
  private fieldDiagnosticsPanel!: FieldDiagnosticsPanel;
  private closeupDiagnosticsPanel!: FieldDiagnosticsPanel;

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
  private selectedBasinCol: number | null = null;
  private selectedBasinRow: number | null = null;
  private basinTimelineIndex = 0;
  private basinPlayTimer: number | null = null;
  private basinExtendUplift = true;
  private basinReceivedFirstPreview = false;

  private currentFieldState: FieldGridState | null = null;
  private fieldResolution: 512 | 1024 = 512;
  private fieldOverlayMode: FieldOverlayMode = 'normal';
  private selectedFieldCol: number | null = null;
  private selectedFieldRow: number | null = null;

  private currentCloseupState: FieldGridState | null = null;
  private closeupResolution: 512 | 1024 = 512;
  private closeupOverlayMode: FieldOverlayMode = 'normal';

  private overlayMode: OverlayMode = 'normal';
  private seed = 'terra-42';
  private subdivisionLevel = 6;
  private activeGenId = 0;

  private planetViewportEl!: HTMLElement;
  private regionViewportEl!: HTMLElement;
  private basinViewportEl!: HTMLElement;
  private fieldViewportEl!: HTMLElement;
  private closeupViewportEl!: HTMLElement;
  private planetSidebarEl!: HTMLElement;
  private regionSidebarEl!: HTMLElement;
  private basinSidebarEl!: HTMLElement;
  private fieldSidebarEl!: HTMLElement;
  private closeupSidebarEl!: HTMLElement;

  private navPlanetBtn!: HTMLButtonElement;
  private navRegionBtn!: HTMLButtonElement;
  private navBasinBtn!: HTMLButtonElement;
  private navFieldBtn!: HTMLButtonElement;
  private navCloseupBtn!: HTMLButtonElement;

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
  private basinTimeSliderEl!: HTMLInputElement;
  private basinTimeLabelEl!: HTMLElement;
  private basinPlayBtn!: HTMLButtonElement;
  private basinExtendBtn!: HTMLButtonElement;
  private basinRegimeUpliftBtn!: HTMLButtonElement;
  private basinRegimeQuiescentBtn!: HTMLButtonElement;
  private basinTimeHudEl!: HTMLElement;
  private fieldDrillBtn!: HTMLButtonElement;
  private fieldDrillInfoEl!: HTMLElement;

  private fieldStatusEl!: HTMLElement;
  private fieldProgressBarEl!: HTMLElement;
  private fieldCancelBtn!: HTMLButtonElement;
  private fieldGenerateBtn!: HTMLButtonElement;
  private closeupDrillBtn!: HTMLButtonElement;
  private closeupDrillInfoEl!: HTMLElement;
  private walkHudEl!: HTMLElement;

  private closeupStatusEl!: HTMLElement;
  private closeupProgressBarEl!: HTMLElement;
  private closeupCancelBtn!: HTMLButtonElement;
  private closeupGenerateBtn!: HTMLButtonElement;
  private closeupWalkHudEl!: HTMLElement;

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

    const fieldOverlayButtons = FIELD_OVERLAY_LABELS.map(
      (item) =>
        `<button class="ts-overlay-btn ${item.id === this.fieldOverlayMode ? 'active' : ''}" data-field-overlay="${item.id}">${item.label}</button>`,
    ).join('');

    const closeupOverlayButtons = FIELD_OVERLAY_LABELS.map(
      (item) =>
        `<button class="ts-overlay-btn ${item.id === this.closeupOverlayMode ? 'active' : ''}" data-closeup-overlay="${item.id}">${item.label}</button>`,
    ).join('');

    this.root.innerHTML = `
      <div class="ts-layout">
        <aside class="ts-sidebar">
          <div class="ts-header">
            <h1>TerraSim</h1>
            <span class="ts-badge" id="ts-mode-badge">Phase 2D · L0 惑星</span>
          </div>

          <nav class="ts-breadcrumb" aria-label="階層ナビゲーション">
            <button id="ts-nav-planet" class="ts-crumb-btn active">L0 惑星</button>
            <span class="ts-crumb-sep">&gt;</span>
            <button id="ts-nav-region" class="ts-crumb-btn" disabled>L1 地方</button>
            <span class="ts-crumb-sep">&gt;</span>
            <button id="ts-nav-basin" class="ts-crumb-btn" disabled>L2 盆地</button>
            <span class="ts-crumb-sep">&gt;</span>
            <button id="ts-nav-field" class="ts-crumb-btn" disabled>L3 1km</button>
            <span class="ts-crumb-sep">&gt;</span>
            <button id="ts-nav-closeup" class="ts-crumb-btn" disabled>L4 128m</button>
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
              <div class="ts-section-title">地質時間コントロール（L1 ネスティング同期）</div>
              <label class="ts-label">
                <span>地質年代</span>
                <span id="ts-basin-time-label">待機中</span>
              </label>
              <div class="ts-row">
                <button id="ts-basin-play" class="ts-btn ts-btn-secondary" disabled style="min-width:64px;">▶ 再生</button>
                <input id="ts-basin-time-slider" type="range" min="0" max="0" step="1" value="0" disabled style="flex:1;" />
              </div>
              <div class="ts-row">
                <button id="ts-regime-uplift" class="ts-btn ts-btn-primary" style="flex:1;font-size:11px;padding:5px 6px;">⛰ 隆起継続</button>
                <button id="ts-regime-quiescent" class="ts-btn ts-btn-secondary" style="flex:1;font-size:11px;padding:5px 6px;">🌾 隆起停止</button>
              </div>
              <button id="ts-basin-extend" class="ts-btn ts-btn-primary" disabled>＋1.0 Myr 進める（親境界同期）</button>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L3 フィールド・歩行スケール（1 km 四方）</div>
              <div id="ts-field-drill-info" class="ts-status">L2 地形上の任意地点をクリックして選択してください</div>
              <button id="ts-field-drill-btn" class="ts-btn ts-btn-primary" disabled>このフィールドを歩行スケール生成（L3 · 1km）</button>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L2 レイヤーオーバーレイ</div>
              <div class="ts-overlay-grid" id="ts-basin-overlay-grid">
                ${basinOverlayButtons}
              </div>
            </section>
            <div id="ts-basin-extra-panels" style="display:flex;flex-direction:column;gap:12px;"></div>
          </div>

          <div id="ts-field-sidebar" style="display:none;flex-direction:column;gap:12px;">
            <section class="ts-section">
              <div class="ts-section-title">L3 フィールド・歩行コントロール</div>
              <label class="ts-label">解像度（1 km × 1 km）</label>
              <select id="ts-field-res" class="ts-select">
                <option value="512" selected>標準 (512×512 · 1.95 m/頂点)</option>
                <option value="1024">高精細 (1024×1024 · 0.98 m/頂点)</option>
              </select>
              <label class="ts-label">標高誇張（1.0x = 実寸歩行比）: <span id="ts-field-exag-val">1.0x</span></label>
              <input id="ts-field-exag" type="range" min="1" max="3" step="0.25" value="1" />
              <div class="ts-row">
                <button id="ts-field-cam-orbit" class="ts-btn ts-btn-secondary" style="flex:1;">俯瞰ビュー</button>
                <button id="ts-field-cam-walk" class="ts-btn ts-btn-primary" style="flex:1;">🚶 地上歩行 (WASD)</button>
              </div>
              <div class="ts-toggle-row">
                <label><input id="ts-toggle-veg" type="checkbox" checked /> 植生点群</label>
                <label><input id="ts-toggle-rocks" type="checkbox" checked /> 岩塊・転石</label>
              </div>
              <div class="ts-row ts-actions">
                <button id="ts-field-generate" class="ts-btn ts-btn-primary">L3 再生成</button>
                <button id="ts-field-cancel" class="ts-btn ts-btn-danger" disabled>中断</button>
              </div>
              <div class="ts-progress-wrap">
                <div id="ts-field-progress-bar" class="ts-progress-bar"></div>
              </div>
              <div id="ts-field-status" class="ts-status">待機中</div>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L4 精密プレイエリア（128 m 四方 · 25 cm/頂点）</div>
              <div id="ts-closeup-drill-info" class="ts-status">L3 地形上の任意地点をクリックして 128 m 枠を選択してください</div>
              <button id="ts-closeup-drill-btn" class="ts-btn ts-btn-primary" disabled>この範囲を精密生成（L4 · 128m）</button>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L3 レイヤーオーバーレイ</div>
              <div class="ts-overlay-grid" id="ts-field-overlay-grid">
                ${fieldOverlayButtons}
              </div>
            </section>
            <div id="ts-field-extra-panels" style="display:flex;flex-direction:column;gap:12px;"></div>
          </div>

          <div id="ts-closeup-sidebar" style="display:none;flex-direction:column;gap:12px;">
            <section class="ts-section">
              <div class="ts-section-title">L4 精密プレイエリアコントロール</div>
              <label class="ts-label">解像度（128 m × 128 m）</label>
              <select id="ts-closeup-res" class="ts-select">
                <option value="512" selected>標準 (512×512 · 25 cm/頂点)</option>
                <option value="1024">高精細 (1024×1024 · 12.5 cm/頂点)</option>
              </select>
              <label class="ts-label">標高誇張（1.0x = 実寸歩行比）: <span id="ts-closeup-exag-val">1.00x</span></label>
              <input id="ts-closeup-exag" type="range" min="1" max="2" step="0.1" value="1" />
              <div class="ts-row">
                <button id="ts-closeup-cam-orbit" class="ts-btn ts-btn-primary" style="flex:1;">俯瞰ビュー</button>
                <button id="ts-closeup-cam-walk" class="ts-btn ts-btn-secondary" style="flex:1;">🚶 地上歩行 (WASD)</button>
              </div>
              <div class="ts-toggle-row">
                <label><input id="ts-closeup-toggle-veg" type="checkbox" checked /> 植生点群</label>
                <label><input id="ts-closeup-toggle-rocks" type="checkbox" checked /> 岩塊・転石</label>
              </div>
              <div class="ts-row ts-actions">
                <button id="ts-closeup-generate" class="ts-btn ts-btn-primary">L4 再生成</button>
                <button id="ts-closeup-cancel" class="ts-btn ts-btn-danger" disabled>中断</button>
              </div>
              <div class="ts-progress-wrap">
                <div id="ts-closeup-progress-bar" class="ts-progress-bar"></div>
              </div>
              <div id="ts-closeup-status" class="ts-status">待機中</div>
            </section>

            <section class="ts-section">
              <div class="ts-section-title">L4 レイヤーオーバーレイ</div>
              <div class="ts-overlay-grid" id="ts-closeup-overlay-grid">
                ${closeupOverlayButtons}
              </div>
            </section>
            <div id="ts-closeup-extra-panels" style="display:flex;flex-direction:column;gap:12px;"></div>
          </div>
        </aside>

        <main class="ts-viewport">
          <div id="ts-planet-viewport" style="width:100%;height:100%;position:relative;"></div>
          <div id="ts-region-viewport" style="width:100%;height:100%;position:relative;display:none;"></div>
          <div id="ts-basin-viewport" style="width:100%;height:100%;position:relative;display:none;">
            <div id="ts-basin-time-hud" class="ts-walk-hud">L2 盆地・渓谷（32 km × 32 km · 親 L1 ネスティング待機中）</div>
          </div>
          <div id="ts-field-viewport" style="width:100%;height:100%;position:relative;display:none;">
            <div id="ts-walk-hud" class="ts-walk-hud">俯瞰モード（左ドラッグ回転・右ドラッグ移動・ホイール拡大）</div>
          </div>
          <div id="ts-closeup-viewport" style="width:100%;height:100%;position:relative;display:none;">
            <div id="ts-closeup-walk-hud" class="ts-walk-hud">L4 精密ビュー（128 m × 128 m · 左ドラッグ回転・右ドラッグ移動・ホイール拡大）</div>
          </div>
        </main>
      </div>
    `;

    this.planetSidebarEl = this.root.querySelector('#ts-planet-sidebar') as HTMLElement;
    this.regionSidebarEl = this.root.querySelector('#ts-region-sidebar') as HTMLElement;
    this.basinSidebarEl = this.root.querySelector('#ts-basin-sidebar') as HTMLElement;
    this.fieldSidebarEl = this.root.querySelector('#ts-field-sidebar') as HTMLElement;
    this.closeupSidebarEl = this.root.querySelector('#ts-closeup-sidebar') as HTMLElement;

    this.planetViewportEl = this.root.querySelector('#ts-planet-viewport') as HTMLElement;
    this.regionViewportEl = this.root.querySelector('#ts-region-viewport') as HTMLElement;
    this.basinViewportEl = this.root.querySelector('#ts-basin-viewport') as HTMLElement;
    this.fieldViewportEl = this.root.querySelector('#ts-field-viewport') as HTMLElement;
    this.closeupViewportEl = this.root.querySelector('#ts-closeup-viewport') as HTMLElement;
    this.walkHudEl = this.root.querySelector('#ts-walk-hud') as HTMLElement;
    this.closeupWalkHudEl = this.root.querySelector('#ts-closeup-walk-hud') as HTMLElement;

    this.navPlanetBtn = this.root.querySelector('#ts-nav-planet') as HTMLButtonElement;
    this.navRegionBtn = this.root.querySelector('#ts-nav-region') as HTMLButtonElement;
    this.navBasinBtn = this.root.querySelector('#ts-nav-basin') as HTMLButtonElement;
    this.navFieldBtn = this.root.querySelector('#ts-nav-field') as HTMLButtonElement;
    this.navCloseupBtn = this.root.querySelector('#ts-nav-closeup') as HTMLButtonElement;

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
      if (isClick && cellIdx !== null && this.currentBasinState) {
        const row = Math.floor(cellIdx / this.currentBasinState.width);
        const col = cellIdx - row * this.currentBasinState.width;
        this.selectBasinPoint(col, row);
      }
    });

    this.fieldScene.mount(this.fieldViewportEl);
    this.fieldInspector = new FieldInspector(this.fieldViewportEl, 'L3');
    this.fieldScene.onCellPick((cellIdx, isClick) => {
      this.fieldInspector.update(this.currentFieldState, standardFantasyProfile, cellIdx, isClick);
      if (isClick && cellIdx !== null && this.currentFieldState && this.fieldScene.getCameraMode() === 'orbit') {
        const row = Math.floor(cellIdx / this.currentFieldState.width);
        const col = cellIdx - row * this.currentFieldState.width;
        this.selectFieldPoint(col, row);
      }
    });
    this.fieldScene.onWalkHudUpdate((text) => {
      this.walkHudEl.textContent = text;
    });

    this.closeupScene.mount(this.closeupViewportEl);
    this.closeupInspector = new FieldInspector(this.closeupViewportEl, 'L4');
    this.closeupScene.onCellPick((cellIdx, isClick) => {
      this.closeupInspector.update(this.currentCloseupState, standardFantasyProfile, cellIdx, isClick);
    });
    this.closeupScene.onWalkHudUpdate((text) => {
      this.closeupWalkHudEl.textContent = text;
    });

    const extraPanels = this.root.querySelector('#ts-extra-panels') as HTMLElement;
    this.parameterPanel = new ParameterPanel(extraPanels);
    this.diagnosticsPanel = new DiagnosticsPanel(extraPanels);

    const regExtraPanels = this.root.querySelector('#ts-reg-extra-panels') as HTMLElement;
    this.regionDiagnosticsPanel = new RegionDiagnosticsPanel(regExtraPanels);

    const basinExtraPanels = this.root.querySelector('#ts-basin-extra-panels') as HTMLElement;
    this.basinDiagnosticsPanel = new BasinDiagnosticsPanel(basinExtraPanels);

    const fieldExtraPanels = this.root.querySelector('#ts-field-extra-panels') as HTMLElement;
    this.fieldDiagnosticsPanel = new FieldDiagnosticsPanel(fieldExtraPanels, 'L3 フィールド', 'L2 盆地');

    const closeupExtraPanels = this.root.querySelector('#ts-closeup-extra-panels') as HTMLElement;
    this.closeupDiagnosticsPanel = new FieldDiagnosticsPanel(closeupExtraPanels, 'L4 精密 (128m)', 'L3 1km');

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
    this.basinTimeSliderEl = this.root.querySelector('#ts-basin-time-slider') as HTMLInputElement;
    this.basinTimeLabelEl = this.root.querySelector('#ts-basin-time-label') as HTMLElement;
    this.basinPlayBtn = this.root.querySelector('#ts-basin-play') as HTMLButtonElement;
    this.basinExtendBtn = this.root.querySelector('#ts-basin-extend') as HTMLButtonElement;
    this.basinRegimeUpliftBtn = this.root.querySelector('#ts-regime-uplift') as HTMLButtonElement;
    this.basinRegimeQuiescentBtn = this.root.querySelector('#ts-regime-quiescent') as HTMLButtonElement;
    this.basinTimeHudEl = this.root.querySelector('#ts-basin-time-hud') as HTMLElement;
    this.fieldDrillBtn = this.root.querySelector('#ts-field-drill-btn') as HTMLButtonElement;
    this.fieldDrillInfoEl = this.root.querySelector('#ts-field-drill-info') as HTMLElement;

    this.fieldStatusEl = this.root.querySelector('#ts-field-status') as HTMLElement;
    this.fieldProgressBarEl = this.root.querySelector('#ts-field-progress-bar') as HTMLElement;
    this.fieldCancelBtn = this.root.querySelector('#ts-field-cancel') as HTMLButtonElement;
    this.fieldGenerateBtn = this.root.querySelector('#ts-field-generate') as HTMLButtonElement;
    this.closeupDrillBtn = this.root.querySelector('#ts-closeup-drill-btn') as HTMLButtonElement;
    this.closeupDrillInfoEl = this.root.querySelector('#ts-closeup-drill-info') as HTMLElement;

    this.closeupStatusEl = this.root.querySelector('#ts-closeup-status') as HTMLElement;
    this.closeupProgressBarEl = this.root.querySelector('#ts-closeup-progress-bar') as HTMLElement;
    this.closeupCancelBtn = this.root.querySelector('#ts-closeup-cancel') as HTMLButtonElement;
    this.closeupGenerateBtn = this.root.querySelector('#ts-closeup-generate') as HTMLButtonElement;

    // 5-tier breadcrumb navigation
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
    this.navFieldBtn.addEventListener('click', () => {
      if (this.viewMode === 'field' || !this.currentFieldState) return;
      this.abortInFlightAndResetButtons();
      this.setViewMode('field');
    });
    this.navCloseupBtn.addEventListener('click', () => {
      if (this.viewMode === 'closeup' || !this.currentCloseupState) return;
      this.abortInFlightAndResetButtons();
      this.setViewMode('closeup');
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

    this.basinTimeSliderEl.addEventListener('input', () => {
      this.stopBasinPlayback();
      this.selectBasinTimelineFrame(Number(this.basinTimeSliderEl.value));
    });

    this.basinPlayBtn.addEventListener('click', () => {
      this.toggleBasinPlayback();
    });

    const syncRegimeButtons = () => {
      this.basinRegimeUpliftBtn.className = `ts-btn ${this.basinExtendUplift ? 'ts-btn-primary' : 'ts-btn-secondary'}`;
      this.basinRegimeQuiescentBtn.className = `ts-btn ${!this.basinExtendUplift ? 'ts-btn-primary' : 'ts-btn-secondary'}`;
    };
    this.basinRegimeUpliftBtn.addEventListener('click', () => {
      this.basinExtendUplift = true;
      syncRegimeButtons();
    });
    this.basinRegimeQuiescentBtn.addEventListener('click', () => {
      this.basinExtendUplift = false;
      syncRegimeButtons();
    });

    this.basinExtendBtn.addEventListener('click', () => {
      void this.extendBasinByOneMyr();
    });

    this.basinCancelBtn.addEventListener('click', () => {
      this.stopBasinPlayback();
      this.activeGenId++;
      this.worker.cancel();
      this.basinProgressBarEl.style.width = '0%';
      this.basinStatusEl.textContent = 'キャンセルしました';
      this.basinCancelBtn.disabled = true;
      this.basinGenerateBtn.disabled = false;
      this.basinExtendBtn.disabled = !this.currentBasinState?.checkpoint;
      this.fieldDrillBtn.disabled = !(
        this.currentBasinState &&
        this.selectedBasinCol !== null &&
        this.selectedBasinRow !== null
      );
    });

    this.fieldDrillBtn.addEventListener('click', () => {
      if (this.selectedBasinCol === null || this.selectedBasinRow === null) return;
      this.setViewMode('field');
      void this.generateField();
    });

    // L3 controls
    const fieldResSelect = this.root.querySelector('#ts-field-res') as HTMLSelectElement;
    fieldResSelect.addEventListener('change', () => {
      this.fieldResolution = Number(fieldResSelect.value) === 1024 ? 1024 : 512;
    });

    const fieldExagInput = this.root.querySelector('#ts-field-exag') as HTMLInputElement;
    const fieldExagVal = this.root.querySelector('#ts-field-exag-val') as HTMLElement;
    fieldExagInput.addEventListener('input', () => {
      const v = Number(fieldExagInput.value);
      fieldExagVal.textContent = `${v.toFixed(2)}x`;
      this.fieldScene.setExaggeration(v);
    });

    const camOrbitBtn = this.root.querySelector('#ts-field-cam-orbit') as HTMLButtonElement;
    const camWalkBtn = this.root.querySelector('#ts-field-cam-walk') as HTMLButtonElement;
    const syncWalkButtons = (mode: 'orbit' | 'walk') => {
      camOrbitBtn.className = `ts-btn ${mode === 'orbit' ? 'ts-btn-primary' : 'ts-btn-secondary'}`;
      camWalkBtn.className = `ts-btn ${mode === 'walk' ? 'ts-btn-primary' : 'ts-btn-secondary'}`;
    };
    syncWalkButtons('orbit');
    camOrbitBtn.addEventListener('click', () => {
      camOrbitBtn.blur();
      this.fieldScene.setCameraMode('orbit');
      syncWalkButtons('orbit');
    });
    camWalkBtn.addEventListener('click', () => {
      camWalkBtn.blur();
      this.fieldScene.setCameraMode('walk');
      syncWalkButtons('walk');
    });

    const toggleVeg = this.root.querySelector('#ts-toggle-veg') as HTMLInputElement;
    toggleVeg.addEventListener('change', () => {
      this.fieldScene.setVegetationVisible(toggleVeg.checked);
    });
    const toggleRocks = this.root.querySelector('#ts-toggle-rocks') as HTMLInputElement;
    toggleRocks.addEventListener('change', () => {
      this.fieldScene.setRocksVisible(toggleRocks.checked);
    });

    this.fieldGenerateBtn.addEventListener('click', () => {
      void this.generateField();
    });

    this.fieldCancelBtn.addEventListener('click', () => {
      this.activeGenId++;
      this.worker.cancel();
      this.fieldProgressBarEl.style.width = '0%';
      this.fieldStatusEl.textContent = 'キャンセルしました';
      this.fieldCancelBtn.disabled = true;
      this.fieldGenerateBtn.disabled = false;
      this.closeupDrillBtn.disabled = !(
        this.currentFieldState &&
        this.selectedFieldCol !== null &&
        this.selectedFieldRow !== null
      );
    });

    this.closeupDrillBtn.addEventListener('click', () => {
      if (this.selectedFieldCol === null || this.selectedFieldRow === null) return;
      this.setViewMode('closeup');
      void this.generateCloseup();
    });

    // L4 Close-Up controls
    const closeupResSelect = this.root.querySelector('#ts-closeup-res') as HTMLSelectElement;
    closeupResSelect.addEventListener('change', () => {
      this.closeupResolution = Number(closeupResSelect.value) === 1024 ? 1024 : 512;
    });

    const closeupExagInput = this.root.querySelector('#ts-closeup-exag') as HTMLInputElement;
    const closeupExagVal = this.root.querySelector('#ts-closeup-exag-val') as HTMLElement;
    closeupExagInput.addEventListener('input', () => {
      const v = Number(closeupExagInput.value);
      closeupExagVal.textContent = `${v.toFixed(2)}x`;
      this.closeupScene.setExaggeration(v);
    });

    const closeupOrbitBtn = this.root.querySelector('#ts-closeup-cam-orbit') as HTMLButtonElement;
    const closeupWalkBtn = this.root.querySelector('#ts-closeup-cam-walk') as HTMLButtonElement;
    const syncCloseupWalkButtons = (mode: 'orbit' | 'walk') => {
      closeupOrbitBtn.className = `ts-btn ${mode === 'orbit' ? 'ts-btn-primary' : 'ts-btn-secondary'}`;
      closeupWalkBtn.className = `ts-btn ${mode === 'walk' ? 'ts-btn-primary' : 'ts-btn-secondary'}`;
    };
    syncCloseupWalkButtons('orbit');
    closeupOrbitBtn.addEventListener('click', () => {
      closeupOrbitBtn.blur();
      this.closeupScene.setCameraMode('orbit');
      syncCloseupWalkButtons('orbit');
    });
    closeupWalkBtn.addEventListener('click', () => {
      closeupWalkBtn.blur();
      this.closeupScene.setCameraMode('walk');
      syncCloseupWalkButtons('walk');
    });

    const closeupToggleVeg = this.root.querySelector('#ts-closeup-toggle-veg') as HTMLInputElement;
    closeupToggleVeg.addEventListener('change', () => {
      this.closeupScene.setVegetationVisible(closeupToggleVeg.checked);
    });
    const closeupToggleRocks = this.root.querySelector('#ts-closeup-toggle-rocks') as HTMLInputElement;
    closeupToggleRocks.addEventListener('change', () => {
      this.closeupScene.setRocksVisible(closeupToggleRocks.checked);
    });

    this.closeupGenerateBtn.addEventListener('click', () => {
      void this.generateCloseup();
    });

    this.closeupCancelBtn.addEventListener('click', () => {
      this.activeGenId++;
      this.worker.cancel();
      this.closeupProgressBarEl.style.width = '0%';
      this.closeupStatusEl.textContent = 'キャンセルしました';
      this.closeupCancelBtn.disabled = true;
      this.closeupGenerateBtn.disabled = false;
    });

    // Overlay button grids
    const overlayGrid = this.root.querySelector('#ts-overlay-grid') as HTMLElement;
    overlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.overlayMode = btn.dataset.overlay as OverlayMode;
      overlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => el.classList.toggle('active', el === btn));
      this.refreshOverlay();
    });

    const regOverlayGrid = this.root.querySelector('#ts-reg-overlay-grid') as HTMLElement;
    regOverlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-reg-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.regionOverlayMode = btn.dataset.regOverlay as RegionOverlayMode;
      regOverlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => el.classList.toggle('active', el === btn));
      this.refreshRegionOverlay();
    });

    const basinOverlayGrid = this.root.querySelector('#ts-basin-overlay-grid') as HTMLElement;
    basinOverlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-basin-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.basinOverlayMode = btn.dataset.basinOverlay as BasinOverlayMode;
      basinOverlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => el.classList.toggle('active', el === btn));
      this.refreshBasinOverlay();
    });

    const fieldOverlayGrid = this.root.querySelector('#ts-field-overlay-grid') as HTMLElement;
    fieldOverlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-field-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.fieldOverlayMode = btn.dataset.fieldOverlay as FieldOverlayMode;
      fieldOverlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => el.classList.toggle('active', el === btn));
      this.refreshFieldOverlay();
    });

    const closeupOverlayGrid = this.root.querySelector('#ts-closeup-overlay-grid') as HTMLElement;
    closeupOverlayGrid.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button[data-closeup-overlay]') as HTMLButtonElement | null;
      if (!btn) return;
      this.closeupOverlayMode = btn.dataset.closeupOverlay as FieldOverlayMode;
      closeupOverlayGrid.querySelectorAll('.ts-overlay-btn').forEach((el) => el.classList.toggle('active', el === btn));
      this.refreshCloseupOverlay();
    });
  }

  private abortInFlightAndResetButtons(): void {
    this.stopBasinPlayback();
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
    this.basinExtendBtn.disabled = !this.currentBasinState?.checkpoint;
    this.fieldDrillBtn.disabled = !(
      this.currentBasinState &&
      this.selectedBasinCol !== null &&
      this.selectedBasinRow !== null
    );
    this.fieldCancelBtn.disabled = true;
    this.fieldGenerateBtn.disabled = false;
    this.closeupDrillBtn.disabled = !(
      this.currentFieldState &&
      this.selectedFieldCol !== null &&
      this.selectedFieldRow !== null
    );
    this.closeupCancelBtn.disabled = true;
    this.closeupGenerateBtn.disabled = false;
  }

  private updateBreadcrumbs(): void {
    this.navPlanetBtn.classList.toggle('active', this.viewMode === 'planet');
    this.navRegionBtn.classList.toggle('active', this.viewMode === 'region');
    this.navBasinBtn.classList.toggle('active', this.viewMode === 'basin');
    this.navFieldBtn.classList.toggle('active', this.viewMode === 'field');
    this.navCloseupBtn.classList.toggle('active', this.viewMode === 'closeup');

    this.navRegionBtn.disabled = !this.currentRegionState && this.viewMode !== 'region';
    this.navBasinBtn.disabled = !this.currentBasinState && this.viewMode !== 'basin';
    this.navFieldBtn.disabled = !this.currentFieldState && this.viewMode !== 'field';
    this.navCloseupBtn.disabled = !this.currentCloseupState && this.viewMode !== 'closeup';
  }

  private setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    const badge = this.root.querySelector('#ts-mode-badge') as HTMLElement;

    this.planetSidebarEl.style.display = mode === 'planet' ? 'flex' : 'none';
    this.regionSidebarEl.style.display = mode === 'region' ? 'flex' : 'none';
    this.basinSidebarEl.style.display = mode === 'basin' ? 'flex' : 'none';
    this.fieldSidebarEl.style.display = mode === 'field' ? 'flex' : 'none';
    this.closeupSidebarEl.style.display = mode === 'closeup' ? 'flex' : 'none';

    this.planetViewportEl.style.display = mode === 'planet' ? 'block' : 'none';
    this.regionViewportEl.style.display = mode === 'region' ? 'block' : 'none';
    this.basinViewportEl.style.display = mode === 'basin' ? 'block' : 'none';
    this.fieldViewportEl.style.display = mode === 'field' ? 'block' : 'none';
    this.closeupViewportEl.style.display = mode === 'closeup' ? 'block' : 'none';

    this.planetScene.setActive(mode === 'planet');
    this.regionScene.setActive(mode === 'region');
    this.basinScene.setActive(mode === 'basin');
    this.fieldScene.setActive(mode === 'field');
    this.closeupScene.setActive(mode === 'closeup');

    if (mode === 'planet') badge.textContent = 'Phase 3 · L0 惑星';
    else if (mode === 'region') badge.textContent = 'Phase 3 · L1 地方 (512km)';
    else if (mode === 'basin') badge.textContent = 'Phase 3 · L2 盆地 (32km)';
    else if (mode === 'field') badge.textContent = 'Phase 3 · L3 歩行 (1km)';
    else badge.textContent = 'Phase 3 · L4 精密 (128m)';

    this.updateBreadcrumbs();
  }

  private selectPlanetCell(cellIdx: number): void {
    if (!this.currentGrid || !this.currentState) return;
    this.selectedPlanetCell = cellIdx;
    const latDeg = ((this.currentGrid.lat[cellIdx] * 180) / Math.PI).toFixed(1);
    const lonDeg = ((this.currentGrid.lon[cellIdx] * 180) / Math.PI).toFixed(1);
    const elev = Math.round(this.currentState.bedrockMeters[cellIdx] + this.currentState.sedimentMeters[cellIdx]);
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

  private selectBasinPoint(rawCol: number, rawRow: number): void {
    const basin = this.currentBasinState;
    if (!basin) return;
    const halfSpanCells = Math.ceil((FIELD_SPAN_KM * 0.5) / Math.max(0.005, basin.cellSizeKm));
    const col = Math.max(halfSpanCells, Math.min(basin.width - 1 - halfSpanCells, rawCol));
    const row = Math.max(halfSpanCells, Math.min(basin.height - 1 - halfSpanCells, rawRow));
    this.selectedBasinCol = col;
    this.selectedBasinRow = row;

    const idx = row * basin.width + col;
    const elev = (basin.bedrockMeters[idx] + basin.sedimentMeters[idx]).toFixed(1);
    const wd = basin.waterDepthMeters[idx];
    this.fieldDrillInfoEl.textContent = `選択中: (${col}, ${row}) · 標高 ${elev}m${wd > 0.1 ? ` · 水深 ${wd.toFixed(1)}m` : ''}`;
    this.fieldDrillBtn.disabled = false;
    this.basinScene.setSelectionFootprint(col, row, FIELD_SPAN_KM);
  }

  private selectFieldPoint(rawCol: number, rawRow: number): void {
    const field = this.currentFieldState;
    if (!field) return;
    const halfSpanCells = Math.ceil((CLOSEUP_SPAN_KM * 0.5) / Math.max(0.0005, field.cellSizeKm));
    const col = Math.max(halfSpanCells, Math.min(field.width - 1 - halfSpanCells, rawCol));
    const row = Math.max(halfSpanCells, Math.min(field.height - 1 - halfSpanCells, rawRow));
    this.selectedFieldCol = col;
    this.selectedFieldRow = row;

    const idx = row * field.width + col;
    const elev = (field.bedrockMeters[idx] + field.sedimentMeters[idx]).toFixed(1);
    const slopeDeg = ((field.slopeRad[idx] * 180) / Math.PI).toFixed(1);
    const wd = field.waterDepthMeters[idx];
    this.closeupDrillInfoEl.textContent = `選択中: (${col}, ${row}) · 標高 ${elev}m · 傾斜 ${slopeDeg}°${wd > 0.08 ? ` · 水深 ${wd.toFixed(1)}m` : ''}`;
    this.closeupDrillBtn.disabled = false;
    this.fieldScene.setSelectionFootprint(col, row, CLOSEUP_SPAN_KM);
  }

  private pickDefaultScenicCell(grid: GeodesicGrid, state: PlanetGridState): number {
    let best = 0;
    let bestScore = -1e9;
    for (let i = 0; i < grid.cellCount; i++) {
      const e = state.bedrockMeters[i] + state.sedimentMeters[i];
      if (e > 80 && e < 1400) {
        const score = Math.log10(1 + state.flowAccum[i]) * 220 + (400 - Math.abs(e - 550));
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
          const eN = region.bedrockMeters[Math.max(0, r - reliefSpan) * W + c];
          const eS = region.bedrockMeters[Math.min(H - 1, r + reliefSpan) * W + c];
          const eW = region.bedrockMeters[r * W + Math.max(0, c - reliefSpan)];
          const eE = region.bedrockMeters[r * W + Math.min(W - 1, c + reliefSpan)];
          const localRelief = Math.max(e, eN, eS, eW, eE) - Math.min(e, eN, eS, eW, eE);
          const score =
            Math.min(620, localRelief * 0.72) +
            Math.min(360, ((region.slopeRad[idx] * 180) / Math.PI) * 55) +
            Math.min(340, Math.log10(1 + region.flowAccum[idx]) * 85) +
            Math.min(240, region.precipMmYr[idx] * 0.28);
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

  private pickDefaultScenicBasinPoint(basin: BasinGridState): [number, number] {
    const W = basin.width;
    const H = basin.height;
    const margin = Math.max(10, Math.ceil((FIELD_SPAN_KM * 0.5) / Math.max(0.005, basin.cellSizeKm)) + 4);
    let bestC = W >> 1;
    let bestR = H >> 1;
    let bestScore = -1e9;

    const stride = Math.max(2, Math.floor(W / 96));
    for (let r = margin; r < H - margin; r += stride) {
      for (let c = margin; c < W - margin; c += stride) {
        const idx = r * W + c;
        const e = basin.bedrockMeters[idx] + basin.sedimentMeters[idx];
        if (e > 5 && basin.isLake[idx] === 0) {
          // Prefer a scenic valley riverbank / stream bend with slope contrast & vegetation
          const hasStream = basin.waterDepthMeters[idx] > 0.2 ? 320 : basin.flowAccum[idx] >= 180 ? 220 : 0;
          const slopeScore = Math.min(280, ((basin.slopeRad[idx] * 180) / Math.PI) * 28);
          const vegScore = Math.min(180, basin.precipMmYr[idx] * 0.14);
          const score = hasStream + slopeScore + vegScore;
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

  private pickDefaultScenicFieldPoint(field: FieldGridState): [number, number] {
    const W = field.width;
    const H = field.height;
    const margin = Math.max(12, Math.ceil((CLOSEUP_SPAN_KM * 0.5) / Math.max(0.0005, field.cellSizeKm)) + 4);
    let bestC = W >> 1;
    let bestR = H >> 1;
    let bestScore = -1e9;

    const stride = Math.max(2, Math.floor(W / 64));
    for (let r = margin; r < H - margin; r += stride) {
      for (let c = margin; c < W - margin; c += stride) {
        const idx = r * W + c;
        const e = field.bedrockMeters[idx] + field.sedimentMeters[idx];
        // Prefer dry scenic terrain (bankside / ravine / ridge slope) rather than centering inside deep water
        if (e > 0.5 && field.isLake[idx] === 0 && field.waterDepthMeters[idx] <= 0.05) {
          const slopeDeg = (field.slopeRad[idx] * 180) / Math.PI;
          const bankBonus = field.wetnessMask[idx] * 190;
          const terrainInterest = Math.min(280, slopeDeg * 16) + Math.abs(field.solarAspect[idx]) * 110;
          const walkableBonus = field.walkability[idx] === 0 ? 150 : field.walkability[idx] === 1 ? 90 : 0;
          const score = bankBonus + terrainInterest + walkableBonus;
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
    const colors = computeOverlayColors(this.currentGrid, this.currentState, standardFantasyProfile, this.overlayMode);
    this.planetScene.updateVertexColors(colors);
    this.planetScene.setOceanVisible(this.overlayMode === 'normal' || this.overlayMode === 'elevation');

    const extras: THREE.Object3D[] = [];
    const exag = this.planetScene.getExaggeration();
    if (this.overlayMode === 'plates') extras.push(buildPlateMotionArrows(this.currentGrid, this.currentState, exag));
    else if (this.overlayMode === 'precipitation') extras.push(buildWindArrows(this.currentGrid, this.currentState, exag));
    else if (this.overlayMode === 'normal' || this.overlayMode === 'hydrology') {
      extras.push(buildRiverLinesGroup(this.currentGrid, this.currentState, exag));
    }
    this.planetScene.setExtraObjects(extras);
  }

  private refreshRegionOverlay(): void {
    if (!this.currentRegionState) return;
    const colors = computeRegionOverlayColors(this.currentRegionState, standardFantasyProfile, this.regionOverlayMode);
    this.regionScene.updateVertexColors(colors);
    this.regionScene.setOceanVisible(this.regionOverlayMode === 'normal' || this.regionOverlayMode === 'elevation');
  }

  private refreshBasinOverlay(): void {
    if (!this.currentBasinState) return;
    const hist = this.currentBasinState.timeHistory;
    if (hist && this.basinTimelineIndex < hist.frames.length - 1) {
      const frame = hist.frames[this.basinTimelineIndex];
      this.basinScene.updateEpochPreview(frame, BASIN_SPAN_KM, this.basinOverlayMode, false);
      return;
    }
    const colors = computeBasinOverlayColors(this.currentBasinState, standardFantasyProfile, this.basinOverlayMode);
    this.basinScene.updateVertexColors(colors);
    this.basinScene.setWaterVisible(
      this.basinOverlayMode === 'normal' ||
        this.basinOverlayMode === 'elevation' ||
        this.basinOverlayMode === 'hydrology',
    );
  }

  private stopBasinPlayback(): void {
    if (this.basinPlayTimer !== null) {
      window.clearInterval(this.basinPlayTimer);
      this.basinPlayTimer = null;
    }
    if (this.basinPlayBtn) {
      this.basinPlayBtn.textContent = '▶ 再生';
    }
  }

  private toggleBasinPlayback(): void {
    const frames = this.currentBasinState?.timeHistory?.frames;
    if (!frames || frames.length < 2) return;
    if (this.basinPlayTimer !== null) {
      this.stopBasinPlayback();
      return;
    }
    if (this.basinTimelineIndex >= frames.length - 1) {
      this.selectBasinTimelineFrame(0);
    }
    this.basinPlayBtn.textContent = '⏸ 停止';
    this.basinPlayTimer = window.setInterval(() => {
      const curFrames = this.currentBasinState?.timeHistory?.frames;
      if (!curFrames || curFrames.length < 2 || this.viewMode !== 'basin') {
        this.stopBasinPlayback();
        return;
      }
      const next = this.basinTimelineIndex + 1;
      if (next >= curFrames.length) {
        this.selectBasinTimelineFrame(curFrames.length - 1);
        this.stopBasinPlayback();
      } else {
        this.selectBasinTimelineFrame(next);
      }
    }, 480);
  }

  private selectBasinTimelineFrame(index: number): void {
    const state = this.currentBasinState;
    const frames = state?.timeHistory?.frames;
    if (!state || !frames || frames.length === 0) return;
    const clamped = Math.max(0, Math.min(frames.length - 1, index));
    this.basinTimelineIndex = clamped;
    this.basinTimeSliderEl.value = String(clamped);

    const frame = frames[clamped];
    const isLatest = clamped === frames.length - 1;
    const ageLabel =
      frame.timeMyr < 0.05
        ? '初期場'
        : frame.timeMyr < 1.8
          ? '幼年期（隆起・下刻開始）'
          : frame.timeMyr < 3.6
            ? '壮年期（樹枝状開析）'
            : '成熟期（山塊＋沖積平野）';

    this.basinTimeLabelEl.textContent = `${frame.timeMyr.toFixed(2)} Myr`;
    this.basinTimeHudEl.textContent = isLatest
      ? `地質年代: ${frame.timeMyr.toFixed(2)} Myr（${ageLabel} · フル解像度）`
      : `⏳ タイムライン観察: ${frame.timeMyr.toFixed(2)} Myr（${ageLabel}）`;

    if (isLatest) {
      this.basinScene.restoreFullBasin();
      this.refreshBasinOverlay();
    } else {
      this.basinScene.updateEpochPreview(frame, BASIN_SPAN_KM, this.basinOverlayMode, false);
    }
  }

  private syncBasinTimelineControls(state: BasinGridState | null): void {
    this.stopBasinPlayback();
    const frames = state?.timeHistory?.frames;
    if (!state || !frames || frames.length === 0) {
      this.basinTimelineIndex = 0;
      this.basinTimeSliderEl.min = '0';
      this.basinTimeSliderEl.max = '0';
      this.basinTimeSliderEl.value = '0';
      this.basinTimeSliderEl.disabled = true;
      this.basinPlayBtn.disabled = true;
      this.basinExtendBtn.disabled = true;
      this.basinTimeLabelEl.textContent = '待機中';
      this.basinTimeHudEl.textContent = 'L2 盆地・渓谷（32 km × 32 km · 親 L1 ネスティング待機中）';
      return;
    }
    const lastIdx = frames.length - 1;
    this.basinTimelineIndex = lastIdx;
    this.basinTimeSliderEl.min = '0';
    this.basinTimeSliderEl.max = String(lastIdx);
    this.basinTimeSliderEl.value = String(lastIdx);
    this.basinTimeSliderEl.disabled = frames.length < 2;
    this.basinPlayBtn.disabled = frames.length < 2;
    this.basinExtendBtn.disabled = !state.checkpoint;
    this.basinExtendBtn.textContent = `＋1.0 Myr 進める (${state.timeMyr.toFixed(1)} → ${(state.timeMyr + 1.0).toFixed(1)} Myr)`;
    this.basinTimeLabelEl.textContent = `${state.timeMyr.toFixed(2)} Myr`;
    this.basinTimeHudEl.textContent = `地質年代: ${state.timeMyr.toFixed(2)} Myr · 親 L1 ネスティング整合済（フル解像度）`;
  }

  private refreshFieldOverlay(): void {
    if (!this.currentFieldState) return;
    const colors = computeFieldOverlayColors(this.currentFieldState, standardFantasyProfile, this.fieldOverlayMode);
    this.fieldScene.setPbrMode(this.fieldOverlayMode === 'normal');
    this.fieldScene.updateVertexColors(colors);
    // Hide translucent water mesh in 'velocity' mode so the riverbed velocity heatmap is crisp (M5)
    this.fieldScene.setWaterVisible(
      this.fieldOverlayMode === 'normal' || this.fieldOverlayMode === 'elevation',
    );
  }

  private refreshCloseupOverlay(): void {
    if (!this.currentCloseupState) return;
    const colors = computeFieldOverlayColors(this.currentCloseupState, standardFantasyProfile, this.closeupOverlayMode);
    this.closeupScene.setPbrMode(this.closeupOverlayMode === 'normal');
    this.closeupScene.updateVertexColors(colors);
    this.closeupScene.setWaterVisible(
      this.closeupOverlayMode === 'normal' || this.closeupOverlayMode === 'elevation',
    );
  }

  private bindWorkerProgress(): void {
    this.worker.onProgress((p) => {
      const pct = Math.round(p.progress01 * 100);
      if (this.viewMode === 'closeup') {
        this.closeupProgressBarEl.style.width = `${pct}%`;
        this.closeupStatusEl.textContent = `L4 計算中: ${p.stageId} (${pct}%)`;
      } else if (this.viewMode === 'field') {
        this.fieldProgressBarEl.style.width = `${pct}%`;
        this.fieldStatusEl.textContent = `L3 計算中: ${p.stageId} (${pct}%)`;
      } else if (this.viewMode === 'basin') {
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

    this.worker.onBasinEpoch((frame) => {
      if (this.viewMode !== 'basin') return;
      const autoCam = !this.basinReceivedFirstPreview && !this.currentBasinState;
      this.basinReceivedFirstPreview = true;
      this.basinScene.updateEpochPreview(frame, BASIN_SPAN_KM, this.basinOverlayMode, autoCam);
      this.basinTimeLabelEl.textContent = `${frame.timeMyr.toFixed(2)} Myr`;
      this.basinTimeHudEl.textContent = `⏳ 地質時間発展中: ${frame.timeMyr.toFixed(2)} Myr（親 L1 ネスティング同期）`;
    });
  }

  private invalidateCloseupTier(): void {
    this.currentCloseupState = null;
    this.closeupScene.clear();
    this.closeupInspector.clear();
    this.closeupDiagnosticsPanel.update(null);
  }

  private invalidateFieldTier(): void {
    this.currentFieldState = null;
    this.selectedFieldCol = null;
    this.selectedFieldRow = null;
    this.fieldScene.clear();
    this.fieldInspector.clear();
    this.fieldDiagnosticsPanel.update(null);
    this.invalidateCloseupTier();
  }

  private invalidateBasinAndFieldTiers(): void {
    this.stopBasinPlayback();
    this.currentBasinState = null;
    this.selectedBasinCol = null;
    this.selectedBasinRow = null;
    this.basinScene.clear();
    this.basinInspector.clear();
    this.basinDiagnosticsPanel.update(null);
    this.syncBasinTimelineControls(null);
    this.invalidateFieldTier();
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

      this.currentGrid = getGeodesicGrid(level, standardFantasyProfile.planetPhysics.radiusKm);
      this.currentPlanetLevel = level;
      this.currentState = res.state;
      this.currentRegionState = null;
      this.selectedRegionCol = null;
      this.selectedRegionRow = null;
      this.regionScene.clear();
      this.regionInspector.clear();
      this.regionDiagnosticsPanel.update(null);
      this.invalidateBasinAndFieldTiers();
      this.updateBreadcrumbs();

      this.inspector.setPinned(null);
      this.diagnosticsPanel.update(res.state.diagnostics);
      const colors = computeOverlayColors(this.currentGrid, this.currentState, standardFantasyProfile, this.overlayMode);
      this.planetScene.updatePlanet(this.currentGrid, this.currentState, colors);
      this.refreshOverlay();

      this.selectPlanetCell(this.pickDefaultScenicCell(this.currentGrid, this.currentState));

      this.progressBarEl.style.width = '100%';
      this.statusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${this.currentGrid.cellCount.toLocaleString()}セル)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      this.statusEl.textContent = err instanceof Error ? err.message : String(err);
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
      this.invalidateBasinAndFieldTiers();
      this.updateBreadcrumbs();

      this.regionInspector.setPinned(null);
      this.regionDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeRegionOverlayColors(this.currentRegionState, standardFantasyProfile, this.regionOverlayMode);
      this.regionScene.updateRegion(this.currentRegionState, colors);
      this.refreshRegionOverlay();

      const [scenicC, scenicR] = this.pickDefaultScenicRegionPoint(this.currentRegionState);
      this.selectRegionPoint(scenicC, scenicR);

      this.regionProgressBarEl.style.width = '100%';
      this.regionStatusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${resChoice}×${resChoice} · ${res.state.cellSizeKm.toFixed(1)} km/頂点)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      this.regionStatusEl.textContent = err instanceof Error ? err.message : String(err);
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
    if (!this.currentRegionState || this.selectedRegionCol === null || this.selectedRegionRow === null) return;
    this.stopBasinPlayback();
    const genId = ++this.activeGenId;
    const resChoice = this.basinResolution;
    const centerCol = this.selectedRegionCol;
    const centerRow = this.selectedRegionRow;
    this.basinReceivedFirstPreview = false;

    this.basinCancelBtn.disabled = false;
    this.basinGenerateBtn.disabled = true;
    this.basinExtendBtn.disabled = true;
    this.basinPlayBtn.disabled = true;
    this.basinTimeSliderEl.disabled = true;
    this.fieldDrillBtn.disabled = true;
    this.basinProgressBarEl.style.width = '6%';
    this.basinStatusEl.textContent = 'L2 地質時間発展（0 → 4.0 Myr）を計算中...';
    this.basinTimeHudEl.textContent = '⏳ 地質時間発展を初期化中（親 L1 境界条件を読み込み）...';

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
      this.invalidateFieldTier();
      this.updateBreadcrumbs();

      this.basinInspector.setPinned(null);
      this.basinDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeBasinOverlayColors(this.currentBasinState, standardFantasyProfile, this.basinOverlayMode);
      this.basinScene.updateBasin(this.currentBasinState, colors, true);
      this.syncBasinTimelineControls(this.currentBasinState);
      this.refreshBasinOverlay();

      const [scenicC, scenicR] = this.pickDefaultScenicBasinPoint(this.currentBasinState);
      this.selectBasinPoint(scenicC, scenicR);

      const cellM = (res.state.cellSizeKm * 1000).toFixed(1);
      this.basinProgressBarEl.style.width = '100%';
      this.basinStatusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${resChoice}×${resChoice} · ${cellM} m/頂点 · ${res.state.timeMyr.toFixed(1)} Myr)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      this.basinStatusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      if (genId === this.activeGenId) {
        this.basinCancelBtn.disabled = true;
        this.basinGenerateBtn.disabled = false;
        this.basinExtendBtn.disabled = !this.currentBasinState?.checkpoint;
        this.fieldDrillBtn.disabled = !(
          this.currentBasinState &&
          this.selectedBasinCol !== null &&
          this.selectedBasinRow !== null
        );
      }
    }
  }

  async extendBasinByOneMyr(): Promise<void> {
    if (
      !this.currentRegionState ||
      !this.currentBasinState?.checkpoint ||
      !this.currentBasinState.timeHistory ||
      this.selectedRegionCol === null ||
      this.selectedRegionRow === null
    ) {
      return;
    }
    this.stopBasinPlayback();
    const genId = ++this.activeGenId;
    const resChoice = this.currentBasinState.width === 1024 ? 1024 : 512;
    const regimeLabel = this.basinExtendUplift ? '隆起継続' : '隆起停止・老齢化';

    this.basinCancelBtn.disabled = false;
    this.basinGenerateBtn.disabled = true;
    this.basinExtendBtn.disabled = true;
    this.basinPlayBtn.disabled = true;
    this.basinTimeSliderEl.disabled = true;
    this.fieldDrillBtn.disabled = true;
    this.basinProgressBarEl.style.width = '10%';
    this.basinStatusEl.textContent = `L2 時間延長中（+1.0 Myr · ${regimeLabel}）...`;

    const req: BasinRequest = {
      centerCol: this.currentBasinState.centerCol,
      centerRow: this.currentBasinState.centerRow,
      spanKm: BASIN_SPAN_KM,
      resolution: resChoice,
      haloCells: this.currentBasinState.checkpoint.haloCells,
      seed: this.seed,
    };

    try {
      const overrides = this.parameterPanel.getOverrides();
      const res = await this.worker.extendBasinTime({
        checkpoint: this.currentBasinState.checkpoint,
        timeHistory: this.currentBasinState.timeHistory,
        region: this.currentRegionState,
        worldviewId: overrides.worldviewId,
        physicsOverrides: overrides.physicsOverrides,
        erosionOverrides: overrides.erosionOverrides,
        basinRequest: req,
        deltaMyr: 1.0,
        upliftActive: this.basinExtendUplift,
      });
      if (genId !== this.activeGenId) return;

      this.currentBasinState = res.state;
      this.invalidateFieldTier();
      this.updateBreadcrumbs();

      this.basinDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeBasinOverlayColors(this.currentBasinState, standardFantasyProfile, this.basinOverlayMode);
      // Preserve current camera angle while watching the terrain evolve +1.0 Myr!
      this.basinScene.updateBasin(this.currentBasinState, colors, false);
      this.syncBasinTimelineControls(this.currentBasinState);
      this.refreshBasinOverlay();
      if (this.selectedBasinCol !== null && this.selectedBasinRow !== null) {
        this.selectBasinPoint(this.selectedBasinCol, this.selectedBasinRow);
      }

      this.basinProgressBarEl.style.width = '100%';
      this.basinStatusEl.textContent = `延長完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${res.state.timeMyr.toFixed(1)} Myr · ${regimeLabel})`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      this.basinStatusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      if (genId === this.activeGenId) {
        this.basinCancelBtn.disabled = true;
        this.basinGenerateBtn.disabled = false;
        this.basinExtendBtn.disabled = !this.currentBasinState?.checkpoint;
        this.fieldDrillBtn.disabled = !(
          this.currentBasinState &&
          this.selectedBasinCol !== null &&
          this.selectedBasinRow !== null
        );
      }
    }
  }

  async generateField(): Promise<void> {
    if (!this.currentBasinState || this.selectedBasinCol === null || this.selectedBasinRow === null) return;
    const genId = ++this.activeGenId;
    const resChoice = this.fieldResolution;
    const centerCol = this.selectedBasinCol;
    const centerRow = this.selectedBasinRow;

    this.fieldCancelBtn.disabled = false;
    this.fieldGenerateBtn.disabled = true;
    this.closeupDrillBtn.disabled = true;
    this.fieldProgressBarEl.style.width = '6%';
    this.fieldStatusEl.textContent = 'L3 フィールド・歩行地形を生成中...';

    const req: FieldRequest = {
      centerCol,
      centerRow,
      spanKm: FIELD_SPAN_KM,
      resolution: resChoice,
      haloCells: 64,
      seed: this.seed,
    };

    try {
      const overrides = this.parameterPanel.getOverrides();
      let sourceBasin = this.currentBasinState;
      const hist = sourceBasin.timeHistory;
      // If user scrubbed L2 timeline to a past epoch, finalize that exact epoch to full 62.5m before drilling to L3!
      if (hist && this.basinTimelineIndex < hist.frames.length - 1 && this.currentRegionState) {
        this.fieldStatusEl.textContent = `選択年代 (${hist.frames[this.basinTimelineIndex].timeMyr.toFixed(1)} Myr) を高解像度確定中...`;
        const fin = await this.worker.finalizeBasinEpoch({
          basin: sourceBasin,
          region: this.currentRegionState,
          worldviewId: overrides.worldviewId,
          physicsOverrides: overrides.physicsOverrides,
          erosionOverrides: overrides.erosionOverrides,
          basinRequest: {
            centerCol: sourceBasin.centerCol,
            centerRow: sourceBasin.centerRow,
            spanKm: sourceBasin.spanKm,
            resolution: sourceBasin.width,
            haloCells: sourceBasin.checkpoint?.haloCells ?? 64,
            seed: this.seed,
          },
          frameIndex: this.basinTimelineIndex,
        });
        if (genId !== this.activeGenId) return;
        sourceBasin = fin.state;
      }

      const res = await this.worker.runField({
        basin: sourceBasin,
        worldviewId: overrides.worldviewId,
        physicsOverrides: overrides.physicsOverrides,
        erosionOverrides: overrides.erosionOverrides,
        fieldRequest: req,
      });
      if (genId !== this.activeGenId) return;

      this.currentFieldState = res.state;
      this.invalidateCloseupTier();
      this.updateBreadcrumbs();

      this.fieldInspector.setPinned(null);
      this.fieldDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeFieldOverlayColors(this.currentFieldState, standardFantasyProfile, this.fieldOverlayMode);
      this.fieldScene.setPbrMode(this.fieldOverlayMode === 'normal');
      this.fieldScene.updateField(this.currentFieldState, colors);
      const camOrbitBtn = this.root.querySelector('#ts-field-cam-orbit') as HTMLButtonElement | null;
      const camWalkBtn = this.root.querySelector('#ts-field-cam-walk') as HTMLButtonElement | null;
      if (camOrbitBtn && camWalkBtn) {
        camOrbitBtn.className = 'ts-btn ts-btn-primary';
        camWalkBtn.className = 'ts-btn ts-btn-secondary';
      }
      this.refreshFieldOverlay();

      const [scenicC, scenicR] = this.pickDefaultScenicFieldPoint(this.currentFieldState);
      this.selectFieldPoint(scenicC, scenicR);

      const cellM = (res.state.cellSizeKm * 1000).toFixed(2);
      this.fieldProgressBarEl.style.width = '100%';
      this.fieldStatusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${resChoice}×${resChoice} · ${cellM} m/頂点)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      this.fieldStatusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      if (genId === this.activeGenId) {
        this.fieldCancelBtn.disabled = true;
        this.fieldGenerateBtn.disabled = false;
        this.closeupDrillBtn.disabled = !(
          this.currentFieldState &&
          this.selectedFieldCol !== null &&
          this.selectedFieldRow !== null
        );
      }
    }
  }

  async generateCloseup(): Promise<void> {
    if (!this.currentFieldState || this.selectedFieldCol === null || this.selectedFieldRow === null) return;
    const genId = ++this.activeGenId;
    const resChoice = this.closeupResolution;
    const centerCol = this.selectedFieldCol;
    const centerRow = this.selectedFieldRow;

    this.closeupCancelBtn.disabled = false;
    this.closeupGenerateBtn.disabled = true;
    this.closeupProgressBarEl.style.width = '6%';
    this.closeupStatusEl.textContent = 'L4 精密プレイエリア（128 m）を生成中...';

    const req: FieldRequest = {
      centerCol,
      centerRow,
      spanKm: CLOSEUP_SPAN_KM,
      resolution: resChoice,
      haloCells: 64,
      seed: this.seed,
    };

    try {
      const overrides = this.parameterPanel.getOverrides();
      const res = await this.worker.runCloseup({
        field: this.currentFieldState,
        worldviewId: overrides.worldviewId,
        physicsOverrides: overrides.physicsOverrides,
        erosionOverrides: overrides.erosionOverrides,
        closeupRequest: req,
      });
      if (genId !== this.activeGenId) return;

      this.currentCloseupState = res.state;
      this.updateBreadcrumbs();

      this.closeupInspector.setPinned(null);
      this.closeupDiagnosticsPanel.update(res.state.diagnostics);
      const colors = computeFieldOverlayColors(this.currentCloseupState, standardFantasyProfile, this.closeupOverlayMode);
      this.closeupScene.setPbrMode(this.closeupOverlayMode === 'normal');
      this.closeupScene.updateField(this.currentCloseupState, colors);
      const closeupOrbitBtn = this.root.querySelector('#ts-closeup-cam-orbit') as HTMLButtonElement | null;
      const closeupWalkBtn = this.root.querySelector('#ts-closeup-cam-walk') as HTMLButtonElement | null;
      if (closeupOrbitBtn && closeupWalkBtn) {
        closeupOrbitBtn.className = 'ts-btn ts-btn-primary';
        closeupWalkBtn.className = 'ts-btn ts-btn-secondary';
      }
      this.refreshCloseupOverlay();

      const cellCm = (res.state.cellSizeKm * 100000).toFixed(1);
      this.closeupProgressBarEl.style.width = '100%';
      this.closeupStatusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${resChoice}×${resChoice} · ${cellCm} cm/頂点)`;
    } catch (err) {
      if (genId !== this.activeGenId) return;
      this.closeupStatusEl.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      if (genId === this.activeGenId) {
        this.closeupCancelBtn.disabled = true;
        this.closeupGenerateBtn.disabled = false;
      }
    }
  }
}
