import type { FieldDiagnostics } from '../sim-core/field/types';

export class FieldDiagnosticsPanel {
  private el: HTMLElement;
  private tierLabel: string;
  private parentLabel: string;

  constructor(container: HTMLElement, tierLabel = 'L3 フィールド', parentLabel = 'L2 盆地') {
    this.tierLabel = tierLabel;
    this.parentLabel = parentLabel;
    this.el = document.createElement('section');
    this.el.className = 'ts-section';
    this.el.innerHTML = `<div class="ts-section-title">${this.tierLabel}品質診断</div><div class="ts-status">生成後に表示します</div>`;
    container.appendChild(this.el);
  }

  update(diag: FieldDiagnostics | null): void {
    if (!diag) {
      this.el.innerHTML = `<div class="ts-section-title">${this.tierLabel}品質診断</div><div class="ts-status">生成後に表示します</div>`;
      return;
    }

    const statusHtml =
      diag.warnings.length === 0
        ? `<div class="ts-ok-box">✓ ${this.tierLabel}品質・歩行性指標は健全域内です</div>`
        : diag.warnings.map((w) => `<div class="ts-warn-box">⚠ ${w}</div>`).join('');

    this.el.innerHTML = `
      <div class="ts-section-title">${this.tierLabel}品質診断</div>
      ${statusHtml}
      <div class="ts-kv-grid">
        <span class="ts-kv-key">${this.parentLabel}地形との相関 r</span>
        <span class="ts-kv-val">${diag.l2Correlation.toFixed(3)}</span>
        <span class="ts-kv-key">標高レンジ / 起伏SD</span>
        <span class="ts-kv-val">${Math.round(diag.minElevationM)}m .. +${Math.round(diag.maxElevationM)}m (${diag.reliefStdM.toFixed(1)}m)</span>
        <span class="ts-kv-key">平均傾斜角</span>
        <span class="ts-kv-val">${diag.meanSlopeDeg.toFixed(1)}°</span>
        <span class="ts-kv-key">歩行可 / 登攀 / 崖 / 深水</span>
        <span class="ts-kv-val">${Math.round(diag.walkableRatio * 100)}/${Math.round(diag.steepRatio * 100)}/${Math.round(diag.cliffRatio * 100)}/${Math.round(diag.waterRatio * 100)}%</span>
        <span class="ts-kv-key">最大水深 / 最大流速</span>
        <span class="ts-kv-val">${diag.maxWaterDepthM.toFixed(1)}m / ${diag.maxFlowVelocityMs.toFixed(2)} m/s</span>
        <span class="ts-kv-key">植生点群 / 岩塊・転石</span>
        <span class="ts-kv-val">${diag.vegetationCount.toLocaleString()} / ${diag.rockScatterCount.toLocaleString()}</span>
      </div>
    `;
  }
}
