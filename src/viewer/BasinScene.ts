import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { BasinEpochPreviewFrame, BasinGridState } from '../sim-core/basin/types';
import type { BasinOverlayMode } from './basinOverlays';
import { createAnimatedWaterMaterial, type AnimatedWaterUniforms } from './waterShader';

export type BasinCellPickCallback = (cellIndex: number | null, isClick: boolean) => void;
export type BasinCameraPreset = 'overhead' | 'valley';

const WORLD_SPAN = 2.0; // Normalized Three.js world width [-1, +1] representing 32 km

export class BasinScene {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 0.015, 60);
  private controls: OrbitControls | null = null;

  private terrainMesh: THREE.Mesh | null = null;
  private previewMesh: THREE.Mesh | null = null;
  private skirtMesh: THREE.Mesh | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private footprintLine: THREE.LineLoop | null = null;
  private footprintSpec: { centerCol: number; centerRow: number; spanKm: number } | null = null;

  private currentState: BasinGridState | null = null;
  private currentPreview: { frame: BasinEpochPreviewFrame; spanKm: number; mode: BasinOverlayMode } | null = null;
  private showingPreview = false;
  private exaggeration = 1.5; // L2 default 1.5x (slider 1.0x..5.0x)
  private waterVisible = true;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };
  private pickCallback: BasinCellPickCallback | null = null;

  private animFrameId = 0;
  private lastFrameMs = 0;
  private active = false;
  private resizeObserver: ResizeObserver | null = null;
  private waterUniforms: AnimatedWaterUniforms = {
    uTime: { value: 0 },
    uWorldMeters: { value: 32000 },
  };

  constructor() {
    this.scene.background = new THREE.Color('#09111f');
    this.scene.fog = new THREE.FogExp2('#09111f', 0.08);
    this.camera.position.set(0, 1.15, 1.72);

    const sun = new THREE.DirectionalLight('#fff2dc', 2.3);
    sun.position.set(2.2, 2.5, 1.7);
    this.scene.add(sun);

    const backFill = new THREE.DirectionalLight('#6c98d4', 0.72);
    backFill.position.set(-2.4, 1.3, -1.9);
    this.scene.add(backFill);

    const hemi = new THREE.HemisphereLight('#b2d4f8', '#1d2838', 0.88);
    this.scene.add(hemi);
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    // Allow slight upward tilt so 'valley' camera can look up from valley floor toward towering mountain peaks (Important #8)
    this.controls.maxPolarAngle = Math.PI * 0.56;
    this.controls.minDistance = 0.06;
    this.controls.maxDistance = 4.6;
    this.controls.target.set(0, 0.04, 0);

    this.handleResize();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointerup', this.onPointerUp);

    if (this.active) {
      this.animate();
    }
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.handleResize();
      if (this.animFrameId === 0 && this.renderer) {
        this.animate();
      }
    } else if (this.animFrameId !== 0) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = 0;
    }
  }

  clear(): void {
    this.currentState = null;
    this.currentPreview = null;
    this.showingPreview = false;
    this.clearSelectionFootprint();
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      (this.terrainMesh.material as THREE.Material).dispose();
      this.terrainMesh = null;
    }
    if (this.previewMesh) {
      this.scene.remove(this.previewMesh);
      this.previewMesh.geometry.dispose();
      (this.previewMesh.material as THREE.Material).dispose();
      this.previewMesh = null;
    }
    if (this.skirtMesh) {
      this.scene.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
      (this.skirtMesh.material as THREE.Material).dispose();
      this.skirtMesh = null;
    }
    if (this.waterMesh) {
      this.scene.remove(this.waterMesh);
      this.waterMesh.geometry.dispose();
      (this.waterMesh.material as THREE.Material).dispose();
      this.waterMesh = null;
    }
  }

  onCellPick(cb: BasinCellPickCallback): void {
    this.pickCallback = cb;
  }

  setWaterVisible(visible: boolean): void {
    this.waterVisible = visible;
    if (this.waterMesh) this.waterMesh.visible = visible;
  }

  getExaggeration(): number {
    return this.exaggeration;
  }

  setExaggeration(factor: number): void {
    this.exaggeration = Math.max(1, Math.min(5, factor));
    if (this.showingPreview && this.currentPreview) {
      this.updateEpochPreview(this.currentPreview.frame, this.currentPreview.spanKm, this.currentPreview.mode, false);
    }
    if (this.currentState && this.terrainMesh) {
      this.updateDisplacement();
      this.rebuildSkirt();
      this.rebuildWaterSurface();
      if (this.footprintSpec) {
        this.setSelectionFootprint(
          this.footprintSpec.centerCol,
          this.footprintSpec.centerRow,
          this.footprintSpec.spanKm,
        );
      }
    }
  }

  /**
   * Renders a lightweight 256x256 geological epoch preview frame in <3ms (reusing GPU buffers)
   * for live evolution playback and 60fps timeline scrubbing without disturbing the full-res mesh.
   */
  updateEpochPreview(
    frame: BasinEpochPreviewFrame,
    spanKm: number,
    mode: BasinOverlayMode = 'normal',
    autoFrameCamera = false,
  ): void {
    this.currentPreview = { frame, spanKm, mode };
    this.showingPreview = true;
    const S = frame.previewSize;
    const count = S * S;

    const existingCount =
      (this.previewMesh?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined)?.count ?? 0;
    if (!this.previewMesh || existingCount !== count) {
      if (this.previewMesh) {
        this.scene.remove(this.previewMesh);
        this.previewMesh.geometry.dispose();
        (this.previewMesh.material as THREE.Material).dispose();
      }
      const geo = new THREE.PlaneGeometry(WORLD_SPAN, WORLD_SPAN, S - 1, S - 1);
      geo.rotateX(-Math.PI / 2);
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.03,
      });
      this.previewMesh = new THREE.Mesh(geo, mat);
      this.previewMesh.renderOrder = 1;
      this.scene.add(this.previewMesh);
    }

    const scale = (WORLD_SPAN / (spanKm * 1000)) * this.exaggeration;
    const cellM = Math.max(5, (spanKm * 1000) / Math.max(1, S - 1));
    const inv2d = 1 / (2 * cellM);
    const posAttr = this.previewMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.previewMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const col = colAttr.array as Float32Array;

    let elevSum = 0;
    let landCnt = 0;
    for (let r = 0; r < S; r++) {
      const rU = r > 0 ? r - 1 : 0;
      const rD = r < S - 1 ? r + 1 : S - 1;
      const rowOff = r * S;
      for (let c = 0; c < S; c++) {
        const i = rowOff + c;
        const cL = c > 0 ? c - 1 : 0;
        const cR = c < S - 1 ? c + 1 : S - 1;

        const bed = frame.bedrockMeters[i];
        const sed = frame.sedimentMeters[i];
        const elev = bed + sed;
        const wd = frame.waterDepthMeters[i];
        const ero = frame.cumulativeErosionMeters[i];
        pos[i * 3 + 1] = elev * scale;
        if (elev > 0) { elevSum += elev; landCnt++; }

        const eL = frame.bedrockMeters[rowOff + cL] + frame.sedimentMeters[rowOff + cL];
        const eR = frame.bedrockMeters[rowOff + cR] + frame.sedimentMeters[rowOff + cR];
        const eU = frame.bedrockMeters[rU * S + c] + frame.sedimentMeters[rU * S + c];
        const eD = frame.bedrockMeters[rD * S + c] + frame.sedimentMeters[rD * S + c];
        const dzdx = (eR - eL) * inv2d;
        const dzdy = (eD - eU) * inv2d;
        const slopeDeg = (Math.atan(Math.hypot(dzdx, dzdy)) * 180) / Math.PI;

        let cr = 0.35, cg = 0.44, cb = 0.28;
        if (elev <= 0) {
          cr = 0.08; cg = 0.28; cb = 0.48;
        } else if (mode === 'geological_budget') {
          if (sed > 2.0 && sed >= ero * 0.25) {
            const t = Math.min(1, sed / 35);
            cr = 0.78 + (0.18 - 0.78) * t;
            cg = 0.68 + (0.78 - 0.68) * t;
            cb = 0.34 + (0.84 - 0.34) * t;
          } else if (ero > 5.0) {
            const t = Math.min(1, Math.log10(1 + ero / 25) / 1.45);
            cr = 0.52 + (0.88 - 0.52) * t;
            cg = 0.48 + (0.24 - 0.48) * t;
            cb = 0.42 + (0.14 - 0.42) * t;
          } else {
            cr = 0.36; cg = 0.40; cb = 0.38;
          }
        } else if (mode === 'elevation') {
          const t = Math.max(0, Math.min(1, elev / 2200));
          cr = 0.20 + t * 0.68;
          cg = 0.48 + (t < 0.5 ? t * 0.44 : (1 - t) * 0.44);
          cb = 0.24 + (t > 0.75 ? (t - 0.75) * 2.8 : 0.08);
        } else if (mode === 'slope') {
          const t = Math.min(1, slopeDeg / 40);
          cr = 0.18 + t * 0.76;
          cg = 0.38 + (t < 0.5 ? t * 0.8 : (1 - t) * 0.6);
          cb = 0.26 * (1 - t);
        } else {
          // Naturalistic earthy relief preview: rock ridges vs dark valleys vs warm flat alluvial plains
          if (wd > 1.2) {
            cr = 0.14; cg = 0.46; cb = 0.68;
          } else if (slopeDeg > 20 || (slopeDeg > 13 && sed < 1.2)) {
            const rockT = Math.min(1, (slopeDeg - 13) / 22);
            cr = 0.42 + rockT * 0.14;
            cg = 0.39 + rockT * 0.12;
            cb = 0.34 + rockT * 0.10;
          } else if (sed > 3.0 && slopeDeg < 6) {
            const plainT = Math.min(1, sed / 18);
            cr = 0.48 + plainT * 0.16;
            cg = 0.46 + plainT * 0.10;
            cb = 0.30 + plainT * 0.08;
          } else {
            // Aspect-shaded dark forest / dry sunlit grass
            const sun = Math.max(-1, Math.min(1, -dzdy * 2.2));
            const dry = Math.max(0, sun);
            const shade = Math.max(0, -sun);
            cr = 0.32 + dry * 0.24 - shade * 0.14;
            cg = 0.41 + dry * 0.08 - shade * 0.15;
            cb = 0.22 + dry * 0.10 - shade * 0.08;
          }
        }
        col[i * 3] = cr;
        col[i * 3 + 1] = cg;
        col[i * 3 + 2] = cb;
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    this.previewMesh.geometry.computeVertexNormals();
    this.previewMesh.visible = true;
    if (this.terrainMesh) this.terrainMesh.visible = false;
    if (this.skirtMesh) this.skirtMesh.visible = false;
    if (this.waterMesh) this.waterMesh.visible = false;

    if (autoFrameCamera && this.controls) {
      const meanY = (landCnt > 0 ? elevSum / landCnt : 200) * scale;
      this.camera.position.set(0.0, meanY + 1.15, 1.72);
      this.controls.target.set(0, meanY, 0);
      this.controls.update();
    }
  }

  restoreFullBasin(): void {
    this.showingPreview = false;
    if (this.previewMesh) this.previewMesh.visible = false;
    if (this.terrainMesh) this.terrainMesh.visible = true;
    if (this.skirtMesh) this.skirtMesh.visible = true;
    if (this.waterMesh) this.waterMesh.visible = this.waterVisible;
  }

  clearSelectionFootprint(): void {
    this.footprintSpec = null;
    if (this.footprintLine) {
      this.scene.remove(this.footprintLine);
      this.footprintLine.geometry.dispose();
      (this.footprintLine.material as THREE.Material).dispose();
      this.footprintLine = null;
    }
  }

  setSelectionFootprint(centerCol: number, centerRow: number, spanKm: number): void {
    this.footprintSpec = { centerCol, centerRow, spanKm };
    if (this.footprintLine) {
      this.scene.remove(this.footprintLine);
      this.footprintLine.geometry.dispose();
      (this.footprintLine.material as THREE.Material).dispose();
      this.footprintLine = null;
    }
    if (!this.currentState) return;

    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const scale = this.getHeightScale();
    const halfWorld = WORLD_SPAN * 0.5;
    const halfSpanCells = (spanKm * 0.5) / Math.max(0.005, state.cellSizeKm);

    const cMin = Math.max(0, centerCol - halfSpanCells);
    const cMax = Math.min(W - 1, centerCol + halfSpanCells);
    const rMin = Math.max(0, centerRow - halfSpanCells);
    const rMax = Math.min(H - 1, centerRow + halfSpanCells);

    const samplePoint = (cf: number, rf: number): THREE.Vector3 => {
      const c = Math.max(0, Math.min(W - 1, Math.round(cf)));
      const r = Math.max(0, Math.min(H - 1, Math.round(rf)));
      const idx = r * W + c;
      const elev = Math.max(
        state.bedrockMeters[idx] + state.sedimentMeters[idx],
        state.waterSurfaceMeters[idx],
      );
      const x = (cf / (W - 1)) * WORLD_SPAN - halfWorld;
      const z = (rf / (H - 1)) * WORLD_SPAN - halfWorld;
      const y = elev * scale + 0.004;
      return new THREE.Vector3(x, y, z);
    };

    const segs = 16;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMin + ((cMax - cMin) * i) / segs, rMin));
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMax, rMin + ((rMax - rMin) * i) / segs));
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMax - ((cMax - cMin) * i) / segs, rMax));
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMin, rMax - ((rMax - rMin) * i) / segs));

    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: '#38f2ff',
      transparent: true,
      opacity: 0.96,
      depthTest: true,
    });
    this.footprintLine = new THREE.LineLoop(geo, mat);
    this.footprintLine.renderOrder = 4;
    this.scene.add(this.footprintLine);
  }

  setCameraPreset(preset: BasinCameraPreset): void {
    if (!this.controls) return;
    const state = this.currentState;
    if (!state) {
      this.camera.position.set(0, 1.15, 1.72);
      this.controls.target.set(0, 0.04, 0);
      this.controls.update();
      return;
    }

    const scale = this.getHeightScale();
    const meanY = Math.max(0, (state.diagnostics?.meanElevationM ?? 200)) * scale;

    if (preset === 'overhead') {
      this.camera.position.set(0.0, meanY + 1.15, 1.72);
      this.controls.target.set(0, meanY, 0);
      this.controls.update();
      return;
    }

    // 'valley': low-altitude dramatic vista from a lower valley/river vantage looking toward the highest peak
    const W = state.width;
    const H = state.height;
    const half = WORLD_SPAN * 0.5;

    let bestCamIdx = Math.floor(H * 0.78) * W + Math.floor(W * 0.5);
    let lowestValleyScore = Infinity;
    let bestTargetIdx = Math.floor(H * 0.3) * W + Math.floor(W * 0.5);
    let highestPeakElev = -Infinity;

    const stride = Math.max(4, Math.floor(W / 64));
    for (let r = Math.floor(H * 0.62); r < Math.floor(H * 0.90); r += stride) {
      for (let c = Math.floor(W * 0.18); c < Math.floor(W * 0.82); c += stride) {
        const idx = r * W + c;
        const e = state.bedrockMeters[idx] + state.sedimentMeters[idx];
        // Restrict valley camera vantage to above-sea-level land valleys (Important #8)
        if (e <= 0) continue;
        const waterBonus = state.waterDepthMeters[idx] > 0.1 ? -140 : 0;
        const score = e + waterBonus;
        if (score < lowestValleyScore) {
          lowestValleyScore = score;
          bestCamIdx = idx;
        }
      }
    }
    for (let r = Math.floor(H * 0.12); r < Math.floor(H * 0.55); r += stride) {
      for (let c = Math.floor(W * 0.15); c < Math.floor(W * 0.85); c += stride) {
        const idx = r * W + c;
        const e = state.bedrockMeters[idx] + state.sedimentMeters[idx];
        if (e > highestPeakElev) {
          highestPeakElev = e;
          bestTargetIdx = idx;
        }
      }
    }

    const camR = Math.floor(bestCamIdx / W);
    const camC = bestCamIdx - camR * W;
    const camElev = Math.max(0, state.bedrockMeters[bestCamIdx] + state.sedimentMeters[bestCamIdx]);
    const camX = (camC / (W - 1)) * WORLD_SPAN - half;
    const camZ = (camR / (H - 1)) * WORLD_SPAN - half;
    const camY = camElev * scale + 0.11;

    const tgtR = Math.floor(bestTargetIdx / W);
    const tgtC = bestTargetIdx - tgtR * W;
    const tgtElev = Math.max(0, state.bedrockMeters[bestTargetIdx] + state.sedimentMeters[bestTargetIdx]);
    const tgtX = (tgtC / (W - 1)) * WORLD_SPAN - half;
    const tgtZ = (tgtR / (H - 1)) * WORLD_SPAN - half;
    const tgtY = tgtElev * scale * 0.72 + camElev * scale * 0.28;

    this.camera.position.set(camX, camY, camZ);
    this.controls.target.set(tgtX, tgtY, tgtZ);
    this.controls.update();
  }

  updateBasin(state: BasinGridState, colors: Float32Array, resetCamera = true): void {
    this.currentState = state;
    this.showingPreview = false;
    if (this.previewMesh) this.previewMesh.visible = false;
    const W = state.width;
    const H = state.height;

    const existingCount =
      (this.terrainMesh?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined)?.count ?? 0;

    if (!this.terrainMesh || existingCount !== W * H) {
      if (this.terrainMesh) {
        this.scene.remove(this.terrainMesh);
        this.terrainMesh.geometry.dispose();
        (this.terrainMesh.material as THREE.Material).dispose();
      }
      const geo = new THREE.PlaneGeometry(WORLD_SPAN, WORLD_SPAN, W - 1, H - 1);
      geo.rotateX(-Math.PI / 2);
      const colArr = new Float32Array(W * H * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));

      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.85,
        metalness: 0.03,
      });
      this.terrainMesh = new THREE.Mesh(geo, mat);
      this.terrainMesh.renderOrder = 1;
      this.scene.add(this.terrainMesh);
    }

    this.terrainMesh.visible = true;
    this.updateDisplacement();
    this.updateVertexColors(colors);
    this.rebuildSkirt();
    this.rebuildWaterSurface();
    if (resetCamera) {
      this.setCameraPreset('overhead');
    }
  }

  updateVertexColors(colors: Float32Array): void {
    if (!this.terrainMesh) return;
    const attr = this.terrainMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    (attr.array as Float32Array).set(colors);
    attr.needsUpdate = true;
  }

  private getHeightScale(): number {
    if (!this.currentState) return 1;
    // 1x = exact real-world vertical-to-horizontal ratio: WORLD_SPAN / (spanKm * 1000)
    return (WORLD_SPAN / (this.currentState.spanKm * 1000)) * this.exaggeration;
  }

  private updateDisplacement(): void {
    if (!this.terrainMesh || !this.currentState) return;
    const state = this.currentState;
    const posAttr = this.terrainMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const scale = this.getHeightScale();

    for (let i = 0; i < state.cellCount; i++) {
      const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
      pos[i * 3 + 1] = elev * scale;
    }
    posAttr.needsUpdate = true;
    this.terrainMesh.geometry.computeVertexNormals();
    this.terrainMesh.geometry.computeBoundingSphere();
  }

  private rebuildSkirt(): void {
    if (this.skirtMesh) {
      this.scene.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
      (this.skirtMesh.material as THREE.Material).dispose();
      this.skirtMesh = null;
    }
    if (!this.terrainMesh || !this.currentState) return;

    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const posAttr = this.terrainMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;

    let minY = 0;
    for (let i = 0; i < state.cellCount; i++) {
      const y = pos[i * 3 + 1];
      if (y < minY) minY = y;
    }
    const baseY = minY - 0.08;

    const verts: number[] = [];
    const cols: number[] = [];
    const strataColor = (idx: number, isBottom: boolean): [number, number, number] => {
      if (isBottom) return [0.09, 0.12, 0.18];
      const s = state.strataLayer[idx];
      return [0.22 + s * 0.16, 0.21 + s * 0.14, 0.24 + s * 0.10];
    };

    const pushQuad = (aIdx: number, bIdx: number) => {
      const ax = pos[aIdx * 3], ay = pos[aIdx * 3 + 1], az = pos[aIdx * 3 + 2];
      const bx = pos[bIdx * 3], by = pos[bIdx * 3 + 1], bz = pos[bIdx * 3 + 2];
      const ca = strataColor(aIdx, false);
      const cb = strataColor(bIdx, false);
      const cBot = strataColor(aIdx, true);

      verts.push(ax, ay, az, bx, by, bz, ax, baseY, az);
      cols.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cBot[0], cBot[1], cBot[2]);
      verts.push(bx, by, bz, bx, baseY, bz, ax, baseY, az);
      cols.push(cb[0], cb[1], cb[2], cBot[0], cBot[1], cBot[2], cBot[0], cBot[1], cBot[2]);
    };

    // Always step = 1 so 1024x1024 skirts never leave boundary cliff gaps (Important #7)
    for (let c = 0; c < W - 1; c++) {
      const nextC = c + 1;
      pushQuad(nextC, c); // North edge
      pushQuad((H - 1) * W + c, (H - 1) * W + nextC); // South edge
    }
    for (let r = 0; r < H - 1; r++) {
      const nextR = r + 1;
      pushQuad(r * W, nextR * W); // West edge
      pushQuad(nextR * W + (W - 1), r * W + (W - 1)); // East edge
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    this.skirtMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.skirtMesh);
  }

  /**
   * Builds a physically separated water surface:
   *  1. Strictly horizontal Ocean mesh at exact y = 0.0m (never slopes or floats over coastal land!)
   *  2. Inland Lakes (flat), Flowing Rivers (downstream animated shader), and Plunging Waterfalls
   *     with strict anti-overhang clamping so water never cantilevers into mid-air over lower dry ground.
   */
  private rebuildWaterSurface(): void {
    if (this.waterMesh) {
      this.scene.remove(this.waterMesh);
      this.waterMesh.geometry.dispose();
      (this.waterMesh.material as THREE.Material).dispose();
      this.waterMesh = null;
    }
    if (!this.currentState) return;

    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const scale = this.getHeightScale();
    const half = WORLD_SPAN * 0.5;
    const cellSizeM = Math.max(5, state.cellSizeKm * 1000);
    this.waterUniforms.uWorldMeters.value = state.spanKm * 1000;

    const elevOf = (idx: number): number => state.bedrockMeters[idx] + state.sedimentMeters[idx];
    const isOcean = (idx: number): boolean => elevOf(idx) <= 0;
    const isInlandWet = (idx: number): boolean => !isOcean(idx) && state.waterDepthMeters[idx] > 0.08;

    const verts: number[] = [];
    const cols: number[] = [];
    const wdata: number[] = [];

    const oceanColor = (idx: number): [number, number, number] => {
      const depth = Math.max(0, -elevOf(idx));
      const t = Math.min(1, depth / 550);
      return [0.11 - t * 0.06, 0.46 - t * 0.25, 0.68 - t * 0.29];
    };

    const inlandColor = (idx: number): [number, number, number] => {
      const depth = state.waterDepthMeters[idx];
      const drop = state.waterfallDropMeters[idx] ?? 0;
      const t = Math.min(1, depth / 10);
      let r = 0.15 - t * 0.06;
      let g = 0.60 - t * 0.16;
      let b = 0.83 - t * 0.10;
      if (drop > 0) {
        const f = Math.min(1, 0.55 + drop / 35);
        r = r + (0.95 - r) * f;
        g = g + (0.98 - g) * f;
        b = b + (1.0 - b) * f;
      }
      return [r, g, b];
    };

    const pushTri = (
      ax: number, ay: number, az: number, ca: [number, number, number], da: [number, number, number, number],
      bx: number, by: number, bz: number, cb: [number, number, number], db: [number, number, number, number],
      cx: number, cy: number, cz: number, cc: [number, number, number], dc: [number, number, number, number],
    ) => {
      verts.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      cols.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2]);
      wdata.push(da[0], da[1], da[2], da[3], db[0], db[1], db[2], db[3], dc[0], dc[1], dc[2], dc[3]);
    };

    const calmData: [number, number, number, number] = [0, 0, 0, 0];

    for (let r = 0; r < H - 1; r++) {
      const r1 = r + 1;
      const z0 = (r / (H - 1)) * WORLD_SPAN - half;
      const z1 = (r1 / (H - 1)) * WORLD_SPAN - half;
      const row0 = r * W;
      const row1 = r1 * W;

      for (let c = 0; c < W - 1; c++) {
        const c1 = c + 1;
        const i00 = row0 + c;
        const i10 = row0 + c1;
        const i01 = row1 + c;
        const i11 = row1 + c1;
        const x0 = (c / (W - 1)) * WORLD_SPAN - half;
        const x1 = (c1 / (W - 1)) * WORLD_SPAN - half;

        // 1. Strictly horizontal Ocean sheet at exact y = 0.0m (tucks cleanly into rising coast!)
        const o00 = isOcean(i00), o10 = isOcean(i10), o01 = isOcean(i01), o11 = isOcean(i11);
        if (o00 || o10 || o01 || o11) {
          const fb = o00 ? i00 : o10 ? i10 : o01 ? i01 : i11;
          const c00 = oceanColor(o00 ? i00 : fb);
          const c10 = oceanColor(o10 ? i10 : fb);
          const c01 = oceanColor(o01 ? i01 : fb);
          const c11 = oceanColor(o11 ? i11 : fb);
          pushTri(x0, 0, z0, c00, calmData, x0, 0, z1, c01, calmData, x1, 0, z0, c10, calmData);
          pushTri(x1, 0, z0, c10, calmData, x0, 0, z1, c01, calmData, x1, 0, z1, c11, calmData);
        }

        // 2. Inland Lakes, Flowing Rivers & Waterfalls (anti-overhang guarded!)
        const w00 = isInlandWet(i00), w10 = isInlandWet(i10), w01 = isInlandWet(i01), w11 = isInlandWet(i11);
        if (!w00 && !w10 && !w01 && !w11) continue;

        let wetSurfSum = 0;
        let wetCnt = 0;
        let minWetSurf = Infinity;
        let maxWetSurf = -Infinity;
        let maxDrop = 0;
        let anyLake = false;
        let avgDx = 0;
        let avgDz = 0;
        let avgSpeed = 0;

        const addWet = (idx: number) => {
          const s = state.waterSurfaceMeters[idx];
          wetSurfSum += s;
          wetCnt++;
          if (s < minWetSurf) minWetSurf = s;
          if (s > maxWetSurf) maxWetSurf = s;
          const d = state.waterfallDropMeters[idx] ?? 0;
          if (d > maxDrop) maxDrop = d;
          if (state.isLake[idx] === 1) anyLake = true;
          avgDx += state.flowDirX[idx] ?? 0;
          avgDz += state.flowDirZ[idx] ?? 0;
          if (state.isLake[idx] === 0 && state.flowAccum[idx] >= 180) {
            avgSpeed += Math.min(1, 0.25 + Math.log10(1 + state.flowAccum[idx] / 180) * 0.35);
          }
        };
        if (w00) addWet(i00);
        if (w10) addWet(i10);
        if (w01) addWet(i01);
        if (w11) addWet(i11);

        const avgSurf = wetSurfSum / wetCnt;
        const speed01 = avgSpeed / wetCnt;
        const dLen = Math.hypot(avgDx, avgDz);
        const fdx = dLen > 0.05 ? avgDx / dLen : 0;
        const fdz = dLen > 0.05 ? avgDz / dLen : 0;

        // Check if quad bridges a river/cliff into Ocean or steep drop -> waterfall curtain
        const touchesOcean = o00 || o10 || o01 || o11;
        const seaCliffFall = touchesOcean && !anyLake && avgSurf >= 6.0;
        const internalDrop = maxWetSurf - minWetSurf;
        const fall01 = anyLake
          ? 0
          : seaCliffFall
            ? Math.min(1, avgSurf / 20)
            : maxDrop > 0
              ? Math.min(1, 0.45 + maxDrop / 25)
              : internalDrop > cellSizeM * 0.26
                ? Math.min(1, internalDrop / (cellSizeM * 0.6))
                : 0;

        // Anti-overhang corner elevation: never cantilever water into mid-air above lower dry terrain!
        const resolveCornerY = (idx: number, wet: boolean, ocean: boolean): number => {
          if (wet) return state.waterSurfaceMeters[idx];
          if (ocean) return 0;
          const dryE = elevOf(idx);
          return dryE >= avgSurf - 0.1 ? avgSurf : dryE - 0.15;
        };

        // Skip isolated 1-corner perched quads where all 3 dry neighbors drop steeply away
        if (wetCnt === 1 && !touchesOcean) {
          let lowerDry = 0;
          if (!w00 && elevOf(i00) < avgSurf - 0.4) lowerDry++;
          if (!w10 && elevOf(i10) < avgSurf - 0.4) lowerDry++;
          if (!w01 && elevOf(i01) < avgSurf - 0.4) lowerDry++;
          if (!w11 && elevOf(i11) < avgSurf - 0.4) lowerDry++;
          if (lowerDry >= 3) continue;
        }

        const y00 = resolveCornerY(i00, w00, o00) * scale;
        const y10 = resolveCornerY(i10, w10, o10) * scale;
        const y01 = resolveCornerY(i01, w01, o01) * scale;
        const y11 = resolveCornerY(i11, w11, o11) * scale;

        const fb = w00 ? i00 : w10 ? i10 : w01 ? i01 : i11;
        const c00 = inlandColor(w00 ? i00 : fb);
        const c10 = inlandColor(w10 ? i10 : fb);
        const c01 = inlandColor(w01 ? i01 : fb);
        const c11 = inlandColor(w11 ? i11 : fb);
        const flowData: [number, number, number, number] = anyLake ? calmData : [fdx, fdz, speed01, fall01];

        pushTri(x0, y00, z0, c00, flowData, x0, y01, z1, c01, flowData, x1, y10, z0, c10, flowData);
        pushTri(x1, y10, z0, c10, flowData, x0, y01, z1, c01, flowData, x1, y11, z1, c11, flowData);
      }
    }

    if (verts.length === 0) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.setAttribute('aWaterData', new THREE.Float32BufferAttribute(wdata, 4));
    geo.computeVertexNormals();

    const mat = createAnimatedWaterMaterial(this.waterUniforms, {
      opacity: 0.78,
      roughness: 0.14,
      clearcoat: 0.74,
      cacheKey: 'terrasim-basin-water-v2',
    });
    this.waterMesh = new THREE.Mesh(geo, mat);
    this.waterMesh.renderOrder = 2;
    this.waterMesh.visible = this.waterVisible;
    this.scene.add(this.waterMesh);
  }

  private handleResize(): void {
    if (!this.container || !this.renderer) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private pickCellFromEvent(event: PointerEvent): number | null {
    if (!this.renderer || !this.currentState) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const rw = Math.max(1, rect.width);
    const rh = Math.max(1, rect.height);
    this.pointerNdc.x = ((event.clientX - rect.left) / rw) * 2 - 1;
    this.pointerNdc.y = -((event.clientY - rect.top) / rh) * 2 + 1;

    // Fast O(W+H) heightfield raymarch
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const ray = this.raycaster.ray;
    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const scale = this.getHeightScale();
    const half = WORLD_SPAN * 0.5;
    const minY = (state.diagnostics?.minElevationM ?? -4000) * scale - 0.02;
    const maxY = (state.diagnostics?.maxElevationM ?? 9000) * scale + 0.02;

    const box = new THREE.Box3(
      new THREE.Vector3(-half, minY, -half),
      new THREE.Vector3(half, maxY, half),
    );
    const hitStart = new THREE.Vector3();
    if (!ray.intersectBox(box, hitStart)) return null;

    const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
    const tAxis = (o: number, d: number, lo: number, hi: number): [number, number] => {
      if (Math.abs(d) < 1e-8) return [o >= lo && o <= hi ? -Infinity : Infinity, Infinity];
      const t1 = (lo - o) / d;
      const t2 = (hi - o) / d;
      return t1 < t2 ? [t1, t2] : [t2, t1];
    };
    const [tx0, tx1] = tAxis(ox, dx, -half, half);
    const [ty0, ty1] = tAxis(oy, dy, minY, maxY);
    const [tz0, tz1] = tAxis(oz, dz, -half, half);
    const tEnter = Math.max(0, tx0, ty0, tz0);
    const tExit = Math.min(tx1, ty1, tz1);
    if (tExit < tEnter) return null;

    const sampleY = (x: number, z: number): number => {
      const col = Math.max(0, Math.min(W - 1, Math.round(((x + half) / WORLD_SPAN) * (W - 1))));
      const row = Math.max(0, Math.min(H - 1, Math.round(((z + half) / WORLD_SPAN) * (H - 1))));
      const idx = row * W + col;
      return (state.bedrockMeters[idx] + state.sedimentMeters[idx]) * scale;
    };

    const steps = Math.max(128, Math.min(Math.max(512, W), Math.ceil((tExit - tEnter) / (WORLD_SPAN / W))));
    const dt = (tExit - tEnter) / steps;
    let prevT = tEnter;
    let prevDiff = oy + dy * prevT - sampleY(ox + dx * prevT, oz + dz * prevT);

    for (let s = 1; s <= steps; s++) {
      const curT = tEnter + dt * s;
      const cx = ox + dx * curT;
      const cy = oy + dy * curT;
      const cz = oz + dz * curT;
      const curDiff = cy - sampleY(cx, cz);
      if (curDiff <= 0 && prevDiff >= 0) {
        let lo = prevT;
        let hi = curT;
        for (let b = 0; b < 6; b++) {
          const mid = (lo + hi) * 0.5;
          const mx = ox + dx * mid;
          const my = oy + dy * mid;
          const mz = oz + dz * mid;
          if (my - sampleY(mx, mz) > 0) lo = mid;
          else hi = mid;
        }
        const fx = ox + dx * hi;
        const fz = oz + dz * hi;
        const col = Math.max(0, Math.min(W - 1, Math.round(((fx + half) / WORLD_SPAN) * (W - 1))));
        const row = Math.max(0, Math.min(H - 1, Math.round(((fz + half) / WORLD_SPAN) * (H - 1))));
        return row * W + col;
      }
      prevT = curT;
      prevDiff = curDiff;
    }
    return null;
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.pickCallback || e.buttons !== 0) return;
    this.pickCallback(this.pickCellFromEvent(e), false);
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pickCallback) return;
    const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (moved < 5) {
      this.pickCallback(this.pickCellFromEvent(e), true);
    }
  };

  private animate = (): void => {
    if (!this.active) {
      this.animFrameId = 0;
      return;
    }
    this.animFrameId = requestAnimationFrame(this.animate);
    const now = performance.now();
    const dt = this.lastFrameMs > 0 ? Math.min(0.1, (now - this.lastFrameMs) / 1000) : 0.016;
    this.lastFrameMs = now;
    this.waterUniforms.uTime.value += dt;
    this.controls?.update();
    if (this.renderer) {
      this.renderer.render(this.scene, this.camera);
    }
  };

  dispose(): void {
    this.active = false;
    cancelAnimationFrame(this.animFrameId);
    this.animFrameId = 0;
    this.resizeObserver?.disconnect();
    this.clear();
    if (this.renderer) {
      const dom = this.renderer.domElement;
      dom.removeEventListener('pointermove', this.onPointerMove);
      dom.removeEventListener('pointerdown', this.onPointerDown);
      dom.removeEventListener('pointerup', this.onPointerUp);
      this.renderer.dispose();
      dom.remove();
    }
    this.controls?.dispose();
  }
}
