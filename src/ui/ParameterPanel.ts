import { standardFantasyProfile } from '../sim-core/worldview/standardFantasy';
import type { ErosionConfig, PlanetPhysicsConfig } from '../sim-core/worldview/types';

export interface ParameterValues {
  worldviewId: string;
  plateCount: number;
  targetLandRatio: number;
  tectonicActivity: number;
  atmosphereMoisture: number;
  erosionEpochs: number;
}

export function getDefaultParameterValues(): ParameterValues {
  const p = standardFantasyProfile.planetPhysics;
  return {
    worldviewId: standardFantasyProfile.id,
    plateCount: Math.round((p.plateCount[0] + p.plateCount[1]) / 2),
    targetLandRatio: p.targetLandRatio,
    tectonicActivity: p.tectonicActivity,
    atmosphereMoisture: p.atmosphereMoisture,
    erosionEpochs: standardFantasyProfile.erosion.epochs,
  };
}

export class ParameterPanel {
  private el: HTMLElement;
  private values: ParameterValues = getDefaultParameterValues();
  private onChangeCallback: (() => void) | null = null;

  constructor(container: HTMLElement, onChange?: () => void) {
    this.onChangeCallback = onChange ?? null;
    this.el = document.createElement('section');
    this.el.className = 'ts-section';
    container.appendChild(this.el);
    this.render();
  }

  getOverrides(): {
    worldviewId: string;
    physicsOverrides: Partial<PlanetPhysicsConfig>;
    erosionOverrides: Partial<ErosionConfig>;
  } {
    const p = this.values.plateCount;
    return {
      worldviewId: this.values.worldviewId,
      physicsOverrides: {
        plateCount: [Math.max(4, p - 2), p + 2],
        targetLandRatio: this.values.targetLandRatio,
        tectonicActivity: this.values.tectonicActivity,
        atmosphereMoisture: this.values.atmosphereMoisture,
      },
      erosionOverrides: {
        epochs: this.values.erosionEpochs,
      },
    };
  }

  private render(): void {
    const v = this.values;
    this.el.innerHTML = `
      <div class="ts-row" style="justify-content: space-between;">
        <div class="ts-section-title">世界観・物理パラメータ</div>
        <button id="ts-param-reset" class="ts-btn ts-btn-secondary" style="padding: 3px 8px; font-size: 11px;">リセット</button>
      </div>
      <label class="ts-label">世界観プロファイル</label>
      <select id="ts-worldview" class="ts-select">
        <option value="standard-fantasy" selected>普通のファンタジー (standard-fantasy)</option>
      </select>
      <div class="ts-status">拡張フック対応: stageOverrides / Layer 4 extensionStages</div>

      <label class="ts-label">プレート数目安 <span id="ts-v-plates">${v.plateCount}</span></label>
      <input id="ts-p-plates" type="range" min="6" max="30" step="1" value="${v.plateCount}" />

      <label class="ts-label">目標陸地率 <span id="ts-v-land">${Math.round(v.targetLandRatio * 100)}%</span></label>
      <input id="ts-p-land" type="range" min="0.15" max="0.75" step="0.02" value="${v.targetLandRatio}" />

      <label class="ts-label">造山・テクトニクス活動度 <span id="ts-v-tect">${v.tectonicActivity.toFixed(2)}</span></label>
      <input id="ts-p-tect" type="range" min="0.2" max="2.2" step="0.05" value="${v.tectonicActivity}" />

      <label class="ts-label">大気水分量倍率 <span id="ts-v-moist">${v.atmosphereMoisture.toFixed(2)}</span></label>
      <input id="ts-p-moist" type="range" min="0.2" max="2.0" step="0.05" value="${v.atmosphereMoisture}" />

      <label class="ts-label">侵食エポック反復数 <span id="ts-v-epochs">${v.erosionEpochs}</span></label>
      <input id="ts-p-epochs" type="range" min="0" max="24" step="1" value="${v.erosionEpochs}" />
    `;

    const bindSlider = (
      id: string,
      valId: string,
      fmt: (n: number) => string,
      apply: (n: number) => void,
    ) => {
      const input = this.el.querySelector(id) as HTMLInputElement;
      const out = this.el.querySelector(valId) as HTMLElement;
      input.addEventListener('input', () => {
        const num = Number(input.value);
        out.textContent = fmt(num);
        apply(num);
        this.onChangeCallback?.();
      });
    };

    bindSlider('#ts-p-plates', '#ts-v-plates', (n) => `${n}`, (n) => { this.values.plateCount = n; });
    bindSlider('#ts-p-land', '#ts-v-land', (n) => `${Math.round(n * 100)}%`, (n) => { this.values.targetLandRatio = n; });
    bindSlider('#ts-p-tect', '#ts-v-tect', (n) => n.toFixed(2), (n) => { this.values.tectonicActivity = n; });
    bindSlider('#ts-p-moist', '#ts-v-moist', (n) => n.toFixed(2), (n) => { this.values.atmosphereMoisture = n; });
    bindSlider('#ts-p-epochs', '#ts-v-epochs', (n) => `${n}`, (n) => { this.values.erosionEpochs = n; });

    (this.el.querySelector('#ts-param-reset') as HTMLButtonElement).addEventListener('click', () => {
      this.values = getDefaultParameterValues();
      this.render();
      this.onChangeCallback?.();
    });
  }
}
