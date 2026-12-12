import {
  BoundaryTypeId,
  type GeodesicGrid,
  type PlanetGridState,
  type WorldviewProfile,
} from '../sim-core/worldview/types';

const BOUNDARY_NAMES: Record<number, string> = {
  [BoundaryTypeId.Interior]: 'プレート内部',
  [BoundaryTypeId.Convergent]: '収束境界（造山・沈み込み）',
  [BoundaryTypeId.Divergent]: '発散境界（海嶺・地溝）',
  [BoundaryTypeId.Transform]: '横ずれ境界',
};

export class CellInspector {
  private el: HTMLElement;
  private pinnedCell: number | null = null;

  constructor(container: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'ts-inspector-float';
    this.el.innerHTML = `<div class="ts-section-title">セルインスペクター</div><div class="ts-status">惑星上にカーソルを合わせるかクリックして調査</div>`;
    container.appendChild(this.el);
  }

  setPinned(cellIndex: number | null): void {
    this.pinnedCell = cellIndex;
  }

  update(
    grid: GeodesicGrid | null,
    state: PlanetGridState | null,
    profile: WorldviewProfile,
    hoverCell: number | null,
    isClick = false,
  ): void {
    if (isClick) {
      this.pinnedCell = hoverCell;
    }
    const idx = hoverCell ?? this.pinnedCell;
    if (idx === null || !grid || !state || idx < 0 || idx >= grid.cellCount) {
      return;
    }

    const latDeg = (grid.lat[idx] * 180) / Math.PI;
    const lonDeg = (grid.lon[idx] * 180) / Math.PI;
    const bedrock = state.bedrockMeters[idx];
    const sediment = state.sedimentMeters[idx];
    const elev = bedrock + sediment;
    const plateId = state.plateId[idx];
    const plate = state.plates[plateId];
    const crustLabel = plate ? (plate.isContinental ? '大陸地殻' : '海洋地殻') : '-';
    const boundaryName = BOUNDARY_NAMES[state.boundaryType[idx]] ?? '-';
    const rockDef = profile.lithology.find((r) => r.id === state.rockType[idx]);
    const biomeDef = profile.biomes.find((b) => b.id === state.biomeId[idx]);
    const slopeDeg = (state.slopeRad[idx] * 180) / Math.PI;
    const windSpeed = Math.hypot(state.windEast[idx], state.windNorth[idx]);

    const pinTag = this.pinnedCell === idx ? ' 📌' : '';
    this.el.innerHTML = `
      <div class="ts-section-title">セル #${idx}${pinTag}</div>
      <div class="ts-kv-grid">
        <span class="ts-kv-key">緯度 / 経度</span>
        <span class="ts-kv-val">${latDeg.toFixed(1)}°, ${lonDeg.toFixed(1)}°</span>
        <span class="ts-kv-key">標高 (基盤+堆積)</span>
        <span class="ts-kv-val">${Math.round(elev)} m (+${Math.round(sediment)} m)</span>
        <span class="ts-kv-key">プレート</span>
        <span class="ts-kv-val">#${plateId} (${crustLabel})</span>
        <span class="ts-kv-key">境界 / 隆起</span>
        <span class="ts-kv-val">${boundaryName} (${Math.round(state.upliftRate[idx])})</span>
        <span class="ts-kv-key">岩質 / 硬さ</span>
        <span class="ts-kv-val">${rockDef?.name ?? '-'} (${state.hardness[idx].toFixed(2)})</span>
        <span class="ts-kv-key">火山活動度</span>
        <span class="ts-kv-val">${(state.volcanism[idx] * 100).toFixed(0)}%</span>
        <span class="ts-kv-key">気温 / 降水量</span>
        <span class="ts-kv-val">${state.tempC[idx].toFixed(1)} °C / ${Math.round(state.precipMmYr[idx])} mm</span>
        <span class="ts-kv-key">風速 / 土壌水分</span>
        <span class="ts-kv-val">${windSpeed.toFixed(1)} / ${(state.soilMoisture[idx] * 100).toFixed(0)}%</span>
        <span class="ts-kv-key">河川流量 / 傾斜</span>
        <span class="ts-kv-val">${Math.round(state.flowAccum[idx]).toLocaleString()} / ${slopeDeg.toFixed(1)}°</span>
        <span class="ts-kv-key">バイオーム</span>
        <span class="ts-kv-val">${state.isLake[idx] ? '内陸湖' : (biomeDef?.name ?? '-')}</span>
      </div>
    `;
  }
}
