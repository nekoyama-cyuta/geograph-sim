import type { PlanetDiagnostics } from '../sim-core/worldview/types';

export class DiagnosticsPanel {
  private el: HTMLElement;

  constructor(container: HTMLElement) {
    this.el = document.createElement('section');
    this.el.className = 'ts-section';
    this.el.innerHTML = `<div class="ts-section-title">惑星品質診断</div><div class="ts-status">生成後に診断結果を表示します</div>`;
    container.appendChild(this.el);
  }

  update(diag: PlanetDiagnostics | null): void {
    if (!diag) return;

    const statusHtml =
      diag.warnings.length === 0
        ? `<div class="ts-ok-box">✓ すべての地学品質指標が健全域内です</div>`
        : diag.warnings.map((w) => `<div class="ts-warn-box">⚠ ${w}</div>`).join('');

    this.el.innerHTML = `
      <div class="ts-section-title">惑星品質診断</div>
      ${statusHtml}
      <div class="ts-kv-grid">
        <span class="ts-kv-key">海陸比（陸地）</span>
        <span class="ts-kv-val">${(diag.landRatio * 100).toFixed(1)}%</span>
        <span class="ts-kv-key">低地 (&lt;300m)</span>
        <span class="ts-kv-val">${(diag.lowlandPct * 100).toFixed(1)}%</span>
        <span class="ts-kv-key">丘陵 (300-1000m)</span>
        <span class="ts-kv-val">${(diag.hillsPct * 100).toFixed(1)}%</span>
        <span class="ts-kv-key">山地 (1000-2500m)</span>
        <span class="ts-kv-val">${(diag.mountainsPct * 100).toFixed(1)}%</span>
        <span class="ts-kv-key">高山脈 (&gt;2500m)</span>
        <span class="ts-kv-val">${(diag.highMountainsPct * 100).toFixed(1)}%</span>
        <span class="ts-kv-key">標高レンジ</span>
        <span class="ts-kv-val">${Math.round(diag.minElevationM)}m .. +${Math.round(diag.maxElevationM)}m</span>
        <span class="ts-kv-key">バイオーム多様性 H</span>
        <span class="ts-kv-val">${diag.biomeEntropy.toFixed(2)}</span>
        <span class="ts-kv-key">主要河川 / 内陸湖</span>
        <span class="ts-kv-val">${diag.majorRiverCount} 本 / ${(diag.inlandLakeRatio * 100).toFixed(2)}%</span>
        <span class="ts-kv-key">最大流域面積(推計)</span>
        <span class="ts-kv-val">${Math.round(diag.maxWatershedKm2).toLocaleString()} km²</span>
      </div>
    `;
  }
}
