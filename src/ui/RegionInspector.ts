import type { RegionGridState } from '../sim-core/region/types';
import type { WorldviewProfile } from '../sim-core/worldview/types';

export class RegionInspector {
  private el: HTMLElement;
  private pinnedCell: number | null = null;

  constructor(container: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'ts-inspector-float';
    this.el.innerHTML = `<div class="ts-section-title">L1 地点インスペクター</div><div class="ts-status">地方地形にカーソルを合わせるかクリックして調査</div>`;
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
    this.el.innerHTML = `<div class="ts-section-title">L1 地点インスペクター</div><div class="ts-status">地方地形にカーソルを合わせるかクリックして調査</div>`;
  }

  update(
    state: RegionGridState | null,
    profile: WorldviewProfile,
    hoverCell: number | null,
    isClick = false,
  ): void {
    if (isClick) this.pinnedCell = hoverCell;
    const idx = hoverCell ?? this.pinnedCell;
    if (idx === null || !state || idx < 0 || idx >= state.cellCount) return;

    const row = Math.floor(idx / state.width);
    const col = idx - row * state.width;
    const xKm = (col - state.width * 0.5) * state.cellSizeKm;
    const yKm = (state.height * 0.5 - row) * state.cellSizeKm;

    const bedrock = state.bedrockMeters[idx];
    const sediment = state.sedimentMeters[idx];
    const elev = bedrock + sediment;
    const rockDef = profile.lithology.find((r) => r.id === state.rockType[idx]);
    const biomeDef = profile.biomes.find((b) => b.id === state.biomeId[idx]);
    const slopeDeg = (state.slopeRad[idx] * 180) / Math.PI;
    const pinTag = this.pinnedCell === idx ? ' 📌' : '';

    this.el.innerHTML = `
      <div class="ts-section-title">L1 地点 (${col}, ${row})${pinTag}</div>
      <div class="ts-kv-grid">
        <span class="ts-kv-key">中心からの距離</span>
        <span class="ts-kv-val">東 ${xKm >= 0 ? '+' : ''}${xKm.toFixed(1)} km / 北 ${yKm >= 0 ? '+' : ''}${yKm.toFixed(1)} km</span>
        <span class="ts-kv-key">標高 (基盤+堆積)</span>
        <span class="ts-kv-val">${Math.round(elev)} m (+${Math.round(sediment)} m)</span>
        <span class="ts-kv-key">傾斜角</span>
        <span class="ts-kv-val">${slopeDeg.toFixed(1)}°</span>
        <span class="ts-kv-key">岩質 / 硬さ</span>
        <span class="ts-kv-val">${rockDef?.name ?? '-'} (${state.hardness[idx].toFixed(2)})</span>
        <span class="ts-kv-key">火山活動度</span>
        <span class="ts-kv-val">${(state.volcanism[idx] * 100).toFixed(0)}%</span>
        <span class="ts-kv-key">気温 / 降水量</span>
        <span class="ts-kv-val">${state.tempC[idx].toFixed(1)} °C / ${Math.round(state.precipMmYr[idx])} mm</span>
        <span class="ts-kv-key">河川流量 / 土壌水分</span>
        <span class="ts-kv-val">${Math.round(state.flowAccum[idx]).toLocaleString()} / ${(state.soilMoisture[idx] * 100).toFixed(0)}%</span>
        <span class="ts-kv-key">バイオーム</span>
        <span class="ts-kv-val">${state.isLake[idx] ? '内陸湖' : (biomeDef?.name ?? '-')}</span>
      </div>
    `;
  }
}
