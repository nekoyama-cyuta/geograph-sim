import { SURFACE_COVER_NAMES } from '../sim-core/basin/types';
import { WALKABILITY_NAMES, type FieldGridState } from '../sim-core/field/types';
import type { WorldviewProfile } from '../sim-core/worldview/types';

export class FieldInspector {
  private el: HTMLElement;
  private pinnedCell: number | null = null;
  private tierLabel: string;

  constructor(container: HTMLElement, tierLabel = 'L3') {
    this.tierLabel = tierLabel;
    this.el = document.createElement('div');
    this.el.className = 'ts-inspector-float';
    this.el.innerHTML = `<div class="ts-section-title">${this.tierLabel} 地点インスペクター</div><div class="ts-status">地形にカーソルを合わせるかクリックして調査</div>`;
    container.appendChild(this.el);
  }

  setPinned(cellIndex: number | null): void {
    this.pinnedCell = cellIndex;
  }

  clear(): void {
    this.pinnedCell = null;
    this.el.innerHTML = `<div class="ts-section-title">${this.tierLabel} 地点インスペクター</div><div class="ts-status">地形にカーソルを合わせるかクリックして調査</div>`;
  }

  update(
    state: FieldGridState | null,
    profile: WorldviewProfile,
    hoverCell: number | null,
    isClick = false,
  ): void {
    if (isClick) this.pinnedCell = hoverCell;
    const idx = hoverCell ?? this.pinnedCell;
    if (idx === null || !state || idx < 0 || idx >= state.cellCount) return;

    const row = Math.floor(idx / state.width);
    const col = idx - row * state.width;
    const xM = (col - (state.width - 1) * 0.5) * state.cellSizeKm * 1000;
    const yM = ((state.height - 1) * 0.5 - row) * state.cellSizeKm * 1000;

    const bedrock = state.bedrockMeters[idx];
    const sediment = state.sedimentMeters[idx];
    const elev = bedrock + sediment;
    const wd = state.waterDepthMeters[idx];
    const vel = state.flowVelocityMs[idx];
    const foam = state.rapidFoam[idx];
    const fallDrop = state.waterfallDropMeters[idx] ?? 0;
    const wet = state.wetnessMask[idx];
    const waterLabel =
      elev <= 0
        ? `海 (0.0 m水平 · 水深 ${wd.toFixed(1)} m)`
        : fallDrop > 0
          ? `滝 (落差 ${fallDrop.toFixed(1)} m · ${vel.toFixed(1)} m/s)`
          : state.isLake[idx] === 1
            ? `内陸湖 (水深 ${wd.toFixed(2)} m)`
            : wd > 0.05
              ? `${vel > 1.8 ? '急流・瀬' : '河川'} (${wd.toFixed(2)} m · ${vel.toFixed(2)} m/s · 泡${Math.round(foam * 100)}%)`
              : '乾燥（水深 0 m）';
    const slopeDeg = (state.slopeRad[idx] * 180) / Math.PI;
    const asp = state.solarAspect[idx];
    const aspLabel = asp > 0.15 ? '日向' : asp < -0.15 ? '日陰' : '中立';

    const rockDef = profile.lithology.find((r) => r.id === state.rockType[idx]);
    const biomeDef = profile.biomes.find((b) => b.id === state.biomeId[idx]);
    const coverId = state.surfaceCover[idx];
    const coverName = SURFACE_COVER_NAMES[coverId] ?? '-';
    const coverPct = Math.round((state.splatWeights[idx * 8 + coverId] / 255) * 100);
    const walkName = WALKABILITY_NAMES[state.walkability[idx]] ?? '-';
    const costLabel = state.moveCost[idx] >= 99 ? '通行不可' : `×${state.moveCost[idx].toFixed(1)}`;
    const pinTag = this.pinnedCell === idx ? ' 📌' : '';
    const distFmt = state.spanKm < 0.3 ? 1 : 0;

    this.el.innerHTML = `
      <div class="ts-section-title">${this.tierLabel} 地点 (${col}, ${row})${pinTag}</div>
      <div class="ts-kv-grid">
        <span class="ts-kv-key">中心からの距離</span>
        <span class="ts-kv-val">東 ${xM >= 0 ? '+' : ''}${xM.toFixed(distFmt)} m / 北 ${yM >= 0 ? '+' : ''}${yM.toFixed(distFmt)} m</span>
        <span class="ts-kv-key">標高 (基盤+堆積)</span>
        <span class="ts-kv-val">${elev.toFixed(2)} m (+${sediment.toFixed(2)} m)</span>
        <span class="ts-kv-key">歩行性 / 移動コスト</span>
        <span class="ts-kv-val">${walkName} (${costLabel})</span>
        <span class="ts-kv-key">水域・流速・滝</span>
        <span class="ts-kv-val">${waterLabel}</span>
        <span class="ts-kv-key">水際湿潤 / 土壌水分</span>
        <span class="ts-kv-val">${Math.round(wet * 100)}% / ${Math.round(state.soilMoisture[idx] * 100)}%</span>
        <span class="ts-kv-key">傾斜角 / 斜面日射</span>
        <span class="ts-kv-val">${slopeDeg.toFixed(1)}° / ${asp >= 0 ? '+' : ''}${asp.toFixed(2)} (${aspLabel})</span>
        <span class="ts-kv-key">岩質・地層 / 硬さ</span>
        <span class="ts-kv-val">${rockDef?.name ?? '-'} · 層${Math.round(state.strataLayer[idx] * 100)}% (${state.hardness[idx].toFixed(2)})</span>
        <span class="ts-kv-key">バイオーム / 被覆</span>
        <span class="ts-kv-val">${state.isLake[idx] ? '内陸湖' : (biomeDef?.name ?? '-')} · ${coverName}(${coverPct}%)</span>
      </div>
    `;
  }
}
