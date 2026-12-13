import type { BasinDiagnostics } from '../sim-core/basin/types';

export class BasinDiagnosticsPanel {
  private el: HTMLElement;

  constructor(container: HTMLElement) {
    this.el = document.createElement('section');
    this.el.className = 'ts-section';
    this.el.innerHTML = `<div class="ts-section-title">L2 盆地・渓谷品質診断</div><div class="ts-status">L2 生成後に表示します</div>`;
    container.appendChild(this.el);
  }

  update(diag: BasinDiagnostics | null): void {
    if (!diag) {
      this.el.innerHTML = `<div class="ts-section-title">L2 盆地・渓谷品質診断</div><div class="ts-status">L2 生成後に表示します</div>`;
      return;
    }

    const statusHtml =
      diag.warnings.length === 0
        ? `<div class="ts-ok-box">✓ L2 盆地・渓谷品質指標は健全域内です</div>`
        : diag.warnings.map((w) => `<div class="ts-warn-box">⚠ ${w}</div>`).join('');

    this.el.innerHTML = `
      <div class="ts-section-title">L2 盆地・渓谷品質診断</div>
      ${statusHtml}
      <div class="ts-kv-grid">
        <span class="ts-kv-key">L1 地方地形との相関 r</span>
        <span class="ts-kv-val">${diag.l1Correlation.toFixed(3)}</span>
        <span class="ts-kv-key">陸地率 / 内陸湖</span>
        <span class="ts-kv-val">${(diag.landRatio * 100).toFixed(1)}% / ${(diag.inlandLakeRatio * 100).toFixed(2)}%</span>
        <span class="ts-kv-key">標高レンジ</span>
        <span class="ts-kv-val">${Math.round(diag.minElevationM)}m .. +${Math.round(diag.maxElevationM)}m</span>
        <span class="ts-kv-key">起伏標準偏差 / 平均傾斜</span>
        <span class="ts-kv-val">${Math.round(diag.reliefStdM)}m / ${diag.meanSlopeDeg.toFixed(1)}°</span>
        <span class="ts-kv-key">河川カバー率 / 最大水深</span>
        <span class="ts-kv-val">${(diag.riverCellRatio * 100).toFixed(2)}% / ${diag.maxWaterDepthM.toFixed(1)}m</span>
        <span class="ts-kv-key">バイオーム多様性 H</span>
        <span class="ts-kv-val">${diag.biomeEntropy.toFixed(2)}</span>
      </div>
    `;
  }
}
