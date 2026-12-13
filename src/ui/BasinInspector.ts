import { SURFACE_COVER_NAMES, type BasinGridState } from '../sim-core/basin/types';
import type { WorldviewProfile } from '../sim-core/worldview/types';

export class BasinInspector {
  private el: HTMLElement;
  private pinnedCell: number | null = null;

  constructor(container: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'ts-inspector-float';
    this.el.innerHTML = `<div class="ts-section-title">L2 地点インスペクター</div><div class="ts-status">盆地・渓谷地形にカーソルを合わせるかクリックして調査</div>`;
    container.appendChild(this.el);
  }

  setVisible(visible: boolean): void {
    this.el.style.display = visible ? 'block' : 'none';
  }

  setPinned(cellIndex: number | null): void {
    this.pinnedCell = cellIndex;
  }

  clear(): void {
    this.pinnedCell = null;
    this.el.innerHTML = `<div class="ts-section-title">L2 地点インスペクター</div><div class="ts-status">盆地・渓谷地形にカーソルを合わせるかクリックして調査</div>`;
  }

  update(
    state: BasinGridState | null,
    profile: WorldviewProfile,
    hoverCell: number | null,
    isClick = false,
  ): void {
    if (isClick) this.pinnedCell = hoverCell;
    const idx = hoverCell ?? this.pinnedCell;
    if (idx === null || !state || idx < 0 || idx >= state.cellCount) return;

    const row = Math.floor(idx / state.width);
    const col = idx - row * state.width;
    const xKm = (col - (state.width - 1) * 0.5) * state.cellSizeKm;
    const yKm = ((state.height - 1) * 0.5 - row) * state.cellSizeKm;

    const bedrock = state.bedrockMeters[idx];
    const sediment = state.sedimentMeters[idx];
    const elev = bedrock + sediment;
    const cumUp = state.cumulativeUpliftMeters[idx] ?? 0;
    const cumEro = state.cumulativeErosionMeters[idx] ?? 0;
    const waterDepth = state.waterDepthMeters[idx];
    const fallDrop = state.waterfallDropMeters[idx] ?? 0;
    const flow = state.flowAccum[idx];
    const qM3s = flow / 31.5576;
    const riverWidthM = flow >= 180 ? Math.min(1600, Math.max(15, 8 * Math.pow(qM3s, 0.45))) : 0;
    const waterSummary =
      elev <= 0
        ? `海 (0.0 m水平 · 水深 ${waterDepth.toFixed(1)} m)`
        : fallDrop > 0
          ? `滝・急瀑 (落差 ${fallDrop.toFixed(1)} m · 幅${Math.round(riverWidthM)} m)`
          : state.isLake[idx] === 1
            ? `内陸湖 (水深 ${waterDepth.toFixed(1)} m)`
            : waterDepth > 0.05
              ? `河川 (${waterDepth.toFixed(1)} m / 幅 ${Math.round(riverWidthM)} m)`
              : '0 m / -';

    const rockDef = profile.lithology.find((r) => r.id === state.rockType[idx]);
    const biomeDef = profile.biomes.find((b) => b.id === state.biomeId[idx]);
    const coverId = state.surfaceCover[idx];
    const coverName = SURFACE_COVER_NAMES[coverId] ?? '-';
    const coverPct = Math.round((state.splatWeights[idx * 8 + coverId] / 255) * 100);

    const slopeDeg = (state.slopeRad[idx] * 180) / Math.PI;
    const asp = state.solarAspect[idx];
    const aspLabel = asp > 0.15 ? '日向' : asp < -0.15 ? '日陰' : '中立';
    const pinTag = this.pinnedCell === idx ? ' 📌' : '';

    this.el.innerHTML = `
      <div class="ts-section-title">L2 地点 (${col}, ${row})${pinTag}</div>
      <div class="ts-kv-grid">
        <span class="ts-kv-key">中心からの距離</span>
        <span class="ts-kv-val">東 ${xKm >= 0 ? '+' : ''}${xKm.toFixed(2)} km / 北 ${yKm >= 0 ? '+' : ''}${yKm.toFixed(2)} km</span>
        <span class="ts-kv-key">標高 (基盤+堆積)</span>
        <span class="ts-kv-val">${elev.toFixed(1)} m (+${sediment.toFixed(1)} m)</span>
        <span class="ts-kv-key">累積隆起 / 累積侵食</span>
        <span class="ts-kv-val">${cumUp >= 0 ? '+' : ''}${Math.round(cumUp)} m / -${Math.round(cumEro)} m</span>
        <span class="ts-kv-key">水域・水深 / 滝</span>
        <span class="ts-kv-val">${waterSummary}</span>
        <span class="ts-kv-key">傾斜角 / 斜面日射</span>
        <span class="ts-kv-val">${slopeDeg.toFixed(1)}° / ${asp >= 0 ? '+' : ''}${asp.toFixed(2)} (${aspLabel})</span>
        <span class="ts-kv-key">岩質・地層 / 硬さ</span>
        <span class="ts-kv-val">${rockDef?.name ?? '-'} · 層${(state.strataLayer[idx] * 100).toFixed(0)}% (${state.hardness[idx].toFixed(2)})</span>
        <span class="ts-kv-key">気温 / 降水量</span>
        <span class="ts-kv-val">${state.tempC[idx].toFixed(1)} °C / ${Math.round(state.precipMmYr[idx])} mm</span>
        <span class="ts-kv-key">流量 / 土壌水分</span>
        <span class="ts-kv-val">${Math.round(flow).toLocaleString()} (${qM3s.toFixed(1)} m³/s) / ${(state.soilMoisture[idx] * 100).toFixed(0)}%</span>
        <span class="ts-kv-key">バイオーム</span>
        <span class="ts-kv-val">${state.isLake[idx] ? '内陸湖' : (biomeDef?.name ?? '-')}</span>
        <span class="ts-kv-key">優勢地表被覆 (8ch)</span>
        <span class="ts-kv-val">${coverName} (${coverPct}%)</span>
      </div>
    `;
  }
}
