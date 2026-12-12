import type * as THREE from 'three';
import { getGeodesicGrid } from '../sim-core/math/geodesicGrid';
import { standardFantasyProfile } from '../sim-core/worldview/standardFantasy';
import type { GeodesicGrid, PlanetGridState } from '../sim-core/worldview/types';
import { PlanetScene } from '../viewer/PlanetScene';
import { buildRiverLinesGroup } from '../viewer/RiverLines';
import {
  buildPlateMotionArrows,
  buildWindArrows,
  computeOverlayColors,
  OVERLAY_LABELS,
  type OverlayMode,
} from '../viewer/overlays';
import { createSimWorkerClient } from '../worker/workerClient';
import { CellInspector } from './CellInspector';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { ParameterPanel } from './ParameterPanel';

export class AppShell {
  private root: HTMLElement;
  private scene = new PlanetScene();
  private worker = createSimWorkerClient();
  private inspector!: CellInspector;
  private parameterPanel!: ParameterPanel;
  private diagnosticsPanel!: DiagnosticsPanel;

  private currentGrid: GeodesicGrid | null = null;
  private currentState: PlanetGridState | null = null;
  private overlayMode: OverlayMode = 'normal';
  private seed = 'terra-42';
  private subdivisionLevel = 6;
  private activeGenId = 0;

  private statusEl!: HTMLElement;
  private progressBarEl!: HTMLElement;
  private cancelBtn!: HTMLButtonElement;
  private generateBtn!: HTMLButtonElement;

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

    this.root.innerHTML = `
      <div class="ts-layout">
        <aside class="ts-sidebar">
          <div class="ts-header">
            <h1>TerraSim</h1>
            <span class="ts-badge">Phase 1 · L0</span>
          </div>
          <section class="ts-section">
            <div class="ts-section-title">惑星生成コントロール</div>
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
            <div class="ts-section-title">レイヤーオーバーレイ</div>
            <div class="ts-overlay-grid" id="ts-overlay-grid">
              ${overlayButtons}
            </div>
          </section>
          <div id="ts-extra-panels"></div>
        </aside>
        <main class="ts-viewport" id="ts-viewport"></main>
      </div>
    `;

    const viewport = this.root.querySelector('#ts-viewport') as HTMLElement;
    this.scene.mount(viewport);
    this.inspector = new CellInspector(viewport);
    this.scene.onCellPick((cellIdx, isClick) => {
      this.inspector.update(this.currentGrid, this.currentState, standardFantasyProfile, cellIdx, isClick);
    });

    const extraPanels = this.root.querySelector('#ts-extra-panels') as HTMLElement;
    this.parameterPanel = new ParameterPanel(extraPanels);
    this.diagnosticsPanel = new DiagnosticsPanel(extraPanels);

    this.statusEl = this.root.querySelector('#ts-status') as HTMLElement;
    this.progressBarEl = this.root.querySelector('#ts-progress-bar') as HTMLElement;
    this.cancelBtn = this.root.querySelector('#ts-cancel') as HTMLButtonElement;
    this.generateBtn = this.root.querySelector('#ts-generate') as HTMLButtonElement;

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
      this.scene.setExaggeration(v);
      this.refreshOverlay();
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
  }

  private refreshOverlay(): void {
    if (!this.currentGrid || !this.currentState) return;
    const colors = computeOverlayColors(
      this.currentGrid,
      this.currentState,
      standardFantasyProfile,
      this.overlayMode,
    );
    this.scene.updateVertexColors(colors);
    this.scene.setOceanVisible(this.overlayMode === 'normal' || this.overlayMode === 'elevation');

    const extras: THREE.Object3D[] = [];
    const exag = this.scene.getExaggeration();
    if (this.overlayMode === 'plates') {
      extras.push(buildPlateMotionArrows(this.currentGrid, this.currentState, exag));
    } else if (this.overlayMode === 'precipitation') {
      extras.push(buildWindArrows(this.currentGrid, this.currentState, exag));
    } else if (this.overlayMode === 'normal' || this.overlayMode === 'hydrology') {
      extras.push(buildRiverLinesGroup(this.currentGrid, this.currentState, exag));
    }
    this.scene.setExtraObjects(extras);
  }

  private bindWorkerProgress(): void {
    this.worker.onProgress((p) => {
      this.progressBarEl.style.width = `${Math.round(p.progress01 * 100)}%`;
      this.statusEl.textContent = `計算中: ${p.stageId} (${Math.round(p.progress01 * 100)}%)`;
    });
  }

  async generate(): Promise<void> {
    const genId = ++this.activeGenId;
    const level = this.subdivisionLevel;
    const seed = this.seed;

    this.cancelBtn.disabled = false;
    this.generateBtn.disabled = true;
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
      this.currentState = res.state;
      this.inspector.setPinned(null);
      this.diagnosticsPanel.update(res.state.diagnostics);
      const colors = computeOverlayColors(
        this.currentGrid,
        this.currentState,
        standardFantasyProfile,
        this.overlayMode,
      );
      this.scene.updatePlanet(this.currentGrid, this.currentState, colors);
      this.refreshOverlay();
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
}
