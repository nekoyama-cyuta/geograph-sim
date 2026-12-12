import { getGeodesicGrid } from '../sim-core/math/geodesicGrid';
import { standardFantasyProfile } from '../sim-core/worldview/standardFantasy';
import type { GeodesicGrid, PlanetGridState } from '../sim-core/worldview/types';
import { PlanetScene } from '../viewer/PlanetScene';
import { createSimWorkerClient } from '../worker/workerClient';

export class AppShell {
  private root: HTMLElement;
  private scene = new PlanetScene();
  private worker = createSimWorkerClient();

  private currentGrid: GeodesicGrid | null = null;
  private currentState: PlanetGridState | null = null;
  private seed = 'terra-42';
  private subdivisionLevel = 6;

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
    this.root.innerHTML = `
      <div class="ts-layout">
        <aside class="ts-sidebar">
          <div class="ts-header">
            <h1>TerraSim</h1>
            <span class="ts-badge">Phase 1 · L0</span>
          </div>
          <section class="ts-section">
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
          <div id="ts-extra-panels"></div>
        </aside>
        <main class="ts-viewport" id="ts-viewport"></main>
      </div>
    `;

    const viewport = this.root.querySelector('#ts-viewport') as HTMLElement;
    this.scene.mount(viewport);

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
    });

    this.generateBtn.addEventListener('click', () => {
      this.seed = seedInput.value.trim() || 'terra-42';
      void this.generate();
    });

    this.cancelBtn.addEventListener('click', () => {
      this.worker.cancel();
      this.statusEl.textContent = 'キャンセルしました';
      this.cancelBtn.disabled = true;
      this.generateBtn.disabled = false;
    });
  }

  private bindWorkerProgress(): void {
    this.worker.onProgress((p) => {
      this.progressBarEl.style.width = `${Math.round(p.progress01 * 100)}%`;
      this.statusEl.textContent = `計算中: ${p.stageId} (${Math.round(p.progress01 * 100)}%)`;
    });
  }

  async generate(): Promise<void> {
    this.cancelBtn.disabled = false;
    this.generateBtn.disabled = true;
    this.progressBarEl.style.width = '5%';
    this.statusEl.textContent = 'シミュレーション起動中...';

    try {
      const res = await this.worker.run({
        params: { seed: this.seed, subdivisionLevel: this.subdivisionLevel },
        worldviewId: standardFantasyProfile.id,
      });
      this.currentGrid = getGeodesicGrid(
        this.subdivisionLevel,
        standardFantasyProfile.planetPhysics.radiusKm,
      );
      this.currentState = res.state;
      this.scene.updatePlanet(this.currentGrid, this.currentState);
      this.progressBarEl.style.width = '100%';
      this.statusEl.textContent = `完了 (${(res.elapsedMs / 1000).toFixed(2)}s · ${this.currentGrid.cellCount.toLocaleString()}セル)`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = msg;
    } finally {
      this.cancelBtn.disabled = true;
      this.generateBtn.disabled = false;
    }
  }
}
