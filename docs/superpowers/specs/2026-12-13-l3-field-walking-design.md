# TerraSim Phase 2C: L3 フィールド・歩行スケール（1 km 四方）設計書

- **作成日**: 2026-12-13
- **対象リポジトリ**: `GeographSim`（Phase 1 L0 + Phase 2A L1 + Phase 2B L2 完了済み `main` 上に追加構築）
- **ステータス**: ユーザー合意済み（設計＋即時実装）
- **関連設計書**:
  - Phase 1 (L0): [2026-12-13-geological-worldgen-design.md](file:///c:/Users/nezum/Desktop/newFolder_2/GeographSim/docs/superpowers/specs/2026-12-13-geological-worldgen-design.md)
  - Phase 2A (L1): [2026-12-13-l1-region-drilldown-design.md](file:///c:/Users/nezum/Desktop/newFolder_2/GeographSim/docs/superpowers/specs/2026-12-13-l1-region-drilldown-design.md)
  - Phase 2B (L2): [2026-12-13-l2-basin-drilldown-design.md](file:///c:/Users/nezum/Desktop/newFolder_2/GeographSim/docs/superpowers/specs/2026-12-13-l2-basin-drilldown-design.md)

---

## 1. 目的と全体ビジョン（Intent & Why）

Phase 2B の L2（盆地・渓谷スケール：32 km 四方、31.25–62.5 m/頂点）からさらに一段降り、**「L3：歩行・ゲームフィールドスケール（`1 km × 1 km`、標準 `512×512 = 1.95 m/頂点`・高精細 `1024×1024 = 0.98 m/頂点`）」** を確立する。

L3 では「高さマップだけ」の表現限界を超え、ゲームフィールドとして実際に歩いたときのリアリティとプレイアビリティを物理ベースで検証できる以下の要素をすべて統合する：
1. **L3 物理微細地形 & 水理（流速・瀬と淵・水際湿潤）**: マイクロ地層段差・雨裂・河岸段丘・砂礫州・崖錐に加えて、マニング則近似の流速（m/s）・急流の白泡・水際の湿潤帯を算出する。
2. **多層プロシージャル PBR テクスチャ（GPU シェーダー）**: 8ch `splatWeights`＋`strataLayer`＋`wetnessMask`＋急崖 Triplanar 投影をフラグメントシェーダーでリアルタイム合成し、アルベド・マイクロ法線バンプ・水際濡れ光沢（Roughness 低下）を表現する。
3. **物理駆動の軽量スキャッター（植生点群＋岩塊・転石）**: 3D モデリングを行わず、バイオーム・傾斜・土壌水分・斜面日射・水深に基づく決定論配置で、樹種色分けした植生点群（高木・低木・草地）および崖下の落石・河原の転石・露頭岩を配置する。
4. **歩行可能性（Walkability）解析 & 地上 1.7 m 一人称歩行プレビュー（WASD）**: 傾斜角と水深から歩行可／登攀／崖通行不可／深水を判定して可視化し、プレイヤー目線（1.7 m）で地面を歩いて地形の迫力・動線を実機体験する。

---

## 2. スコープ定義

### 2.1 Phase 2C のゴール
1. **4階層シームレス遷移（`L0 惑星 > L1 地方 > L2 盆地 > L3 フィールド`）**:
   - L2 `BasinScene` 上の任意地点をクリックすると、地形追従の **`1 km × 1 km` シアン選択枠** が表示され、「このフィールドを歩行スケール生成（L3 · 1km）」から L3 へ遷移できる。
   - サイドバー上部の 4 階層パンくずで L0・L1・L2・L3 を保持したまま即時往来でき、非表示シーンの WebGL 描画ループは自動停止する。
2. **L3 純粋 TypeScript 物理コア（`src/sim-core/field/`）**:
   - L2 `BasinGridState` のみを入力とし、`spanKm = 1.0`, `resolution = 512 | 1024`, `haloCells = 64`（計算格子 `640×640` / `1152×1152`）を構築。
   - L2 端選択時でも `(u, v)` をクランプし、`NaN`・配列外参照ゼロを保証。グローバル 3D 単位球面座標（惑星シード固定）で `512↔1024` 一貫性を維持。
   - L2 河川の境界流入・水面・実寸河道を継承し、マイクロ地層・粒子水滴侵食（90,000 滴 / 512、190,000 滴 / 1024）・蛇行 Priority-Flood＋Kahn D8 水文・実寸河床・マニング流速 `flowVelocityMs` & 白泡 `rapidFoam`・水際湿潤 `wetnessMask`・8ch `splatWeights`（合計 255）・歩行可能性 `walkability`（`0..3`）& `moveCost`・決定論スキャッター `FieldScatterBuffers`（植生＋岩塊）を生成。
3. **Three.js L3 ビューア（`FieldScene.ts`）& UI**:
   - 実寸 1:1 スケール（デフォルト誇張 `1.0x`、スライダー `1.0x..3.0x`）。
   - `MeshStandardMaterial` + `onBeforeCompile` による 8ch 多層 PBR プロシージャルテクスチャ＋急崖 Triplanar 投影＋マイクロ法線＋水際湿潤光沢。
   - 瀬・淵・白泡付き半透明水面、地層断面スカート、植生点群（`THREE.Points`）・岩塊/転石（`THREE.InstancedMesh`）の表示切替トグル。
   - 俯瞰 Orbit モードと **地上 1.7 m 一人称歩行モード（WASD／矢印移動・Shift ダッシュ・左ドラッグ視点見回し・リアルタイム足元歩行可否 HUD）** の切替。
   - 9 種オーバーレイ（通常 PBR／歩行可能性／標高／微細地層／河川流速・瀬と淵／水際湿潤／傾斜角／斜面日射／地表被覆）、`FieldInspector`、`FieldDiagnosticsPanel`。
4. **実行性能目標**: 標準 `512×512`（ハロー込み `640×640`）の全 L3 パイプライン＋スキャッター生成が **`<= 4000 ms`**。

### 2.2 ノンゴール（後続フェーズ）
- Unity ファイル書き出し（16bit RAW / Splatmap PNG / Scatter JSON / `TerraSimImporter.cs`）→ Phase 3A。
- 第4層（集落・街道・資源・魔力脈）および追加世界観プリセット → Phase 3B。
- 高精細 3D 樹木モデル／アニメーション草シェーダー → ユーザー方針により軽量点群・簡易岩塊で完結。

---

## 3. L3 データ構造（`FieldGridState`）

```ts
export const WalkabilityClass = {
  Walkable: 0,     // 傾斜 < 25° かつ水深 < 0.35 m
  SteepClimb: 1,   // 傾斜 25°..42° または渡渉水深 0.35..0.75 m または湿原
  CliffBlocked: 2, // 傾斜 > 42°
  WaterBlocked: 3, // 海・湖・水深 >= 0.75 m の深川
} as const;

export const ScatterKind = {
  ConiferTree: 0,
  BroadleafTree: 1,
  Shrub: 2,
  GrassTuft: 3,
  Boulder: 4,
  RiverCobble: 5,
  OutcropRock: 6,
} as const;
```

- `FieldGridState`: L2 全チャネルに加え `flowVelocityMs`, `rapidFoam`, `wetnessMask`, `walkability`, `moveCost`, `scatter: FieldScatterBuffers`（`count`, `xMeters`, `zMeters`, `yMeters`, `kind`, `scale`, `colorRgb`）, `diagnostics: FieldDiagnostics`。
- すべての TypedArray は `collectFieldTransferableBuffers(state)` により Worker からゼロコピー転送する。

---

## 4. 品質保証・自動テスト仕様（Vitest）

1. **決定論テスト**: 同一 L2 状態・同一 `FieldRequest` の 2 回実行で全グリッド配列および全スキャッター配列がビット完全一致。
2. **数値健全性＆エッジクランプテスト**: `NaN`/`Infinity` ゼロ、`sedimentMeters >= 0`, `waterDepthMeters >= 0`, `flowVelocityMs >= 0`, `wetnessMask ∈ [0, 1]`, `splatWeights` 合計 `=== 255`、L2 四隅（`centerCol = 0` / `W-1`）での安全動作。
3. **物理現象テスト**:
   - **L2 空間整合性**: L2 親標高との空間相関 `r > 0.82`。
   - **マニング流速＆白泡**: 急勾配河川セルが緩勾配河川セルより有意に高い `flowVelocityMs` と `rapidFoam` を示すこと。
   - **水際湿潤帯**: 河川・湖岸の隣接低地セルで `wetnessMask > 0.3`、離れた乾いた高地では `0`。
   - **歩行可能性分類**: 平坦乾地 → `Walkable`、30°斜面 → `SteepClimb`、50°崖 → `CliffBlocked`、水深 1.5m → `WaterBlocked`。
   - **物理駆動スキャッター**: 水中や 45° 急崖には樹木が配置されず、湿潤森林には樹木・崖錐には `Boulder`・河岸には `RiverCobble` が配置されること。
4. **実行性能テスト**: 標準 `512×512`（`640×640` パディング）の全 L3 パイプラインが `<= 4000 ms` で完了すること。
