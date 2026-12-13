import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  ScatterKind,
  WALKABILITY_NAMES,
  WalkabilityClass,
  type FieldGridState,
} from '../sim-core/field/types';
import {
  createAnimatedWaterMaterial,
  createWaterfallMistMaterial,
  type AnimatedWaterUniforms,
} from './waterShader';

export type FieldCellPickCallback = (cellIndex: number | null, isClick: boolean) => void;
export type FieldCameraMode = 'orbit' | 'walk';

const WORLD_SPAN = 2.0; // Normalized [-1, +1] world units = 1000 m (1.0 km)

interface PbrUniforms {
  uSplat0: { value: THREE.DataTexture | null };
  uSplat1: { value: THREE.DataTexture | null };
  uFieldMeta: { value: THREE.DataTexture | null };
  uUsePbrSplat: { value: number };
  uHalfSpanMeters: { value: number };
}

export class FieldScene {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  // Near = 0.0004 (0.2m at 1:1 scale) prevents close-up slope clipping during 1.7m walk mode (M3)
  private camera = new THREE.PerspectiveCamera(52, 1, 0.0004, 50);
  private controls: OrbitControls | null = null;

  private terrainMesh: THREE.Mesh | null = null;
  private terrainMat: THREE.MeshStandardMaterial | null = null;
  private skirtMesh: THREE.Mesh | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private mistPoints: THREE.Points | null = null;
  private vegPoints: THREE.Points | null = null;
  private rockInstanced: THREE.InstancedMesh | null = null;
  private footprintLine: THREE.LineLoop | null = null;
  private footprintSpec: { centerCol: number; centerRow: number; spanKm: number } | null = null;

  private waterUniforms: AnimatedWaterUniforms = {
    uTime: { value: 0 },
    uWorldMeters: { value: 1000 },
  };

  private splatTex0: THREE.DataTexture | null = null;
  private splatTex1: THREE.DataTexture | null = null;
  private metaTex: THREE.DataTexture | null = null;
  private pbrUniforms: PbrUniforms = {
    uSplat0: { value: null },
    uSplat1: { value: null },
    uFieldMeta: { value: null },
    uUsePbrSplat: { value: 1.0 },
    uHalfSpanMeters: { value: 500.0 },
  };

  private currentState: FieldGridState | null = null;
  private exaggeration = 1.0; // L3 default: true 1:1 human walking scale!
  private waterVisible = true;
  private vegVisible = true;
  private rocksVisible = true;

  // Dual camera mode: Orbit overview vs First-Person 1.7m WASD ground walk
  private cameraMode: FieldCameraMode = 'orbit';
  private walkPos = new THREE.Vector2(0, 0); // World X, Z in [-1, +1]
  private walkYaw = 0; // Radians (0 = looking North / -Z)
  private walkPitch = -0.04;
  private walkHoverM = 0; // Extra height above 1.7m eye level (Q/E)
  private walkKeys = new Set<string>();
  private walkDragging = false;
  private walkDragLast = { x: 0, y: 0 };
  private walkHudCb: ((text: string) => void) | null = null;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };
  private pickCallback: FieldCellPickCallback | null = null;

  private animFrameId = 0;
  private lastFrameMs = 0;
  private active = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor() {
    this.scene.background = new THREE.Color('#0c1726');
    this.scene.fog = new THREE.FogExp2('#152538', 0.14);
    this.camera.position.set(0, 1.05, 1.65);

    const sun = new THREE.DirectionalLight('#fff2da', 2.4);
    sun.position.set(2.4, 2.6, 1.5);
    this.scene.add(sun);

    const skyFill = new THREE.DirectionalLight('#7aa8e0', 0.72);
    skyFill.position.set(-2.2, 1.4, -1.8);
    this.scene.add(skyFill);

    const hemi = new THREE.HemisphereLight('#b8dafc', '#243140', 0.92);
    this.scene.add(hemi);
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.56;
    this.controls.minDistance = 0.03;
    this.controls.maxDistance = 4.5;
    this.controls.target.set(0, 0.04, 0);

    this.handleResize();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);

    if (this.active) {
      this.lastFrameMs = performance.now();
      this.animate();
    }
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.walkKeys.clear();
      this.walkDragging = false;
      if (this.animFrameId !== 0) {
        cancelAnimationFrame(this.animFrameId);
        this.animFrameId = 0;
      }
      return;
    }
    this.handleResize();
    if (this.animFrameId === 0 && this.renderer) {
      this.lastFrameMs = performance.now();
      this.animate();
    }
  }

  onCellPick(cb: FieldCellPickCallback): void {
    this.pickCallback = cb;
  }

  onWalkHudUpdate(cb: (text: string) => void): void {
    this.walkHudCb = cb;
  }

  setWaterVisible(visible: boolean): void {
    this.waterVisible = visible;
    if (this.waterMesh) this.waterMesh.visible = visible;
    if (this.mistPoints) this.mistPoints.visible = visible;
  }

  setPbrMode(usePbr: boolean): void {
    this.pbrUniforms.uUsePbrSplat.value = usePbr ? 1.0 : 0.0;
  }

  setVegetationVisible(visible: boolean): void {
    this.vegVisible = visible;
    if (this.vegPoints) this.vegPoints.visible = visible;
  }

  setRocksVisible(visible: boolean): void {
    this.rocksVisible = visible;
    if (this.rockInstanced) this.rockInstanced.visible = visible;
  }

  setExaggeration(factor: number): void {
    this.exaggeration = Math.max(1, Math.min(3, factor));
    if (this.currentState && this.terrainMesh) {
      this.updateDisplacement();
      this.rebuildSkirt();
      this.rebuildWaterSurface();
      this.rebuildScatterMeshes();
      if (this.footprintSpec) {
        this.rebuildFootprintLine();
      }
      if (this.cameraMode === 'walk') {
        this.syncWalkCamera();
      }
    }
  }

  setSelectionFootprint(centerCol: number, centerRow: number, spanKm: number): void {
    this.footprintSpec = { centerCol, centerRow, spanKm };
    this.rebuildFootprintLine();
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

  private rebuildFootprintLine(): void {
    if (this.footprintLine) {
      this.scene.remove(this.footprintLine);
      this.footprintLine.geometry.dispose();
      (this.footprintLine.material as THREE.Material).dispose();
      this.footprintLine = null;
    }
    if (!this.currentState || !this.footprintSpec) return;

    const state = this.currentState;
    const { centerCol, centerRow, spanKm } = this.footprintSpec;
    const W = state.width;
    const H = state.height;
    const halfSpanCells = (spanKm / Math.max(1e-6, state.cellSizeKm)) * 0.5;
    const cMin = Math.max(0, centerCol - halfSpanCells);
    const cMax = Math.min(W - 1, centerCol + halfSpanCells);
    const rMin = Math.max(0, centerRow - halfSpanCells);
    const rMax = Math.min(H - 1, centerRow + halfSpanCells);

    const scale = this.getHeightScale();
    const half = WORLD_SPAN * 0.5;
    const liftY = 0.008;
    const pts: number[] = [];

    const pushSample = (cf: number, rf: number) => {
      const ci = Math.max(0, Math.min(W - 1, Math.round(cf)));
      const ri = Math.max(0, Math.min(H - 1, Math.round(rf)));
      const idx = ri * W + ci;
      const elev = Math.max(state.bedrockMeters[idx] + state.sedimentMeters[idx], state.waterSurfaceMeters[idx]);
      const wx = (cf / (W - 1)) * WORLD_SPAN - half;
      const wz = (rf / (H - 1)) * WORLD_SPAN - half;
      pts.push(wx, elev * scale + liftY, wz);
    };

    const segs = 24;
    for (let i = 0; i < segs; i++) pushSample(cMin + ((cMax - cMin) * i) / segs, rMin);
    for (let i = 0; i < segs; i++) pushSample(cMax, rMin + ((rMax - rMin) * i) / segs);
    for (let i = 0; i < segs; i++) pushSample(cMax - ((cMax - cMin) * i) / segs, rMax);
    for (let i = 0; i < segs; i++) pushSample(cMin, rMax - ((rMax - rMin) * i) / segs);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({ color: '#38bdf8', linewidth: 2, depthTest: true });
    this.footprintLine = new THREE.LineLoop(geo, mat);
    this.footprintLine.renderOrder = 4;
    this.scene.add(this.footprintLine);
  }

  getCameraMode(): FieldCameraMode {
    return this.cameraMode;
  }

  setCameraMode(mode: FieldCameraMode): void {
    this.cameraMode = mode;
    this.walkKeys.clear();
    this.walkDragging = false;

    if (!this.controls) return;
    if (mode === 'orbit') {
      this.controls.enabled = true;
      this.camera.fov = 50;
      this.camera.updateProjectionMatrix();
      const scale = this.getHeightScale();
      const meanY = Math.max(0, this.currentState?.diagnostics?.meanElevationM ?? 100) * scale;
      this.camera.position.set(0, meanY + 0.98, 1.56);
      this.controls.target.set(0, meanY, 0);
      this.controls.update();
      this.walkHudCb?.('俯瞰モード（左ドラッグ回転・右ドラッグ移動・ホイール拡大）');
      return;
    }

    // Enter First-Person 1.7m ground walk mode on a scenic walkable vantage point
    this.controls.enabled = false;
    this.camera.fov = 62;
    this.camera.updateProjectionMatrix();
    this.walkHoverM = 0;
    this.walkPitch = -0.05;
    this.spawnWalkOnScenicCell();
    this.syncWalkCamera();
  }

  private spawnWalkOnScenicCell(): void {
    const state = this.currentState;
    if (!state) {
      this.walkPos.set(0, 0.35);
      this.walkYaw = 0;
      return;
    }
    const W = state.width;
    const H = state.height;
    const half = WORLD_SPAN * 0.5;
    let bestC = W >> 1;
    let bestR = Math.floor(H * 0.68);
    let bestScore = -1e9;

    const stride = Math.max(2, Math.floor(W / 64));
    for (let r = Math.floor(H * 0.25); r < Math.floor(H * 0.85); r += stride) {
      for (let c = Math.floor(W * 0.15); c < Math.floor(W * 0.85); c += stride) {
        const idx = r * W + c;
        if (state.walkability[idx] !== WalkabilityClass.Walkable) continue;
        // Prefer walkable spot near riverbanks (wetnessMask > 0.1) or gently overlooking terrain
        const wetBonus = state.wetnessMask[idx] * 260;
        const centerBonus = 120 - Math.hypot(c - W * 0.5, r - H * 0.62) * 0.5;
        const score = wetBonus + centerBonus;
        if (score > bestScore) {
          bestScore = score;
          bestC = c;
          bestR = r;
        }
      }
    }

    this.walkPos.set((bestC / (W - 1)) * WORLD_SPAN - half, (bestR / (H - 1)) * WORLD_SPAN - half);

    // Aim toward the tallest waterfall on the tile if present; otherwise highest peak
    let peakC = W >> 1;
    let peakR = H >> 2;
    let maxFall = 0;
    for (let r = Math.floor(H * 0.1); r < Math.floor(H * 0.9); r += stride) {
      for (let c = Math.floor(W * 0.1); c < Math.floor(W * 0.9); c += stride) {
        const drop = state.waterfallDropMeters[r * W + c] ?? 0;
        if (drop > maxFall) {
          maxFall = drop;
          peakC = c;
          peakR = r;
        }
      }
    }
    if (maxFall <= 0) {
      let maxE = -Infinity;
      for (let r = Math.floor(H * 0.1); r < Math.floor(H * 0.65); r += stride) {
        for (let c = Math.floor(W * 0.1); c < Math.floor(W * 0.9); c += stride) {
          const e = state.bedrockMeters[r * W + c] + state.sedimentMeters[r * W + c];
          if (e > maxE) {
            maxE = e;
            peakC = c;
            peakR = r;
          }
        }
      }
    }
    const tx = (peakC / (W - 1)) * WORLD_SPAN - half;
    const tz = (peakR / (H - 1)) * WORLD_SPAN - half;
    this.walkYaw = Math.atan2(-(tx - this.walkPos.x), -(tz - this.walkPos.y));
  }

  private sampleGroundAtWorld(wx: number, wz: number): { elevM: number; cellIdx: number } {
    const state = this.currentState;
    if (!state) return { elevM: 0, cellIdx: 0 };
    const W = state.width;
    const H = state.height;
    const half = WORLD_SPAN * 0.5;
    const cf = Math.max(0, Math.min(W - 1, ((wx + half) / WORLD_SPAN) * (W - 1)));
    const rf = Math.max(0, Math.min(H - 1, ((wz + half) / WORLD_SPAN) * (H - 1)));
    const c0 = Math.floor(cf);
    const r0 = Math.floor(rf);
    const c1 = Math.min(W - 1, c0 + 1);
    const r1 = Math.min(H - 1, r0 + 1);
    const fx = cf - c0;
    const fy = rf - r0;

    const eAt = (r: number, c: number) => {
      const i = r * W + c;
      return Math.max(state.bedrockMeters[i] + state.sedimentMeters[i], state.waterSurfaceMeters[i]);
    };
    const e00 = eAt(r0, c0);
    const e10 = eAt(r0, c1);
    const e01 = eAt(r1, c0);
    const e11 = eAt(r1, c1);
    const elevM = e00 * (1 - fx) * (1 - fy) + e10 * fx * (1 - fy) + e01 * (1 - fx) * fy + e11 * fx * fy;
    return { elevM, cellIdx: Math.round(rf) * W + Math.round(cf) };
  }

  private syncWalkCamera(): void {
    const scale = this.getHeightScale();
    const { elevM, cellIdx } = this.sampleGroundAtWorld(this.walkPos.x, this.walkPos.y);
    const eyeY = (elevM + 1.7 + this.walkHoverM) * scale;
    this.camera.position.set(this.walkPos.x, eyeY, this.walkPos.y);

    const euler = new THREE.Euler(this.walkPitch, this.walkYaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(euler);

    if (this.currentState && this.walkHudCb) {
      const st = this.currentState;
      const slopeDeg = (st.slopeRad[cellIdx] * 180) / Math.PI;
      const wkName = WALKABILITY_NAMES[st.walkability[cellIdx]] ?? '-';
      const wd = st.waterDepthMeters[cellIdx];
      const hoverTag = this.walkHoverM > 0.2 ? ` · 高度 +${this.walkHoverM.toFixed(0)}m` : '';
      this.walkHudCb(
        `歩行中 [WASD移動 / Shift高速 / 左ドラッグ見回し / Q・E高度 / R接地] | 足元: ${elevM.toFixed(1)}m · 傾斜 ${slopeDeg.toFixed(1)}°${wd > 0.05 ? ` · 水深 ${wd.toFixed(1)}m` : ''} · ${wkName}${hoverTag}`,
      );
    }
  }

  clear(): void {
    this.currentState = null;
    this.clearSelectionFootprint();
    this.disposeMesh(this.terrainMesh);
    this.terrainMesh = null;
    this.terrainMat = null;
    this.disposeMesh(this.skirtMesh);
    this.skirtMesh = null;
    this.disposeMesh(this.waterMesh);
    this.waterMesh = null;
    if (this.mistPoints) {
      this.scene.remove(this.mistPoints);
      this.mistPoints.geometry.dispose();
      (this.mistPoints.material as THREE.Material).dispose();
      this.mistPoints = null;
    }
    if (this.vegPoints) {
      this.scene.remove(this.vegPoints);
      this.vegPoints.geometry.dispose();
      (this.vegPoints.material as THREE.Material).dispose();
      this.vegPoints = null;
    }
    if (this.rockInstanced) {
      this.scene.remove(this.rockInstanced);
      this.rockInstanced.geometry.dispose();
      (this.rockInstanced.material as THREE.Material).dispose();
      // C1 fix: release InstancedMesh instanceMatrix & instanceColor GPU buffers
      this.rockInstanced.dispose();
      this.rockInstanced = null;
    }
    this.disposeTextures();
  }

  private disposeMesh(mesh: THREE.Mesh | null): void {
    if (!mesh) return;
    this.scene.remove(mesh);
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  }

  private disposeTextures(): void {
    this.splatTex0?.dispose();
    this.splatTex1?.dispose();
    this.metaTex?.dispose();
    this.splatTex0 = null;
    this.splatTex1 = null;
    this.metaTex = null;
    this.pbrUniforms.uSplat0.value = null;
    this.pbrUniforms.uSplat1.value = null;
    this.pbrUniforms.uFieldMeta.value = null;
  }

  private buildPbrTextures(state: FieldGridState): void {
    this.disposeTextures();
    const W = state.width;
    const H = state.height;
    const n = state.cellCount;

    const d0 = new Uint8Array(n * 4);
    const d1 = new Uint8Array(n * 4);
    const dm = new Uint8Array(n * 4);

    for (let i = 0; i < n; i++) {
      const sOff = i * 8;
      const pOff = i * 4;
      d0[pOff] = state.splatWeights[sOff];
      d0[pOff + 1] = state.splatWeights[sOff + 1];
      d0[pOff + 2] = state.splatWeights[sOff + 2];
      d0[pOff + 3] = state.splatWeights[sOff + 3];

      d1[pOff] = state.splatWeights[sOff + 4];
      d1[pOff + 1] = state.splatWeights[sOff + 5];
      d1[pOff + 2] = state.splatWeights[sOff + 6];
      d1[pOff + 3] = state.splatWeights[sOff + 7];

      dm[pOff] = Math.max(0, Math.min(255, Math.round(state.strataLayer[i] * 255)));
      dm[pOff + 1] = Math.max(0, Math.min(255, Math.round(state.wetnessMask[i] * 255)));
      dm[pOff + 2] = Math.max(0, Math.min(255, Math.round(state.hardness[i] * 255)));
      dm[pOff + 3] = Math.max(0, Math.min(255, Math.round((state.solarAspect[i] * 0.5 + 0.5) * 255)));
    }

    const mkTex = (buf: Uint8Array) => {
      const tex = new THREE.DataTexture(buf, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.flipY = false;
      tex.needsUpdate = true;
      return tex;
    };

    this.splatTex0 = mkTex(d0);
    this.splatTex1 = mkTex(d1);
    this.metaTex = mkTex(dm);
    this.pbrUniforms.uSplat0.value = this.splatTex0;
    this.pbrUniforms.uSplat1.value = this.splatTex1;
    this.pbrUniforms.uFieldMeta.value = this.metaTex;
  }

  private createPbrTerrainMaterial(): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.03,
    });
    const uniformsRef = this.pbrUniforms;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSplat0 = uniformsRef.uSplat0;
      shader.uniforms.uSplat1 = uniformsRef.uSplat1;
      shader.uniforms.uFieldMeta = uniformsRef.uFieldMeta;
      shader.uniforms.uUsePbrSplat = uniformsRef.uUsePbrSplat;
      shader.uniforms.uHalfSpanMeters = uniformsRef.uHalfSpanMeters;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec2 vFieldUv;
          varying vec3 vWorldPosPbr;
          varying vec3 vWorldNormPbr;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vFieldUv = vec2((position.x + 1.0) * 0.5, (position.z + 1.0) * 0.5);
          vWorldPosPbr = position;
          vWorldNormPbr = normalize(normal);`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform sampler2D uSplat0;
          uniform sampler2D uSplat1;
          uniform sampler2D uFieldMeta;
          uniform float uUsePbrSplat;
          uniform float uHalfSpanMeters;
          varying vec2 vFieldUv;
          varying vec3 vWorldPosPbr;
          varying vec3 vWorldNormPbr;

          float tsHash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }

          float tsNoise2(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = tsHash21(i);
            float b = tsHash21(i + vec2(1.0, 0.0));
            float c = tsHash21(i + vec2(0.0, 1.0));
            float d = tsHash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          if (uUsePbrSplat > 0.5) {
            vec4 s0 = texture2D(uSplat0, vFieldUv);
            vec4 s1 = texture2D(uSplat1, vFieldUv);
            vec4 meta = texture2D(uFieldMeta, vFieldUv);
            float strata = meta.r;
            float wetness = meta.g;
            float aspect = meta.a * 2.0 - 1.0;

            // World-space meters derived dynamically from tile physical span (L3=500m, L4=64m)
            vec3 mp = vWorldPosPbr * uHalfSpanMeters;
            vec3 wn = abs(normalize(vWorldNormPbr));
            float steep = 1.0 - clamp(wn.y, 0.0, 1.0);
            float closeupBoost = 1.0 - smoothstep(64.0, 220.0, uHalfSpanMeters);

            // Triplanar cliff rock fractures & faint bedding (strictly gated to steep cliff faces >38 deg, zero contour stripes on hills!)
            float rockXZ = tsNoise2(mp.xz * 0.45) * 0.6 + tsNoise2(mp.xz * 1.9) * 0.4;
            float rockXY = tsNoise2(vec2(mp.x * 0.35, mp.y * 0.75)) * 0.65 + tsNoise2(vec2(mp.x * 1.5, mp.y * 2.2)) * 0.35;
            float rockZY = tsNoise2(vec2(mp.z * 0.35, mp.y * 0.75)) * 0.65 + tsNoise2(vec2(mp.z * 1.5, mp.y * 2.2)) * 0.35;
            float sideWeight = max(0.001, wn.x + wn.z);
            float triRock = mix(rockXZ, (rockZY * wn.x + rockXY * wn.z) / sideWeight, smoothstep(0.20, 0.58, steep));
            float cliffOnly = smoothstep(0.32, 0.68, steep);
            float irregularBed = tsNoise2(vec2(mp.y * 0.18 + strata * 2.4 + triRock * 1.2, (mp.x + mp.z) * 0.04));
            float bedBands = mix(1.0, 0.80 + 0.38 * irregularBed, cliffOnly);

            // High-frequency gravel, soil, grass, and forest floor micro-textures (plus cm-scale pebble grain on L4!)
            float fineGrain = tsNoise2(mp.xz * 2.8);
            float microGrain = mix(tsNoise2(mp.xz * 8.5), tsNoise2(mp.xz * 8.5) * 0.55 + tsNoise2(mp.xz * 24.0) * 0.45, closeupBoost);
            float medPatch = tsNoise2(mp.xz * 0.36);
            float tuftGrain = tsNoise2(mp.xz * 1.55) * 0.45 + fineGrain * 0.35 + microGrain * 0.20;

            float modFactor =
              s0.r * (0.62 + 0.58 * triRock) * bedBands +
              s0.g * (0.64 + 0.56 * (fineGrain * 0.6 + microGrain * 0.4)) +
              s0.b * (0.72 + 0.44 * (fineGrain * 0.5 + microGrain * 0.3 + medPatch * 0.2)) +
              s0.a * (0.68 + 0.48 * (medPatch * 0.55 + microGrain * 0.45)) +
              s1.r * (0.72 + 0.48 * tuftGrain) +
              s1.g * (0.64 + 0.54 * (medPatch * 0.45 + fineGrain * 0.3 + microGrain * 0.25)) +
              s1.b * (0.90 + 0.16 * microGrain) +
              s1.a * 1.0;

            diffuseColor.rgb *= clamp(modFactor, 0.50, 1.38);
            // Subtle shaded-slope moss enrichment on forest/rock faces
            float moss = clamp(-aspect, 0.0, 1.0) * (s1.g * 0.5 + s0.r * 0.25) * 0.16;
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.30, 0.13), moss);
            // Capillary shoreline damp darkening (wet sand/rock looks darker & richer)
            diffuseColor.rgb *= (1.0 - wetness * 0.36 * (1.0 - s1.a));
          }`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          if (uUsePbrSplat > 0.5) {
            vec4 s0n = texture2D(uSplat0, vFieldUv);
            vec4 s1n = texture2D(uSplat1, vFieldUv);
            vec2 mpxz = vWorldPosPbr.xz * uHalfSpanMeters;
            float epsM = mix(0.06, 0.18, smoothstep(64.0, 220.0, uHalfSpanMeters));
            float fHi = mix(20.0, 9.0, smoothstep(64.0, 220.0, uHalfSpanMeters));
            float nC = tsNoise2(mpxz * 3.2) * 0.55 + tsNoise2(mpxz * fHi) * 0.45;
            float nX = tsNoise2((mpxz + vec2(epsM, 0.0)) * 3.2) * 0.55 + tsNoise2((mpxz + vec2(epsM, 0.0)) * fHi) * 0.45;
            float nZ = tsNoise2((mpxz + vec2(0.0, epsM)) * 3.2) * 0.55 + tsNoise2((mpxz + vec2(0.0, epsM)) * fHi) * 0.45;
            float bumpAmp = (s0n.r * 0.36 + s0n.g * 0.32 + s0n.b * 0.22 + s0n.a * 0.18 + s1n.r * 0.24 + s1n.g * 0.26) * (1.0 - s1n.a);
            vec3 bumpDelta = vec3((nC - nX) * bumpAmp, 0.0, (nC - nZ) * bumpAmp);
            normal = normalize(normal + (viewMatrix * vec4(bumpDelta, 0.0)).xyz);
          }`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (uUsePbrSplat > 0.5) {
            vec4 s1r = texture2D(uSplat1, vFieldUv);
            vec4 metar = texture2D(uFieldMeta, vFieldUv);
            float wetR = metar.g;
            float baseR = mix(0.88, 0.56, s1r.b);
            roughnessFactor = mix(baseR, 0.18, clamp(wetR * (1.0 - s1r.a), 0.0, 1.0));
          }`,
        );
    };
    mat.customProgramCacheKey = () => 'terrasim-l3-pbr-splat-v2';
    return mat;
  }

  updateField(state: FieldGridState, colors: Float32Array): void {
    this.currentState = state;
    const W = state.width;
    const H = state.height;

    this.pbrUniforms.uHalfSpanMeters.value = state.spanKm * 500.0;
    this.camera.near = state.spanKm < 0.3 ? 0.002 : 0.0004;
    this.camera.updateProjectionMatrix();

    this.buildPbrTextures(state);

    const existingCount =
      (this.terrainMesh?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined)?.count ?? 0;

    if (!this.terrainMesh || existingCount !== W * H) {
      this.disposeMesh(this.terrainMesh);
      const geo = new THREE.PlaneGeometry(WORLD_SPAN, WORLD_SPAN, W - 1, H - 1);
      geo.rotateX(-Math.PI / 2);
      const colArr = new Float32Array(W * H * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      this.terrainMat = this.createPbrTerrainMaterial();
      this.terrainMesh = new THREE.Mesh(geo, this.terrainMat);
      this.terrainMesh.renderOrder = 1;
      this.scene.add(this.terrainMesh);
    }

    this.updateDisplacement();
    this.updateVertexColors(colors);
    this.rebuildSkirt();
    this.rebuildWaterSurface();
    this.rebuildScatterMeshes();
    this.setCameraMode('orbit');
  }

  updateVertexColors(colors: Float32Array): void {
    if (!this.terrainMesh) return;
    const attr = this.terrainMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    (attr.array as Float32Array).set(colors);
    attr.needsUpdate = true;
  }

  private getHeightScale(): number {
    if (!this.currentState) return 1;
    // 1.0x = exact 1:1 human scale: 2.0 world units / 1000 m = 0.002 units/m
    return (WORLD_SPAN / (this.currentState.spanKm * 1000)) * this.exaggeration;
  }

  private updateDisplacement(): void {
    if (!this.terrainMesh || !this.currentState) return;
    const state = this.currentState;
    const posAttr = this.terrainMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const scale = this.getHeightScale();
    for (let i = 0; i < state.cellCount; i++) {
      pos[i * 3 + 1] = (state.bedrockMeters[i] + state.sedimentMeters[i]) * scale;
    }
    posAttr.needsUpdate = true;
    this.terrainMesh.geometry.computeVertexNormals();
    this.terrainMesh.geometry.computeBoundingSphere();
  }

  private rebuildSkirt(): void {
    this.disposeMesh(this.skirtMesh);
    this.skirtMesh = null;
    if (!this.terrainMesh || !this.currentState) return;

    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const posAttr = this.terrainMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;

    let minY = Infinity;
    for (let i = 0; i < state.cellCount; i++) {
      const y = pos[i * 3 + 1];
      if (y < minY) minY = y;
    }
    const baseY = (Number.isFinite(minY) ? minY : 0) - 0.06;

    const verts: number[] = [];
    const cols: number[] = [];
    const pushQuad = (aIdx: number, bIdx: number) => {
      const ax = pos[aIdx * 3], ay = pos[aIdx * 3 + 1], az = pos[aIdx * 3 + 2];
      const bx = pos[bIdx * 3], by = pos[bIdx * 3 + 1], bz = pos[bIdx * 3 + 2];
      const sa = state.strataLayer[aIdx];
      const sb = state.strataLayer[bIdx];
      verts.push(ax, ay, az, bx, by, bz, ax, baseY, az);
      cols.push(0.24 + sa * 0.14, 0.22 + sa * 0.12, 0.22 + sa * 0.10, 0.24 + sb * 0.14, 0.22 + sb * 0.12, 0.22 + sb * 0.10, 0.09, 0.11, 0.16);
      verts.push(bx, by, bz, bx, baseY, bz, ax, baseY, az);
      cols.push(0.24 + sb * 0.14, 0.22 + sb * 0.12, 0.22 + sb * 0.10, 0.09, 0.11, 0.16, 0.09, 0.11, 0.16);
    };

    for (let c = 0; c < W - 1; c++) {
      pushQuad(c + 1, c);
      pushQuad((H - 1) * W + c, (H - 1) * W + c + 1);
    }
    for (let r = 0; r < H - 1; r++) {
      pushQuad(r * W, (r + 1) * W);
      pushQuad((r + 1) * W + (W - 1), r * W + (W - 1));
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    this.skirtMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.skirtMesh);
  }

  private rebuildWaterSurface(): void {
    this.disposeMesh(this.waterMesh);
    this.waterMesh = null;
    if (this.mistPoints) {
      this.scene.remove(this.mistPoints);
      this.mistPoints.geometry.dispose();
      (this.mistPoints.material as THREE.Material).dispose();
      this.mistPoints = null;
    }
    if (!this.currentState) return;

    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const scale = this.getHeightScale();
    const half = WORLD_SPAN * 0.5;
    const cellSizeM = Math.max(0.05, state.cellSizeKm * 1000);
    this.waterUniforms.uWorldMeters.value = state.spanKm * 1000;

    const elevOf = (idx: number): number => state.bedrockMeters[idx] + state.sedimentMeters[idx];
    const isOcean = (idx: number): boolean => elevOf(idx) <= 0;
    const isInlandWet = (idx: number): boolean => !isOcean(idx) && state.waterDepthMeters[idx] > 0.05;

    const verts: number[] = [];
    const cols: number[] = [];
    const wdata: number[] = [];

    const oceanColor = (idx: number): [number, number, number] => {
      const depth = Math.max(0, -elevOf(idx));
      const foam = state.rapidFoam[idx] ?? 0;
      const t = Math.min(1, depth / 220);
      const r = 0.10 - t * 0.05;
      const g = 0.46 - t * 0.24;
      const b = 0.68 - t * 0.28;
      const shoreFoam = Math.max(foam, depth < 0.7 ? (1 - depth / 0.7) * 0.42 : 0);
      return [
        r + (0.95 - r) * shoreFoam,
        g + (0.98 - g) * shoreFoam,
        b + (1.0 - b) * shoreFoam,
      ];
    };

    const inlandColor = (idx: number): [number, number, number] => {
      const depth = state.waterDepthMeters[idx];
      const foam = state.rapidFoam[idx];
      const t = Math.min(1, depth / 5);
      const r = 0.14 - t * 0.06;
      const g = 0.60 - t * 0.16;
      const b = 0.80 - t * 0.10;
      return [r + (0.96 - r) * foam, g + (0.98 - g) * foam, b + (1.0 - b) * foam];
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
      const z0 = (r / (H - 1)) * WORLD_SPAN - half;
      const z1 = ((r + 1) / (H - 1)) * WORLD_SPAN - half;
      const row0 = r * W;
      const row1 = row0 + W;
      for (let c = 0; c < W - 1; c++) {
        const i00 = row0 + c;
        const i10 = i00 + 1;
        const i01 = row1 + c;
        const i11 = i01 + 1;
        const x0 = (c / (W - 1)) * WORLD_SPAN - half;
        const x1 = ((c + 1) / (W - 1)) * WORLD_SPAN - half;

        // 1. Strictly horizontal Ocean sheet at exact y = 0.0m (never climbs hills or floats!)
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

        let sumS = 0;
        let cnt = 0;
        let minS = Infinity;
        let maxS = -Infinity;
        let maxDrop = 0;
        let anyLake = false;
        let sumDx = 0;
        let sumDz = 0;
        let sumVel = 0;

        const addWet = (idx: number) => {
          const s = state.waterSurfaceMeters[idx];
          sumS += s;
          cnt++;
          if (s < minS) minS = s;
          if (s > maxS) maxS = s;
          const d = state.waterfallDropMeters[idx] ?? 0;
          if (d > maxDrop) maxDrop = d;
          if (state.isLake[idx] === 1) anyLake = true;
          sumDx += state.flowDirX[idx] ?? 0;
          sumDz += state.flowDirZ[idx] ?? 0;
          sumVel += state.flowVelocityMs[idx] ?? 0;
        };
        if (w00) addWet(i00);
        if (w10) addWet(i10);
        if (w01) addWet(i01);
        if (w11) addWet(i11);

        const avgS = sumS / cnt;
        const avgVel = sumVel / cnt;
        const speed01 = Math.min(1, avgVel / 5.5);
        const dLen = Math.hypot(sumDx, sumDz);
        const fdx = dLen > 0.05 ? sumDx / dLen : 0;
        const fdz = dLen > 0.05 ? sumDz / dLen : 0;

        const touchesOcean = o00 || o10 || o01 || o11;
        const seaCliffFall = touchesOcean && !anyLake && avgS >= 1.2;
        const internalDrop = maxS - minS;
        const steepFace = internalDrop > cellSizeM * 0.28;
        const fall01 = anyLake
          ? 0
          : seaCliffFall
            ? Math.min(1, avgS / 6.0)
            : maxDrop > 0 && steepFace
              ? Math.min(1, 0.55 + maxDrop / 8.0)
              : internalDrop > cellSizeM * 0.48
                ? Math.min(1, internalDrop / (cellSizeM * 1.0))
                : 0;

        // Anti-overhang corner elevation: never cantilever water roofs over lower dry land!
        const resolveCornerY = (idx: number, wet: boolean, ocean: boolean): number => {
          if (wet) return state.waterSurfaceMeters[idx];
          if (ocean) return 0;
          const dryE = elevOf(idx);
          return dryE >= avgS - 0.06 ? avgS : dryE - 0.08;
        };

        if (cnt === 1 && !touchesOcean) {
          let lowerDry = 0;
          if (!w00 && elevOf(i00) < avgS - 0.25) lowerDry++;
          if (!w10 && elevOf(i10) < avgS - 0.25) lowerDry++;
          if (!w01 && elevOf(i01) < avgS - 0.25) lowerDry++;
          if (!w11 && elevOf(i11) < avgS - 0.25) lowerDry++;
          if (lowerDry >= 3) continue;
        }

        const y00 = resolveCornerY(i00, w00, o00) * scale;
        const y10 = resolveCornerY(i10, w10, o10) * scale;
        const y01 = resolveCornerY(i01, w01, o01) * scale;
        const y11 = resolveCornerY(i11, w11, o11) * scale;

        const fallbackIdx = w00 ? i00 : w10 ? i10 : w01 ? i01 : i11;
        const c00 = inlandColor(w00 ? i00 : fallbackIdx);
        const c10 = inlandColor(w10 ? i10 : fallbackIdx);
        const c01 = inlandColor(w01 ? i01 : fallbackIdx);
        const c11 = inlandColor(w11 ? i11 : fallbackIdx);
        const flowData: [number, number, number, number] = anyLake ? calmData : [fdx, fdz, speed01, fall01];

        pushTri(x0, y00, z0, c00, flowData, x0, y01, z1, c01, flowData, x1, y10, z0, c10, flowData);
        pushTri(x1, y10, z0, c10, flowData, x0, y01, z1, c01, flowData, x1, y11, z1, c11, flowData);
      }
    }

    if (verts.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      geo.setAttribute('aWaterData', new THREE.Float32BufferAttribute(wdata, 4));
      geo.computeVertexNormals();
      const mat = createAnimatedWaterMaterial(this.waterUniforms, {
        opacity: 0.80,
        roughness: 0.12,
        clearcoat: 0.80,
        cacheKey: 'terrasim-field-water-v2',
      });
      this.waterMesh = new THREE.Mesh(geo, mat);
      this.waterMesh.renderOrder = 2;
      this.waterMesh.visible = this.waterVisible;
      this.scene.add(this.waterMesh);
    }

    // Build animated rising waterfall mist / splash particles at waterfall lips & plunge pools
    const mistPos: number[] = [];
    const mistPhase: number[] = [];
    const mistSize: number[] = [];
    const mistRise: number[] = [];
    const maxParticles = 1200;
    let seedHash = 0x9e3779b9;
    const nextRand = (): number => {
      seedHash = (seedHash ^ (seedHash << 13)) | 0;
      seedHash = (seedHash ^ (seedHash >>> 17)) | 0;
      seedHash = (seedHash ^ (seedHash << 5)) | 0;
      return ((seedHash >>> 0) % 10000) / 10000;
    };

    // Spawn delicate rising mist ONLY at waterfall plunge impact bases (where falling water hits flatter pool)
    const stride = state.spanKm < 0.3 ? 3 : 2;
    const minMistDrop = state.spanKm < 0.3 ? 0.85 : 1.6;
    for (let r = 1; r < H - 1 && mistPhase.length < maxParticles; r += stride) {
      const rowOff = r * W;
      for (let c = 1; c < W - 1 && mistPhase.length < maxParticles; c += stride) {
        const idx = rowOff + c;
        const drop = state.waterfallDropMeters[idx] ?? 0;
        if (drop < minMistDrop) continue;
        // Require at least one lower non-waterfall pool/sea neighbor so mist rises from the splash base, not top!
        const sHere = state.waterSurfaceMeters[idx];
        let baseIdx = -1;
        let lowestPoolS = sHere - 0.15;
        const nbs = [idx - W, idx + W, idx - 1, idx + 1];
        for (let k = 0; k < 4; k++) {
          const nb = nbs[k];
          if ((state.waterfallDropMeters[nb] ?? 0) > 0) continue;
          const nbS = elevOf(nb) <= 0 ? 0 : state.waterSurfaceMeters[nb];
          if (nbS < lowestPoolS && (elevOf(nb) <= 0 || state.waterDepthMeters[nb] > 0.05)) {
            lowestPoolS = nbS;
            baseIdx = nb;
          }
        }
        if (baseIdx < 0) continue;
        const br = (baseIdx / W) | 0;
        const bc = baseIdx - br * W;
        const wx = (bc / (W - 1)) * WORLD_SPAN - half;
        const wz = (br / (H - 1)) * WORLD_SPAN - half;
        const wy = lowestPoolS * scale;
        const countHere = Math.min(3, 1 + Math.floor(drop / 3.5));
        for (let k = 0; k < countHere && mistPhase.length < maxParticles; k++) {
          const jitter = (cellSizeM * 1.1) * (WORLD_SPAN / (state.spanKm * 1000));
          mistPos.push(
            wx + (nextRand() - 0.5) * jitter,
            wy + nextRand() * 0.002,
            wz + (nextRand() - 0.5) * jitter,
          );
          mistPhase.push(nextRand());
          mistSize.push(state.spanKm < 0.3 ? 8 + nextRand() * 8 : 5 + nextRand() * 6);
          mistRise.push(Math.min(0.032, Math.max(0.005, drop * 0.32 * scale)));
        }
      }
    }

    if (mistPhase.length > 0) {
      const mGeo = new THREE.BufferGeometry();
      mGeo.setAttribute('position', new THREE.Float32BufferAttribute(mistPos, 3));
      mGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(mistPhase, 1));
      mGeo.setAttribute('aSize', new THREE.Float32BufferAttribute(mistSize, 1));
      mGeo.setAttribute('aRise', new THREE.Float32BufferAttribute(mistRise, 1));
      const mMat = createWaterfallMistMaterial(this.waterUniforms.uTime);
      this.mistPoints = new THREE.Points(mGeo, mMat);
      this.mistPoints.renderOrder = 3;
      this.mistPoints.visible = this.waterVisible;
      this.scene.add(this.mistPoints);
    }
  }

  private rebuildScatterMeshes(): void {
    if (this.vegPoints) {
      this.scene.remove(this.vegPoints);
      this.vegPoints.geometry.dispose();
      (this.vegPoints.material as THREE.Material).dispose();
      this.vegPoints = null;
    }
    if (this.rockInstanced) {
      this.scene.remove(this.rockInstanced);
      this.rockInstanced.geometry.dispose();
      (this.rockInstanced.material as THREE.Material).dispose();
      // C1 fix: release InstancedMesh instanceMatrix & instanceColor GPU buffers
      this.rockInstanced.dispose();
      this.rockInstanced = null;
    }
    if (!this.currentState) return;

    const state = this.currentState;
    const sc = state.scatter;
    const horizScale = WORLD_SPAN / (state.spanKm * 1000);
    const vertScale = this.getHeightScale();

    const vegPos: number[] = [];
    const vegCol: number[] = [];
    const vegSize: number[] = [];
    const rockIndices: number[] = [];

    for (let k = 0; k < sc.count; k++) {
      const kind = sc.kind[k];
      if (
        kind === ScatterKind.ConiferTree ||
        kind === ScatterKind.BroadleafTree ||
        kind === ScatterKind.Shrub ||
        kind === ScatterKind.GrassTuft
      ) {
        const wx = sc.xMeters[k] * horizScale;
        const wz = sc.zMeters[k] * horizScale;
        // Elevate tree canopy marker to ~55% of tree height above ground so points read naturally at eye level!
        const canopyLift = kind === ScatterKind.GrassTuft ? 0.35 : sc.scale[k] * 0.48;
        const wy = (sc.yMeters[k] + canopyLift) * vertScale;
        vegPos.push(wx, wy, wz);
        vegCol.push(sc.colorRgb[k * 3] / 255, sc.colorRgb[k * 3 + 1] / 255, sc.colorRgb[k * 3 + 2] / 255);
        vegSize.push(sc.scale[k] * horizScale);
      } else {
        rockIndices.push(k);
      }
    }

    // 1. Lightweight shaded circular point sprites for vegetation (zero heavy 3D tree models!)
    if (vegPos.length > 0) {
      const vGeo = new THREE.BufferGeometry();
      vGeo.setAttribute('position', new THREE.Float32BufferAttribute(vegPos, 3));
      vGeo.setAttribute('color', new THREE.Float32BufferAttribute(vegCol, 3));
      vGeo.setAttribute('aSize', new THREE.Float32BufferAttribute(vegSize, 1));

      const vMat = new THREE.ShaderMaterial({
        uniforms: {
          uPixelScale: { value: state.spanKm < 0.3 ? 140.0 : 520.0 },
        },
        vertexShader: `
          attribute float aSize;
          attribute vec3 color;
          varying vec3 vColor;
          uniform float uPixelScale;
          void main() {
            vColor = color;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            float dist = max(0.02, -mvPosition.z);
            gl_PointSize = clamp((aSize * uPixelScale) / dist, 2.0, 22.0);
          }
        `,
        fragmentShader: `
          varying vec3 vColor;
          void main() {
            vec2 c = gl_PointCoord - vec2(0.5);
            float r2 = dot(c, c);
            if (r2 > 0.25) discard;
            // Subtle sunlit sphere shading so canopy dots feel volumetric
            float shade = 0.72 + 0.42 * (0.5 - c.y) - r2 * 0.75;
            gl_FragColor = vec4(vColor * shade, 0.92);
          }
        `,
        transparent: true,
        depthWrite: true,
      });
      this.vegPoints = new THREE.Points(vGeo, vMat);
      this.vegPoints.renderOrder = 3;
      this.vegPoints.visible = this.vegVisible;
      this.scene.add(this.vegPoints);
    }

    // 2. Low-poly faceted boulders, river cobbles & bedrock outcrops via InstancedMesh
    if (rockIndices.length > 0) {
      const rGeo = new THREE.IcosahedronGeometry(0.5, 0);
      const rMat = new THREE.MeshStandardMaterial({
        roughness: 0.9,
        metalness: 0.04,
      });
      const inst = new THREE.InstancedMesh(rGeo, rMat, rockIndices.length);
      const dummy = new THREE.Object3D();
      const tmpCol = new THREE.Color();

      for (let i = 0; i < rockIndices.length; i++) {
        const k = rockIndices[i];
        const kind = sc.kind[k];
        const wx = sc.xMeters[k] * horizScale;
        const wz = sc.zMeters[k] * horizScale;
        const wy = sc.yMeters[k] * vertScale;
        const sH = sc.scale[k] * horizScale;
        const sV = sc.scale[k] * vertScale * (kind === ScatterKind.RiverCobble ? 0.55 : 0.78);

        dummy.position.set(wx, wy + sV * 0.22, wz);
        dummy.rotation.set((k * 1.7) % 6.28, (k * 2.3) % 6.28, (k * 0.9) % 6.28);
        dummy.scale.set(sH * 1.15, sV, sH * 0.92);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);

        tmpCol.setRGB(sc.colorRgb[k * 3] / 255, sc.colorRgb[k * 3 + 1] / 255, sc.colorRgb[k * 3 + 2] / 255);
        inst.setColorAt(i, tmpCol);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.renderOrder = 3;
      inst.visible = this.rocksVisible;
      this.rockInstanced = inst;
      this.scene.add(inst);
    }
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

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const ray = this.raycaster.ray;
    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const scale = this.getHeightScale();
    const half = WORLD_SPAN * 0.5;
    const minY = (state.diagnostics?.minElevationM ?? -500) * scale - 0.02;
    const maxY = (state.diagnostics?.maxElevationM ?? 4000) * scale + 0.02;

    const box = new THREE.Box3(new THREE.Vector3(-half, minY, -half), new THREE.Vector3(half, maxY, half));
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
      const curDiff = oy + dy * curT - sampleY(ox + dx * curT, oz + dz * curT);
      if (curDiff <= 0 && prevDiff >= 0) {
        let lo = prevT;
        let hi = curT;
        for (let b = 0; b < 6; b++) {
          const mid = (lo + hi) * 0.5;
          if (oy + dy * mid - sampleY(ox + dx * mid, oz + dz * mid) > 0) lo = mid;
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

  private mapWalkCode(e: KeyboardEvent): string | null {
    switch (e.code) {
      case 'KeyW': case 'ArrowUp': return 'fwd';
      case 'KeyS': case 'ArrowDown': return 'back';
      case 'KeyA': case 'ArrowLeft': return 'left';
      case 'KeyD': case 'ArrowRight': return 'right';
      case 'KeyQ': return 'down';
      case 'KeyE': case 'Space': return 'up';
      case 'KeyR': return 'ground';
      case 'ShiftLeft': case 'ShiftRight': return 'shift';
      default: return null;
    }
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.active || this.cameraMode !== 'walk') return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const action = this.mapWalkCode(e);
    if (!action) return;
    // I1 fix: prevent Space from clicking focused buttons or Arrow keys scrolling the sidebar
    e.preventDefault();
    if (action === 'ground') {
      this.walkHoverM = 0;
      this.syncWalkCamera();
      return;
    }
    this.walkKeys.add(action);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    const action = this.mapWalkCode(e);
    if (action) this.walkKeys.delete(action);
  };

  private onWindowBlur = (): void => {
    this.walkKeys.clear();
    this.walkDragging = false;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.cameraMode === 'walk' && this.walkDragging) {
      if ((e.buttons & 1) === 0) {
        this.walkDragging = false;
        return;
      }
      const dx = e.clientX - this.walkDragLast.x;
      const dy = e.clientY - this.walkDragLast.y;
      this.walkDragLast = { x: e.clientX, y: e.clientY };
      this.walkYaw -= dx * 0.0045;
      this.walkPitch = Math.max(-1.25, Math.min(1.25, this.walkPitch - dy * 0.0038));
      this.syncWalkCamera();
      return;
    }
    if (!this.pickCallback || e.buttons !== 0) return;
    this.pickCallback(this.pickCellFromEvent(e), false);
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    if (this.cameraMode === 'walk' && e.button === 0) {
      this.walkDragging = true;
      this.walkDragLast = { x: e.clientX, y: e.clientY };
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.walkDragging = false;
    if (!this.pickCallback || !this.renderer || e.target !== this.renderer.domElement) return;
    const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (moved < 5) {
      this.pickCallback(this.pickCellFromEvent(e), true);
    }
  };

  private updateWalkMovement(dtSec: number): void {
    if (!this.currentState || this.walkKeys.size === 0) return;
    const horizScale = WORLD_SPAN / (this.currentState.spanKm * 1000);
    const isCloseup = this.currentState.spanKm < 0.3;
    const speedMs = this.walkKeys.has('shift') ? (isCloseup ? 12.0 : 22.0) : (isCloseup ? 4.5 : 6.0);
    const stepWorld = speedMs * dtSec * horizScale;

    let fwd = 0;
    let right = 0;
    if (this.walkKeys.has('fwd')) fwd += 1;
    if (this.walkKeys.has('back')) fwd -= 1;
    if (this.walkKeys.has('right')) right += 1;
    if (this.walkKeys.has('left')) right -= 1;

    if (this.walkKeys.has('up')) {
      this.walkHoverM = Math.min(40, this.walkHoverM + 12 * dtSec);
    }
    if (this.walkKeys.has('down')) {
      this.walkHoverM = Math.max(0, this.walkHoverM - 14 * dtSec);
    }

    if (fwd !== 0 || right !== 0) {
      const len = Math.hypot(fwd, right);
      fwd /= len;
      right /= len;
      const sinY = Math.sin(this.walkYaw);
      const cosY = Math.cos(this.walkYaw);
      // Forward is (-sinY, -cosY), right is (+cosY, -sinY)
      const dx = (-sinY * fwd + cosY * right) * stepWorld;
      const dz = (-cosY * fwd - sinY * right) * stepWorld;
      const limit = WORLD_SPAN * 0.49;
      this.walkPos.x = Math.max(-limit, Math.min(limit, this.walkPos.x + dx));
      this.walkPos.y = Math.max(-limit, Math.min(limit, this.walkPos.y + dz));
    }

    this.syncWalkCamera();
  }

  private animate = (): void => {
    if (!this.active) {
      this.animFrameId = 0;
      return;
    }
    this.animFrameId = requestAnimationFrame(this.animate);
    const now = performance.now();
    const dtSec = Math.min(0.1, Math.max(0.001, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;
    this.waterUniforms.uTime.value += dtSec;

    if (this.cameraMode === 'walk') {
      this.updateWalkMovement(dtSec);
    } else {
      this.controls?.update();
    }

    if (this.renderer) {
      this.renderer.render(this.scene, this.camera);
    }
  };

  dispose(): void {
    this.active = false;
    cancelAnimationFrame(this.animFrameId);
    this.animFrameId = 0;
    this.resizeObserver?.disconnect();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('blur', this.onWindowBlur);
    this.clear();
    if (this.renderer) {
      const dom = this.renderer.domElement;
      dom.removeEventListener('pointermove', this.onPointerMove);
      dom.removeEventListener('pointerdown', this.onPointerDown);
      this.renderer.dispose();
      dom.remove();
    }
    this.controls?.dispose();
  }
}
